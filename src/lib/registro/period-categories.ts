/** Puntos de cada categoría del plan en un período: exámenes, libreta, valoración diaria… */
import { round } from '../engine';
import type { AttendanceMark, CategoryReport, EvaluationPlan, PeriodSheetResult } from '../model';
import {
  isDailyPart,
  sum,
  type DailyAspect,
  type PeriodEvidence,
  type PeriodGrade,
  type Session,
} from './period-evidence';

type Category = EvaluationPlan['categories'][number];
/** Lo que cambia de una categoría a otra; el resto sale del plan. */
type Result = Omit<CategoryReport, 'key' | 'label' | 'group' | 'weight' | 'observedPercent'>;

const scored = <T extends { score: number | null }>(items: readonly T[]) =>
  items.filter((item) => item.score !== null);
const earnedIn = (grades: readonly PeriodGrade[]) => sum(grades, (grade) => grade.score ?? 0);
const maximumOf = (grades: readonly PeriodGrade[]) => sum(grades, (grade) => grade.maxPoints);
/** Puntos sobre el peso de la categoría; sin nota mientras no haya nada evaluado o sobren puntos. */
const share = (
  earned: number,
  possible: number,
  target: number,
  observed: number,
  weight: number,
) => (observed && target && possible <= target ? round((earned / target) * weight) : null);
const attended = (status: AttendanceMark) => status === 'P' || status === 'T';

/** La nota se escribió directamente en el cuadro del período. */
function fromSheet(
  weight: number,
  columns: PeriodSheetResult['columns'],
  { plan, direct }: PeriodEvidence,
): Result {
  const graded = columns.filter((column) => direct.score(column) !== null);
  const rawEarned = round(sum(columns, (column) => direct.score(column) ?? 0));
  const rawPossible = round(sum(columns, (column) => column.maxPoints));
  const pending = columns.length - graded.length;
  return {
    rawEarned,
    rawPossible,
    expectedRaw: weight,
    graded: graded.length,
    pending,
    denominator: weight,
    points: graded.length ? rawEarned : null,
    observedDenominator: round(sum(graded, (column) => column.maxPoints)),
    planIncomplete: rawPossible !== weight,
    provisional: plan.status !== 'confirmed' || pending > 0 || rawPossible !== weight,
  };
}

interface AspectTotal {
  earned: number;
  possible: number;
  observed: number;
  graded: number;
  pending: number;
  /** Lo que valoró el docente: el cero de una ausencia no es una valoración. */
  assessed: number;
}
/** Un aspecto de la valoración diaria, sumado en las clases del rango elegido. */
function dailyTotal(
  aspect: DailyAspect,
  sessions: readonly Session[],
  defaultMaximum: number,
): AspectTotal {
  const entries = sessions.flatMap((session) => {
    // Un aspecto que no se evaluó en esa clase no cuenta ni a favor ni en contra.
    if (session.skipped.includes(aspect)) return [];
    const max = session.maximums[aspect] ?? defaultMaximum;
    const { status } = session;
    if (status === null || attended(status))
      return [{ score: session.scores[aspect], max, absent: false }];
    // Quien faltó no participó; su conducta, en cambio, no se puede valorar.
    return aspect === 'participation' ? [{ score: 0, max, absent: true }] : [];
  });
  const graded = scored(entries);
  return {
    earned: round(sum(entries, (entry) => entry.score ?? 0)),
    possible: round(sum(entries, (entry) => entry.max)),
    observed: round(sum(entries, (entry) => (entry.score === null ? 0 : entry.max))),
    graded: graded.length,
    pending: entries.length - graded.length,
    assessed: graded.filter((entry) => !entry.absent).length,
  };
}
/** El mismo total cuando el docente escribió una nota directa para todo el período. */
function directTotal(
  columns: PeriodSheetResult['columns'],
  { score }: PeriodEvidence['direct'],
): AspectTotal {
  const graded = columns.filter((column) => score(column) !== null);
  return {
    earned: round(sum(columns, (column) => score(column) ?? 0)),
    possible: round(sum(columns, (column) => column.maxPoints)),
    observed: round(sum(graded, (column) => column.maxPoints)),
    graded: graded.length,
    pending: columns.length - graded.length,
    assessed: graded.length,
  };
}
/** Actividades de participación que se suman a la valoración diaria. */
const participationActivities = ({ grades }: PeriodEvidence) =>
  grades.filter((grade) => grade.category === 'participation' && grade.included);

