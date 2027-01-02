/** Esquemas, columnas y conversiones que usan varios dominios del registro. */
import { z } from 'zod';
import {
  type Activity,
  type ActivityCategoryKey,
  type ActivityScheduleLogEntry,
  type CompetencyKey,
  COMPETENCY_GROUPS,
  type CourseHeading,
  type EvaluationPlan,
  type RubricCriterion,
  type Student,
} from '../model';
import { plan, round } from '../engine';
import { educationLevelKeySchema } from '../minerd';
import { json, parse as parseInput, str, type Row } from '../values';

/** Una fila de `requireCourse`, como la usan los encabezados de los documentos. */
export function courseHeading(row: Row): CourseHeading {
  const level = educationLevelKeySchema.safeParse(row.education_level);
  return {
    id: str(row.id),
    code: str(row.code),
    name: str(row.name),
    subject: str(row.subject),
    educationLevel: level.success ? level.data : null,
  };
}

export const uid = z.string().uuid();
export const text = z.string().max(4000);
export const competencyKey = z.enum(
  COMPETENCY_GROUPS.map((x) => x.key) as [CompetencyKey, ...CompetencyKey[]],
);
export const rubricLevelSchema = z.object({
  label: z.string().trim().min(1).max(100),
  points: z.number().finite().min(0),
  description: z.string().max(1000).optional(),
});
export const rubricLevelsSchema = z.array(rubricLevelSchema).min(2).max(6);
export const sourceAssessmentSchema = z.object({
  annexNumber: z.number().int().min(1).max(99),
  title: z.string().max(500),
  kind: z.enum(['checklist', 'rubric', 'scale', 'exam_guide']),
  criteria: z.array(z.string().max(1000)).max(100),
  levels: rubricLevelsSchema.or(z.array(rubricLevelSchema).length(0)),
  maxPoints: z.number().finite().nonnegative().max(10000).nullable(),
  scoringNote: z.string().max(2000),
  scored: z.boolean(),
  relatedIndicatorText: z.string().max(2000).optional(),
  relatedCompetencyText: z.string().max(2000).optional(),
});
export const finalAssessmentSchema = z.object({
  title: z.string().max(250),
  period: z.string().max(2),
  internalMaxPoints: z.number().finite().positive().max(10000).nullable(),
  periodPoints: z.number().finite().nonnegative().max(10000).nullable(),
  instrument: sourceAssessmentSchema,
});
export const sequenceActivitySchema = z.object({
  id: z.string().min(1).max(100),
  code: z.string().max(80),
  theme: z.string().max(250),
  title: z.string().trim().max(250),
  lessonType: z
    .enum(['teoria', 'practica', 'ejercicios', 'repaso', 'correcciones', 'actividad_escolar'])
    .nullable(),
  description: z.string().max(4000),
  evidence: z.string().max(1000),
  indicatorIds: z.array(z.string().min(1).max(100)).max(100),
  period: z.string().max(2).optional(),
  evaluationPurpose: z
    .enum(['diagnostica', 'formativa', 'sumativa', 'formativa_sumativa'])
    .nullable()
    .optional(),
  plannedPoints: z.number().finite().nonnegative().max(10000).nullable().optional(),
  plannedPercent: z.number().finite().min(0).max(100).nullable().optional(),
  instrument: z.string().max(1000).optional(),
  evaluationCriteria: z.array(z.string().max(1000)).max(100).optional(),
  feedback: z.string().max(2000).optional(),
  assessmentInstrument: sourceAssessmentSchema.optional(),
});
export const sequenceSchema = z.object({
  source: z.enum(['manual', 'uploaded']),
  sourceName: z.string().max(250),
  sourceText: z.string().max(80000),
  reviewed: z.boolean(),
  planningMode: z.enum(['sequence', 'manual']).optional(),
  activePlanningPeriod: z.enum(['P1', 'P2', 'P3', 'P4']).nullable().optional(),
  periodAssignments: z
    .array(
      z.object({
        activityId: z.string().min(1).max(100),
        period: z.enum(['P1', 'P2', 'P3', 'P4']),
      }),
    )
    .max(1200)
    .optional(),
  activities: z.array(sequenceActivitySchema).max(300),
  indicators: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        code: z.string().max(80),
        label: z.string().trim().max(500),
        competency: competencyKey.nullable(),
      }),
    )
    .max(300),
  finalAssessment: finalAssessmentSchema.optional(),
});
export const parse = <T>(schema: z.ZodType<T>, value: unknown) =>
  parseInput(schema, value, 'Datos inválidos: ');
