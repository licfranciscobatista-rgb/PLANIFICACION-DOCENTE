/** Pasar lista y valorar el día: lectura y guardado de una clase. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from '../db';
import {
  AppError,
  type AttendanceInput,
  type AttendanceRow,
  type AttendanceView,
  type DailyAssessmentInput,
  type SaveReceipt,
} from '../model';
import { requireDate, sessionStatus } from '../engine';
import classCalendar from '../data/class-schedule-2026-27.json';
import { json, num, str } from '../values';
import { parse, uid, text } from './shared';
import type { RegistroService } from '../service';

const attendanceSchema = z.object({
  requestId: z.string().min(1).max(200),
  courseId: uid,
  date: z.string(),
  block: z.number().int().min(1).max(12),
  revision: z.number().int().min(0),
  lessonType: z.enum([
    'teoria',
    'practica',
    'ejercicios',
    'repaso',
    'correcciones',
    'actividad_escolar',
    'importada',
  ]),
  topic: text.optional(),
  notes: text.optional(),
  rows: z
    .array(
      z.object({
        studentId: uid,
        status: z.enum(['P', 'A', 'T', 'E', 'R']).nullable(),
        behavior: z.number().finite().min(0).max(10000).nullable().optional(),
        discipline: z.number().finite().min(0).max(10000).nullable().optional(),
        participation: z.number().finite().min(0).max(10000).nullable().optional(),
        dailyAssessmentRequired: z.boolean().optional(),
        comment: text.optional(),
      }),
    )
    .max(1000),
});
const dailyAssessmentSchema = z.object({
  requestId: z.string().min(1).max(200),
  courseId: uid,
  date: z.string(),
  block: z.number().int().min(1).max(12),
  revision: z.number().int().min(0),
  assessmentRevision: z.number().int().min(0),
  rows: z
    .array(
      z.object({
        studentId: uid,
        participation: z.number().finite().min(0).max(10000).nullable(),
        behavior: z.number().finite().min(0).max(10000).nullable(),
        discipline: z.number().finite().min(0).max(10000).nullable(),
        comment: z.string().max(500).optional(),
      }),
    )
    .max(1000),
  // Aspectos que no se evalúan en esta clase (por ejemplo, participación en un examen).
  skip: z
    .array(z.enum(['participation', 'behavior', 'discipline']))
    .max(3)
    .optional(),
});

async function attendanceView(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  date: string,
  block: number,
  tx: DBAdapter,
): Promise<AttendanceView> {
  // La revisión y las marcas salen de la misma consulta: son del mismo instante aunque otra
  // pestaña guarde a la vez.
  const sessions = await tx.query(
    `SELECT id,course_id,session_date::text AS date,block,lesson_type,topic,notes,revision,assessment_revision,skipped_dimensions,
       (SELECT jsonb_agg(to_jsonb(a)) FROM attendance a WHERE a.owner_id=class_sessions.owner_id AND a.session_id=class_sessions.id) AS marks
     FROM class_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4`,
    [ownerId, courseId, date, block],
  );
  const s = sessions.rows[0];
  const roster = await service.roster(ownerId, courseId, tx);
  const calendarSlot = await tx.query(
    'SELECT 1 FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4',
    [ownerId, courseId, date, block],
  );
  const courseCode = await tx.query('SELECT code FROM courses WHERE owner_id=$1 AND id=$2', [
    ownerId,
    courseId,
  ]);
  const through =
    courseCode.rows[0] && ['5A', '5B', '5C'].includes(str(courseCode.rows[0].code))
      ? { rows: [{ date: classCalendar.through }] }
      : await tx.query(
          'SELECT max(session_date)::text AS date FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2',
          [ownerId, courseId],
        );
  const saved = json<Record<string, unknown>[]>(s?.marks, []);
  const withdrawals = await tx.query(
    "SELECT a.student_id,min(cs.session_date)::text AS date FROM attendance a JOIN class_sessions cs ON cs.id=a.session_id AND cs.owner_id=a.owner_id WHERE a.owner_id=$1 AND cs.course_id=$2 AND a.status='R' GROUP BY a.student_id",
    [ownerId, courseId],
  );
  const withdrawnFrom = new Map(
    withdrawals.rows.map((row) => [str(row.student_id), str(row.date)]),
  );
  const byId = new Map(saved.map((x) => [str(x.student_id), x]));
  const rows: AttendanceRow[] = roster
    .filter((x) => x.active || byId.has(x.id))
    .map((x) => {
      const row = byId.get(x.id);
      const status =
        withdrawnFrom.has(x.id) && date >= withdrawnFrom.get(x.id)!
          ? 'R'
          : ((row?.status as AttendanceRow['status']) ?? null);
      const eligible = status === 'P' || status === 'T';
      return {
        studentId: x.id,
        number: x.number,
        name: x.name,
        status,
        behavior: eligible ? num(row?.behavior) : null,
        discipline: eligible ? num(row?.discipline) : null,
        participation: eligible ? num(row?.participation) : null,
        participationMax: eligible ? num(row?.participation_max) : null,
        dailyAssessmentRequired: eligible && Boolean(row?.daily_assessment_required),
        comment: str(row?.comment),
      };
    });
  const scheduled = calendarSlot.rows.length > 0;
  return {
    session: {
      id: s ? str(s.id) : null,
      courseId,
      date,
      block,
      lessonType: (s?.lesson_type as AttendanceView['session']['lessonType']) ?? 'teoria',
      topic: str(s?.topic),
      notes: str(s?.notes),
      revision: Number(s?.revision ?? 0),
      assessmentRevision: Number(s?.assessment_revision ?? 0),
      skippedDimensions: ((s?.skipped_dimensions as string[] | undefined) ?? []).filter(
        (key): key is 'participation' | 'behavior' | 'discipline' =>
          key === 'participation' || key === 'behavior' || key === 'discipline',
      ),
      scheduled,
      calendarThrough: str(through.rows[0]?.date) || classCalendar.through,
      status: sessionStatus(
        date,
        rows.map((x) => x.status),
        service.today(),
        scheduled,
      ),
    },
    rows,
  };
}

export async function attendance(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  date: string,
  block: number,
): Promise<AttendanceView> {
  await service.ensureOwner(ownerId);
  requireDate(date);
  if (!Number.isInteger(block) || block < 1 || block > 12)
    throw new AppError(400, 'El bloque debe estar entre 1 y 12.');
  await service.requireCourse(ownerId, courseId);
  return attendanceView(service, ownerId, courseId, date, block, service.db);
}

export async function saveAttendance(
  service: RegistroService,
  ownerId: string,
  input: AttendanceInput,
): Promise<SaveReceipt> {
  const v = parse(attendanceSchema, input);
  requireDate(v.date);
  await service.ensureOwner(ownerId);
  if (
    v.date > service.today() &&
    v.rows.some(
      (r) =>
        r.status !== null ||
        (r.behavior !== null && r.behavior !== undefined) ||
        (r.discipline !== null && r.discipline !== undefined) ||
        (r.participation !== null && r.participation !== undefined),
    )
  )
    throw new AppError(
      400,
      'Una sesión futura permanece programada: no admite asistencia ni valoraciones todavía.',
    );
  return service.operation(
    ownerId,
    v.requestId,
    { operation: 'attendance', ...v },
    async (tx, operationId) => {
      await service.requireCourse(ownerId, v.courseId, tx);
      const p = await service.currentPlan(ownerId, tx);
      // El período lo decide la fecha de la clase, no el que esté seleccionado: la base rechaza
      // las fechas de un período cerrado y permite pasar lista en el siguiente.
      await service.assertCourseEditable(tx, ownerId, v.courseId);
      const roster = await service.roster(ownerId, v.courseId, tx);
      service.validateStudents(v.rows, roster);
      const behaviorMax = p.categories.find((c) => c.key === 'participation')?.dailyMax ?? 10;
      if (
        v.rows.some((r) =>
          [r.behavior, r.discipline, r.participation].some(
            (value) => value !== null && value !== undefined && value > behaviorMax,
          ),
        )
      )
        throw new AppError(400, `Las valoraciones diarias deben estar entre 0 y ${behaviorMax}.`);
      await tx.query(
        'INSERT INTO class_sessions(id,owner_id,course_id,session_date,block) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,course_id,session_date,block) DO NOTHING',
        [randomUUID(), ownerId, v.courseId, v.date, v.block],
      );
      const locked = (
        await tx.query(
          'SELECT id,revision FROM class_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4 FOR UPDATE',
          [ownerId, v.courseId, v.date, v.block],
        )
      ).rows[0];
      if (Number(locked.revision) !== v.revision)
        throw new AppError(
          409,
          'La sesión cambió desde otra pestaña. Recarga conservando tu borrador.',
          'REVISION_CONFLICT',
        );
      const before = await attendanceView(service, ownerId, v.courseId, v.date, v.block, tx);
      // Lo que no se envió se conserva; quien no asistió queda sin valoración. La clase está
      // bloqueada desde arriba, así que las marcas leídas aquí no pueden cambiar a la vez.
      await tx.query(
        `INSERT INTO attendance(owner_id,course_id,session_id,student_id,status,behavior,behavior_max,participation,participation_max,discipline,discipline_max,daily_assessment_required,comment)
         SELECT $1,$2::uuid,$3::uuid,r.student_id,r.status,
           CASE WHEN r.present THEN CASE WHEN r.has_behavior THEN r.behavior ELSE old.behavior END END,$4::numeric,
           CASE WHEN r.present THEN CASE WHEN r.has_participation THEN r.participation ELSE old.participation END END,$4::numeric,
           CASE WHEN r.present THEN CASE WHEN r.has_discipline THEN r.discipline ELSE old.discipline END END,$4::numeric,
           r.present AND (r.has_behavior OR r.has_participation OR r.has_discipline OR COALESCE(old.daily_assessment_required,false)),
           COALESCE(r.comment,old.comment,'')
         FROM jsonb_to_recordset($5::jsonb) AS r(student_id uuid,status text,present boolean,behavior numeric,has_behavior boolean,participation numeric,has_participation boolean,discipline numeric,has_discipline boolean,comment text)
         LEFT JOIN attendance old ON old.session_id=$3::uuid AND old.student_id=r.student_id
         ON CONFLICT(session_id,student_id) DO UPDATE SET status=EXCLUDED.status,behavior=EXCLUDED.behavior,behavior_max=EXCLUDED.behavior_max,participation=EXCLUDED.participation,participation_max=EXCLUDED.participation_max,discipline=EXCLUDED.discipline,discipline_max=EXCLUDED.discipline_max,daily_assessment_required=EXCLUDED.daily_assessment_required,comment=EXCLUDED.comment,updated_at=now()`,
        [
          ownerId,
          v.courseId,
          locked.id,
          behaviorMax,
          JSON.stringify(
            v.rows.map((r) => ({
              student_id: r.studentId,
              status: r.status,
              present: r.status === 'P' || r.status === 'T',
              behavior: r.behavior ?? null,
              has_behavior: r.behavior !== undefined,
              participation: r.participation ?? null,
              has_participation: r.participation !== undefined,
              discipline: r.discipline ?? null,
              has_discipline: r.discipline !== undefined,
              comment: r.comment,
            })),
          ),
        ],
      );
      const revision = v.revision + 1;
      await tx.query(
        'UPDATE class_sessions SET lesson_type=$3,topic=$4,notes=$5,revision=$6,updated_at=now() WHERE owner_id=$1 AND id=$2',
        [ownerId, locked.id, v.lessonType, v.topic ?? '', v.notes ?? '', revision],
      );
      const after = await attendanceView(service, ownerId, v.courseId, v.date, v.block, tx);
      await service.log(tx, ownerId, 'attendance.saved', str(locked.id), before, after);
      return {
        requestId: v.requestId,
        operationId,
        savedRows: v.rows.length,
        revision,
        entityId: str(locked.id),
        replayed: false,
        savedAt: new Date().toISOString(),
        status: after.session.status,
      };
    },
  );
}

export async function saveDailyAssessment(
  service: RegistroService,
  ownerId: string,
  input: DailyAssessmentInput,
): Promise<SaveReceipt> {
  const v = parse(dailyAssessmentSchema, input);
  requireDate(v.date);
  await service.ensureOwner(ownerId);
  if (v.date > service.today())
    throw new AppError(
      400,
      'Una sesión futura permanece programada: no admite participación, comportamiento ni disciplina todavía.',
    );
  return service.operation(
    ownerId,
    v.requestId,
    { operation: 'daily-assessment', ...v },
    async (tx, operationId) => {
      await service.requireCourse(ownerId, v.courseId, tx);
      const roster = await service.roster(ownerId, v.courseId, tx);
      service.validateStudents(v.rows, roster);
      const locked = (
        await tx.query(
          'SELECT id,revision,assessment_revision FROM class_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4 FOR UPDATE',
          [ownerId, v.courseId, v.date, v.block],
        )
      ).rows[0];
      if (!locked)
        throw new AppError(
          409,
          'Primero confirma la asistencia de este curso, fecha y bloque.',
          'ATTENDANCE_REQUIRED',
        );
      if (Number(locked.revision) !== v.revision)
        throw new AppError(
          409,
          'La asistencia cambió desde que abriste la valoración. Conserva el borrador y vuelve a abrirla.',
          'REVISION_CONFLICT',
        );
      if (Number(locked.assessment_revision) !== v.assessmentRevision)
        throw new AppError(
          409,
          'La participación o conducta cambió desde otra pestaña. Conserva el borrador y vuelve a cargar la valoración.',
          'ASSESSMENT_REVISION_CONFLICT',
        );
      const plan = await service.currentPlan(ownerId, tx);
      const max =
        plan.categories.find((category) => category.key === 'participation')?.dailyMax ?? 10;
      if (
        v.rows.some((row) =>
          [row.behavior, row.discipline, row.participation].some(
            (value) => value !== null && value > max,
          ),
        )
      )
        throw new AppError(400, `Cada valoración debe estar entre 0 y ${max} puntos.`);
      const skip = new Set(v.skip ?? []);
      const before = await attendanceView(service, ownerId, v.courseId, v.date, v.block, tx);
      if (!before.rows.some((row) => row.status === 'P' || row.status === 'T'))
        throw new AppError(
          409,
          'No hay estudiantes presentes o tardíos para valorar en este bloque.',
          'NO_ASSESSABLE_STUDENTS',
        );
      const statusOf = new Map(before.rows.map((row) => [row.studentId, row.status]));
      // Un aspecto que no se evalúa en esta clase queda vacío; la clase lo registra aparte.
      // Quien no asistió queda sin valoración ni comentario.
      await tx.query(
        `UPDATE attendance a SET
           behavior=CASE WHEN r.present THEN r.behavior END,
           behavior_max=CASE WHEN r.present THEN $3::numeric ELSE a.behavior_max END,
           participation=CASE WHEN r.present THEN r.participation END,
           participation_max=CASE WHEN r.present THEN $3::numeric ELSE a.participation_max END,
           discipline=CASE WHEN r.present THEN r.discipline END,
           discipline_max=CASE WHEN r.present THEN $3::numeric ELSE a.discipline_max END,
           daily_assessment_required=r.present,
           comment=CASE WHEN r.present THEN r.comment ELSE '' END,
           updated_at=now()
         FROM jsonb_to_recordset($4::jsonb) AS r(student_id uuid,present boolean,behavior numeric,participation numeric,discipline numeric,comment text)
         WHERE a.owner_id=$1 AND a.session_id=$2 AND a.student_id=r.student_id`,
        [
          ownerId,
          locked.id,
          max,
          JSON.stringify(
            v.rows.map((row) => ({
              student_id: row.studentId,
              present: ['P', 'T'].includes(statusOf.get(row.studentId) ?? ''),
              behavior: skip.has('behavior') ? null : row.behavior,
              participation: skip.has('participation') ? null : row.participation,
              discipline: skip.has('discipline') ? null : row.discipline,
              comment: row.comment ?? '',
            })),
          ),
        ],
      );
      const revision = v.assessmentRevision + 1;
      await tx.query(
        'UPDATE class_sessions SET assessment_revision=$3,skipped_dimensions=$4,updated_at=now() WHERE owner_id=$1 AND id=$2',
        [ownerId, locked.id, revision, [...skip]],
      );
      const after = await attendanceView(service, ownerId, v.courseId, v.date, v.block, tx);
      await service.log(tx, ownerId, 'daily-assessment.saved', str(locked.id), before, after);
      return {
        requestId: v.requestId,
        operationId,
        savedRows: v.rows.length,
        revision,
        entityId: str(locked.id),
        replayed: false,
        savedAt: new Date().toISOString(),
        status: after.session.status,
      };
    },
  );
}

/** Fechas desde y hasta en que cuentan la participación y la conducta diarias de un período. */
export async function dailyWindow(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  period: string,
): Promise<{ from: string | null; to: string | null }> {
  const row = (
    await service.db.query(
      'SELECT date_from::text AS date_from,date_to::text AS date_to FROM daily_assessment_windows WHERE owner_id=$1 AND course_id=$2 AND period=$3',
      [ownerId, courseId, period],
    )
  ).rows[0];
  return { from: str(row?.date_from) || null, to: str(row?.date_to) || null };
}

