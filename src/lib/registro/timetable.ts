/** Horario semanal del docente y lo que toca hoy en Inicio. */
import { z } from 'zod';
import {
  AppError,
  type ClassLessonType,
  type HomeScheduleOverview,
  type TeacherTimetable,
  type TeacherTimetableInput,
  type TeacherTimetableEntry,
  type TeacherTimetableBlockTime,
} from '../model';
import { json, str } from '../values';
import { normalizeTeacherBlockTimes } from '../teacher-config';
import { parse, uid } from './shared';
import type { RegistroService } from '../service';

const blockTimeSchema = z.object({
  block: z.number().int().min(1).max(12),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
const timetableSchema = z.object({
  revision: z.number().int().min(0),
  blockTimes: z.array(blockTimeSchema).min(1).max(12).optional(),
  entries: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        weekday: z.number().int().min(1).max(7),
        startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        courseId: uid,
        block: z.number().int().min(1).max(12),
      }),
    )
    .max(150),
});

export async function teacherTimetable(
  service: RegistroService,
  ownerId: string,
): Promise<TeacherTimetable> {
  await service.ensureOwner(ownerId);
  const row = (
    await service.db.query(
      "SELECT revision,coalesce((SELECT jsonb_agg(e ORDER BY pos) FROM jsonb_array_elements(entries) WITH ORDINALITY AS s(e,pos) JOIN courses c ON c.owner_id=$1 AND c.id::text=e->>'courseId' AND NOT c.archived),jsonb_build_array()) AS entries,block_times FROM teacher_timetables WHERE owner_id=$1",
      [ownerId],
    )
  ).rows[0];
  const entries = row ? json<TeacherTimetableEntry[]>(row.entries, []) : [];
  const stored = row ? json<TeacherTimetableBlockTime[]>(row.block_times, []) : [];
  return {
    revision: row ? Number(row.revision) : 0,
    blockTimes: normalizeTeacherBlockTimes(stored, entries),
    entries,
  };
}

