import { createHash } from 'node:crypto';
import {
  AppError,
  AttendanceMark,
  CategoryReport,
  EvaluationPlan,
  PERIOD_END,
  PERIOD_START,
  RubricCriterion,
  SessionStatus,
} from './model';

export function todayInSchool() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santo_Domingo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
export function sessionStatus(
  date: string,
  marks: AttendanceMark[],
  today: string,
  scheduled = true,
): SessionStatus {
  if (marks.some((x) => x !== null && x !== 'R')) return 'impartida';
  if (!scheduled) return 'no_programada';
  return date > today ? 'programada' : 'no_impartida';
}
export function requireDate(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(value + 'T12:00:00Z')) ||
    new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) !== value
  )
    throw new AppError(400, 'La fecha no es válida.');
  if (value < PERIOD_START)
    throw new AppError(
      400,
      `El registro empieza el ${PERIOD_START}. Las fechas posteriores se organizan en períodos configurables.`,
    );
  return value;
}
export function round(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stable(obj[k]))
      .join(',') +
    '}'
  );
}
export function payloadHash(value: unknown) {
  return createHash('sha256').update(stable(value)).digest('hex');
}
export function plan(): EvaluationPlan {
  return {
    period: 'P2',
    startDate: PERIOD_START,
    endDate: PERIOD_END,
    status: 'provisional',
    categories: [
      {
        key: 'exam',
        label: 'Exámenes',
        weight: 35,
        expectedRaw: 35,
        dailyMax: null,
        targetSessions: null,
        competency: 'logico_matematica',
      },
      {
        key: 'sequence',
        label: 'Actividades de secuencia (rúbrica)',
        group: 'Libretas y tareas',
        weight: 20,
        expectedRaw: 85,
        dailyMax: null,
        targetSessions: null,
        competency: 'logico_matematica',
      },
      {
        key: 'notebook',
        label: 'Revisión diaria de libreta',
        group: 'Libretas y tareas',
        weight: 20,
        expectedRaw: null,
        dailyMax: 2,
        targetSessions: null,
        competency: 'logico_matematica',
      },
      {
        key: 'participation',
        label: 'Participación, comportamiento y disciplina',
        weight: 15,
        expectedRaw: null,
        dailyMax: 10,
        targetSessions: null,
        competency: 'desarrollo_personal',
        dailyWeights: null,
      },
      {
        key: 'homework',
        label: 'Prácticas para casa',
        weight: 10,
        expectedRaw: 10,
        dailyMax: null,
        targetSessions: null,
        competency: 'logico_matematica',
      },
    ],
    note: 'P2 · configuración del libro de Matemática: 35 puntos en exámenes (15 + 20), 15 en participación, comportamiento y disciplina, 40 en libretas y tareas (20 por revisión diaria + 20 por actividades de secuencia con rúbrica; máximo bruto de esas rúbricas: 85), y 10 en prácticas para casa. Las dos partes de libretas se resumen juntas. Define el reparto interno de los 15 puntos antes de confirmar el plan. P3 y P4 requieren sus propios planes antes de usarse como reglas reales.',
  };
}
export function rubricMaximum(criteria: RubricCriterion[]) {
  if (!criteria.length || criteria.length > 30)
    throw new AppError(400, 'La rúbrica necesita entre 1 y 30 criterios.');
  const seen = new Set<string>();
  let max = 0;
  for (const c of criteria) {
    if (
      !c.id ||
      !c.label?.trim() ||
      seen.has(c.id) ||
      c.levels?.length < 2 ||
      c.levels.length > 6 ||
      !Number.isFinite(c.weight ?? 1) ||
      (c.weight ?? 1) <= 0
    )
      throw new AppError(
        400,
        'Cada criterio necesita un identificador único, un nombre, un peso positivo y entre 2 y 6 niveles.',
      );
    seen.add(c.id);
    const ps = c.levels.map((l) => l.points);
    if (
      c.levels.some(
        (l) => !l.label?.trim() || !Number.isFinite(l.points) || l.points < 0 || l.points > 10000,
      ) ||
      ps.some((p, i) => i > 0 && p <= ps[i - 1])
    )
      throw new AppError(
        400,
        'Los niveles deben tener nombres y puntuaciones crecientes; el nivel mínimo puede valer 0.',
      );
    max += Math.max(...ps) * (c.weight ?? 1);
  }
  return round(max);
}
export function rubricScore(criteria: RubricCriterion[], levels: Record<string, number>) {
  if (
    Object.keys(levels).length !== criteria.length ||
    criteria.some(
      (c) => !Number.isInteger(levels[c.id]) || levels[c.id] < 0 || levels[c.id] >= c.levels.length,
    )
  )
    throw new AppError(400, 'Selecciona exactamente un nivel disponible para cada criterio.');
  return round(
    criteria.reduce((sum, c) => sum + c.levels[levels[c.id]].points * (c.weight ?? 1), 0),
  );
}
export function fixedCategory(
  key: CategoryReport['key'],
  scores: (number | null)[],
  maxima: number[],
): CategoryReport {
  const c = plan().categories.find((x) => x.key === key)!;
  const rawEarned = round(scores.reduce<number>((n, v) => n + (v ?? 0), 0));
  const rawPossible = round(maxima.reduce((a, b) => a + b, 0));
  const expected = c.expectedRaw,
    observedDenominator = round(
      maxima.reduce((sum, max, i) => sum + (scores[i] === null ? 0 : max), 0),
    );
  return {
    key,
    label: c.label,
    weight: c.weight,
    rawEarned,
    rawPossible,
    expectedRaw: expected,
    graded: scores.filter((x) => x !== null).length,
    pending: scores.filter((x) => x === null).length,
    denominator: expected,
    points:
      observedDenominator && expected && rawPossible <= expected
        ? round((rawEarned / expected) * c.weight)
        : null,
    observedDenominator,
    observedPercent: observedDenominator ? round((rawEarned / observedDenominator) * 100) : null,
    planIncomplete: rawPossible !== expected,
    provisional: true,
  };
}
