/** Actividades: crear, compartir, configurar su evaluación, activar y posponer. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from '../db';
import {
  type Activity,
  type ActivityIndicatorPoint,
  type ActivityInput,
  type ActivityScheduleLogEntry,
  AppError,
  type EvaluationCriterion,
  type EvaluationPlan,
  type RubricCriterion,
  type ScoringMethod,
  type SharedActivityInput,
  type SequenceActivity,
  type SequencePlan,
} from '../model';
import { requireDate, round, rubricMaximum } from '../engine';
import { isActivityEvaluationReady } from '../evaluation-readiness';
import { plural } from '../plural';
import { str, type Row } from '../values';
import { METHOD_LABELS, isMethodAllowed } from '../evaluation-profile';
import {
  uid,
  parse,
  defaultForCategory,
  activityFields,
  activity,
  competencyKey,
  rubricLevelsSchema,
  text,
} from './shared';
import type { RegistroService } from '../service';

const activitySchema = z.object({
  courseId: uid,
  period: z.enum(['P1', 'P2', 'P3', 'P4']).optional(),
  coursePlanId: uid.optional(),
  category: z.enum(['exam', 'participation', 'notebook', 'sequence', 'homework', 'extra']),
  title: z.string().trim().min(1).max(250),
  date: z.string(),
  block: z.number().int().min(1).max(12).optional(),
  maxPoints: z.number().finite().positive().max(10000),
  scoringMode: z.enum(['points', 'rubric', 'checklist', 'scale']).optional(),
  rubric: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        label: z.string().trim().min(1).max(200),
        competency: competencyKey.nullable().optional(),
        indicator: z.string().max(500).optional(),
        weight: z.number().finite().positive().max(10000).optional(),
        levels: rubricLevelsSchema,
      }),
    )
    .optional(),
  description: text.optional(),
  sequenceCode: z.string().max(80).optional(),
  sequenceActivityId: z.string().min(1).max(100).optional(),
  evidence: z.string().max(1000).optional(),
  instrument: z.string().max(250).optional(),
  purpose: z.string().max(500).optional(),
  competency: competencyKey.nullable().optional(),
  indicator: z.string().max(500).optional(),
  activeForGrading: z.boolean().optional().default(true),
  requestId: z.string().min(1).max(200).optional(),
});
const sharedActivitySchema = z.object({
  courseIds: z.array(uid).min(1).max(20),
  activity: activitySchema
    .omit({ courseId: true })
    .extend({ requestId: z.string().min(1).max(200) }),
});
const activityEvaluationSchema = z.object({
  requestId: z.string().min(1).max(200),
  activityId: uid,
  revision: z.number().int().min(0),
  scoringMode: z.enum(['points', 'rubric', 'checklist', 'scale']),
  instrument: z.string().max(250),
  manualIndicators: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        code: z.string().max(80),
        label: z.string().trim().min(1).max(500),
        competency: competencyKey,
      }),
    )
    .max(100)
    .optional()
    .default([]),
  indicatorPoints: z
    .array(
      z.object({ indicatorId: z.string().min(1).max(100), points: z.number().finite().positive() }),
    )
    .max(100),
  rubric: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        label: z.string().trim().min(1).max(200),
        competency: competencyKey.nullable().optional(),
        indicator: z.string().max(500).optional(),
        indicatorId: z.string().min(1).max(100).optional(),
        weight: z.number().finite().positive().max(10000).optional(),
        levels: rubricLevelsSchema,
      }),
    )
    .max(100),
  applyToActivityIds: z.array(uid).max(20).optional().default([]),
});
const activityGradingStateSchema = z.object({
  requestId: z.string().min(1).max(200),
  activityId: uid,
  revision: z.number().int().min(0),
  active: z.boolean(),
});
function findLinkedSequenceActivity(
  sequence: SequencePlan | null | undefined,
  id: string | null | undefined,
  code: string | undefined,
  evaluationPeriod: string | null | undefined,
): SequenceActivity | undefined {
  if (!sequence) return undefined;
  if (id) return sequence.activities.find((item) => item.id === id);
  if (!code || code === 'MANUAL') return undefined;
  const matches = sequence.activities.filter((item) => item.code === code);
  return (
    matches.find((item) => item.period === evaluationPeriod) ??
    (matches.length === 1 ? matches[0] : undefined)
  );
}
function plannedPeriodForEvaluation(
  sequence: SequencePlan | null | undefined,
  item: SequenceActivity | undefined,
  evaluationPeriod: string,
): string {
  if (!item) return '';
  const assigned =
    sequence?.periodAssignments?.some(
      (row) => row.activityId === item.id && row.period === evaluationPeriod,
    ) ?? false;
  return assigned ? evaluationPeriod : (item.period ?? '');
}
function rejectUnscoredDiagnostic(source: SequenceActivity | undefined) {
  if (
    source?.evaluationPurpose === 'diagnostica' &&
    !(Number(source.plannedPoints) > 0 || Number(source.plannedPercent) > 0)
  ) {
    throw new AppError(
      400,
      'La secuencia marca esta actividad como diagnóstica sin ponderación. Consérvala en la secuencia; no la conviertas en una nota.',
      'DIAGNOSTIC_NOT_GRADED',
    );
  }
}
/** Cada revisión de libreta vale lo mismo que en el plan: el cálculo del período cuenta con eso. */
function assertNotebookMaximum(target: EvaluationPlan, maxPoints: number) {
  const expected = target.categories.find((item) => item.key === 'notebook')?.dailyMax ?? 2;
  if (maxPoints !== expected)
    throw new AppError(
      400,
      `Cada revisión de libreta vale ${plural(expected, 'punto')} en el plan de ${target.period}. Usa ese valor o cámbialo en Configurar períodos.`,
    );
}
function validateInstrumentCriteria(
  mode: ScoringMethod,
  criteria: RubricCriterion[],
  activityMaximum: number,
) {
  if (mode === 'points') {
    if (criteria.length)
      throw new AppError(400, 'Los puntos directos no utilizan criterios por niveles.');
    return;
  }
  if (!criteria.length)
    throw new AppError(400, 'Añade al menos un criterio para este instrumento.');
  if (
    (mode === 'checklist' || mode === 'scale') &&
    round(rubricMaximum(criteria)) !== round(activityMaximum)
  )
    throw new AppError(
      400,
      `Los criterios deben sumar ${activityMaximum} puntos; ahora suman ${rubricMaximum(criteria)}.`,
    );
  if (
    mode === 'checklist' &&
    criteria.some(
      (criterion) =>
        criterion.levels.length !== 2 ||
        criterion.levels[0]?.points !== 0 ||
        criterion.levels[1]?.points !== 1,
    )
  )
    throw new AppError(
      400,
      'Cada criterio de la lista de cotejo debe tener las opciones no logrado (0) y logrado (1).',
    );
  if (
    mode === 'scale' &&
    criteria.some((criterion) =>
      criterion.levels.some(
        (level, index) => index > 0 && level.points <= criterion.levels[index - 1]!.points,
      ),
    )
  )
    throw new AppError(400, 'Los puntajes de la escala deben aumentar en cada nivel.');
  if (
    mode === 'rubric' &&
    criteria.some((criterion) => criterion.levels.some((level) => !level.description?.trim()))
  )
    throw new AppError(400, 'Completa el descriptor de cada nivel de la rúbrica.');
}

