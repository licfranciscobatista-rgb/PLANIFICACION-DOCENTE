import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { assertCourseOpen } from './closed-rules';
import type { DBAdapter } from './db';
import {
  AppError,
  COMPETENCY_GROUPS,
  type ActivityCategoryKey,
  type CompetencyKey,
  type QuickGradeBatch,
  type QuickGradeSheet,
} from './model';
import { requireDate } from './engine';
import {
  cellId,
  changedElsewhere,
  realChanges,
  sameScore,
  scoreAt,
  type ScoreCell,
  type Scores,
} from './score-cells';
import { json, num, parse as parsed, str } from './values';

const periodSchema = z.enum(['P1', 'P2', 'P3', 'P4']);
const categorySchema = z.enum([
  'exam',
  'participation',
  'notebook',
  'sequence',
  'homework',
  'extra',
]);
const numberSchema = z.number().finite().min(0).max(10000);
const columnSchema = z.object({
  id: z.string().uuid().optional(),
  label: z.string().trim().min(1).max(160),
  title: z.string().trim().max(250).optional(),
  category: categorySchema.nullable().optional(),
  maxPoints: numberSchema.refine((v) => v > 0),
  partNumber: z.number().int().min(1).max(4).nullable().optional(),
});
const createSchema = z.object({
  courseId: z.string().uuid(),
  period: periodSchema,
  title: z.string().trim().max(160).default(''),
  partNumber: z.number().int().min(1).max(4).optional(),
  columns: z.array(columnSchema).min(1).max(20),
});
const addColumnSchema = z.object({
  batchId: z.string().uuid(),
  revision: z.number().int().min(0),
  label: z.string().trim().min(1).max(160),
  title: z.string().trim().max(250).optional(),
  category: categorySchema.nullable().optional(),
  maxPoints: numberSchema.refine((v) => v > 0),
  partNumber: z.number().int().min(1).max(4).nullable(),
});
const scoresSchema = z.object({
  batchId: z.string().uuid(),
  revision: z.number().int().min(0),
  rows: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        scores: z.record(z.string().uuid(), numberSchema.nullable()),
      }),
    )
    .max(1000),
});
/** Celdas de una captura, con el identificador que evita guardarlas dos veces. */
export const quickCellsSchema = z.object({
  requestId: z.string().uuid(),
  courseId: z.string().uuid(),
  period: periodSchema,
  batchId: z.string().uuid(),
  cells: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        columnId: z.string().uuid(),
        before: numberSchema.nullable(),
        score: numberSchema.nullable(),
      }),
    )
    .min(1)
    .max(20_000),
});
const studentCellsSchema = z.object({
  courseId: z.string().uuid(),
  period: periodSchema,
  studentId: z.string().uuid(),
  cells: z
    .array(
      z.object({
        columnId: z.string().uuid(),
        before: numberSchema.nullable(),
        score: numberSchema.nullable(),
      }),
    )
    .min(1)
    .max(40),
});
const editColumnSchema = z.object({
  batchId: z.string().uuid(),
  revision: z.number().int().min(0),
  columnId: z.string().uuid(),
  label: z.string().trim().min(1).max(160),
  title: z.string().trim().max(250).optional(),
  category: categorySchema.nullable().optional(),
  maxPoints: numberSchema.refine((v) => v > 0),
  partNumber: z.number().int().min(1).max(4).nullable().optional(),
});
const resolveSchema = z.object({
  batchId: z.string().uuid(),
  revision: z.number().int().min(0),
  columnId: z.string().uuid(),
  activityId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(250).optional(),
  category: categorySchema.optional(),
  date: z.string().optional(),
});
const fallbackCompetency: Record<ActivityCategoryKey, CompetencyKey> = {
  exam: 'logico_matematica',
  participation: 'desarrollo_personal',
  notebook: 'logico_matematica',
  sequence: 'logico_matematica',
  homework: 'logico_matematica',
  extra: 'logico_matematica',
};
async function log(
  db: DBAdapter,
  owner: string,
  operation: string,
  id: string,
  before: unknown,
  after: unknown,
) {
  await db.query(
    'INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
    [randomUUID(), owner, operation, id, JSON.stringify(before), JSON.stringify(after)],
  );
}

