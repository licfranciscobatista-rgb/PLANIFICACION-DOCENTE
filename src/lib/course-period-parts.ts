import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { perStudent } from './batch-reader';
import type { DBAdapter } from './db';
import { AppError } from './model';
import type { PeriodPartSummary } from './model';

const linkSchema = z.object({ batchId: z.string().uuid(), revision: z.number().int().min(0) });
export type CoursePeriodPart = PeriodPartSummary;

const studentParts = perStudent(
  `
  WITH part_columns AS (
   SELECT p.owner_id,p.course_id,p.period,p.part_number,c.id AS column_id,c.activity_id
   FROM course_period_parts p
   JOIN quick_grade_columns c ON c.owner_id=p.owner_id AND c.id=p.column_id
   WHERE p.owner_id=$1 AND p.course_id=$2 AND p.period=$3
   UNION
   SELECT p.owner_id,p.course_id,p.period,p.part_number,c.id AS column_id,c.activity_id
   FROM course_period_parts p
   JOIN quick_grade_batches b ON b.owner_id=p.owner_id AND b.course_id=p.course_id AND b.period=p.period
   JOIN quick_grade_columns c ON c.owner_id=b.owner_id AND c.batch_id=b.id AND c.part_number=p.part_number
   WHERE p.owner_id=$1 AND p.course_id=$2 AND p.period=$3
  )
  SELECT p.part_number,COUNT(pc.column_id)::integer AS column_count,
   COUNT(CASE WHEN pc.activity_id IS NULL THEN s.score ELSE g.score END)::integer AS graded_columns,
   COALESCE(SUM(CASE WHEN pc.activity_id IS NULL THEN s.score ELSE g.score END),0)::numeric AS raw_points
  FROM course_period_parts p
  LEFT JOIN part_columns pc ON pc.owner_id=p.owner_id AND pc.course_id=p.course_id AND pc.period=p.period AND pc.part_number=p.part_number
  LEFT JOIN quick_grade_scores s ON s.owner_id=pc.owner_id AND s.column_id=pc.column_id AND s.course_id=p.course_id AND s.student_id=$4
  -- Una columna ya unida a una actividad cuenta la nota de la actividad, aunque se corrija allí.
  LEFT JOIN grades g ON g.owner_id=pc.owner_id AND g.activity_id=pc.activity_id AND g.student_id=$4
  WHERE p.owner_id=$1 AND p.course_id=$2 AND p.period=$3
  GROUP BY p.part_number ORDER BY p.part_number
 `,
  4,
);
export async function readCoursePeriodParts(
  db: DBAdapter,
  owner: string,
  courseId: string,
  period: string,
  studentId: string,
): Promise<CoursePeriodPart[] | null> {
  const rows = (await db.query(studentParts, [owner, courseId, period, studentId])).rows;
  if (!rows.length) return null;
  if (rows.length !== 4) throw new Error('Configuración incompleta de partes del período.');
  return rows.map((row) => {
    const number = Number(row.part_number),
      columnCount = Number(row.column_count),
      gradedColumns = Number(row.graded_columns),
      rawPoints = Number(row.raw_points);
    return {
      number,
      label: `${number}.ª parte`,
      maxPoints: 25 as const,
      points: columnCount > 0 && gradedColumns === columnCount ? Math.min(25, rawPoints) : null,
      rawPoints,
      gradedColumns,
      columnCount,
    };
  });
}