/** Checks the method against the rules of each course the activity belongs to. */
async function requireAllowedMethod(
  service: RegistroService,
  ownerId: string,
  method: ScoringMethod,
  courseIds: readonly string[],
  tx: DBAdapter = service.db,
) {
  for (const courseId of new Set(courseIds)) {
    const profile = await service.resolveEvaluationProfile(ownerId, courseId, tx);
    if (isMethodAllowed(profile.config, method)) continue;
    const what =
      method === 'rubric'
        ? 'la calificación por competencias'
        : method === 'points'
          ? 'los puntos directos'
          : METHOD_LABELS[method].toLowerCase();
    throw new AppError(
      400,
      profile.source === 'course'
        ? `Las reglas de evaluación de ${await service.courseCodeLabel(ownerId, courseId, tx)} no usan ${what}. Esas reglas siguen el nivel MINERD del curso (Cursos › Configurar cursos).`
        : `Tu perfil de evaluación no usa ${what}. Cámbialo en Plan de evaluación si lo necesitas.`,
      'METHOD_NOT_ALLOWED',
    );
  }
}

/**
 * Checks quick capture against the course the request works on: the one it names, or the one
 * its quick-grade matrix belongs to. Without either, the account profile applies.
 */
export async function requireQuickCapture(
  service: RegistroService,
  ownerId: string,
  kind: 'matrix' | 'categoryNotes',
  target: { courseId?: unknown; batchId?: unknown } | null = null,
) {
  let courseId: string | null = null;
  if (typeof target?.courseId === 'string' && uid.safeParse(target.courseId).success)
    courseId = target.courseId;
  else if (typeof target?.batchId === 'string' && uid.safeParse(target.batchId).success) {
    const batch = (
      await service.db.query(
        'SELECT course_id FROM quick_grade_batches WHERE owner_id=$1 AND id=$2',
        [ownerId, target.batchId],
      )
    ).rows[0];
    courseId = batch ? str(batch.course_id) : null;
  }
  const profile = await service.resolveEvaluationProfile(ownerId, courseId);
  if (profile.config.quickCapture[kind]) return;
  const what = kind === 'matrix' ? 'la captura directa' : 'la nota directa por categoría';
  throw new AppError(
    400,
    profile.source === 'course' && courseId
      ? `Las reglas de evaluación de ${await service.courseCodeLabel(ownerId, courseId)} no usan ${what}. Esas reglas siguen el nivel MINERD del curso (Cursos › Configurar cursos).`
      : `Tu perfil de evaluación no usa ${what}. Actívala en Plan de evaluación si la necesitas.`,
    'QUICK_CAPTURE_DISABLED',
  );
}