export async function getQuickGradeSheet(
  db: DBAdapter,
  owner: string,
  courseId: string,
  period: string,
): Promise<QuickGradeSheet> {
  if (!periodSchema.safeParse(period).success)
    throw new AppError(400, 'Selecciona un período válido.');
  const course = (
    await db.query('SELECT id,code,name FROM courses WHERE owner_id=$1 AND id=$2', [
      owner,
      courseId,
    ])
  ).rows[0];
  if (!course) throw new AppError(404, 'El curso no pertenece a este registro.');
  const planRow = (
    await db.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2', [
      owner,
      period,
    ])
  ).rows[0];
  if (!planRow) throw new AppError(404, `Configura ${period} antes de guardar calificaciones.`);
  const plan = json<{
    startDate: string;
    endDate: string;
    categories: { key: string; label: string; competency: CompetencyKey | null }[];
  }>(planRow.config, { startDate: '', endDate: '', categories: [] });
  const students = (
    await db.query(
      'SELECT id,number,name FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true ORDER BY number,id',
      [owner, courseId],
    )
  ).rows.map((row) => ({ id: str(row.id), number: Number(row.number), name: str(row.name) }));
  const activityRows = (
    await db.query(
      `SELECT a.id,a.title,a.category,a.max_points,a.scoring_mode,a.active_for_grading,
   (SELECT COUNT(*) FROM grades g WHERE g.owner_id=a.owner_id AND g.activity_id=a.id AND g.score IS NOT NULL)::integer AS graded,
   EXISTS(SELECT 1 FROM quick_grade_columns c WHERE c.owner_id=a.owner_id AND c.activity_id=a.id) AS linked
  FROM activities a WHERE a.owner_id=$1 AND a.course_id=$2 AND a.period=$3 AND a.active_for_grading=true AND a.scoring_mode='points' ORDER BY a.activity_date,a.title,a.id`,
      [owner, courseId, period],
    )
  ).rows;
  const batchRows = (
    await db.query(
      'SELECT id,title,revision,created_at::text AS created_at,updated_at::text AS updated_at FROM quick_grade_batches WHERE owner_id=$1 AND course_id=$2 AND period=$3 ORDER BY updated_at DESC,id',
      [owner, courseId, period],
    )
  ).rows;
  const linkedColumns = (
    await db.query(
      `SELECT DISTINCT c.id AS column_id,COALESCE(c.part_number,p.part_number) AS part_number
  FROM quick_grade_columns c JOIN quick_grade_batches b ON b.id=c.batch_id AND b.owner_id=c.owner_id
  LEFT JOIN course_period_parts p ON p.owner_id=b.owner_id AND p.course_id=b.course_id AND p.period=b.period AND (p.part_number=c.part_number OR p.column_id=c.id)
  WHERE c.owner_id=$1 AND b.course_id=$2 AND b.period=$3 AND (c.part_number IS NOT NULL OR p.column_id=c.id)`,
      [owner, courseId, period],
    )
  ).rows;
  const linkedIds = new Set(linkedColumns.map((row) => str(row.column_id)));
  const partByColumn = new Map(
    linkedColumns.map((row) => [
      str(row.column_id),
      row.part_number == null ? null : Number(row.part_number),
    ]),
  );
  const linkedPartCount = new Set(
    linkedColumns.map((row) => Number(row.part_number)).filter(Number.isFinite),
  ).size;
  const batches: QuickGradeBatch[] = [];
  for (const batch of batchRows) {
    const columns = (
      await db.query(
        `SELECT c.id,c.label,c.max_points,c.activity_id,c.title,c.category,c.part_number,
   a.title AS activity_title,a.scoring_mode AS activity_mode,a.active_for_grading AS activity_active
  FROM quick_grade_columns c LEFT JOIN activities a ON a.owner_id=c.owner_id AND a.id=c.activity_id
  WHERE c.owner_id=$1 AND c.batch_id=$2 ORDER BY COALESCE(c.part_number,5),c.position,c.id`,
        [owner, batch.id],
      )
    ).rows;
    const scores = (
      await db.query(
        'SELECT column_id,student_id,score FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2',
        [owner, batch.id],
      )
    ).rows;
    const scoreMap: Record<string, Record<string, number | null>> = {};
    for (const row of scores)
      (scoreMap[str(row.student_id)] ??= {})[str(row.column_id)] = num(row.score);
    // Una columna unida a una actividad muestra la nota vigente de esa actividad, aunque se haya
    // corregido desde Calificar actividades.
    const linkedToActivity = columns.filter((column) => column.activity_id);
    if (linkedToActivity.length) {
      for (const studentScores of Object.values(scoreMap))
        for (const column of linkedToActivity) delete studentScores[str(column.id)];
      const columnByActivity = new Map(
        linkedToActivity.map((column) => [str(column.activity_id), str(column.id)]),
      );
      const grades = (
        await db.query(
          'SELECT activity_id,student_id,score FROM grades WHERE owner_id=$1 AND activity_id=ANY($2::uuid[])',
          [owner, [...columnByActivity.keys()]],
        )
      ).rows;
      for (const row of grades)
        (scoreMap[str(row.student_id)] ??= {})[columnByActivity.get(str(row.activity_id))!] = num(
          row.score,
        );
    }
    batches.push({
      id: str(batch.id),
      title: str(batch.title),
      revision: Number(batch.revision),
      createdAt: str(batch.created_at),
      updatedAt: str(batch.updated_at),
      columns: columns.map((column) => ({
        id: str(column.id),
        label: str(column.label),
        maxPoints: Number(column.max_points),
        activityId: str(column.activity_id) || null,
        activityTitle: column.activity_id ? str(column.activity_title) || null : null,
        activityEditable:
          Boolean(column.activity_id) &&
          str(column.activity_mode) === 'points' &&
          column.activity_active === true,
        title: str(column.title) || null,
        category: str(column.category) || null,
        partNumber:
          column.part_number == null
            ? (partByColumn.get(str(column.id)) ?? null)
            : Number(column.part_number),
        partLinked: linkedIds.has(str(column.id)),
      })),
      scores: scoreMap,
    });
  }
  return {
    course: { id: str(course.id), code: str(course.code), name: str(course.name) },
    period,
    periodDates: { start: plan.startDate, end: plan.endDate },
    categories: plan.categories.map((item) => ({ key: item.key, label: item.label })),
    students,
    activities: activityRows.map((row) => ({
      id: str(row.id),
      title: str(row.title),
      category: str(row.category),
      maxPoints: Number(row.max_points),
      graded: Number(row.graded),
      linked: row.linked === true,
    })),
    linkedPartCount,
    batches,
  };
}