/** Participación y conducta con su reparto de puntos dentro de la categoría. */
function fromDailyShares(
  { weight, dailyMax }: Category,
  shares: NonNullable<Category['dailyWeights']>,
  evidence: PeriodEvidence,
): Result {
  const { plan, direct, taught, inDailyWindow, open } = evidence;
  const sessions = taught.filter(
    (session) => session.status !== 'R' && inDailyWindow(session.date),
  );
  const daily = (aspect: DailyAspect) => dailyTotal(aspect, sessions, dailyMax ?? 10);
  const participation = direct.participation.length
    ? directTotal(direct.participation, direct)
    : daily('participation');
  const behavior = daily('behavior');
  const discipline = direct.discipline.length
    ? directTotal(direct.discipline, direct)
    : daily('discipline');
  const activities = direct.participation.length ? [] : participationActivities(evidence);
  const graded = scored(activities);
  participation.earned = round(participation.earned + earnedIn(activities));
  participation.possible = round(participation.possible + maximumOf(activities));
  participation.observed = round(participation.observed + maximumOf(graded));
  participation.graded += graded.length;
  participation.assessed += graded.length;
  participation.pending += activities.length - graded.length;

  // Comportamiento y disciplina son un solo aspecto con la suma de sus porcentajes.
  // La nota directa de disciplina del período reemplaza toda la conducta diaria.
  const conduct = direct.discipline.length
    ? discipline
    : {
        earned: round(behavior.earned + discipline.earned),
        possible: round(behavior.possible + discipline.possible),
        observed: round(behavior.observed + discipline.observed),
        assessed: behavior.assessed + discipline.assessed,
      };
  const component = (
    total: Pick<AspectTotal, 'earned' | 'possible'>,
    percentage: number,
    points: number,
  ) => ({
    percentage,
    rawEarned: total.earned,
    rawPossible: total.possible,
    points: total.possible ? round((points * total.earned) / total.possible) : 0,
  });
  const pointsFor = (aspect: DailyAspect) => (weight * shares[aspect]) / 100;
  const dailyBreakdown = {
    participation: component(participation, shares.participation, pointsFor('participation')),
    behavior: component(
      conduct,
      shares.behavior + shares.discipline,
      pointsFor('behavior') + pointsFor('discipline'),
    ),
    discipline: { percentage: 0, rawEarned: 0, rawPossible: 0, points: 0 },
  };
  const observedShare = (total: Pick<AspectTotal, 'earned' | 'observed' | 'assessed'>) =>
    total.assessed && total.observed ? round((total.earned / total.observed) * 100) : null;

  const totals = { participation, behavior, discipline };
  const all = (field: 'earned' | 'possible' | 'observed') =>
    round(participation[field] + behavior[field] + discipline[field]);
  /** Un aspecto sin puntos asignados no deja nada pendiente. */
  const weighted = (field: 'graded' | 'pending') =>
    sum(Object.entries(totals), ([aspect, total]) =>
      shares[aspect as DailyAspect] > 0 ? total[field] : 0,
    );
  const rawPossible = all('possible');
  const pending = weighted('pending');
  return {
    rawEarned: all('earned'),
    rawPossible,
    expectedRaw: rawPossible,
    graded: weighted('graded'),
    pending,
    denominator: rawPossible,
    points: rawPossible
      ? round(dailyBreakdown.participation.points + dailyBreakdown.behavior.points)
      : null,
    observedDenominator: all('observed'),
    planIncomplete: !rawPossible,
    provisional: plan.status !== 'confirmed' || !rawPossible || pending > 0 || open,
    dailyBreakdown,
    dailyObserved: {
      participation: observedShare(participation),
      behavior: observedShare(conduct),
    },
  };
}