export async function createActivity(
  service: RegistroService,
  ownerId: string,
  input: ActivityInput,
): Promise<Activity> {
  const v = parse(activitySchema, input);
  requireDate(v.date);
  await service.ensureOwner(ownerId);
  const mode = v.scoringMode ?? 'points',
    criteria = v.rubric ?? [];
  if (mode === 'points' && criteria.length)
    throw new AppError(400, 'Los puntos directos no utilizan criterios por niveles.');
  await requireAllowedMethod(service, ownerId, mode, [v.courseId]);
  const create = async (tx: DBAdapter) => {
    await service.requireCourse(ownerId, v.courseId, tx);
    const current = await service.currentPlan(ownerId, tx);
    const targetPeriod = v.period ?? current.period;
    await service.assertCourseEditable(tx, ownerId, v.courseId, targetPeriod);
    const targetPlan =
      targetPeriod === current.period
        ? current
        : await service.planForPeriod(ownerId, targetPeriod, tx);
    const sequence = (await service.curriculumSequence(ownerId, tx)) ?? targetPlan.sequence;
    const linkedSequenceActivity = findLinkedSequenceActivity(
      sequence,
      v.sequenceActivityId,
      v.sequenceCode,
      targetPeriod,
    );
    if (v.sequenceActivityId && !linkedSequenceActivity)
      throw new AppError(
        400,
        'El vínculo no coincide con una actividad de la secuencia revisada. Actualiza la secuencia y vuelve a elegir el tema.',
        'SEQUENCE_LINK_NOT_FOUND',
      );
    rejectUnscoredDiagnostic(linkedSequenceActivity);
    if (v.category === 'notebook' && (v.date < targetPlan.startDate || v.date > targetPlan.endDate))
      throw new AppError(
        400,
        'La revisión diaria de libreta debe corresponder a una sesión del período.',
      );
    const categoryCompetency =
      targetPlan.categories.find((c) => c.key === v.category)?.competency ?? null;
    const activityCompetency = v.competency ?? categoryCompetency ?? defaultForCategory(v.category);
    const preparedCriteria = criteria.map((c) => ({
      ...c,
      ...(mode === 'rubric' ? { competency: c.competency ?? activityCompetency } : {}),
      weight: c.weight ?? 1,
    }));
    if (mode === 'rubric' && preparedCriteria.length) {
      rubricMaximum(preparedCriteria);
      if (preparedCriteria.some((c) => !c.competency))
        throw new AppError(
          400,
          'Asigna cada criterio a una competencia antes de guardar la rúbrica.',
        );
      validateInstrumentCriteria(mode, preparedCriteria, v.maxPoints);
    }
    if ((mode === 'checklist' || mode === 'scale') && preparedCriteria.length)
      validateInstrumentCriteria(mode, preparedCriteria, v.maxPoints);
    if (mode === 'points' && !activityCompetency)
      throw new AppError(400, 'Asigna una competencia a esta actividad de puntos directos.');
    if (
      v.category === 'notebook' &&
      (
        await tx.query(
          "SELECT id FROM activities WHERE owner_id=$1 AND course_id=$2 AND category='notebook' AND activity_date=$3 AND block=$4",
          [ownerId, v.courseId, v.date, v.block ?? 1],
        )
      ).rows.length
    )
      throw new AppError(409, 'Ya existe una revisión diaria de libreta para esta fecha y bloque.');
    if (v.category === 'notebook') assertNotebookMaximum(targetPlan, v.maxPoints);
    let coursePlan: Row | undefined;
    if (v.coursePlanId) {
      coursePlan = (
        await tx.query(
          'SELECT id,sequence_activity_id,assessment_period,assessment_category,activity_id,revision FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2 AND id=$3 AND active=true FOR UPDATE',
          [ownerId, v.courseId, v.coursePlanId],
        )
      ).rows[0];
      if (!coursePlan)
        throw new AppError(
          404,
          'No se encontró el plan de clase de este curso.',
          'COURSE_PLAN_NOT_FOUND',
        );
      if (
        str(coursePlan.sequence_activity_id) !== (v.sequenceActivityId ?? '') ||
        str(coursePlan.assessment_period) !== targetPeriod
      )
        throw new AppError(
          409,
          'El contenido o período de nota cambió en el plan del curso. Actualízalo antes de crear la evaluación.',
          'COURSE_PLAN_CHANGED',
        );
      if (coursePlan.activity_id)
        throw new AppError(
          409,
          'Este plan ya tiene una evaluación vinculada. Ábrela desde Cursos para continuar.',
          'COURSE_PLAN_ALREADY_LINKED',
        );
    }
    const id = randomUUID();
    await tx.query(
      'INSERT INTO activities(id,owner_id,course_id,shared_id,period,category,title,activity_date,block,max_points,scoring_mode,rubric,description,sequence_code,sequence_activity_id,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading) VALUES($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)',
      [
        id,
        ownerId,
        v.courseId,
        targetPeriod,
        v.category,
        v.title,
        v.date,
        v.block ?? 1,
        v.maxPoints,
        mode,
        JSON.stringify(preparedCriteria),
        v.description ?? '',
        linkedSequenceActivity?.code ?? v.sequenceCode ?? '',
        linkedSequenceActivity?.id ?? null,
        plannedPeriodForEvaluation(sequence, linkedSequenceActivity, targetPeriod),
        v.evidence ?? '',
        v.instrument ?? '',
        v.purpose ?? '',
        activityCompetency ?? '',
        v.indicator ?? '',
        v.activeForGrading,
      ],
    );
    if (coursePlan) {
      const revision = Number(coursePlan.revision) + 1;
      await tx.query(
        'UPDATE course_sequence_plans SET activity_id=$4,assessment_category=$5,assessment_method=$6,revision=$7,updated_at=now() WHERE owner_id=$1 AND course_id=$2 AND id=$3',
        [ownerId, v.courseId, str(coursePlan.id), id, v.category, mode, revision],
      );
      await service.log(
        tx,
        ownerId,
        'course.sequence-plan.evaluation-linked',
        str(coursePlan.id),
        coursePlan,
        {
          activityId: id,
          period: targetPeriod,
          assessmentCategory: v.category,
          assessmentMethod: mode,
          revision,
        },
      );
    }
    await service.persistActivityCriteria(ownerId, id, preparedCriteria, tx);
    const result = await service.activityWithCriteria(
      ownerId,
      (
        await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
          ownerId,
          id,
        ])
      ).rows[0],
      tx,
    );
    await service.log(tx, ownerId, 'activity.created', id, null, result);
    return result;
  };
  if (!v.requestId) return service.db.transaction(create);
  const receipt = await service.operation(
    ownerId,
    v.requestId,
    { operation: 'activity.create', ...v },
    async (tx, operationId) => {
      const a = await create(tx);
      return {
        requestId: v.requestId!,
        operationId,
        savedRows: 1,
        revision: a.revision,
        entityId: a.id,
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    },
  );
  return (await service.gradesView(ownerId, receipt.entityId, service.db)).activity;
}