export async function createQuickGradeBatch(db: DBAdapter, owner: string, input: unknown) {
  const value = parsed(createSchema, input);
  if (value.columns.reduce((sum, column) => sum + column.maxPoints, 0) > 1000)
    throw new AppError(400, 'La matriz no puede superar 1,000 puntos posibles.');
  return db.transaction(async (tx) => {
    const course = (
      await tx.query('SELECT id FROM courses WHERE owner_id=$1 AND id=$2', [owner, value.courseId])
    ).rows[0];
    if (!course) throw new AppError(404, 'El curso no pertenece a este registro.');
    if (
      !(
        await tx.query('SELECT period FROM evaluation_plans WHERE owner_id=$1 AND period=$2', [
          owner,
          value.period,
        ])
      ).rows.length
    )
      throw new AppError(404, `Configura ${value.period} antes de guardar calificaciones.`);
    const roster = (
      await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true', [
        owner,
        value.courseId,
      ])
    ).rows;
    if (!roster.length)
      throw new AppError(400, 'Añade estudiantes al curso antes de capturar notas.');
    const id = randomUUID();
    await tx.query(
      'INSERT INTO quick_grade_batches(id,owner_id,course_id,period,title) VALUES($1,$2,$3,$4,$5)',
      [id, owner, value.courseId, value.period, value.title],
    );
    if (value.partNumber != null || value.columns.some((column) => column.partNumber != null))
      for (let part = 1; part <= 4; part++)
        await tx.query(
          'INSERT INTO course_period_parts(owner_id,course_id,period,part_number,column_id) VALUES($1,$2,$3,$4,NULL) ON CONFLICT(owner_id,course_id,period,part_number) DO NOTHING',
          [owner, value.courseId, value.period, part],
        );
    const columns = [];
    for (const [index, column] of value.columns.entries()) {
      const columnId = column.id ?? randomUUID(),
        partNumber = value.partNumber ?? column.partNumber ?? null,
        title = column.title ?? column.label;
      await tx.query(
        'INSERT INTO quick_grade_columns(id,owner_id,batch_id,label,max_points,position,part_number,title,category) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [
          columnId,
          owner,
          id,
          column.label || `Columna ${index + 1}`,
          column.maxPoints,
          index + 1,
          partNumber,
          title,
          column.category ?? null,
        ],
      );
      if (partNumber != null)
        await tx.query(
          'UPDATE course_period_parts SET column_id=COALESCE(column_id,$5) WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND part_number=$4',
          [owner, value.courseId, value.period, partNumber, columnId],
        );
      columns.push({
        id: columnId,
        label: column.label,
        title,
        category: column.category ?? null,
        maxPoints: column.maxPoints,
        partNumber,
      });
    }
    await log(tx, owner, 'quick-grade.created', id, null, {
      courseId: value.courseId,
      period: value.period,
      title: value.title,
      columns,
    });
    return getQuickGradeSheet(tx, owner, value.courseId, value.period);
  });
}

export async function addQuickGradeColumn(db: DBAdapter, owner: string, input: unknown) {
  const value = parsed(addColumnSchema, input);
  return db.transaction(async (tx) => {
    const batch = (
      await tx.query(
        'SELECT id,course_id,period,revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, value.batchId],
      )
    ).rows[0];
    if (!batch) throw new AppError(404, 'No se encontró la matriz rápida.');
    if (Number(batch.revision) !== value.revision)
      throw new AppError(409, 'La matriz cambió. Recárgala antes de añadir otro renglón.');
    const configuredParts = (
      await tx.query(
        'SELECT DISTINCT part_number FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 AND part_number IS NOT NULL',
        [owner, value.batchId],
      )
    ).rows.map((row) => Number(row.part_number));
    if (configuredParts.length === 1 && value.partNumber !== configuredParts[0])
      throw new AppError(
        400,
        'Todos los renglones de esta matriz deben corresponder a la misma parte del período.',
      );
    const current = (
      await tx.query(
        'SELECT COUNT(*)::integer AS count,COALESCE(MAX(position),0)::integer AS position FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2',
        [owner, value.batchId],
      )
    ).rows[0]!;
    if (Number(current.count) >= 20)
      throw new AppError(400, 'Esta matriz ya tiene el máximo de 20 renglones.');
    const columnId = randomUUID();
    if (value.partNumber !== null)
      for (let part = 1; part <= 4; part++)
        await tx.query(
          'INSERT INTO course_period_parts(owner_id,course_id,period,part_number,column_id) VALUES($1,$2,$3,$4,NULL) ON CONFLICT(owner_id,course_id,period,part_number) DO NOTHING',
          [owner, batch.course_id, batch.period, part],
        );
    await tx.query(
      'INSERT INTO quick_grade_columns(id,owner_id,batch_id,label,max_points,position,part_number,title,category) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [
        columnId,
        owner,
        value.batchId,
        value.label,
        value.maxPoints,
        Number(current.position) + 1,
        value.partNumber,
        value.title ?? value.label,
        value.category ?? null,
      ],
    );
    if (value.partNumber !== null)
      await tx.query(
        'UPDATE course_period_parts SET column_id=COALESCE(column_id,$5) WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND part_number=$4',
        [owner, batch.course_id, batch.period, value.partNumber, columnId],
      );
    await tx.query(
      'UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',
      [owner, value.batchId],
    );
    await log(tx, owner, 'quick-grade.column-added', value.batchId, null, {
      columnId,
      label: value.label,
      maxPoints: value.maxPoints,
      partNumber: value.partNumber,
    });
    return { columnId, revision: Number(batch.revision) + 1 };
  });
}