export async function homeScheduleOverview(
  service: RegistroService,
  ownerId: string,
): Promise<HomeScheduleOverview> {
  await service.ensureOwner(ownerId);
  const today = service.today();
  const [sequence, plans, datedActivities, sessions] = await Promise.all([
    service.curriculumSequence(ownerId),
    service.db.query(
      `SELECT p.course_id,p.sequence_activity_id,p.start_date::text AS start_date,p.end_date::text AS end_date,p.assessment_period,a.title AS evaluation_title
       FROM course_sequence_plans p
       LEFT JOIN activities a ON a.owner_id=p.owner_id AND a.course_id=p.course_id AND a.id=p.activity_id
       WHERE p.owner_id=$1 AND p.course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) AND p.active=true AND p.start_date<=$2 AND p.end_date>=$2
       ORDER BY p.course_id,p.start_date,p.created_at,p.id`,
      [ownerId, today],
    ),
    service.db.query(
      `SELECT course_id,id,sequence_activity_id,activity_date::text AS activity_date,period,title
       FROM activities
       WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) AND activity_date=$2 AND active_for_grading=true
       ORDER BY block,title,id`,
      [ownerId, today],
    ),
    service.db.query(
      `SELECT DISTINCT ON (s.course_id) s.course_id,s.session_date::text AS date,s.block,s.lesson_type,s.topic
       FROM class_sessions s
       WHERE s.owner_id=$1 AND s.course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) AND s.session_date<=$2
         AND EXISTS (
           SELECT 1 FROM attendance a
           WHERE a.owner_id=s.owner_id AND a.session_id=s.id
             AND a.status IS NOT NULL AND a.status<>'R'
         )
       ORDER BY s.course_id,s.session_date DESC,s.block DESC`,
      [ownerId, today],
    ),
  ]);
  const sequenceActivities = new Map(
    (sequence?.activities ?? []).map((activity) => [activity.id, activity]),
  );
  const byCourse = new Map<string, HomeScheduleOverview['courses'][number]>();
  const getCourseOverview = (courseId: string) => {
    const existing = byCourse.get(courseId);
    if (existing) return existing;
    const created: HomeScheduleOverview['courses'][number] = {
      courseId,
      plannedClasses: [],
      lastClass: null,
    };
    byCourse.set(courseId, created);
    return created;
  };
  for (const row of plans.rows) {
    const courseId = str(row.course_id);
    const sequenceActivityId = str(row.sequence_activity_id);
    const sequenceActivity = sequenceActivities.get(sequenceActivityId);
    const courseOverview = getCourseOverview(courseId);
    if (
      courseOverview.plannedClasses.some((item) => item.sequenceActivityId === sequenceActivityId)
    )
      continue;
    const period = str(row.assessment_period);
    courseOverview.plannedClasses.push({
      sequenceActivityId,
      source: 'secuencia',
      sequenceCode: sequenceActivity?.code ?? '',
      title: sequenceActivity?.title ?? (str(row.evaluation_title) || 'Plan de clase'),
      startDate: str(row.start_date),
      endDate: str(row.end_date),
      assessmentPeriod: ['P1', 'P2', 'P3', 'P4'].includes(period)
        ? (period as HomeScheduleOverview['courses'][number]['plannedClasses'][number]['assessmentPeriod'])
        : null,
      evaluationTitle: row.evaluation_title ? str(row.evaluation_title) : null,
    });
  }
  for (const row of datedActivities.rows) {
    const courseId = str(row.course_id);
    const sequenceActivityId = str(row.sequence_activity_id) || str(row.id);
    const courseOverview = getCourseOverview(courseId);
    if (
      courseOverview.plannedClasses.some((item) => item.sequenceActivityId === sequenceActivityId)
    )
      continue;
    const period = str(row.period);
    courseOverview.plannedClasses.push({
      sequenceActivityId,
      source: 'evaluacion',
      sequenceCode: '',
      title: str(row.title),
      startDate: str(row.activity_date),
      endDate: str(row.activity_date),
      assessmentPeriod: ['P1', 'P2', 'P3', 'P4'].includes(period)
        ? (period as HomeScheduleOverview['courses'][number]['plannedClasses'][number]['assessmentPeriod'])
        : null,
      evaluationTitle: null,
    });
  }
  for (const row of sessions.rows) {
    getCourseOverview(str(row.course_id)).lastClass = {
      date: str(row.date),
      block: Number(row.block),
      lessonType: str(row.lesson_type) as ClassLessonType,
      topic: str(row.topic),
    };
  }
  return { date: today, courses: [...byCourse.values()] };
}