export async function createSharedActivity(
  service: RegistroService,
  ownerId: string,
  input: SharedActivityInput,
): Promise<Activity[]> {
  const v = parse(sharedActivitySchema, input);
  if (new Set(v.courseIds).size !== v.courseIds.length)
    throw new AppError(400, 'La actividad común repite un curso.');
  requireDate(v.activity.date);
  await service.ensureOwner(ownerId);
  const first = parse(activitySchema, { ...v.activity, courseId: v.courseIds[0] });
  const mode = first.scoringMode ?? 'points',
    criteria = first.rubric ?? [];
  if (mode !== 'rubric' && criteria.length)
    throw new AppError(400, 'Una actividad de puntos directos no utiliza criterios de rúbrica.');
  await requireAllowedMethod(service, ownerId, mode, v.courseIds);
  const sharedId = randomUUID();
  const receipt = await service.operation(
    ownerId,
    first.requestId!,
    { operation: 'activity.create.shared', courseIds: v.courseIds, activity: first },
    async (tx, operationId) => {
      const current = await service.currentPlan(ownerId, tx);
      const sequence = (await service.curriculumSequence(ownerId, tx)) ?? current.sequence;
      const linkedSequenceActivity = findLinkedSequenceActivity(
        sequence,
        first.sequenceActivityId,
        first.sequenceCode,
        current.period,
      );
      if (first.sequenceActivityId && !linkedSequenceActivity)
        throw new AppError(
          400,
          'El vínculo no coincide con una actividad de la secuencia revisada. Actualiza la secuencia y vuelve a elegir el tema.',
          'SEQUENCE_LINK_NOT_FOUND',
        );
      rejectUnscoredDiagnostic(linkedSequenceActivity);
      if (
        first.category === 'notebook' &&
        (first.date < current.startDate || first.date > current.endDate)
      )
        throw new AppError(
          400,
          'La revisión diaria de libreta debe corresponder a una sesión del período.',
        );
      for (const courseId of v.courseIds) await service.requireCourse(ownerId, courseId, tx);
      const categoryCompetency =
        current.categories.find((c) => c.key === first.category)?.competency ?? null;
      const activityCompetency =
        first.competency ?? categoryCompetency ?? defaultForCategory(first.category);
      const preparedCriteria = criteria.map((c) => ({
        ...c,
        ...(mode === 'rubric' ? { competency: c.competency ?? activityCompetency } : {}),
        weight: c.weight ?? 1,
      }));
      if (mode === 'rubric' && preparedCriteria.length) {
        rubricMaximum(preparedCriteria);
        if (preparedCriteria.some((c) => !c.competency))
          throw new AppError(
            400,
            'Asigna cada criterio a una competencia antes de guardar la rúbrica.',
          );
        validateInstrumentCriteria(mode, preparedCriteria, first.maxPoints);
      }
      if ((mode === 'checklist' || mode === 'scale') && preparedCriteria.length)
        validateInstrumentCriteria(mode, preparedCriteria, first.maxPoints);
      if (mode === 'points' && !activityCompetency)
        throw new AppError(400, 'Asigna una competencia a esta actividad de puntos directos.');
      if (first.category === 'notebook') assertNotebookMaximum(current, first.maxPoints);
      for (const courseId of v.courseIds) {
        if (
          first.category === 'notebook' &&
          (
            await tx.query(
              "SELECT id FROM activities WHERE owner_id=$1 AND course_id=$2 AND category='notebook' AND activity_date=$3 AND block=$4",
              [ownerId, courseId, first.date, first.block ?? 1],
            )
          ).rows.length
        )
          throw new AppError(
            409,
            `Ya existe una revisión diaria de libreta para ${courseId} en esta fecha y bloque.`,
          );
        const id = randomUUID();
        await tx.query(
          'INSERT INTO activities(id,owner_id,course_id,shared_id,period,category,title,activity_date,block,max_points,scoring_mode,rubric,description,sequence_code,sequence_activity_id,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)',
          [
            id,
            ownerId,
            courseId,
            sharedId,
            current.period,
            first.category,
            first.title,
            first.date,
            first.block ?? 1,
            first.maxPoints,
            mode,
            JSON.stringify(preparedCriteria),
            first.description ?? '',
            linkedSequenceActivity?.code ?? first.sequenceCode ?? '',
            linkedSequenceActivity?.id ?? null,
            plannedPeriodForEvaluation(sequence, linkedSequenceActivity, current.period),
            first.evidence ?? '',
            first.instrument ?? '',
            first.purpose ?? '',
            activityCompetency ?? '',
            first.indicator ?? '',
            first.activeForGrading,
          ],
        );
        await service.persistActivityCriteria(ownerId, id, preparedCriteria, tx);
        const created = await service.activityWithCriteria(
          ownerId,
          (
            await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
              ownerId,
              id,
            ])
          ).rows[0],
          tx,
        );
        await service.log(tx, ownerId, 'activity.created.shared', id, null, created);
      }
      return {
        requestId: first.requestId!,
        operationId,
        savedRows: v.courseIds.length,
        revision: 0,
        entityId: sharedId,
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    },
  );
  const result = await service.db.query(
    `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND shared_id=$2 ORDER BY course_id`,
    [ownerId, receipt.entityId],
  );
  return Promise.all(result.rows.map((row) => service.activityWithCriteria(ownerId, row)));
}