/**
 * Guarda la matriz completa. La pantalla envía solo las notas que cambiaron (`saveQuickGradeCells`);
 * esta forma atiende a las pestañas que se abrieron antes de ese cambio.
 */
export async function saveQuickGradeScores(db: DBAdapter, owner: string, input: unknown) {
  const value = parsed(scoresSchema, input);
  return db.transaction(async (tx) => {
    const batch = (
      await tx.query(
        'SELECT id,course_id,period,title,revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, value.batchId],
      )
    ).rows[0];
    if (!batch) throw new AppError(404, 'No se encontró la matriz rápida.');
    if (Number(batch.revision) !== value.revision)
      throw new AppError(
        409,
        'La matriz cambió en otra sesión. Recarga para conservar la versión más reciente.',
      );
    const cols = (
      await tx.query(
        'SELECT id,max_points,activity_id FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2',
        [owner, value.batchId],
      )
    ).rows;
    const colMap = new Map(cols.map((column) => [str(column.id), column]));
    const roster = (
      await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true', [
        owner,
        batch.course_id,
      ])
    ).rows;
    const members = new Set(roster.map((row) => str(row.id)));
    if (value.rows.length !== members.size)
      throw new AppError(400, 'La matriz debe incluir a todos los estudiantes activos del curso.');
    const seen = new Set<string>();
    for (const row of value.rows) {
      if (!members.has(row.studentId) || seen.has(row.studentId))
        throw new AppError(400, 'La matriz contiene estudiantes ajenos o repetidos.');
      seen.add(row.studentId);
      for (const [columnId, score] of Object.entries(row.scores)) {
        const column = colMap.get(columnId);
        if (!column || column.activity_id)
          throw new AppError(
            400,
            'Una columna ya asignada no puede cambiarse desde la matriz rápida.',
          );
        if (score !== null && score > Number(column.max_points))
          throw new AppError(
            400,
            `Una nota supera el máximo de ${Number(column.max_points)} puntos.`,
          );
      }
    }
    const before = (
      await tx.query(
        'SELECT column_id,student_id,score FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2',
        [owner, value.batchId],
      )
    ).rows;
    const open = cols.filter((column) => !column.activity_id).map((column) => str(column.id));
    await tx.query(
      `INSERT INTO quick_grade_scores(owner_id,batch_id,column_id,course_id,student_id,score)
       SELECT $1,$2::uuid,r.column_id,$3::uuid,r.student_id,r.score
       FROM jsonb_to_recordset($4::jsonb) AS r(column_id uuid,student_id uuid,score numeric)
       ON CONFLICT(column_id,student_id) DO UPDATE SET score=EXCLUDED.score`,
      [
        owner,
        value.batchId,
        batch.course_id,
        JSON.stringify(
          value.rows.flatMap((row) =>
            open.map((id) => ({
              column_id: id,
              student_id: row.studentId,
              score: row.scores[id] ?? null,
            })),
          ),
        ),
      ],
    );
    await tx.query(
      'UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',
      [owner, value.batchId],
    );
    await log(tx, owner, 'quick-grade.saved', value.batchId, before, value.rows);
    return { revision: Number(batch.revision) + 1, savedRows: value.rows.length };
  });
}

/**
 * Guarda notas sueltas de la captura directa, de uno o de varios estudiantes, sin reescribir las
 * demás. Si otra sesión cambió alguna desde que la persona la vio, no se guarda ninguna.
 */
