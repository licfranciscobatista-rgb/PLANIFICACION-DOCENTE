import type { AttendanceMark } from './model';

/** Estados de asistencia, en el orden y con los nombres del registro diario. */
export const ATTENDANCE_MARKS: [NonNullable<AttendanceMark>, string][] = [
  ['P', 'Presente'],
  ['A', 'Ausente'],
  ['T', 'Tardanza'],
  ['E', 'Excusa'],
  ['R', 'Retiro voluntario'],
];

/** Escala con la que se valoran la participación y el comportamiento de cada clase. */
export const QUALITATIVE_DAILY_LEVELS = [
  { key: 'destacado', short: 'D', label: 'Destacado', ratio: 1 },
  { key: 'adecuado', short: 'A', label: 'Adecuado', ratio: 0.8 },
  { key: 'proceso', short: 'P', label: 'En proceso', ratio: 0.6 },
  { key: 'apoyo', short: 'R', label: 'Requiere apoyo', ratio: 0.3 },
] as const;
export type QualitativeLevel = (typeof QUALITATIVE_DAILY_LEVELS)[number];

export function qualitativeLevelForScore(
  value: number | null | undefined,
  max: number,
): QualitativeLevel | null {
  if (value === null || value === undefined || max <= 0) return null;
  const ratio = value / max;
  if (ratio >= 0.9) return QUALITATIVE_DAILY_LEVELS[0];
  if (ratio >= 0.7) return QUALITATIVE_DAILY_LEVELS[1];
  if (ratio >= 0.45) return QUALITATIVE_DAILY_LEVELS[2];
  return QUALITATIVE_DAILY_LEVELS[3];
}

export function scoreForQualitativeLevel(level: QualitativeLevel, max: number): number {
  return Math.round(max * level.ratio * 10) / 10;
}
