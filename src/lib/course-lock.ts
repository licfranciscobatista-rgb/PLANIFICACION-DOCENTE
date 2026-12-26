import type { Course } from './model';

/**
 * El período cerrado que protege esa fecha o ese período en el curso; null si se puede editar. Es la
 * misma regla que aplica la base al guardar, para avisar antes de que el docente escriba.
 */
export function lockedPeriod(
  course: Pick<Course, 'closedPeriods' | 'closedRanges'>,
  at: { date: string } | { period: string },
): string | null {
  const closed = course.closedPeriods ?? [];
  if (closed.includes('ANUAL')) return 'ANUAL';
  if ('period' in at) return closed.includes(at.period) ? at.period : null;
  const range = course.closedRanges?.find(
    ({ startDate, endDate }) => at.date >= startDate && at.date <= endDate,
  );
  return range?.period ?? null;
}