/** La libreta calificada con la captura directa. */
function fromQuickNotebook(weight: number, { plan, grades }: PeriodEvidence): Result {
  const activities = grades.filter(
    (grade) => grade.category === 'notebook' && grade.quickCapture && grade.countedInPeriod,
  );
  const graded = scored(activities);
  const rawEarned = round(earnedIn(activities));
  const rawPossible = round(maximumOf(activities));
  const observedDenominator = round(maximumOf(graded));
  const pending = activities.length - graded.length;
  return {
    rawEarned,
    rawPossible,
    expectedRaw: weight,
    graded: graded.length,
    pending,
    denominator: weight,
    points: observedDenominator && rawPossible <= weight ? rawEarned : null,
    observedDenominator,
    planIncomplete: rawPossible !== weight,
    provisional: plan.status !== 'confirmed' || pending > 0 || rawPossible !== weight,
  };
}

/** Una revisión por clase: la libreta o, en los planes sin reparto, el comportamiento. */
function fromEveryClass(category: Category, evidence: PeriodEvidence): Result {
  const { plan, taught, notebookOf } = evidence;
  const notebook = category.key === 'notebook';
  const defaultMaximum = category.dailyMax ?? (notebook ? 2 : 10);
  const reviews = taught
    .filter(({ status }) => status !== 'R' && (notebook || (status !== 'A' && status !== 'E')))
    .map((session) => ({
      score: notebook ? notebookOf(session) : session.scores.behavior,
      max: notebook ? defaultMaximum : (session.maximums.behavior ?? defaultMaximum),
    }));
  const activities = notebook ? [] : participationActivities(evidence);
  const gradedActivities = scored(activities);
  const possible = sum(reviews, (review) => review.max) + maximumOf(activities);
  const rawEarned = round(sum(reviews, (review) => review.score ?? 0) + earnedIn(activities));
  const rawPossible = round(possible);
  const target = category.expectedRaw ?? rawPossible;
  const observedDenominator = round(
    sum(reviews, (review) => (review.score === null ? 0 : review.max)) +
      maximumOf(gradedActivities),
  );
  const graded = scored(reviews).length + gradedActivities.length;
  const pending = reviews.length + activities.length - graded;
  // Sin reparto entre participación y conducta no se sabe cuántos puntos vale cada clase.
  const incomplete = !target || rawPossible !== target || !notebook;
  return {
    rawEarned,
    rawPossible,
    expectedRaw: target,
    graded,
    pending,
    denominator: target,
    points: notebook
      ? share(rawEarned, rawPossible, target, observedDenominator, category.weight)
      : null,
    observedDenominator,
    planIncomplete: incomplete,
    provisional: plan.status !== 'confirmed' || pending > 0 || incomplete,
  };
}

/** Exámenes, tareas y secuencias: la suma de sus actividades. */
function fromActivities(category: Category, { plan, grades }: PeriodEvidence): Result {
  const activities = grades.filter((grade) => grade.category === category.key);
  const graded = scored(activities);
  const rawEarned = round(earnedIn(activities));
  const rawPossible = round(maximumOf(activities));
  const target = category.expectedRaw ?? rawPossible;
  const observedDenominator = round(maximumOf(graded));
  const pending = activities.length - graded.length;
  return {
    rawEarned,
    rawPossible,
    expectedRaw: target,
    graded: graded.length,
    pending,
    denominator: target,
    points: share(rawEarned, rawPossible, target, observedDenominator, category.weight),
    observedDenominator,
    planIncomplete: rawPossible !== target,
    provisional: plan.status !== 'confirmed' || pending > 0 || rawPossible !== target,
  };
}

function resultOf(category: Category, evidence: PeriodEvidence): Result {
  const columns = (evidence.direct.result?.columns ?? []).filter(
    (column) => column.category === category.key && !isDailyPart(column),
  );
  if (columns.length) return fromSheet(category.weight, columns, evidence);
  if (category.key === 'participation' && category.dailyWeights)
    return fromDailyShares(category, category.dailyWeights, evidence);
  if (category.key === 'notebook' && evidence.quickNotebook)
    return fromQuickNotebook(category.weight, evidence);
  return category.key === 'participation' || category.key === 'notebook'
    ? fromEveryClass(category, evidence)
    : fromActivities(category, evidence);
}

export const categoryReports = (evidence: PeriodEvidence): CategoryReport[] =>
  evidence.plan.categories.map((category) => {
    const result = resultOf(category, evidence);
    const { rawEarned, observedDenominator: observed } = result;
    return {
      key: category.key,
      label: category.label,
      group: category.group,
      weight: category.weight,
      ...result,
      observedPercent: observed ? round((rawEarned / observed) * 100) : null,
    };
  });