export async function saveDailyWindow(service: RegistroService, ownerId: string, input: unknown) {
  if (service.options.readOnly) throw new AppError(403, 'Esta vista es de solo lectura.');
  const v = parse(
    z.object({
      courseId: uid,
      period: z.string().min(1).max(20),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
    }),
    input,
  );
  if (v.from && v.to && v.from > v.to)
    throw new AppError(400, 'La fecha inicial debe ser anterior o igual a la final.');
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, v.courseId);
  const before = await service.dailyWindow(ownerId, v.courseId, v.period);
  await service.db.transaction(async (tx) => {
    if (!v.from && !v.to)
      await tx.query(
        'DELETE FROM daily_assessment_windows WHERE owner_id=$1 AND course_id=$2 AND period=$3',
        [ownerId, v.courseId, v.period],
      );
    else
      await tx.query(
        'INSERT INTO daily_assessment_windows(owner_id,course_id,period,date_from,date_to) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,course_id,period) DO UPDATE SET date_from=EXCLUDED.date_from,date_to=EXCLUDED.date_to,updated_at=now()',
        [ownerId, v.courseId, v.period, v.from, v.to],
      );
    await service.log(tx, ownerId, 'daily-window.saved', v.courseId, before, {
      from: v.from,
      to: v.to,
    });
  });
  return { from: v.from, to: v.to };
}
