import {
  COMPETENCY_GROUPS,
  type CompetencyKey,
  type SpecificCompetency,
  type StudentReport,
} from './model';
import type { EvaluationProfileConfig } from './evaluation-profile';
import { round2 as round } from './rounding';

/**
 * Turns a student report into the period grade the teacher's profile asks for.
 * The category calculation stays the source for "weighted_categories"; the
 * other methods read the same graded activities, so no grade is stored twice.
 */
export type ProfileGradeMethod = EvaluationProfileConfig['periodGrade'];

export interface ProfileCompetencyGrade {
  key: CompetencyKey;
  label: string;
  score: number | null;
  evidence: number;
  pending: number;
}
export interface ProfileGrade {
  method: ProfileGradeMethod;
  /** On a 0–100 scale, rounded to 2 decimals; null when nothing is graded yet. */
  score: number | null;
  /** True while some counted evidence is still ungraded. */
  provisional: boolean;
  label: string;
  passing: boolean | null;
  /** El nivel se informa con palabras (Logrado, En proceso, Iniciado), sin nota numérica. */
  qualitative?: true;
  competencies?: ProfileCompetencyGrade[];
  specificCompetencies?: SpecificCompetencyGrade[];
  /** Counted activities of the period that are not assigned to any specific competency yet. */
  unassignedActivities?: number;
}

/**
 * One specific competency in one period, as the official register adds it up:
 * its activities are planned to be worth 100 points together.
 */
export interface SpecificCompetencyGrade {
  id: string;
  code: string;
  label: string;
  /** Points obtained over the points already graded, on a 0–100 scale. */
  score: number | null;
  earned: number;
  gradedPossible: number;
  /** Points of every activity assigned to this competency in the period. */
  planned: number;
  activities: number;
  pending: number;
}

type ReportGrade = StudentReport['grades'][number];
interface Evidence {
  competency: CompetencyKey;
  ratio: number;
  weight: number;
  date: string;
}

/** Grades that count in the period and are not extra points. */
function countedGrades(report: Pick<StudentReport, 'grades'>): ReportGrade[] {
  return report.grades.filter(
    (grade) => grade.included && grade.countedInPeriod !== false && grade.category !== 'extra',
  );
}

export function pointsSumGrade(report: Pick<StudentReport, 'grades'>): {
  score: number | null;
  provisional: boolean;
} {
  const grades = countedGrades(report);
  const graded = grades.filter((grade) => grade.score !== null && grade.maxPoints > 0);
  const possible = graded.reduce((sum, grade) => sum + grade.maxPoints, 0);
  const earned = graded.reduce((sum, grade) => sum + (grade.score ?? 0), 0);
  return {
    score: possible ? round((earned / possible) * 100) : null,
    provisional: graded.length < grades.length,
  };
}

/** One piece of evidence per point activity, and one per rubric criterion. */
function evidenceFrom(grade: ReportGrade): { evidence: Evidence[]; pending: CompetencyKey[] } {
  if (grade.scoringMode === 'rubric' && grade.rubric.length) {
    const evidence: Evidence[] = [];
    const pending: CompetencyKey[] = [];
    for (const criterion of grade.rubric) {
      const competency = criterion.competency ?? grade.competency;
      if (!competency) continue;
      const weight = criterion.weight ?? 1;
      const maximum = Math.max(...criterion.levels.map((level) => level.points)) * weight;
      const index = grade.criterionLevels?.[criterion.id];
      const level = index === undefined || index === null ? undefined : criterion.levels[index];
      if (!level || !maximum) {
        pending.push(competency);
        continue;
      }
      evidence.push({
        competency,
        ratio: (level.points * weight) / maximum,
        weight: maximum,
        date: grade.date,
      });
    }
    return { evidence, pending };
  }
  if (!grade.competency) return { evidence: [], pending: [] };
  if (grade.score === null || !grade.maxPoints)
    return { evidence: [], pending: [grade.competency] };
  return {
    evidence: [
      {
        competency: grade.competency,
        ratio: grade.score / grade.maxPoints,
        weight: grade.maxPoints,
        date: grade.date,
      },
    ],
    pending: [],
  };
}

