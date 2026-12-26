/** Notas de una actividad e indicadores ya evaluados. */
import { z } from 'zod';
import type { DBAdapter } from '../db';
import {
  type ActivityIndicatorPoint,
  AppError,
  type GradeRow,
  type GradesInput,
  type GradesView,
  type IndicatorUsageRecord,
  type RubricCriterion,
  type SaveReceipt,
} from '../model';
import { round, rubricMaximum, rubricScore } from '../engine';
import { json, num, str } from '../values';
import { parse, uid, activityFields, text, indicatorRubricRatio } from './shared';
import type { RegistroService } from '../service';

const gradesSchema = z.object({
  requestId: z.string().min(1).max(200),
  activityId: uid,
  revision: z.number().int().min(0),
  rows: z
    .array(
      z.object({
        studentId: uid,
        score: z.number().finite().min(0).max(10000).nullable(),
        criterionLevels: z.record(z.string(), z.number().int().min(0).max(5)).nullable().optional(),
        comment: text.optional(),
      }),
    )
    .max(1000),
});
function allocatedRubricScore(
  rubric: RubricCriterion[],
  levels: Record<string, number>,
  allocations: ActivityIndicatorPoint[],
) {
  return round(
    allocations.reduce(
      (sum, allocation) =>
        sum +
        (indicatorRubricRatio(rubric, levels, allocation.indicatorId) ?? 0) * allocation.points,
      0,
    ),
  );
}

export async function gradesView(
  service: RegistroService,
  ownerId: string,
  activityId: string,
  tx: DBAdapter,
): Promise<GradesView> {
  parse(uid, activityId);
  // Igual que la asistencia: la revisión y las notas deben ser del mismo instante.
  const result = await tx.query(
    `SELECT ${activityFields},
       (SELECT jsonb_agg(to_jsonb(g)) FROM grades g WHERE g.owner_id=activities.owner_id AND g.activity_id=activities.id) AS saved_grades,
       (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.student_id,r.criterion_key) FROM grade_criterion_ratings r WHERE r.owner_id=activities.owner_id AND r.activity_id=activities.id) AS saved_ratings
     FROM activities WHERE owner_id=$1 AND id=$2`,
    [ownerId, activityId],
  );
  if (!result.rows.length)
    throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
  const a = await service.activityWithCriteria(ownerId, result.rows[0], tx);
  const roster = await service.roster(ownerId, a.courseId, tx);
  const saved = json<Record<string, unknown>[]>(result.rows[0].saved_grades, []);
  const byId = new Map(saved.map((r) => [str(r.student_id), r]));
  const savedRatings = json<Record<string, unknown>[]>(result.rows[0].saved_ratings, []);
  const levelsByStudent = new Map<string, Record<string, number>>();
  for (const rating of savedRatings) {
    const studentId = str(rating.student_id);
    const levels = levelsByStudent.get(studentId) ?? {};
    levels[str(rating.criterion_key)] = Number(rating.level_position);
    levelsByStudent.set(studentId, levels);
  }
  const rows: GradeRow[] = roster
    .filter((x) => x.active || byId.has(x.id))
    .map((x) => {
      const r = byId.get(x.id);
      const normalized = levelsByStudent.get(x.id);
      return {
        studentId: x.id,
        number: x.number,
        name: x.name,
        score: num(r?.score),
        criterionLevels:
          normalized && Object.keys(normalized).length
            ? normalized
            : json(r?.criterion_levels, null),
        comment: str(r?.comment),
      };
    });
  return { activity: a, rows };
}

export async function grades(
  service: RegistroService,
  ownerId: string,
  activityId: string,
): Promise<GradesView> {
  await service.ensureOwner(ownerId);
  const result = await service.gradesView(ownerId, activityId, service.db);
  if (!result.activity.activeForGrading)
    throw new AppError(
      409,
      'Esta actividad aún no está incluida en las calificaciones de este curso. Inclúyela en Actividades, en la columna «Uso por curso».',
      'ACTIVITY_NOT_ACTIVE_FOR_GRADING',
    );
  return result;
}