export async function saveTeacherTimetable(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<TeacherTimetable> {
  const value = parse(timetableSchema, input) as TeacherTimetableInput;
  await service.ensureOwner(ownerId);
  const blockTimes = normalizeTeacherBlockTimes(value.blockTimes ?? [], value.entries);
  const blockMap = new Map<number, TeacherTimetableBlockTime>();
  for (const period of blockTimes) {
    if (blockMap.has(period.block))
      throw new AppError(400, 'Cada bloque debe tener un solo horario.');
    blockMap.set(period.block, period);
  }
  const entries = value.blockTimes
    ? value.entries.map((entry) => {
        const period = blockMap.get(entry.block);
        if (!period)
          throw new AppError(
            400,
            `Configura la hora del bloque ${entry.block} antes de asignar un curso.`,
          );
        return { ...entry, startTime: period.startTime, endTime: period.endTime };
      })
    : value.entries;
  const toMinutes = (time: string) => {
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  };
  const blockSorted = [
    ...(value.blockTimes
      ? blockTimes
      : blockTimes.filter((period) => value.entries.some((entry) => entry.block === period.block))),
  ].sort((a, b) => a.block - b.block);
  for (let i = 0; i < blockSorted.length; i++) {
    const period = blockSorted[i]!;
    if (toMinutes(period.endTime) <= toMinutes(period.startTime))
      throw new AppError(
        400,
        `La hora final del bloque ${period.block} debe ser posterior a la hora inicial.`,
      );
    const next = blockSorted[i + 1];
    if (next && toMinutes(period.endTime) > toMinutes(next.startTime))
      throw new AppError(
        400,
        `Los bloques ${period.block} y ${next.block} se superponen. Revisa los horarios generales.`,
      );
  }
  const ids = new Set<string>();
  const dayBlocks = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id))
      throw new AppError(400, 'Cada franja del horario necesita un identificador único.');
    ids.add(entry.id);
    const dayBlock = `${entry.weekday}:${entry.block}`;
    if (dayBlocks.has(dayBlock))
      throw new AppError(400, 'Hay más de un curso asignado al mismo día y bloque.');
    dayBlocks.add(dayBlock);
    if (!blockMap.has(entry.block))
      throw new AppError(
        400,
        `Configura el horario general del bloque ${entry.block} antes de asignarlo.`,
      );
    if (toMinutes(entry.endTime) <= toMinutes(entry.startTime))
      throw new AppError(400, 'La hora final debe ser posterior a la hora inicial.');
  }
  const sorted = [...entries].sort(
    (a, b) => a.weekday - b.weekday || toMinutes(a.startTime) - toMinutes(b.startTime),
  );
  let overlapDay = 0;
  let latestEnd = 0;
  for (const current of sorted) {
    const start = toMinutes(current.startTime),
      end = toMinutes(current.endTime);
    if (current.weekday !== overlapDay) {
      overlapDay = current.weekday;
      latestEnd = end;
      continue;
    }
    if (start < latestEnd)
      throw new AppError(400, 'Hay dos franjas que se superponen el mismo día.');
    latestEnd = Math.max(latestEnd, end);
  }
  return service.db.transaction(async (tx) => {
    const courseIds = [...new Set(entries.map((item) => item.courseId))];
    if (courseIds.length) {
      const found = (
        await tx.query(
          'SELECT id FROM courses WHERE owner_id=$1 AND NOT archived AND id=ANY($2::uuid[]) ORDER BY id FOR SHARE',
          [ownerId, courseIds],
        )
      ).rows.map((row) => str(row.id));
      if (found.length !== courseIds.length)
        throw new AppError(
          400,
          'El horario contiene un curso que no pertenece a esta cuenta.',
          'CROSS_COURSE',
        );
    }
    const existing = (
      await tx.query(
        'SELECT revision,entries FROM teacher_timetables WHERE owner_id=$1 FOR UPDATE',
        [ownerId],
      )
    ).rows[0];
    const currentRevision = existing ? Number(existing.revision) : 0;
    if (currentRevision !== value.revision)
      throw new AppError(
        409,
        'El horario cambió desde que lo abriste. Recárgalo antes de guardar.',
        'STALE_REVISION',
      );
    const revision = currentRevision + 1;
    const before = existing ? json<TeacherTimetableEntry[]>(existing.entries, []) : [];
    // Keep hidden assignments unless their slot has explicitly been reused.
    const archivedIds = new Set(
      (await tx.query('SELECT id FROM courses WHERE owner_id=$1 AND archived', [ownerId])).rows.map(
        (r) => str(r.id),
      ),
    );
    const retained = before.filter(
      (prev) =>
        archivedIds.has(prev.courseId) &&
        !entries.some(
          (e) =>
            e.id === prev.id ||
            (e.weekday === prev.weekday &&
              (e.block === prev.block ||
                (e.startTime < prev.endTime && prev.startTime < e.endTime))),
        ),
    );
    const storedEntries = [...entries, ...retained];
    await tx.query(
      'INSERT INTO teacher_timetables(owner_id,revision,entries,block_times,updated_at) VALUES($1,$2,$3::jsonb,$4::jsonb,now()) ON CONFLICT(owner_id) DO UPDATE SET revision=EXCLUDED.revision,entries=EXCLUDED.entries,block_times=EXCLUDED.block_times,updated_at=now()',
      [ownerId, revision, JSON.stringify(storedEntries), JSON.stringify(blockTimes)],
    );
    await service.log(
      tx,
      ownerId,
      'teacher-timetable.saved',
      'weekly',
      { revision: currentRevision, entries: before },
      { revision, blockTimes, entries: storedEntries },
    );
    return { revision, blockTimes, entries };
  });
}