export async function configureActivityEvaluation(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<Activity[]> {
  const value = parse(activityEvaluationSchema, input);
  await service.ensureOwner(ownerId);
  const receipt = await service.operation(
    ownerId,
    value.requestId,
    { operation: 'activity.evaluation.configure', ...value },
    async (tx, operationId) => {
      const result = await tx.query(
        `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE`,
        [ownerId, value.activityId],
      );
      if (!result.rows.length)
        throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
      const current = await service.activityWithCriteria(ownerId, result.rows[0], tx);
      if (current.revision !== value.revision)
        throw new AppError(
          409,
          'La actividad cambió desde que abriste esta configuración. Recarga y vuelve a revisarla.',
          'STALE_REVISION',
        );
      if (current.gradingStarted)
        throw new AppError(
          409,
          'La actividad ya comenzó a calificarse. Su instrumento y criterios quedaron bloqueados; crea otra actividad para usar un método distinto.',
          'ACTIVITY_GRADING_STARTED',
        );
      // Keep the entire scoring setup stable once the first student has been assessed.
      if (value.scoringMode !== current.scoringMode)
        await requireAllowedMethod(service, ownerId, value.scoringMode, [current.courseId], tx);
      const linkedRows = current.sharedId
        ? (
            await tx.query(
              'SELECT id FROM activities WHERE owner_id=$1 AND shared_id=$2 FOR UPDATE',
              [ownerId, current.sharedId],
            )
          ).rows
        : [{ id: current.id }];
      const linkedIds = linkedRows.map((row) => str(row.id));
      const requestedIds = [...new Set(value.applyToActivityIds)];
      if (requestedIds.includes(current.id))
        throw new AppError(
          400,
          'El curso actual ya está incluido; no lo repitas en la lista de cursos vinculados.',
        );
      if (requestedIds.some((id) => !linkedIds.includes(id)))
        throw new AppError(
          400,
          'Solo puedes copiar la valoración a las copias de esta actividad que pertenecen a tu registro.',
        );
      const ids = [current.id, ...requestedIds];
      // Copies in other courses follow their own course rules when their method changes.
      const changingCourseIds = (
        await tx.query(
          'SELECT DISTINCT course_id FROM activities WHERE owner_id=$1 AND id = ANY($2::uuid[]) AND scoring_mode<>$3',
          [ownerId, requestedIds, value.scoringMode],
        )
      ).rows.map((row) => str(row.course_id));
      await requireAllowedMethod(service, ownerId, value.scoringMode, changingCourseIds, tx);
      const existingGrades = await tx.query(
        "SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id = ANY($2::uuid[]) AND (score IS NOT NULL OR (jsonb_typeof(criterion_levels)='object' AND criterion_levels<>'{}'::jsonb)) LIMIT 1",
        [ownerId, ids],
      );
      if (existingGrades.rows.length)
        throw new AppError(
          409,
          'La actividad ya comenzó a calificarse. Su instrumento y criterios quedaron bloqueados; crea otra actividad para usar un método distinto.',
          'ACTIVITY_GRADING_STARTED',
        );
      const planForActivity = await service.planForPeriod(ownerId, current.period, tx);
      const globalSequence = await service.curriculumSequence(ownerId, tx);
      const sourceSequence = globalSequence ?? planForActivity.sequence;
      const useSequence = Boolean(sourceSequence?.reviewed);
      const plannedIndicators = useSequence ? sourceSequence!.indicators : [];
      const linkedSequenceActivity = useSequence
        ? findLinkedSequenceActivity(
            sourceSequence,
            current.sequenceActivityId,
            current.sequenceCode,
            current.sequencePlannedPeriod ?? current.period,
          )
        : null;
      if (!useSequence && (current.sequenceActivityId || current.sequenceCode))
        throw new AppError(
          409,
          'Esta actividad está vinculada a una secuencia. Revísala antes de modificar su valoración.',
          'SEQUENCE_NOT_REVIEWED',
        );
      const indicatorById = new Map(plannedIndicators.map((item) => [item.id, item]));
      const manualById = new Map(value.manualIndicators.map((item) => [item.id, item]));
      if (
        new Set(value.manualIndicators.map((item) => item.id)).size !==
        value.manualIndicators.length
      )
        throw new AppError(400, 'Un indicador manual aparece más de una vez.');
      const allocationIds = new Set<string>();
      let allocationTotal = 0;
      const allocations: ActivityIndicatorPoint[] = value.indicatorPoints.map((item) => {
        if (allocationIds.has(item.indicatorId))
          throw new AppError(400, 'Un indicador aparece más de una vez en el reparto.');
        allocationIds.add(item.indicatorId);
        const planned = useSequence
          ? indicatorById.get(item.indicatorId)
          : manualById.get(item.indicatorId);
        if (!planned)
          throw new AppError(
            400,
            useSequence
              ? 'Cada indicador debe pertenecer a la secuencia revisada del período activo.'
              : 'Define el indicador y su competencia en esta actividad manual.',
          );
        if (!planned.competency)
          throw new AppError(
            400,
            `Asigna una competencia al indicador “${planned.code || planned.label}” antes de calificar actividades.`,
          );
        allocationTotal += item.points;
        return {
          indicatorId: planned.id,
          code: planned.code,
          label: planned.label,
          competency: planned.competency,
          points: round(item.points),
        };
      });
      if (
        (value.scoringMode === 'checklist' || value.scoringMode === 'scale') &&
        (allocations.length > 0 || value.manualIndicators.length > 0)
      )
        throw new AppError(
          400,
          'Solo la rúbrica por competencias utiliza indicadores y reparto por competencia.',
        );
      if (value.scoringMode === 'rubric' && !allocations.length)
        throw new AppError(400, 'Selecciona al menos un indicador para la rúbrica.');
      if (
        linkedSequenceActivity?.indicatorIds.length &&
        allocations.some((item) => !linkedSequenceActivity.indicatorIds.includes(item.indicatorId))
      )
        throw new AppError(
          400,
          'La actividad solo puede recibir puntos de indicadores vinculados a su clase de la secuencia.',
        );
      if (allocations.length && round(allocationTotal) !== round(current.maxPoints))
        throw new AppError(
          400,
          `Los puntos asignados a indicadores deben sumar ${current.maxPoints}; ahora suman ${round(allocationTotal)}.`,
        );
      let rubric: RubricCriterion[] = [];
      let catalog = new Map<string, EvaluationCriterion>();
      if (value.scoringMode === 'rubric') {
        if (!value.rubric.length)
          throw new AppError(400, 'Selecciona al menos un criterio para valorar la actividad.');
        const rubricIds = new Set<string>();
        const catalogRows = await service.evaluationCriteria(ownerId, tx);
        catalog = new Map(catalogRows.map((item) => [item.id, item]));
        const sourceInstrument = linkedSequenceActivity?.assessmentInstrument;
        const activityCriterionPrefix = `activity:${current.sharedId ?? current.id}:`;
        rubric = value.rubric.map((item) => {
          if (rubricIds.has(item.id))
            throw new AppError(400, 'No repitas un criterio en la misma rúbrica.');
          rubricIds.add(item.id);
          const sourcePrefix = linkedSequenceActivity
            ? `sequence:${linkedSequenceActivity.id}:`
            : null;
          const sourceIndex =
            sourcePrefix && item.id.startsWith(sourcePrefix)
              ? Number(item.id.slice(sourcePrefix.length)) - 1
              : -1;
          const isSourceCriterion = sourceIndex >= 0;
          const isActivityCriterion = item.id.startsWith(activityCriterionPrefix);
          if (item.id.startsWith('activity:') && !isActivityCriterion)
            throw new AppError(400, 'El criterio local no pertenece a esta actividad.');
          if (item.id.startsWith('sequence:') && !isSourceCriterion)
            throw new AppError(
              400,
              'El criterio importado no pertenece al instrumento de la secuencia vinculada.',
            );
          if (isSourceCriterion) {
            const expectedLabel = sourceInstrument?.criteria[sourceIndex];
            if (
              !sourceInstrument?.scored ||
              sourceInstrument.kind === 'checklist' ||
              !expectedLabel
            )
              throw new AppError(
                400,
                'Este criterio no pertenece a un instrumento puntuable de la secuencia revisada.',
              );
          } else if (!isActivityCriterion && !catalog.has(item.id))
            throw new AppError(
              400,
              `El criterio “${item.label}” ya no está en el catálogo activo. Actualiza la selección antes de guardar.`,
            );
          const allocation = allocations.find((row) => row.indicatorId === item.indicatorId);
          if (!allocation)
            throw new AppError(
              400,
              `El criterio “${item.label}” debe vincularse con uno de los indicadores asignados.`,
            );
          const catalogCriterion = catalog.get(item.id);
          const currentLabel =
            isSourceCriterion || isActivityCriterion ? item.label : catalogCriterion!.label;
          const currentLevels = isSourceCriterion
            ? item.levels
            : isActivityCriterion
              ? item.levels
              : catalogCriterion!.levels;
          if (currentLevels.some((level) => !level.description?.trim()))
            throw new AppError(400, 'Completa los descriptores de cada nivel.');
          return {
            ...item,
            label: currentLabel,
            indicator: allocation.label,
            competency: allocation.competency,
            weight: item.weight ?? 1,
            levels: currentLevels.map((level) => ({
              ...level,
              label: level.label.trim(),
              description: level.description?.trim() ?? '',
            })),
          };
        });
        const rubricMaximumValue = rubricMaximum(rubric);
        if (
          rubric.every((item) => item.id.startsWith(activityCriterionPrefix)) &&
          round(rubricMaximumValue) !== round(current.maxPoints)
        )
          throw new AppError(
            400,
            `El valor de los criterios debe sumar ${current.maxPoints} puntos; ahora suma ${rubricMaximumValue}.`,
          );
        for (const allocation of allocations)
          if (!rubric.some((item) => item.indicatorId === allocation.indicatorId))
            throw new AppError(
              400,
              `Añade un criterio que permita valorar el indicador “${allocation.label}”.`,
            );
      } else if (value.scoringMode === 'checklist' || value.scoringMode === 'scale') {
        rubric = value.rubric.map((item) => ({
          id: item.id,
          label: item.label,
          weight: item.weight ?? 1,
          levels: item.levels.map((level) => ({
            label: level.label.trim(),
            points: level.points,
            ...(level.description?.trim() ? { description: level.description.trim() } : {}),
          })),
        }));
        validateInstrumentCriteria(value.scoringMode, rubric, current.maxPoints);
      } else if (value.rubric.length)
        throw new AppError(400, 'Los puntos directos no utilizan criterios por niveles.');
      const instrument = value.instrument.trim() || METHOD_LABELS[value.scoringMode];
      const affectedRows = current.sharedId
        ? (
            await tx.query(
              'SELECT id,revision FROM activities WHERE owner_id=$1 AND id = ANY($2::uuid[]) FOR UPDATE',
              [ownerId, ids],
            )
          ).rows
        : [{ id: current.id, revision: current.revision }];
      const revision = current.revision + 1;
      for (const id of ids) {
        const itemRevision =
          Number(affectedRows.find((row) => str(row.id) === id)?.revision ?? current.revision) + 1;
        await tx.query(
          'UPDATE activities SET scoring_mode=$3,rubric=$4::jsonb,indicator_points=$5::jsonb,instrument=$6,revision=$7,evaluation_configured=true,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [
            ownerId,
            id,
            value.scoringMode,
            JSON.stringify(rubric),
            JSON.stringify(allocations),
            instrument,
            itemRevision,
          ],
        );
        await service.persistActivityCriteria(ownerId, id, rubric, tx);
        await service.log(
          tx,
          ownerId,
          'activity.evaluation.configured',
          id,
          {
            scoringMode: current.scoringMode,
            rubric: current.rubric,
            indicatorPoints: current.indicatorPoints,
          },
          {
            scoringMode: value.scoringMode,
            rubric,
            indicatorPoints: allocations,
            instrument,
            revision: itemRevision,
          },
        );
      }
      return {
        requestId: value.requestId,
        operationId,
        savedRows: ids.length,
        revision,
        entityId: current.sharedId ?? current.id,
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    },
  );
  const query =
    receipt.entityId === value.activityId
      ? await service.db.query(
          `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 ORDER BY course_id`,
          [ownerId, value.activityId],
        )
      : await service.db.query(
          `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND shared_id=$2 ORDER BY course_id`,
          [ownerId, receipt.entityId],
        );
  return Promise.all(query.rows.map((row) => service.activityWithCriteria(ownerId, row)));
}

export async function setActivityGradingState(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<Activity> {
  const value = parse(activityGradingStateSchema, input);
  await service.ensureOwner(ownerId);
  const receipt = await service.operation(
    ownerId,
    value.requestId,
    { operation: 'activity.grading-state', ...value },
    async (tx, operationId) => {
      const row = (
        await tx.query(
          `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE`,
          [ownerId, value.activityId],
        )
      ).rows[0];
      if (!row) throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
      const current = await service.activityWithCriteria(ownerId, row, tx);
      if (current.revision !== value.revision)
        throw new AppError(
          409,
          'La actividad cambió desde que la abriste en Actividades. Recarga y vuelve a intentarlo.',
          'STALE_REVISION',
        );
      if (value.active && !isActivityEvaluationReady(current))
        throw new AppError(
          409,
          'Configura primero la forma de evaluación de esta actividad.',
          'EVALUATION_NOT_CONFIGURED',
        );
      if (!value.active && current.activeForGrading) {
        const graded = await tx.query(
          "SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 AND (score IS NOT NULL OR comment<>'' OR (jsonb_typeof(criterion_levels)='object' AND criterion_levels<>'{}'::jsonb)) LIMIT 1",
          [ownerId, current.id],
        );
        if (graded.rows.length)
          throw new AppError(
            409,
            'Esta actividad ya tiene notas. Conserva su inclusión para no ocultarlas de la captura del curso.',
            'ACTIVITY_HAS_GRADES',
          );
      }
      if (current.activeForGrading === value.active)
        return {
          requestId: value.requestId,
          operationId,
          savedRows: 0,
          revision: current.revision,
          entityId: current.id,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      const revision = current.revision + 1;
      await tx.query(
        'UPDATE activities SET active_for_grading=$3,revision=$4,updated_at=now() WHERE owner_id=$1 AND id=$2',
        [ownerId, current.id, value.active, revision],
      );
      const updated = await service.activityWithCriteria(
        ownerId,
        (
          await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
            ownerId,
            current.id,
          ])
        ).rows[0],
        tx,
      );
      await service.log(
        tx,
        ownerId,
        'activity.grading-state.changed',
        current.id,
        current,
        updated,
      );
      return {
        requestId: value.requestId,
        operationId,
        savedRows: 1,
        revision,
        entityId: current.id,
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    },
  );
  return (await service.gradesView(ownerId, receipt.entityId, service.db)).activity;
}

export async function postponeActivity(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<Activity> {
  const schema = z.object({
    activityId: uid,
    newDate: z.string(),
    reason: z
      .string()
      .trim()
      .min(1, 'Escribe brevemente el motivo para postergar la actividad.')
      .max(500),
    applyToShared: z.boolean().optional().default(false),
  });
  const value = parse(schema, input);
  requireDate(value.newDate);
  await service.ensureOwner(ownerId);
  const today = service.today();
  return service.db.transaction(async (tx) => {
    const targetRow = (
      await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
        ownerId,
        value.activityId,
      ])
    ).rows[0];
    if (!targetRow) throw new AppError(404, 'No se encontró la actividad.');
    const target = activity(targetRow);
    const rowsToUpdate =
      value.applyToShared && target.sharedId
        ? (
            await tx.query(
              `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND shared_id=$2`,
              [ownerId, target.sharedId],
            )
          ).rows.map(activity)
        : [target];

    let updatedTarget: Activity = target;
    for (const item of rowsToUpdate) {
      if (item.id !== target.id && (item.gradedCount ?? 0) > 0) continue;
      const baseLog: ActivityScheduleLogEntry[] = item.scheduleLog?.length
        ? [...item.scheduleLog]
        : [
            {
              kind: 'created',
              recordedAt: item.createdAt?.slice(0, 10) || item.date,
              fromDate: null,
              toDate: item.date,
              reason: 'Actividad creada y propuesta',
            },
          ];
      const nextLog: ActivityScheduleLogEntry[] = [
        ...baseLog,
        {
          kind: 'postponed',
          recordedAt: today,
          fromDate: item.date,
          toDate: value.newDate,
          reason: value.reason,
        },
      ];
      await tx.query(
        'UPDATE activities SET activity_date=$3::date,schedule_log=$4::jsonb,revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',
        [ownerId, item.id, value.newDate, JSON.stringify(nextLog)],
      );
      await service.log(
        tx,
        ownerId,
        'activity.postponed',
        item.id,
        { date: item.date },
        { date: value.newDate, reason: value.reason },
      );
      if (item.id === target.id) {
        const refreshed = (
          await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
            ownerId,
            item.id,
          ])
        ).rows[0];
        if (refreshed) updatedTarget = activity(refreshed);
      }
    }
    return updatedTarget;
  });
}