export function student(r: Row): Student {
  return {
    id: str(r.id),
    courseId: str(r.course_id),
    externalId: str(r.external_id),
    number: Number(r.number),
    name: str(r.name),
    active: Boolean(r.active),
  };
}
export function activity(r: Row): Activity {
  return {
    id: str(r.id),
    courseId: str(r.course_id),
    sharedId: str(r.shared_id) || null,
    period: str(r.period),
    category: r.category as Activity['category'],
    title: str(r.title),
    date: str(r.date),
    createdAt: str(r.created_at) || null,
    block: Number(r.block),
    maxPoints: Number(r.max_points),
    scoringMode: r.scoring_mode as Activity['scoringMode'],
    rubric: json(r.rubric, []),
    indicatorPoints: json(r.indicator_points, []),
    description: str(r.description),
    sequenceCode: str(r.sequence_code),
    sequenceActivityId: str(r.sequence_activity_id) || null,
    sequencePlannedPeriod: str(r.sequence_planned_period) || null,
    evidence: str(r.evidence),
    instrument: str(r.instrument),
    purpose: str(r.activity_purpose),
    competency: (str(r.competency) as CompetencyKey) || null,
    indicator: str(r.indicator),
    activeForGrading: r.active_for_grading === undefined ? true : Boolean(r.active_for_grading),
    quickCapture: Boolean(r.quick_capture),
    evaluationConfigured: Boolean(r.evaluation_configured),
    gradingStarted: Boolean(r.grading_started),
    specificCompetencyId: str(r.specific_competency_id) || null,
    gradedCount: Number(r.graded_count ?? 0),
    scheduleLog: json<ActivityScheduleLogEntry[]>(r.schedule_log, []),
    revision: Number(r.revision),
  };
}
export const activityFields =
  "id,course_id,shared_id,period,category,title,activity_date::text AS date,created_at::text AS created_at,block,max_points,scoring_mode,rubric,indicator_points,description,sequence_code,sequence_activity_id,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading,quick_capture,evaluation_configured,specific_competency_id,schedule_log,revision,EXISTS(SELECT 1 FROM grades g WHERE g.activity_id=activities.id AND (g.score IS NOT NULL OR (jsonb_typeof(g.criterion_levels)='object' AND g.criterion_levels<>'{}'::jsonb))) AS grading_started,(SELECT COUNT(*)::integer FROM grades g WHERE g.activity_id=activities.id AND g.score IS NOT NULL) AS graded_count";
export const defaultCompetency: Record<ActivityCategoryKey, CompetencyKey> = {
  exam: 'logico_matematica',
  participation: 'desarrollo_personal',
  notebook: 'logico_matematica',
  sequence: 'logico_matematica',
  homework: 'logico_matematica',
  extra: 'logico_matematica',
};
export function defaultForCategory(key: ActivityCategoryKey): CompetencyKey {
  return defaultCompetency[key] ?? 'logico_matematica';
}
/** Nota con que nacían las cuentas: hablaba del libro de Matemática del que salió el programa. */
const FORMER_NOTE = /^P2 · configuración del libro de Matemática: .+ reglas reales\.$/;
export function normalizedPlan(value: EvaluationPlan): EvaluationPlan {
  return {
    ...value,
    ...(FORMER_NOTE.test(value.note ?? '') ? { note: plan().note } : {}),
    categories: value.categories.map((c) => ({
      ...c,
      competency: c.competency ?? defaultForCategory(c.key),
    })),
  };
}
/** Suma las partes que ya tienen nota. Si ninguna está calificada, el acumulado queda vacío. */
export function recordedPartsTotal(parts: { points: number | null }[]): number | null {
  const recorded = parts.filter((part) => part.points !== null);
  if (!recorded.length) return null;
  return round(recorded.reduce((sum, part) => sum + part.points!, 0));
}
export function periodSheetWeights(categories: EvaluationPlan['categories']) {
  const weights: Record<string, number> = {};
  for (const category of categories) {
    weights[category.key] = category.weight;
    if (category.key === 'participation' && category.dailyWeights) {
      weights['participation:participation'] =
        (category.weight * category.dailyWeights.participation) / 100;
      // Comportamiento y disciplina forman un solo aspecto de conducta.
      weights['participation:discipline'] =
        (category.weight * (category.dailyWeights.behavior + category.dailyWeights.discipline)) /
        100;
    }
  }
  return weights;
}
export function criterionMaximum(criterion: RubricCriterion) {
  return Math.max(...criterion.levels.map((level) => level.points)) * (criterion.weight ?? 1);
}
export function indicatorRubricRatio(
  rubric: RubricCriterion[],
  levels: Record<string, number> | null,
  indicatorId: string,
) {
  const criteria = rubric.filter((item) => item.indicatorId === indicatorId);
  if (
    !criteria.length ||
    !levels ||
    criteria.some(
      (item) =>
        !Number.isInteger(levels[item.id]) ||
        levels[item.id] < 0 ||
        levels[item.id] >= item.levels.length,
    )
  )
    return null;
  const maximum = criteria.reduce((sum, item) => sum + criterionMaximum(item), 0);
  const earned = criteria.reduce(
    (sum, item) => sum + item.levels[levels[item.id]].points * (item.weight ?? 1),
    0,
  );
  return maximum ? Math.max(0, Math.min(1, earned / maximum)) : null;
}