export async function indicatorUsage(
  service: RegistroService,
  ownerId: string,
): Promise<IndicatorUsageRecord[]> {
  await service.ensureOwner(ownerId);
  const activities = (
    await service.db.query(
      `SELECT a.id,a.shared_id,a.course_id,c.code AS course_code,a.period,a.title,a.max_points,a.indicator_points FROM activities a JOIN courses c ON c.id=a.course_id AND c.owner_id=a.owner_id WHERE a.owner_id=$1 ORDER BY a.period,a.activity_date,a.title,a.course_id`,
      [ownerId],
    )
  ).rows;
  const gradeRows = (
    await service.db.query(
      `SELECT activity_id,COUNT(*) FILTER (WHERE score IS NOT NULL)::integer AS graded_students,COUNT(*) FILTER (WHERE score IS NOT NULL OR (jsonb_typeof(criterion_levels)='object' AND criterion_levels<>'{}'::jsonb) OR comment<>'')::integer AS students_with_data FROM grades WHERE owner_id=$1 GROUP BY activity_id`,
      [ownerId],
    )
  ).rows;
  const rosterRows = (
    await service.db.query(
      `SELECT course_id,COUNT(*)::integer AS students_in_course FROM students WHERE owner_id=$1 AND active=true GROUP BY course_id`,
      [ownerId],
    )
  ).rows;
  const gradesByActivity = new Map(gradeRows.map((row) => [str(row.activity_id), row]));
  const rosterByCourse = new Map(
    rosterRows.map((row) => [str(row.course_id), Number(row.students_in_course) || 0]),
  );
  const records: IndicatorUsageRecord[] = [];
  for (const activity of activities) {
    const activityId = str(activity.id),
      sharedId = str(activity.shared_id),
      courseId = str(activity.course_id),
      grade = gradesByActivity.get(activityId);
    const allocations = json<ActivityIndicatorPoint[]>(activity.indicator_points, []);
    for (const allocation of allocations)
      records.push({
        indicatorId: allocation.indicatorId,
        code: allocation.code,
        label: allocation.label,
        competency: allocation.competency,
        assignmentId: sharedId || activityId,
        activityId,
        courseId,
        courseCode: str(activity.course_code),
        period: str(activity.period),
        title: str(activity.title),
        maxPoints: Number(activity.max_points) || 0,
        points: Number(allocation.points) || 0,
        studentsWithData: Number(grade?.students_with_data) || 0,
        gradedStudents: Number(grade?.graded_students) || 0,
        studentsInCourse: rosterByCourse.get(courseId) || 0,
      });
  }
  return records;
}