/** Combines the evidence of one competency; ratios are 0–1 and so is the result. */
export function combineEvidence(
  items: Pick<Evidence, 'ratio' | 'weight' | 'date'>[],
  method: EvaluationProfileConfig['competencyEvidence'],
): number | null {
  if (!items.length) return null;
  const weighted = (list: typeof items) => {
    const total = list.reduce((sum, item) => sum + item.weight, 0);
    return total
      ? list.reduce((sum, item) => sum + item.ratio * item.weight, 0) / total
      : list.reduce((sum, item) => sum + item.ratio, 0) / list.length;
  };
  const ordered = [...items].sort((a, b) => a.date.localeCompare(b.date));
  const lastDate = ordered[ordered.length - 1]!.date;
  const latest = ordered.filter((item) => item.date === lastDate);
  if (method === 'average') return weighted(items);
  if (method === 'highest') return Math.max(...items.map((item) => item.ratio));
  if (method === 'latest') return weighted(latest);
  // Decaying average: the most recent evidence weighs 65 %, everything before it 35 %.
  const earlier = ordered.filter((item) => item.date !== lastDate);
  return earlier.length ? weighted(latest) * 0.65 + weighted(earlier) * 0.35 : weighted(latest);
}

export function competencyGrades(
  report: Pick<StudentReport, 'grades'>,
  method: EvaluationProfileConfig['competencyEvidence'],
): ProfileCompetencyGrade[] {
  const evidence = new Map<CompetencyKey, Evidence[]>();
  const pending = new Map<CompetencyKey, number>();
  for (const grade of countedGrades(report)) {
    const result = evidenceFrom(grade);
    for (const item of result.evidence)
      evidence.set(item.competency, [...(evidence.get(item.competency) ?? []), item]);
    for (const key of result.pending) pending.set(key, (pending.get(key) ?? 0) + 1);
  }
  return COMPETENCY_GROUPS.filter((group) => evidence.has(group.key) || pending.has(group.key)).map(
    (group) => {
      const items = evidence.get(group.key) ?? [];
      const combined = combineEvidence(items, method);
      return {
        key: group.key,
        label: group.label,
        score: combined === null ? null : round(combined * 100),
        evidence: items.length,
        pending: pending.get(group.key) ?? 0,
      };
    },
  );
}

export function specificCompetencyGrades(
  report: Pick<StudentReport, 'grades'>,
  competencies: SpecificCompetency[],
): { grades: SpecificCompetencyGrade[]; unassigned: number } {
  const counted = countedGrades(report);
  const known = new Set(competencies.map((item) => item.id));
  const grades = [...competencies]
    .sort((a, b) => a.position - b.position)
    .map((competency) => {
      const own = counted.filter((grade) => grade.specificCompetencyId === competency.id);
      const graded = own.filter((grade) => grade.score !== null && grade.maxPoints > 0);
      const gradedPossible = round(graded.reduce((sum, grade) => sum + grade.maxPoints, 0));
      const earned = round(graded.reduce((sum, grade) => sum + (grade.score ?? 0), 0));
      return {
        id: competency.id,
        code: competency.code,
        label: competency.label,
        score: gradedPossible ? round((earned / gradedPossible) * 100) : null,
        earned,
        gradedPossible,
        planned: round(own.reduce((sum, grade) => sum + grade.maxPoints, 0)),
        activities: own.length,
        pending: own.length - graded.length,
      };
    });
  return {
    grades,
    unassigned: counted.filter(
      (grade) => !grade.specificCompetencyId || !known.has(grade.specificCompetencyId),
    ).length,
  };
}

export const LEVEL_BANDS = [
  { min: 90, label: 'Superior' },
  { min: 80, label: 'Alto' },
] as const;