async function writeCells(
  tx: DBAdapter,
  owner: string,
  courseId: string,
  period: string,
  cells: readonly ScoreCell[],
) {
  if (new Set(cells.map(cellId)).size !== cells.length)
    throw new AppError(400, 'Una columna aparece dos veces en la corrección.');
  const columnIds = [...new Set(cells.map((cell) => cell.columnId))];
  const studentIds = [...new Set(cells.map((cell) => cell.studentId))];
  const columns = (
    await tx.query(
      `SELECT c.id,c.batch_id,c.label,c.max_points,c.activity_id FROM quick_grade_columns c
   JOIN quick_grade_batches b ON b.id=c.batch_id AND b.owner_id=c.owner_id
   WHERE c.owner_id=$1 AND b.course_id=$2 AND b.period=$3 AND c.id=ANY($4::uuid[])
   ORDER BY b.id,c.id FOR UPDATE OF b`,
      [owner, courseId, period, columnIds],
    )
  ).rows;
  if (columns.length !== columnIds.length)
    throw new AppError(
      404,
      'Una columna de esta parte ya no existe en el curso. Recarga para verla como está.',
    );
  const byId = new Map(columns.map((column) => [str(column.id), column]));
  // Una columna unida a una actividad guarda en la actividad: así el libro, la actividad y la
  // parte muestran siempre la misma nota.
  const activityIds = [
    ...new Set(columns.filter((column) => column.activity_id).map((c) => str(c.activity_id))),
  ];
  const activities = new Map(
    (activityIds.length
      ? (
          await tx.query(
            'SELECT id,title,max_points,scoring_mode,active_for_grading,revision FROM activities WHERE owner_id=$1 AND course_id=$2 AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE',
            [owner, courseId, activityIds],
          )
        ).rows
      : []
    ).map((row) => [str(row.id), row]),
  );
  const maximum = new Map<string, number>();
  for (const column of columns) {
    const activity = activities.get(str(column.activity_id));
    if (column.activity_id) {
      if (!activity || str(activity.scoring_mode) !== 'points')
        throw new AppError(
          409,
          `${str(column.label)} se califica con rúbrica en su actividad; corrígela desde esa actividad.`,
        );
      if (activity.active_for_grading !== true)
        throw new AppError(
          409,
          `La actividad «${str(activity.title)}» no está incluida en las calificaciones de este curso. Inclúyela en Actividades.`,
        );
    }
    maximum.set(str(column.id), Number((activity ?? column).max_points));
  }
  for (const cell of cells)
    if (cell.score !== null && cell.score > maximum.get(cell.columnId)!)
      throw new AppError(
        400,
        `${str(byId.get(cell.columnId)!.label)} admite hasta ${maximum.get(cell.columnId)} puntos.`,
      );
  const current: Scores = {};
  const remember = (studentId: unknown, columnId: unknown, score: unknown) =>
    ((current[str(studentId)] ??= {})[str(columnId)] = num(score));
  for (const row of (
    await tx.query(
      `SELECT student_id,column_id,score FROM quick_grade_scores
       WHERE owner_id=$1 AND student_id=ANY($2::uuid[]) AND column_id=ANY($3::uuid[])`,
      [owner, studentIds, columnIds],
    )
  ).rows)
    remember(row.student_id, row.column_id, row.score);
  if (activityIds.length) {
    const grades = (
      await tx.query(
        'SELECT activity_id,student_id,score FROM grades WHERE owner_id=$1 AND student_id=ANY($2::uuid[]) AND activity_id=ANY($3::uuid[])',
        [owner, studentIds, activityIds],
      )
    ).rows;
    const linked = columns.filter((column) => column.activity_id);
    for (const { id } of linked) for (const studentId of studentIds) remember(studentId, id, null);
    for (const grade of grades)
      for (const column of linked)
        if (str(column.activity_id) === str(grade.activity_id))
          remember(grade.student_id, column.id, grade.score);
  }
  const changes = realChanges(cells);
  const stale = changes.filter((cell) => {
    const now = scoreAt(current, cell);
    return !sameScore(now, cell.before) && !sameScore(now, cell.score);
  });
  if (stale.length) {
    const first = stale[0]!;
    const student = await tx.query('SELECT name FROM students WHERE owner_id=$1 AND id=$2', [
      owner,
      first.studentId,
    ]);
    throw new AppError(
      409,
      changedElsewhere(
        str(student.rows[0]?.name),
        str(byId.get(first.columnId)!.label),
        scoreAt(current, first),
        stale.length,
      ),
      'REVISION_CONFLICT',
    );
  }
  const pending = changes.filter((cell) => !sameScore(scoreAt(current, cell), cell.score));
  const written = pending.map((cell) => {
    const column = byId.get(cell.columnId)!;
    return { ...cell, batchId: str(column.batch_id), activityId: str(column.activity_id) || null };
  });
  if (!written.length) return written;
  await tx.query(
    `INSERT INTO quick_grade_scores(owner_id,batch_id,column_id,course_id,student_id,score)
     SELECT $1,r."batchId",r."columnId",$2::uuid,r."studentId",r.score
     FROM jsonb_to_recordset($3::jsonb) AS r("batchId" uuid,"columnId" uuid,"studentId" uuid,score numeric)
     ON CONFLICT(column_id,student_id) DO UPDATE SET score=EXCLUDED.score`,
    [owner, courseId, JSON.stringify(written)],
  );
  const inActivities = written.filter((cell) => cell.activityId);
  if (inActivities.length)
    await tx.query(
      `INSERT INTO grades(owner_id,course_id,activity_id,student_id,score,criterion_levels,comment)
       SELECT $1,$2::uuid,r."activityId",r."studentId",r.score,NULL,''
       FROM jsonb_to_recordset($3::jsonb) AS r("activityId" uuid,"studentId" uuid,score numeric)
       ON CONFLICT(activity_id,student_id) DO UPDATE SET score=EXCLUDED.score,updated_at=now()`,
      [owner, courseId, JSON.stringify(inActivities)],
    );
  await tx.query(
    'UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=ANY($2::uuid[])',
    [owner, [...new Set(written.map((cell) => cell.batchId))]],
  );
  // Las pantallas abiertas de esa actividad deben recargarse, igual que al guardar desde ella.
  await tx.query(
    'UPDATE activities SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=ANY($2::uuid[])',
    [owner, [...new Set(inActivities.map((cell) => cell.activityId))]],
  );
  return written;
}

