import type { Activity } from './model';

/**
 * Direct-point activities created through the quick workflow are ready at once;
 * other point activities only once their evaluation method was saved (changing
 * whether an activity counts in grades does not configure it).
 * Rubric activities are ready only after both their criteria and indicator
 * allocation have been saved.
 */
export function isActivityEvaluationReady(
  activity: Pick<
    Activity,
    'scoringMode' | 'category' | 'instrument' | 'rubric' | 'indicatorPoints' | 'evaluationConfigured'
  >,
): boolean {
  if (activity.scoringMode === 'rubric') {
    return activity.rubric.length > 0 && activity.indicatorPoints.length > 0;
  }

  if (activity.scoringMode === 'points')
    return (
      activity.category === 'exam' ||
      activity.instrument.trim() === 'Puntaje directo' ||
      activity.evaluationConfigured === true
    );

  return activity.rubric.length > 0 && activity.evaluationConfigured === true;
}
