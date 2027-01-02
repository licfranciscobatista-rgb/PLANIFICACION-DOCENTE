/** Secuencias didácticas: la del docente, la de cada plan y la de cada curso. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  type ActivityIndicatorPoint,
  AppError,
  type Bootstrap,
  type CourseSequencePlanView,
  type EvaluationPlan,
  type RubricCriterion,
  type SequencePlan,
} from '../model';
import { plan, requireDate } from '../engine';
import { isDirectInstrument } from '../evaluation-readiness';
import { json, str } from '../values';
import { normalizedPlan, parse, uid, sequenceSchema } from './shared';
import type { RegistroService } from '../service';

const courseSequencePlanSchema = z.object({
  requestId: z.string().min(1).max(200),
  id: uid.optional(),
  revision: z.number().int().min(0).optional(),
  courseId: uid,
  sequenceActivityId: z.string().trim().min(1).max(100),
  startDate: z.string(),
  endDate: z.string(),
  assessmentPeriod: z.enum(['P1', 'P2', 'P3', 'P4']).nullable(),
  assessmentCategory: z.enum(['exam', 'sequence', 'homework', 'extra']).nullable(),
  assessmentMethod: z.enum(['pending', 'points', 'rubric', 'checklist', 'scale']),
  assessmentFormat: z.string().trim().max(100),
});
function unclassifiedIndicatorsUsedByActivities(
  sequence: Pick<SequencePlan, 'activities' | 'indicators'>,
) {
  const usedIds = new Set(sequence.activities.flatMap((item) => item.indicatorIds));
  return sequence.indicators.filter((item) => usedIds.has(item.id) && !item.competency);
}
function mergeLegacySequences(plans: EvaluationPlan[]): SequencePlan | null {
  const legacyPlans = plans.filter((item) => item.sequence);
  if (!legacyPlans.length) return null;
  const activities = legacyPlans.flatMap((item) =>
    (item.sequence?.activities ?? []).map((activity) => ({
      ...activity,
      id: `legacy:${item.period}:${activity.id.slice(0, 80)}`,
      period: activity.period || item.period,
    })),
  );
  const indicators = [
    ...new Map(
      legacyPlans
        .flatMap((item) => item.sequence?.indicators ?? [])
        .map((indicator) => [indicator.id, indicator]),
    ).values(),
  ];
  return {
    source: legacyPlans.some((item) => item.sequence?.source === 'uploaded')
      ? 'uploaded'
      : 'manual',
    sourceName: 'Secuencias de períodos anteriores',
    sourceText: legacyPlans
      .map((item) => item.sequence?.sourceText ?? '')
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 80000),
    reviewed: legacyPlans.every((item) => Boolean(item.sequence?.reviewed)),
    activities,
    indicators,
  };
}

export async function curriculumSequence(
  service: RegistroService,
  ownerId: string,
  tx = service.db,
): Promise<Bootstrap['curriculumSequence']> {
  const row = (
    await tx.query('SELECT config FROM curriculum_sequences WHERE owner_id=$1', [ownerId])
  ).rows[0];
  if (row) return json<Bootstrap['curriculumSequence']>(row.config, null);
  const legacyRows = (
    await tx.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 ORDER BY period', [
      ownerId,
    ])
  ).rows;
  return mergeLegacySequences(legacyRows.map((item) => normalizedPlan(json(item.config, plan()))));
}

export async function courseSequencePlans(
  service: RegistroService,
  ownerId: string,
  courseId: string,
): Promise<CourseSequencePlanView[]> {
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, courseId);
  const [planRows, sequence] = await Promise.all([
    service.db.query(
      `SELECT p.id,p.course_id,p.sequence_activity_id,p.start_date::text AS start_date,p.end_date::text AS end_date,p.assessment_period,p.assessment_category,p.assessment_method,p.assessment_format,p.activity_id,p.revision,p.active,p.created_at::text AS created_at,a.title AS activity_title,a.scoring_mode,a.rubric,a.indicator_points,a.instrument,a.evaluation_configured AS activity_configured FROM course_sequence_plans p LEFT JOIN activities a ON a.owner_id=p.owner_id AND a.course_id=p.course_id AND a.id=p.activity_id WHERE p.owner_id=$1 AND p.course_id=$2 AND p.active=true ORDER BY p.start_date,p.end_date,p.created_at,p.id`,
      [ownerId, courseId],
    ),
    service.curriculumSequence(ownerId),
  ]);
  if (!planRows.rows.length) return [];
  const start = planRows.rows.reduce(
    (min, row) => (str(row.start_date) < min ? str(row.start_date) : min),
    str(planRows.rows[0]!.start_date),
  );
  const slots = (
    await service.db.query(
      `SELECT s.session_date::text AS date,s.block,cs.lesson_type,COUNT(a.student_id) FILTER(WHERE a.status IS NOT NULL AND a.status<>'R')::integer AS marked FROM scheduled_sessions s LEFT JOIN class_sessions cs ON cs.owner_id=s.owner_id AND cs.course_id=s.course_id AND cs.session_date=s.session_date AND cs.block=s.block LEFT JOIN attendance a ON a.owner_id=cs.owner_id AND a.session_id=cs.id WHERE s.owner_id=$1 AND s.course_id=$2 AND s.session_date >= $3 GROUP BY s.session_date,s.block,cs.lesson_type ORDER BY s.session_date,s.block`,
      [ownerId, courseId, start],
    )
  ).rows;
  const items = sequence?.activities ?? [];
  const today = service.today();
  return planRows.rows.map((row) => {
    const item = items.find((value) => value.id === str(row.sequence_activity_id));
    const from = str(row.start_date),
      to = str(row.end_date);
    const covered = slots.filter((slot) => str(slot.date) >= from && str(slot.date) <= to);
    const past = covered.filter((slot) => str(slot.date) <= today);
    const schoolActivitySessions = past.filter(
      (slot) => Number(slot.marked) > 0 && str(slot.lesson_type) === 'actividad_escolar',
    ).length;
    const taughtSessions = past.filter(
      (slot) => Number(slot.marked) > 0 && str(slot.lesson_type) !== 'actividad_escolar',
    ).length;
    const missedSessions = past.filter(
      (slot) => Number(slot.marked) === 0 || str(slot.lesson_type) === 'actividad_escolar',
    ).length;
    const activityExists = Boolean(row.activity_id && row.activity_title);
    const ready =
      row.scoring_mode === 'rubric'
        ? json<RubricCriterion[]>(row.rubric, []).length > 0 &&
          json<ActivityIndicatorPoint[]>(row.indicator_points, []).length > 0
        : row.scoring_mode === 'points'
          ? isDirectInstrument(str(row.instrument)) || Boolean(row.activity_configured)
          : json<RubricCriterion[]>(row.rubric, []).length > 0 && Boolean(row.activity_configured);
    const future = slots.filter((slot) => str(slot.date) > to && str(slot.date) > today);
    const recoverySlot = missedSessions
      ? future[Math.min(missedSessions, future.length) - 1]
      : undefined;
    return {
      id: str(row.id),
      courseId: str(row.course_id),
      sequenceActivityId: str(row.sequence_activity_id),
      startDate: from,
      endDate: to,
      assessmentPeriod: (str(row.assessment_period) ||
        null) as CourseSequencePlanView['assessmentPeriod'],
      assessmentCategory: (str(row.assessment_category) ||
        null) as CourseSequencePlanView['assessmentCategory'],
      assessmentMethod: str(row.assessment_method) as CourseSequencePlanView['assessmentMethod'],
      assessmentFormat: str(row.assessment_format),
      activityId: row.activity_id ? str(row.activity_id) : null,
      revision: Number(row.revision),
      active: Boolean(row.active),
      createdAt: row.created_at ? str(row.created_at) : null,
      sequenceCode: item?.code ?? '',
      sequenceTitle: item?.title ?? 'Actividad de secuencia ya no disponible',
      activityTitle: activityExists ? str(row.activity_title) : null,
      activityReady: activityExists && ready,
      scheduledSessions: covered.length,
      taughtSessions,
      missedSessions,
      schoolActivitySessions,
      nextSessionDate: recoverySlot ? str(recoverySlot.date) : null,
    };
  });
}

export async function saveCourseSequencePlan(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<CourseSequencePlanView> {
  const value = parse(courseSequencePlanSchema, input);
  requireDate(value.startDate);
  requireDate(value.endDate);
  if (value.endDate < value.startDate)
    throw new AppError(400, 'La semana final no puede ser anterior a la semana inicial.');
  await service.ensureOwner(ownerId);
  const receipt = await service.operation(
    ownerId,
    value.requestId,
    { operation: 'course.sequence-plan.save', ...value },
    async (tx, operationId) => {
      await service.requireCourse(ownerId, value.courseId, tx);
      if (value.assessmentPeriod) await service.planForPeriod(ownerId, value.assessmentPeriod, tx);
      const sequence = await service.curriculumSequence(ownerId, tx);
      if (!sequence?.reviewed)
        throw new AppError(
          409,
          'Confirma la secuencia antes de planificar sus actividades por curso.',
          'SEQUENCE_NOT_REVIEWED',
        );
      const linked = sequence.activities.find((item) => item.id === value.sequenceActivityId);
      if (!linked)
        throw new AppError(
          400,
          'La actividad seleccionada ya no pertenece a la secuencia actual.',
          'SEQUENCE_LINK_NOT_FOUND',
        );
      const before = value.id
        ? (
            await tx.query(
              'SELECT id,course_id,sequence_activity_id,start_date::text AS start_date,end_date::text AS end_date,assessment_period,assessment_category,assessment_method,assessment_format,activity_id,revision FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2 AND id=$3 FOR UPDATE',
              [ownerId, value.courseId, value.id],
            )
          ).rows[0]
        : null;
      if (value.id && !before)
        throw new AppError(404, 'No se encontró esta planificación para el curso.', 'NOT_FOUND');
      if (before && Number(before.revision) !== value.revision)
        throw new AppError(
          409,
          'La planificación cambió desde que la abriste. Recarga y vuelve a guardarla.',
          'STALE_REVISION',
        );
      if (before?.activity_id) {
        const graded =
          (
            await tx.query('SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 LIMIT 1', [
              ownerId,
              str(before.activity_id),
            ])
          ).rows.length > 0;
        if (
          graded &&
          (str(before.sequence_activity_id) !== value.sequenceActivityId ||
            str(before.assessment_period) !== (value.assessmentPeriod ?? '') ||
            str(before.start_date) !== value.startDate ||
            str(before.end_date) !== value.endDate)
        )
          throw new AppError(
            409,
            'Esta planificación ya tiene calificaciones guardadas. Conserva su historial y crea otra planificación para cambiar fechas o actividad.',
            'PLAN_HAS_GRADES',
          );
      }
      const id = value.id ?? randomUUID();
      const revision = before ? Number(before.revision) + 1 : 0;
      if (before) {
        await tx.query(
          'UPDATE course_sequence_plans SET sequence_activity_id=$4,start_date=$5::date,end_date=$6::date,assessment_period=$7,assessment_category=$8,assessment_method=$9,assessment_format=$10,revision=$11,updated_at=now() WHERE owner_id=$1 AND course_id=$2 AND id=$3',
          [
            ownerId,
            value.courseId,
            id,
            value.sequenceActivityId,
            value.startDate,
            value.endDate,
            value.assessmentPeriod,
            value.assessmentCategory,
            value.assessmentMethod,
            value.assessmentFormat,
            revision,
          ],
        );
      } else {
        await tx.query(
          'INSERT INTO course_sequence_plans(id,owner_id,course_id,sequence_activity_id,start_date,end_date,assessment_period,assessment_category,assessment_method,assessment_format,revision) VALUES($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,0)',
          [
            id,
            ownerId,
            value.courseId,
            value.sequenceActivityId,
            value.startDate,
            value.endDate,
            value.assessmentPeriod,
            value.assessmentCategory,
            value.assessmentMethod,
            value.assessmentFormat,
          ],
        );
      }
      await service.log(tx, ownerId, 'course.sequence-plan.saved', id, before ?? null, {
        id,
        courseId: value.courseId,
        sequenceActivityId: value.sequenceActivityId,
        startDate: value.startDate,
        endDate: value.endDate,
        assessmentPeriod: value.assessmentPeriod,
        assessmentCategory: value.assessmentCategory,
        assessmentMethod: value.assessmentMethod,
        assessmentFormat: value.assessmentFormat,
        revision,
      });
      return {
        requestId: value.requestId,
        operationId,
        savedRows: 1,
        revision,
        entityId: id,
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    },
  );
  const plans = await service.courseSequencePlans(ownerId, value.courseId);
  const saved = plans.find((item) => item.id === receipt.entityId);
  if (!saved) throw new AppError(500, 'La planificación se guardó pero no pudo volver a leerse.');
  return saved;
}

export async function archiveCourseSequencePlan(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<void> {
  const value = parse(
    z.object({
      requestId: z.string().min(1).max(200),
      id: uid,
      courseId: uid,
      revision: z.number().int().min(0),
    }),
    input,
  );
  await service.ensureOwner(ownerId);
  await service.operation(
    ownerId,
    value.requestId,
    { operation: 'course.sequence-plan.archive', ...value },
    async (tx, operationId) => {
      const row = (
        await tx.query(
          'SELECT id,revision,activity_id FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2 AND id=$3 AND active=true FOR UPDATE',
          [ownerId, value.courseId, value.id],
        )
      ).rows[0];
      if (!row) throw new AppError(404, 'No se encontró esta planificación activa.', 'NOT_FOUND');
      if (Number(row.revision) !== value.revision)
        throw new AppError(
          409,
          'La planificación cambió. Recarga antes de archivarla.',
          'STALE_REVISION',
        );
      if (
        row.activity_id &&
        (
          await tx.query('SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 LIMIT 1', [
            ownerId,
            str(row.activity_id),
          ])
        ).rows.length
      )
        throw new AppError(
          409,
          'Esta planificación ya tiene notas. No se archiva para conservar el historial.',
          'PLAN_HAS_GRADES',
        );
      await tx.query(
        'UPDATE course_sequence_plans SET active=false,revision=revision+1,updated_at=now() WHERE owner_id=$1 AND course_id=$2 AND id=$3',
        [ownerId, value.courseId, value.id],
      );
      await service.log(tx, ownerId, 'course.sequence-plan.archived', value.id, row, {
        active: false,
        revision: value.revision + 1,
      });
      return {
        requestId: value.requestId,
        operationId,
        savedRows: 1,
        revision: value.revision + 1,
        entityId: value.id,
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    },
  );
}

export async function savePlanSequence(
  service: RegistroService,
  ownerId: string,
  period: string,
  sequence: NonNullable<EvaluationPlan['sequence']>,
): Promise<EvaluationPlan> {
  const current = await service.planForPeriod(ownerId, period);
  const parsed = parse(sequenceSchema, sequence);
  const indicatorIds = new Set(parsed.indicators.map((item) => item.id));
  if (indicatorIds.size !== parsed.indicators.length)
    throw new AppError(400, 'La secuencia repite el identificador de un indicador.');
  const activityIds = new Set(parsed.activities.map((item) => item.id));
  if (activityIds.size !== parsed.activities.length)
    throw new AppError(400, 'La secuencia repite una actividad.');
  for (const item of parsed.activities)
    if (item.indicatorIds.some((id) => !indicatorIds.has(id)))
      throw new AppError(
        400,
        `La actividad “${item.title}” menciona un indicador que no está en el catálogo del período.`,
      );
  if (parsed.reviewed && parsed.activities.some((item) => !item.title.trim()))
    throw new AppError(400, 'Completa el título de cada actividad antes de confirmar la revisión.');
  if (parsed.reviewed && unclassifiedIndicatorsUsedByActivities(parsed).length)
    throw new AppError(
      400,
      'Asigna una competencia a cada indicador vinculado a una actividad antes de confirmar la revisión.',
    );
  const dependent = (
    await service.db.query(
      'SELECT id,indicator_points FROM activities WHERE owner_id=$1 AND period=$2',
      [ownerId, period],
    )
  ).rows;
  const preservedIds = new Set(parsed.indicators.map((item) => item.id));
  for (const row of dependent)
    for (const allocation of json<ActivityIndicatorPoint[]>(row.indicator_points, []))
      if (!preservedIds.has(allocation.indicatorId))
        throw new AppError(
          409,
          'No se puede quitar un indicador que ya está asignado a una actividad. Conserva el identificador o crea una versión nueva de la secuencia.',
          'INDICATOR_IN_USE',
        );
  const clean = normalizedPlan({ ...current, sequence: parsed });
  return service.db.transaction(async (tx) => {
    const before = await service.planForPeriod(ownerId, period, tx);
    await tx.query(
      'UPDATE evaluation_plans SET config=$3::jsonb,revision=revision+1 WHERE owner_id=$1 AND period=$2',
      [ownerId, period, JSON.stringify(clean)],
    );
    await service.log(tx, ownerId, 'plan.sequence.saved', period, before, clean);
    return clean;
  });
}

export async function saveCurriculumSequence(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<NonNullable<Bootstrap['curriculumSequence']>> {
  const parsed = parse(sequenceSchema, input);
  await service.ensureOwner(ownerId);
  const indicatorIds = new Set(parsed.indicators.map((item) => item.id));
  if (indicatorIds.size !== parsed.indicators.length)
    throw new AppError(400, 'La secuencia repite el identificador de un indicador.');
  const activityIds = new Set(parsed.activities.map((item) => item.id));
  if (activityIds.size !== parsed.activities.length)
    throw new AppError(400, 'La secuencia repite una actividad.');
  const periodCodes = new Set<string>();
  const assignmentKeys = new Set<string>();
  for (const assignment of parsed.periodAssignments ?? []) {
    if (!activityIds.has(assignment.activityId))
      throw new AppError(
        400,
        'Una asignación de período apunta a una actividad que no existe en la secuencia.',
      );
    const key = `${assignment.activityId}:${assignment.period}`;
    if (assignmentKeys.has(key))
      throw new AppError(400, 'Una actividad aparece repetida en la misma lista de período.');
    assignmentKeys.add(key);
  }
  for (const item of parsed.activities) {
    if (item.indicatorIds.some((id) => !indicatorIds.has(id)))
      throw new AppError(
        400,
        `La actividad “${item.title}” menciona un indicador que no está en el catálogo anual.`,
      );
    if (item.period && !['P1', 'P2', 'P3', 'P4'].includes(item.period))
      throw new AppError(
        400,
        `El período asignado a “${item.title || 'la actividad'}” no es válido.`,
      );
    if (parsed.reviewed) {
      if (!item.title.trim())
        throw new AppError(
          400,
          'Completa el nombre de cada actividad antes de confirmar la revisión.',
        );
      if (!(item.description.trim() || item.theme.trim()))
        throw new AppError(
          400,
          `Describe qué se trabajará en “${item.title}” antes de confirmar la revisión.`,
        );
      if (item.period && item.code.trim()) {
        const key = `${item.period}:${item.code.trim().toLocaleLowerCase()}`;
        if (periodCodes.has(key))
          throw new AppError(400, `El código ${item.code} está repetido dentro de ${item.period}.`);
        periodCodes.add(key);
      }
    }
  }
  if (parsed.reviewed && !parsed.activities.length)
    throw new AppError(
      400,
      'Añade al menos una actividad antes de confirmar la revisión de la secuencia.',
    );
  const current = await service.curriculumSequence(ownerId);
  if (current) {
    const previousIds = new Set(current.indicators.map((item) => item.id));
    const dependent = (
      await service.db.query(
        'SELECT indicator_points FROM activities WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived)',
        [ownerId],
      )
    ).rows;
    const preservedIds = new Set(parsed.indicators.map((item) => item.id));
    for (const row of dependent)
      for (const allocation of json<ActivityIndicatorPoint[]>(row.indicator_points, []))
        if (previousIds.has(allocation.indicatorId) && !preservedIds.has(allocation.indicatorId))
          throw new AppError(
            409,
            'No se puede retirar un indicador que ya está asignado a una actividad calificada. Conserva el identificador o crea una versión nueva de la secuencia.',
            'INDICATOR_IN_USE',
          );
  }
  return service.db.transaction(async (tx) => {
    await tx.query(
      'INSERT INTO curriculum_sequences(owner_id,config,revision,updated_at) VALUES($1,$2::jsonb,0,now()) ON CONFLICT(owner_id) DO UPDATE SET config=EXCLUDED.config,revision=curriculum_sequences.revision+1,updated_at=now()',
      [ownerId, JSON.stringify(parsed)],
    );
    await service.log(
      tx,
      ownerId,
      current ? 'curriculum.sequence.updated' : 'curriculum.sequence.created',
      ownerId,
      current,
      parsed,
    );
    return parsed;
  });
}