export async function linkQuickGradeParts(db: DBAdapter, owner: string, input: unknown) {
  const parsed = linkSchema.safeParse(input);
  if (!parsed.success) throw new AppError(400, 'Selecciona una captura válida para vincular.');
  const { batchId, revision } = parsed.data;
  return db.transaction(async (tx) => {
    const batch = (
      await tx.query(
        'SELECT id,course_id,period,revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, batchId],
      )
    ).rows[0];
    if (!batch) throw new AppError(404, 'No se encontró la captura de este docente.');
    if (Number(batch.revision) !== revision)
      throw new AppError(409, 'La captura cambió. Recárgala antes de vincular.');
    const columns = (
      await tx.query(
        'SELECT id,label,max_points,activity_id,part_number FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 ORDER BY position,id',
        [owner, batchId],
      )
    ).rows;
    if (columns.length === 2 && columns.every((column) => column.part_number != null))
      throw new AppError(409, 'Esta captura ya está vinculada al libro oficial.');
    if (
      columns.length !== 2 ||
      columns.some(
        (column) =>
          Number(column.max_points) !== 25 || column.activity_id || column.part_number != null,
      )
    )
      throw new AppError(
        400,
        'Para vincularla como dos partes, la captura debe tener exactamente dos columnas sin clasificar ni asignar, de 25 puntos cada una.',
      );
    const current = (
      await tx.query(
        'SELECT part_number,column_id FROM course_period_parts WHERE owner_id=$1 AND course_id=$2 AND period=$3 ORDER BY part_number FOR UPDATE',
        [owner, batch.course_id, batch.period],
      )
    ).rows;
    if (current.length && current.length !== 4)
      throw new AppError(409, 'La configuración de partes está incompleta. No se cambiaron notas.');
    const occupied = (
      await tx.query(
        `
   SELECT DISTINCT c.part_number FROM quick_grade_columns c JOIN quick_grade_batches b ON b.id=c.batch_id AND b.owner_id=c.owner_id
   WHERE c.owner_id=$1 AND b.course_id=$2 AND b.period=$3 AND c.part_number IS NOT NULL
   UNION SELECT part_number FROM course_period_parts WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND column_id IS NOT NULL AND part_number NOT IN (
    SELECT DISTINCT c.part_number FROM quick_grade_columns c JOIN quick_grade_batches b ON b.id=c.batch_id AND b.owner_id=c.owner_id
    WHERE c.owner_id=$1 AND b.course_id=$2 AND b.period=$3 AND c.part_number IS NOT NULL
   )
  `,
        [owner, batch.course_id, batch.period],
      )
    ).rows
      .map((row) => Number(row.part_number))
      .sort((a, b) => a - b);
    const nextParts =
      occupied.length === 0
        ? [1, 2]
        : occupied.length === 2 && occupied[0] === 1 && occupied[1] === 2
          ? [3, 4]
          : null;
    if (!nextParts)
      throw new AppError(
        409,
        'Este curso y período ya tienen esas partes vinculadas. No se reemplazaron notas.',
      );
    const invalid = (
      await tx.query(
        'SELECT 1 FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2 AND score>25 LIMIT 1',
        [owner, batchId],
      )
    ).rows;
    if (invalid.length)
      throw new AppError(400, 'Hay una nota superior a 25. Corrígela antes de vincular.');
    if (!current.length)
      for (let part = 1; part <= 4; part++)
        await tx.query(
          'INSERT INTO course_period_parts(owner_id,course_id,period,part_number,column_id) VALUES($1,$2,$3,$4,NULL)',
          [owner, batch.course_id, batch.period, part],
        );
    for (let index = 0; index < 2; index++) {
      const part = nextParts[index]!,
        column = columns[index]!;
      await tx.query(
        'UPDATE quick_grade_columns SET part_number=$4 WHERE owner_id=$1 AND batch_id=$2 AND id=$3',
        [owner, batchId, column.id, part],
      );
      await tx.query(
        'UPDATE course_period_parts SET column_id=$5 WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND part_number=$4',
        [owner, batch.course_id, batch.period, part, column.id],
      );
    }
    await tx.query(
      'INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
      [
        randomUUID(),
        owner,
        'course-period-parts.linked',
        String(batch.course_id),
        JSON.stringify(null),
        JSON.stringify({
          period: batch.period,
          batchId,
          columns: columns.map((column) => column.id),
          parts: nextParts,
        }),
      ],
    );
    return {
      courseId: String(batch.course_id),
      period: String(batch.period),
      parts: 4,
      linked: nextParts,
    };
  });
}