/** Corrige desde el libro las notas de un solo estudiante, como las de una parte del período. */
export async function saveQuickGradeStudentScores(db: DBAdapter, owner: string, input: unknown) {
  const { courseId, period, studentId, cells } = parsed(studentCellsSchema, input);
  return db.transaction(async (tx) => {
    const student = (
      await tx.query(
        'SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 AND id=$3 AND active=true',
        [owner, courseId, studentId],
      )
    ).rows[0];
    if (!student) throw new AppError(404, 'Ese estudiante no está activo en este curso.');
    await assertCourseOpen(tx, owner, courseId, period);
    const written = await writeCells(
      tx,
      owner,
      courseId,
      period,
      cells.map((cell) => ({ ...cell, studentId })),
    );
    if (written.length)
      await log(
        tx,
        owner,
        'quick-grade.student-saved',
        studentId,
        {
          courseId,
          period,
          cells: written.map(({ columnId, before }) => ({ columnId, score: before })),
        },
        {
          courseId,
          period,
          cells: written.map(({ columnId, score, activityId }) => ({
            columnId,
            score,
            activityId,
          })),
        },
      );
    return { saved: written.length };
  });
}

/** Guarda las notas que cambiaron en una captura. Devuelve la revisión en la que quedó. */
export async function saveQuickGradeCells(
  tx: DBAdapter,
  owner: string,
  { courseId, period, batchId, cells }: z.infer<typeof quickCellsSchema>,
) {
  const places = await tx.query(
    `SELECT
      (SELECT count(*) FROM students WHERE owner_id=$1 AND course_id=$2 AND id=ANY($3::uuid[]))::int AS students,
      (SELECT count(*) FROM quick_grade_columns c JOIN quick_grade_batches b ON b.id=c.batch_id AND b.owner_id=c.owner_id
        WHERE c.owner_id=$1 AND b.course_id=$2 AND b.id=$5 AND c.id=ANY($4::uuid[]))::int AS columns`,
    [
      owner,
      courseId,
      [...new Set(cells.map((cell) => cell.studentId))],
      [...new Set(cells.map((cell) => cell.columnId))],
      batchId,
    ],
  );
  // Quien se retiró después de escribirse su nota la conserva; solo se rechaza a quien no es del curso.
  if (Number(places.rows[0]!.students) !== new Set(cells.map((cell) => cell.studentId)).size)
    throw new AppError(400, 'Hay un estudiante que no pertenece a este curso.', 'CROSS_COURSE');
  if (Number(places.rows[0]!.columns) !== new Set(cells.map((cell) => cell.columnId)).size)
    throw new AppError(
      404,
      'Un renglón de esta captura ya no existe. Recarga para ver la captura como está.',
    );
  const written = await writeCells(tx, owner, courseId, period, cells);
  if (written.length)
    await log(
      tx,
      owner,
      'quick-grade.saved',
      batchId,
      written.map(({ studentId, columnId, before }) => ({ studentId, columnId, score: before })),
      written.map(({ studentId, columnId, score }) => ({ studentId, columnId, score })),
    );
  const batch = await tx.query(
    'SELECT revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2',
    [owner, batchId],
  );
  return { revision: Number(batch.rows[0]!.revision), savedRows: written.length };
}

