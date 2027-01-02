import { PERIOD_START, type EvaluationPlan } from './model';
import { RECOVERY_PERIODS } from './recovery';

type PeriodDates = Pick<EvaluationPlan, 'period' | 'startDate' | 'endDate'>;

const order = (period: string) => (RECOVERY_PERIODS as readonly string[]).indexOf(period);
function shift(date: string, days: number) {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** Los otros períodos del año cuyas fechas se cruzan: las clases de esos días contarían en los dos. */
export const overlappingPeriods = (plan: PeriodDates, plans: PeriodDates[]) =>
  order(plan.period) < 0
    ? []
    : plans.filter(
        (other) =>
          order(other.period) >= 0 &&
          other.period !== plan.period &&
          other.startDate <= plan.endDate &&
          plan.startDate <= other.endDate,
      );

/**
 * Fechas para un período que todavía no existe, sin cruzarse con los que ya están. Vacías si no queda
 * lugar: el docente tiene que mover antes las de un período vecino.
 */
export function proposedDates(
  period: string,
  plans: PeriodDates[],
): Pick<PeriodDates, 'startDate' | 'endDate'> {
  const position = order(period);
  const known = plans
    .filter((item) => order(item.period) >= 0 && item.period !== period)
    .sort((a, b) => order(a.period) - order(b.period));
  const before = known.findLast((item) => order(item.period) < position);
  const after = known.find((item) => order(item.period) > position);
  const last = after && shift(after.startDate, -1);
  const startDate = before ? shift(before.endDate, 1) : last && shift(last, -60);
  if (position < 0 || !startDate) return { startDate: '', endDate: '' };
  const from = startDate < PERIOD_START ? PERIOD_START : startDate;
  const to = last ?? shift(from, 60);
  return from <= to ? { startDate: from, endDate: to } : { startDate: '', endDate: '' };
}
