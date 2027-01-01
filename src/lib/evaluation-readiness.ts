import type { Activity } from './model';

/** Con estos instrumentos la nota se escribe directamente: no queda nada por configurar. */
export const DIRECT_INSTRUMENT = {
  points: 'Puntaje directo',
  exam: 'Prueba escrita (calificación directa)',
} as const;
export const isDirectInstrument = (instrument: string) =>
  Object.values<string>(DIRECT_INSTRUMENT).includes(instrument.trim());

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
    'scoringMode' | 'instrument' | 'rubric' | 'indicatorPoints' | 'evaluationConfigured'
  >,
): boolean {
  if (activity.scoringMode === 'rubric') {
    return activity.rubric.length > 0 && activity.indicatorPoints.length > 0;
  }

  if (activity.scoringMode === 'points')
    return isDirectInstrument(activity.instrument) || activity.evaluationConfigured === true;

  return activity.rubric.length > 0 && activity.evaluationConfigured === true;
}