export const MINERD_DESEMPENO_BANDS = [
  { min: 90, label: 'Destacado' },
  { min: 80, label: 'Logrado' },
] as const;

export const MINERD_PRIMARIA_DESEMPENO_BANDS = [
  { min: 89, label: 'Destacado' },
  { min: 77, label: 'Logrado' },
] as const;

export type LevelCode = 'L' | 'P' | 'I';
export const LEVEL_NAMES: Record<LevelCode, string> = {
  L: 'Logrado',
  P: 'En proceso',
  I: 'Iniciado',
};
export const levelCode = (score: number): LevelCode =>
  score >= 80 ? 'L' : score >= 50 ? 'P' : 'I';

/** Las competencias que forman la nota, con la clave que las une entre un período y otro. */
export const gradedCompetencies = (
  grade: Pick<ProfileGrade, 'competencies' | 'specificCompetencies'> | undefined,
): { key: string; label: string; score: number | null }[] =>
  grade?.specificCompetencies?.length
    ? grade.specificCompetencies.map((item) => ({
        key: (item.code || item.label).trim().toUpperCase(),
        label: item.code || item.label,
        score: item.score,
      }))
    : (grade?.competencies ?? []).map(({ key, label, score }) => ({ key, label, score }));

/** Expresses a 0–100 grade with the profile's scale. */
export function scaleLabel(
  scale: EvaluationProfileConfig['scale'],
  score: number | null,
): { label: string; passing: boolean | null } {
  if (score === null) return { label: 'Pendiente', passing: null };
  const passing = score >= scale.passingScore;
  if (scale.type === 'minerd_lpi') {
    const code = levelCode(score);
    return { label: `${code} · ${LEVEL_NAMES[code]}`, passing };
  }
  if (scale.type === 'minerd_desempeno') {
    const bands =
      scale.passingScore === 65 ? MINERD_PRIMARIA_DESEMPENO_BANDS : MINERD_DESEMPENO_BANDS;
    const band = bands.find((item) => score >= item.min && item.min >= scale.passingScore);
    return { label: band ? band.label : passing ? 'En proceso' : 'Insuficiente', passing };
  }
  if (scale.type === 'letters_abc') {
    const label = score >= 90 ? 'A' : score >= 80 ? 'B' : passing ? 'C' : 'D';
    return { label, passing };
  }
  if (scale.type === 'levels') {
    const band = LEVEL_BANDS.find((item) => score >= item.min && item.min >= scale.passingScore);
    return { label: band ? band.label : passing ? 'Básico' : 'Bajo', passing };
  }
  return { label: String(round(score)), passing };
}

export function profileGrade(
  config: EvaluationProfileConfig,
  report: Pick<StudentReport, 'grades' | 'total' | 'provisionalTotal'>,
  specificCompetencies: SpecificCompetency[] = [],
): ProfileGrade {
  let score: number | null;
  let provisional: boolean;
  let competencies: ProfileCompetencyGrade[] | undefined;
  let specific: { grades: SpecificCompetencyGrade[]; unassigned: number } | undefined;
  if (config.periodGrade === 'points_sum') {
    ({ score, provisional } = pointsSumGrade(report));
  } else if (config.periodGrade === 'specific_competencies') {
    // Each CE is graded on its own and the period shows their average, as the official register does.
    specific = specificCompetencyGrades(report, specificCompetencies);
    const scored = specific.grades.filter((item) => item.score !== null);
    score = scored.length
      ? round(scored.reduce((sum, item) => sum + item.score!, 0) / scored.length)
      : null;
    provisional =
      !specific.grades.length ||
      specific.grades.some(
        (item) => item.score === null || item.pending > 0 || item.planned !== 100,
      );
  } else if (config.periodGrade === 'by_competency') {
    competencies = competencyGrades(report, config.competencyEvidence);
    const scored = competencies.filter((item) => item.score !== null);
    score = scored.length
      ? round(scored.reduce((sum, item) => sum + item.score!, 0) / scored.length)
      : null;
    provisional = competencies.some((item) => item.pending > 0 || item.score === null);
  } else {
    score = report.total ?? report.provisionalTotal;
    provisional = report.total === null;
  }
  return {
    method: config.periodGrade,
    score,
    provisional,
    ...scaleLabel(config.scale, score),
    ...(config.scale.type === 'minerd_lpi' ? { qualitative: true as const } : {}),
    ...(competencies ? { competencies } : {}),
    ...(specific
      ? { specificCompetencies: specific.grades, unassignedActivities: specific.unassigned }
      : {}),
  };
}

