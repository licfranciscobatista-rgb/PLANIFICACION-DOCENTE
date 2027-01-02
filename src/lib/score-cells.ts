import { plural } from './plural';

/**
 * Notas de una tabla que se guardan una por una. Cada una lleva el valor que había cuando la persona
 * empezó a cambiarla: así dos sesiones solo chocan si cambiaron la misma nota.
 */
export interface ScoreCell {
  studentId: string;
  columnId: string;
  before: number | null;
  score: number | null;
}
/** Notas por estudiante y columna. */
export type Scores = Record<string, Record<string, number | null>>;
type Place = Pick<ScoreCell, 'studentId' | 'columnId'>;

export const cellId = ({ studentId, columnId }: Place) => `${studentId}:${columnId}`;
export const scoreAt = (scores: Scores, { studentId, columnId }: Place) =>
  scores[studentId]?.[columnId] ?? null;
export const sameScore = (a: number | null, b: number | null) =>
  a === null || b === null ? a === b : Math.abs(a - b) < 1e-9;
/** Lo que de verdad cambia algo. */
export const realChanges = <T extends ScoreCell>(cells: readonly T[]) =>
  cells.filter((cell) => !sameScore(cell.before, cell.score));

/** Las notas con esas celdas ya escritas. */
export function withCells(
  scores: Scores,
  cells: readonly Pick<ScoreCell, 'studentId' | 'columnId' | 'score'>[],
): Scores {
  const next = { ...scores };
  for (const { studentId, columnId, score } of cells)
    next[studentId] = { ...next[studentId], [columnId]: score };
  return next;
}

/** Dos tandas de cambios en una sola: vale la última nota y el valor que se vio la primera vez. */
export function joinCells(first: readonly ScoreCell[], second: readonly ScoreCell[]) {
  const joined = new Map(first.map((cell) => [cellId(cell), cell]));
  for (const cell of second)
    joined.set(cellId(cell), { ...cell, before: (joined.get(cellId(cell)) ?? cell).before });
  return [...joined.values()];
}

/** Explica qué nota cambió otra sesión mientras esta persona la editaba. */
export const changedElsewhere = (
  student: string,
  column: string,
  now: number | null,
  total: number,
) =>
  `La nota de ${student} en «${column}» cambió en otra sesión: ahora ${now === null ? 'está vacía' : `es ${now}`}.` +
  (total > 1 ? ` Hay ${plural(total - 1, 'nota')} más en el mismo caso.` : '');