export async function saveGrades(
  service: RegistroService,
  ownerId: string,
  input: GradesInput,
): Promise<SaveReceipt> {
  const v = parse(gradesSchema, input);
  await service.ensureOwner(ownerId);
  return service.operation(
    ownerId,
    v.requestId,
    { operation: 'grades', ...v },
    async (tx, operationId) => {
      const locked = await tx.query(
        'SELECT id,revision FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [ownerId, v.activityId],
      );
      if (!locked.rows.length)
        throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
      if (Number(locked.rows[0].revision) !== v.revision)
        throw new AppError(
          409,
          'Las notas cambiaron desde otra pestaña. Recarga conservando tu borrador.',
          'REVISION_CONFLICT',
        );
      const before = await service.gradesView(ownerId, v.activityId, tx),
        a = before.activity;
      await service.assertCourseEditable(tx, ownerId, a.courseId, a.period);
      if (!a.activeForGrading)
        throw new AppError(
          409,
          'Esta actividad aún no está incluida en las calificaciones de este curso. Inclúyela en Actividades, en la columna «Uso por curso».',
          'ACTIVITY_NOT_ACTIVE_FOR_GRADING',
        );
      service.validateStudents(v.rows, await service.roster(ownerId, a.courseId, tx));
      const periodPlan = await service.planForPeriod(ownerId, a.period, tx);
      const reviewedSequence =
        (await service.curriculumSequence(ownerId, tx)) ?? periodPlan.sequence;
      if (a.scoringMode !== 'points' && !a.rubric.length)
        throw new AppError(
          409,
          a.scoringMode === 'rubric'
            ? 'La rúbrica todavía no está configurada. Define sus criterios antes de capturar calificaciones.'
            : 'El instrumento todavía no está configurado. Define sus criterios antes de capturar calificaciones.',
          'EVALUATION_NOT_CONFIGURED',
        );
      if (
        a.scoringMode === 'rubric' &&
        a.category !== 'notebook' &&
        a.category !== 'participation' &&
        reviewedSequence?.reviewed &&
        reviewedSequence.indicators.length &&
        !a.indicatorPoints.length
      )
        throw new AppError(
          409,
          'Esta actividad todavía no está distribuida por indicador. Configura la rúbrica antes de guardar calificaciones.',
          'EVALUATION_NOT_CONFIGURED',
        );
      const normalized = v.rows.map((r) => {
        let score = r.score;
        const levels = r.criterionLevels ?? null;
        if (a.scoringMode !== 'points') {
          if (levels) {
            for (const [criterionId, index] of Object.entries(levels)) {
              const criterion = a.rubric.find((item) => item.id === criterionId);
              if (!criterion)
                throw new AppError(
                  400,
                  'La selección contiene un criterio que no pertenece a la rúbrica.',
                );
              if (!Number.isInteger(index) || index < 0 || index >= criterion.levels.length)
                throw new AppError(400, `El nivel elegido para “${criterion.label}” no existe.`);
            }
            if (Object.keys(levels).length === a.rubric.length) rubricScore(a.rubric, levels);
            score =
              Object.keys(levels).length === a.rubric.length
                ? a.scoringMode === 'rubric' && a.indicatorPoints.length
                  ? allocatedRubricScore(a.rubric, levels, a.indicatorPoints)
                  : round((rubricScore(a.rubric, levels) / rubricMaximum(a.rubric)) * a.maxPoints)
                : null;
          } else if (score !== null)
            throw new AppError(400, 'Este instrumento necesita una selección para cada criterio.');
        } else if (levels)
          throw new AppError(400, 'La actividad utiliza puntos directos, no criterios por nivel.');
        if (score !== null && score > a.maxPoints)
          throw new AppError(400, `La nota no puede superar ${a.maxPoints}.`);
        return { ...r, score, levels };
      });
      await tx.query(
        `INSERT INTO grades(owner_id,course_id,activity_id,student_id,score,criterion_levels,comment)
         SELECT $1,$2::uuid,$3::uuid,r.student_id,r.score,r.levels,r.comment
         FROM jsonb_to_recordset($4::jsonb) AS r(student_id uuid,score numeric,levels jsonb,comment text)
         ON CONFLICT(activity_id,student_id) DO UPDATE SET score=EXCLUDED.score,criterion_levels=EXCLUDED.criterion_levels,comment=EXCLUDED.comment,updated_at=now()`,
        [
          ownerId,
          a.courseId,
          a.id,
          JSON.stringify(
            normalized.map((r) => ({
              student_id: r.studentId,
              score: r.score,
              levels: r.levels,
              comment: r.comment ?? '',
            })),
          ),
        ],
      );
      await tx.query(
        'DELETE FROM grade_criterion_ratings WHERE owner_id=$1 AND activity_id=$2 AND student_id=ANY($3::uuid[])',
        [ownerId, a.id, normalized.map((r) => r.studentId)],
      );
      const ratings = normalized.flatMap((r) =>
        Object.entries(r.levels ?? {}).map(([criterionKey, index]) => {
          const level = a.rubric.find((item) => item.id === criterionKey)!.levels[index]!;
          return {
            student_id: r.studentId,
            criterion_key: criterionKey,
            level_position: index,
            level_label: level.label,
            points: level.points,
            descriptor: level.description ?? '',
          };
        }),
      );
      if (ratings.length)
        await tx.query(
          `INSERT INTO grade_criterion_ratings(owner_id,activity_id,student_id,criterion_key,level_position,level_label,points,descriptor)
           SELECT $1,$2::uuid,r.student_id,r.criterion_key,r.level_position,r.level_label,r.points,r.descriptor
           FROM jsonb_to_recordset($3::jsonb) AS r(student_id uuid,criterion_key text,level_position integer,level_label text,points numeric,descriptor text)`,
          [ownerId, a.id, JSON.stringify(ratings)],
        );
      const revision = v.revision + 1;
      await tx.query(
        'UPDATE activities SET revision=$3,evaluation_configured=true,updated_at=now() WHERE owner_id=$1 AND id=$2',
        [ownerId, a.id, revision],
      );
      const after = await service.gradesView(ownerId, a.id, tx);
      await service.log(tx, ownerId, 'grades.saved', a.id, before, after);
      return {
        requestId: v.requestId,
        operationId,
        savedRows: v.rows.length,
        revision,
        entityId: a.id,
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    },
  );
}