export async function editQuickGradeColumn(db: DBAdapter, owner: string, input: unknown) {
  const value = parsed(editColumnSchema, input);
  return db.transaction(async (tx) => {
    const batch = (
      await tx.query(
        'SELECT revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, value.batchId],
      )
    ).rows[0];
    if (!batch) throw new AppError(404, 'No se encontró la matriz rápida.');
    if (Number(batch.revision) !== value.revision)
      throw new AppError(409, 'La matriz cambió en otra sesión. Recárgala antes de editar.');
    const column = (
      await tx.query(
        'SELECT id,max_points,activity_id,part_number FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 AND id=$3 FOR UPDATE',
        [owner, value.batchId, value.columnId],
      )
    ).rows[0];
    if (!column) throw new AppError(404, 'No se encontró esa columna.');
    if (column.activity_id)
      throw new AppError(
        409,
        'Esta columna ya forma parte de una actividad y se conserva como historial.',
      );
    const nextPart =
      value.partNumber === undefined
        ? column.part_number == null
          ? null
          : Number(column.part_number)
        : value.partNumber;
    const batchParts = (
      await tx.query(
        'SELECT DISTINCT part_number FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 AND id<>$3 AND part_number IS NOT NULL',
        [owner, value.batchId, value.columnId],
      )
    ).rows.map((row) => Number(row.part_number));
    if (batchParts.length === 1 && nextPart !== batchParts[0])
      throw new AppError(
        400,
        'Todos los renglones de esta matriz deben corresponder a la misma parte del período.',
      );
    // A row with saved scores keeps what gives those scores their value (maximum, category and part); only its name can still be corrected.
    const columnHasScores =
      (
        await tx.query(
          'SELECT 1 FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2 AND column_id=$3 AND score IS NOT NULL LIMIT 1',
          [owner, value.batchId, value.columnId],
        )
      ).rows.length > 0;
    const currentCategory =
      (
        await tx.query('SELECT category FROM quick_grade_columns WHERE owner_id=$1 AND id=$2', [
          owner,
          value.columnId,
        ])
      ).rows[0]?.category ?? null;
    const nextCategory = value.category === undefined ? currentCategory : value.category;
    if (
      columnHasScores &&
      (nextPart !== (column.part_number == null ? null : Number(column.part_number)) ||
        Number(column.max_points) !== value.maxPoints ||
        nextCategory !== currentCategory)
    )
      throw new AppError(
        409,
        'Este renglón ya tiene notas: puedes corregir su nombre, pero el máximo, la categoría y la parte quedan fijos.',
      );
    const batchInfo = (
      await tx.query(
        'SELECT course_id,period FROM quick_grade_batches WHERE owner_id=$1 AND id=$2',
        [owner, value.batchId],
      )
    ).rows[0]!;
    if (nextPart != null)
      for (let part = 1; part <= 4; part++)
        await tx.query(
          'INSERT INTO course_period_parts(owner_id,course_id,period,part_number,column_id) VALUES($1,$2,$3,$4,NULL) ON CONFLICT(owner_id,course_id,period,part_number) DO NOTHING',
          [owner, batchInfo.course_id, batchInfo.period, part],
        );
    await tx.query(
      'UPDATE course_period_parts SET column_id=NULL WHERE owner_id=$1 AND column_id=$2 AND part_number<>COALESCE($3,0)',
      [owner, value.columnId, nextPart],
    );
    await tx.query(
      'UPDATE quick_grade_columns SET label=$4,max_points=$5,part_number=$6,title=$7,category=$8 WHERE owner_id=$1 AND batch_id=$2 AND id=$3',
      [
        owner,
        value.batchId,
        value.columnId,
        value.label,
        value.maxPoints,
        nextPart,
        value.title ?? value.label,
        nextCategory,
      ],
    );
    if (nextPart != null)
      await tx.query(
        'UPDATE course_period_parts SET column_id=COALESCE(column_id,$5) WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND part_number=$4',
        [owner, batchInfo.course_id, batchInfo.period, nextPart, value.columnId],
      );
    await tx.query(
      'UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',
      [owner, value.batchId],
    );
    return { revision: Number(batch.revision) + 1 };
  });
}