/** True when the profile changes what the teacher sees compared with the category calculation. */
export function profileChangesGrade(config: EvaluationProfileConfig): boolean {
  return config.periodGrade !== 'weighted_categories' || config.scale.type !== 'number_100';
}

/**
 * De dónde sale la nota del período. Manda la primera que exista: las cuatro partes del libro
 * oficial, el cuadro directo del período, el perfil del curso y, por último, el plan por categorías.
 * Con las partes o el cuadro, lo que diga el perfil sobre las actividades solo explica.
 */
export type GradeSource = 'parts' | 'direct' | 'profile' | 'plan';
export function gradeSource(
  report: Pick<StudentReport, 'parts' | 'directEvaluationMode' | 'profileApplies' | 'profileGrade'>,
  useProfileGrade: boolean,
): GradeSource {
  if (report.parts?.length) return 'parts';
  if (report.directEvaluationMode === 'exclusive') return 'direct';
  return (report.profileApplies ?? useProfileGrade) && report.profileGrade ? 'profile' : 'plan';
}

interface GradeRow {
  weightedTotal: number | null;
  finalized: boolean;
  parts?: unknown[];
  profileGrade?: Pick<ProfileGrade, 'method' | 'score' | 'provisional'> | null;
}
/** La misma regla en una fila del libro. Las del cuadro directo llegan sin perfil. */
export const ledgerProfileGrade = <Row extends GradeRow>(row: Row): Row['profileGrade'] =>
  row.parts?.length ? undefined : row.profileGrade;
/** La nota del período de esa fila y si ya no falta nada por calificar. */
export function ledgerGrade(row: GradeRow): { score: number | null; complete: boolean } {
  const grade = ledgerProfileGrade(row);
  return grade
    ? { score: grade.score, complete: grade.score !== null && !grade.provisional }
    : { score: row.weightedTotal, complete: row.finalized };
}

/** Por competencias, la nota promedia lo evaluado; las demás suman puntos hasta completarse. */
export const averagesEvaluated = (method: ProfileGradeMethod) =>
  method === 'specific_competencies' || method === 'by_competency';

/**
 * The period grade to compare with the passing score, or null while it is only a partial sum.
 * Category and point totals grow as activities are graded, so before the period is complete a
 * low total means "not graded yet", not "failing". Competency grades average what was already
 * assessed, so they can be compared at any time.
 */
export function comparablePeriodScore(row: GradeRow): number | null {
  const grade = ledgerProfileGrade(row);
  if (grade) {
    if (averagesEvaluated(grade.method)) return grade.score;
    return grade.provisional ? null : grade.score;
  }
  return row.finalized ? row.weightedTotal : null;
}

export const PERIOD_GRADE_LABELS: Record<ProfileGradeMethod, string> = {
  points_sum: 'Suma de puntos',
  weighted_categories: 'Por categorías con pesos',
  by_competency: 'Por competencias fundamentales',
  specific_competencies: 'Por competencias específicas (CE)',
};

export const EVIDENCE_LABELS: Record<EvaluationProfileConfig['competencyEvidence'], string> = {
  average: 'Promedio (según el valor de cada actividad)',
  latest: 'La más reciente',
  highest: 'La más alta',
  decaying_average: 'Promedio que pesa más lo reciente (65 %)',
};
