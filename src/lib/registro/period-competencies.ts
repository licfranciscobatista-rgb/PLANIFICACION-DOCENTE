/** Logro por competencia fundamental en un período: a qué competencia aporta cada punto registrado. */
import { round } from '../engine';
import { COMPETENCY_GROUPS, type CompetencyKey, type CompetencyScore } from '../model';
import { isDailyPart, sum, type PeriodEvidence, type PeriodGrade } from './period-evidence';
import { indicatorRubricRatio } from './shared';

/** Un aporte a una competencia. Sin `points`, todavía está por evaluarse. */
interface Contribution {
  competency: CompetencyKey | null | undefined;
  points: number | null;
  possible: number;
}

function fromGrade(grade: PeriodGrade): Contribution[] {
  const { score, maxPoints, rubric, criterionLevels } = grade;
  if (grade.indicatorPoints.length)
    return grade.indicatorPoints.map(({ competency, indicatorId, points }) => {
      const ratio =
        grade.scoringMode === 'rubric'
          ? indicatorRubricRatio(rubric, criterionLevels, indicatorId)
          : score === null
            ? null
            : score / maxPoints;
      return {
        competency,
        points: ratio === null ? null : round(ratio * points),
        possible: points,
      };
    });
  if (!rubric.length) return [{ competency: grade.competency, points: score, possible: maxPoints }];
  const best = (criterion: (typeof rubric)[number]) =>
    Math.max(...criterion.levels.map((level) => level.points)) * (criterion.weight ?? 1);
  const maximum = sum(rubric, best);
  return rubric.map((criterion) => {
    const level = criterion.levels[criterionLevels?.[criterion.id] ?? -1];
    const earned = level ? level.points * (criterion.weight ?? 1) : null;
    return {
      competency: criterion.competency ?? grade.competency,
      points: earned === null ? null : maximum ? (maxPoints * earned) / maximum : 0,
      possible: maximum ? (maxPoints * best(criterion)) / maximum : 0,
    };
  });
}

function contributions({ plan, grades, direct, taught, ...evidence }: PeriodEvidence) {
  const categoryOf = (key: string) => plan.categories.find((category) => category.key === key);
  const counted = grades.filter((grade) => grade.countedInPeriod);
  const list = counted.filter((grade) => grade.category !== 'notebook').flatMap(fromGrade);
  const participation = categoryOf('participation');
  for (const column of direct.result?.columns ?? []) {
    if (!column.competency || !column.category || column.category === 'extra') continue;
    const score = direct.score(column);
    const { competency, maxPoints } = column;
    if (isDailyPart(column)) {
      const weights = participation?.dailyWeights;
      const aspect = column.captureKey as 'participation' | 'discipline';
      const possible = weights ? (participation.weight * weights[aspect]) / 100 : 0;
      const points = score === null ? null : round((score / maxPoints) * possible);
      list.push({ competency, points, possible });
    } else list.push({ competency, points: score, possible: maxPoints });
  }
  const notebook = categoryOf('notebook');
  if (notebook && !direct.categories.has('notebook') && !evidence.quickNotebook)
    for (const session of taught)
      if (session.status !== 'R')
        list.push({
          competency: notebook.competency,
          points: evidence.notebookOf(session),
          possible: notebook.dailyMax ?? 2,
        });
  for (const grade of counted)
    if (grade.category === 'notebook' && grade.quickCapture)
      list.push({ competency: grade.competency, points: grade.score, possible: grade.maxPoints });
  if (participation && !direct.categories.has('participation'))
    for (const { status, scores, maximums } of taught)
      if (status !== 'A' && status !== 'E' && status !== 'R')
        list.push({
          competency: participation.competency,
          points: scores.behavior,
          possible: maximums.behavior ?? participation.dailyMax ?? 10,
        });
  return list;
}

export function competencyScores(evidence: PeriodEvidence): CompetencyScore[] {
  const list = contributions(evidence);
  return COMPETENCY_GROUPS.flatMap(({ key, label }) => {
    const own = list.filter((item) => item.competency === key);
    if (!own.length) return [];
    const graded = own.filter((item) => item.points !== null);
    const points = sum(own, (item) => item.points ?? 0);
    const observed = sum(graded, (item) => item.possible);
    return [
      {
        key,
        label,
        points: round(points),
        possible: round(sum(own, (item) => item.possible)),
        percentage: observed ? round((points / observed) * 100) : null,
        graded: graded.length,
        pending: own.length - graded.length,
      },
    ];
  });
}