export async function resolveQuickGradeColumn(db: DBAdapter, owner: string, input: unknown) {
  const value = parsed(resolveSchema, input);
  if (!value.activityId && (!value.title || !value.category || !value.date))
    throw new AppError(
      400,
      'Indica qué evaluaste, su categoría y la fecha para integrarla al registro.',
    );
  if (value.date) requireDate(value.date);
  return db.transaction(async (tx) => {
    const batch = (
      await tx.query(
        'SELECT id,course_id,period,title,revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, value.batchId],
      )
    ).rows[0];
    if (!batch) throw new AppError(404, 'No se encontró la matriz rápida.');
    if (Number(batch.revision) !== value.revision)
      throw new AppError(409, 'La matriz cambió en otra sesión. Recárgala antes de asignar.');
    const column = (
      await tx.query(
        'SELECT id,label,max_points,activity_id FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 AND id=$3 FOR UPDATE',
        [owner, value.batchId, value.columnId],
      )
    ).rows[0];
    if (!column) throw new AppError(404, 'No se encontró esa columna.');
    if (column.activity_id) throw new AppError(409, 'Esta columna ya está integrada al registro.');
    const saved = (
      await tx.query(
        'SELECT student_id,score FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2 AND column_id=$3',
        [owner, value.batchId, value.columnId],
      )
    ).rows;
    let activityId: string,
      title: string,
      category: ActivityCategoryKey,
      maxPoints = Number(column.max_points);
    if (value.activityId) {
      const activity = (
        await tx.query(
          'SELECT id,title,category,max_points,scoring_mode FROM activities WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND id=$4 AND active_for_grading=true FOR UPDATE',
          [owner, batch.course_id, batch.period, value.activityId],
        )
      ).rows[0];
      if (!activity)
        throw new AppError(404, 'La actividad seleccionada no pertenece a este curso y período.');
      if (str(activity.scoring_mode) !== 'points')
        throw new AppError(
          400,
          'Esta captura directa solo se puede asignar a actividades de puntos directos; no modifica rúbricas.',
        );
      if (Number(activity.max_points) !== maxPoints)
        throw new AppError(
          400,
          `El máximo de la columna (${maxPoints}) debe ser igual al máximo de la actividad (${Number(activity.max_points)}).`,
        );
      const existing = (
        await tx.query(
          'SELECT student_id,score FROM grades WHERE owner_id=$1 AND activity_id=$2 AND score IS NOT NULL',
          [owner, value.activityId],
        )
      ).rows;
      if (existing.length)
        throw new AppError(
          409,
          'La actividad ya tiene notas. Para evitar reemplazarlas, crea una actividad directa nueva o revisa la matriz manualmente.',
        );
      activityId = str(activity.id);
      title = str(activity.title);
      category = str(activity.category) as ActivityCategoryKey;
      maxPoints = Number(activity.max_points);
    } else {
      const evaluation = (
        await tx.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2', [
          owner,
          batch.period,
        ])
      ).rows[0];
      if (!evaluation) throw new AppError(404, 'No se encontró el plan del período.');
      const config = json<{
        startDate: string;
        endDate: string;
        categories: { key: string; competency: CompetencyKey | null }[];
      }>(evaluation.config, { startDate: '', endDate: '', categories: [] });
      const date = value.date!;
      if (date < config.startDate || date > config.endDate)
        throw new AppError(400, 'La fecha debe quedar dentro del período seleccionado.');
      category = value.category! as ActivityCategoryKey;
      title = value.title!;
      const competency =
        config.categories.find((item) => item.key === category)?.competency ??
        fallbackCompetency[category];
      if (!COMPETENCY_GROUPS.some((item) => item.key === competency))
        throw new AppError(400, 'No se encontró una competencia válida para esta categoría.');
      activityId = randomUUID();
      await tx.query(
        "INSERT INTO activities(id,owner_id,course_id,period,category,title,activity_date,block,max_points,scoring_mode,rubric,description,sequence_code,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading,quick_capture) VALUES($1,$2,$3,$4,$5,$6,$7::date,1,$8,'points','[]'::jsonb,'','','','','Captura rápida','Evaluación directa clasificada después de la captura',$9,'',true,true)",
        [
          activityId,
          owner,
          batch.course_id,
          batch.period,
          category,
          title,
          date,
          maxPoints,
          competency,
        ],
      );
    }
    const roster = (
      await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true', [
        owner,
        batch.course_id,
      ])
    ).rows;
    if (
      saved.length !== roster.length ||
      saved.some((item) => item.score === null || item.score === undefined)
    )
      throw new AppError(
        400,
        'Completa y guarda el puntaje de cada estudiante en este renglón antes de integrarlo al registro. Usa 0 cuando corresponda.',
      );
    if (
      saved.some(
        (item) => item.score !== null && item.score !== undefined && Number(item.score) > maxPoints,
      )
    )
      throw new AppError(400, 'Una nota guardada supera el máximo de la actividad seleccionada.');
    const nonNullExisting = (
      await tx.query(
        'SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 AND score IS NOT NULL LIMIT 1',
        [owner, activityId],
      )
    ).rows.length;
    if (nonNullExisting)
      throw new AppError(409, 'La actividad ya contiene notas guardadas. No se sobrescribieron.');
    const activityBefore = (
      await tx.query('SELECT revision FROM activities WHERE owner_id=$1 AND id=$2', [
        owner,
        activityId,
      ])
    ).rows[0];
    const gradesBefore = (
      await tx.query(
        'SELECT student_id,score,comment FROM grades WHERE owner_id=$1 AND activity_id=$2 ORDER BY student_id',
        [owner, activityId],
      )
    ).rows.map((row) => ({
      studentId: str(row.student_id),
      score: num(row.score),
      comment: str(row.comment),
    }));
    const scoreOf = new Map(saved.map((item) => [str(item.student_id), num(item.score)]));
    const gradesAfter = roster.map((student) => ({
      studentId: str(student.id),
      score: scoreOf.get(str(student.id)) ?? null,
      comment: 'Captura rápida desde matriz.',
    }));
    await tx.query(
      `INSERT INTO grades(owner_id,course_id,activity_id,student_id,score,criterion_levels,comment)
       SELECT $1,$2::uuid,$3::uuid,r."studentId",r.score,NULL,r.comment
       FROM jsonb_to_recordset($4::jsonb) AS r("studentId" uuid,score numeric,comment text)
       ON CONFLICT(activity_id,student_id) DO UPDATE SET score=EXCLUDED.score,comment=EXCLUDED.comment,updated_at=now()`,
      [owner, batch.course_id, activityId, JSON.stringify(gradesAfter)],
    );
    // Saving grades into an activity must invalidate open grade screens, exactly like saving from Calificar actividades.
    const activityRevision = Number(activityBefore?.revision ?? 0) + 1;
    await tx.query(
      'UPDATE activities SET revision=$3,updated_at=now() WHERE owner_id=$1 AND id=$2',
      [owner, activityId, activityRevision],
    );
    await log(
      tx,
      owner,
      'grades.quick-assigned',
      activityId,
      { revision: Number(activityBefore?.revision ?? 0), grades: gradesBefore },
      {
        revision: activityRevision,
        batchId: value.batchId,
        columnId: value.columnId,
        grades: gradesAfter,
      },
    );
    await tx.query(
      'UPDATE quick_grade_columns SET activity_id=$4,title=$5,category=$6 WHERE owner_id=$1 AND batch_id=$2 AND id=$3',
      [owner, value.batchId, value.columnId, activityId, title, category],
    );
    await tx.query(
      'UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',
      [owner, value.batchId],
    );
    await log(tx, owner, 'quick-grade.assigned', value.batchId, null, {
      columnId: value.columnId,
      activityId,
      title,
      category,
      students: roster.length,
    });
    return {
      activityId,
      title,
      category,
      revision: Number(batch.revision) + 1,
      savedRows: roster.length,
    };
  });
}
