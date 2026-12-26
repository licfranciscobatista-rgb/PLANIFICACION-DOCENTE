/** Planes de evaluación de los períodos. */
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readClosedRules } from '../closed-rules';
import { AppError, type EvaluationPlan } from '../model';
import { plan, requireDate, round } from '../engine';
import { json, str } from '../values';
import { normalizedPlan, parse, defaultForCategory, competencyKey, sequenceSchema } from './shared';
import type { RegistroService } from '../service';

const dailyWeightsSchema = z.object({
  participation: z.number().finite().min(0).max(100),
  behavior: z.number().finite().min(0).max(100),
  discipline: z.number().finite().min(0).max(100),
});
const planSchema = z.object({
  period: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  status: z.enum(['provisional', 'confirmed']),
  note: z.string().max(4000),
  categories: z
    .array(
      z.object({
        key: z.enum(['exam', 'participation', 'notebook', 'sequence', 'homework']),
        label: z.string().trim().min(1).max(200),
        group: z.string().trim().min(1).max(100).optional(),
        weight: z.number().finite(),
        expectedRaw: z.number().finite().nullable(),
        dailyMax: z.number().finite().nullable(),
        targetSessions: z.number().int().nullable(),
        competency: competencyKey.nullable().optional(),
        dailyWeights: dailyWeightsSchema.nullable().optional(),
      }),
    )
    .length(5),
  sequence: sequenceSchema.optional(),
});

export async function plansForOwner(
  service: RegistroService,
  ownerId: string,
): Promise<EvaluationPlan[]> {
  const rows = (
    await service.db.query(
      'SELECT config FROM evaluation_plans WHERE owner_id=$1 ORDER BY period',
      [ownerId],
    )
  ).rows;
  return rows.map((row) => normalizedPlan(json(row.config, plan())));
}

/**
 * Planes con los que se calcula un curso, en orden de fecha: los del cierre en cada período
 * cerrado y los vigentes en los demás. Con el año cerrado no se suman los creados después.
 */
export async function coursePlans(
  service: RegistroService,
  ownerId: string,
  courseId: string,
): Promise<EvaluationPlan[]> {
  const [live, closed] = await Promise.all([
    service.plansForOwner(ownerId),
    readClosedRules(service.db, ownerId, courseId),
  ]);
  return live
    .filter((item) => !closed.has('ANUAL') || closed.has(item.period))
    .map((item) => {
      const saved = closed.get(item.period)?.plan;
      return saved ? normalizedPlan(saved) : item;
    })
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.period.localeCompare(b.period));
}

export async function activatePlan(
  service: RegistroService,
  ownerId: string,
  period: string,
): Promise<EvaluationPlan> {
  await service.ensureOwner(ownerId);
  const value = parse(z.string().trim().min(1).max(80), period);
  return service.db.transaction(async (tx) => {
    await tx.query('SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE', [ownerId]);
    const target = await tx.query(
      'SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2',
      [ownerId, value],
    );
    if (!target.rows.length)
      throw new AppError(404, 'Ese período todavía no está guardado.', 'NOT_FOUND');
    const before = await service.currentPlan(ownerId, tx);
    const selected = normalizedPlan(json(target.rows[0].config, plan()));
    if (before.period !== selected.period) {
      await tx.query('UPDATE evaluation_plans SET active=false WHERE owner_id=$1 AND active=true', [
        ownerId,
      ]);
      await tx.query('UPDATE evaluation_plans SET active=true WHERE owner_id=$1 AND period=$2', [
        ownerId,
        value,
      ]);
      await service.log(tx, ownerId, 'plan.activated', value, before, selected);
    }
    return selected;
  });
}

/** Como viaja al navegador y vuelve: sin claves vacías, para poder comparar. */
const asSent = (value: unknown) => JSON.parse(JSON.stringify(value ?? null)) as unknown;

/**
 * Guarda el plan de un período. `base` es el plan que el docente tenía a la vista al editar (null si
 * el período aún no existía): si ya no es el guardado, se avisa en lugar de borrar el otro cambio.
 */
export async function updatePlan(
  service: RegistroService,
  ownerId: string,
  input: EvaluationPlan & { base?: EvaluationPlan | null },
): Promise<EvaluationPlan> {
  const { base } = input ?? {};
  const parsed = parse(planSchema, input);
  input = {
    ...parsed,
    categories: parsed.categories.map((c) => ({
      ...c,
      competency: c.competency ?? defaultForCategory(c.key),
    })) as EvaluationPlan['categories'],
  };
  await service.ensureOwner(ownerId);
  if (
    !input ||
    !/^[\p{L}\p{N} _.-]{1,80}$/u.test(input.period) ||
    !Array.isArray(input.categories) ||
    input.categories.length !== 5 ||
    new Set(input.categories.map((c) => c.key)).size !== 5
  )
    throw new AppError(400, 'El plan requiere un período y sus cinco categorías.');
  requireDate(input.startDate);
  requireDate(input.endDate);
  if (input.startDate > input.endDate)
    throw new AppError(400, 'El período termina antes de empezar.');
  const keys = new Set(plan().categories.map((c) => c.key));
  let total = 0;
  for (const c of input.categories) {
    if (
      !keys.has(c.key) ||
      !c.label?.trim() ||
      !Number.isFinite(c.weight) ||
      c.weight < 0 ||
      c.weight > 100 ||
      (c.expectedRaw !== null && (!Number.isFinite(c.expectedRaw) || c.expectedRaw <= 0)) ||
      (c.dailyMax !== null &&
        (!Number.isFinite(c.dailyMax) || c.dailyMax <= 0 || c.dailyMax > 10000)) ||
      (c.targetSessions !== null && (!Number.isInteger(c.targetSessions) || c.targetSessions < 1))
    )
      throw new AppError(400, 'Revisa pesos, máximos y número de sesiones del plan.');
    if (c.key === 'participation' && c.dailyWeights) {
      const totalShare =
        c.dailyWeights.participation + c.dailyWeights.behavior + c.dailyWeights.discipline;
      if (round(totalShare) !== 100)
        throw new AppError(
          400,
          'La distribución diaria entre participación y comportamiento y disciplina debe sumar 100%.',
        );
    }
    total += c.weight;
  }
  if (round(total) !== 100) throw new AppError(400, 'Los pesos del período deben sumar 100.');
  if (input.status !== 'provisional' && input.status !== 'confirmed')
    throw new AppError(400, 'El estado del plan no es válido.');
  if (
    input.status === 'confirmed' &&
    input.categories.some((c) => c.dailyMax === null && c.expectedRaw === null)
  )
    throw new AppError(
      400,
      'Completa el máximo bruto previsto de cada categoría antes de confirmar el plan.',
    );
  if (
    input.status === 'confirmed' &&
    !input.categories.find((c) => c.key === 'participation')?.dailyWeights
  )
    throw new AppError(
      400,
      'Distribuye los 100% internos entre participación, comportamiento y disciplina antes de confirmar el plan.',
    );
  const categories: EvaluationPlan['categories'] = input.categories.map((c) => ({
    key: c.key,
    label: c.label.trim(),
    ...(c.group ? { group: c.group.trim() } : {}),
    weight: c.weight,
    expectedRaw: c.expectedRaw,
    dailyMax: c.dailyMax,
    targetSessions: c.targetSessions,
    competency: c.competency ?? defaultForCategory(c.key),
    ...(c.key === 'participation' ? { dailyWeights: c.dailyWeights ?? null } : {}),
  }));
  const clean: EvaluationPlan = normalizedPlan({
    period: input.period,
    startDate: input.startDate,
    endDate: input.endDate,
    status: input.status,
    categories,
    note: str(input.note).slice(0, 4000),
    ...(input.sequence ? { sequence: input.sequence } : {}),
  });
  return service.db.transaction(async (tx) => {
    await tx.query('SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE', [ownerId]);
    if (base !== undefined) {
      const { rows } = await tx.query(
        'SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2',
        [ownerId, clean.period],
      );
      const stored = rows[0] ? normalizedPlan(json(rows[0].config, plan())) : null;
      if (!isDeepStrictEqual(asSent(stored), asSent(base)))
        throw new AppError(
          409,
          `El plan de ${clean.period} cambió en otra pestaña o en otro equipo. Actualiza la página y revisa ese cambio antes de guardar el tuyo.`,
          'STALE_PLAN',
        );
    }
    const before = await service.currentPlan(ownerId, tx);
    const saved =
      clean.period !== before.period && clean.note === before.note
        ? {
            ...clean,
            note: `Copia de ${before.period}. Revisa fechas, pesos, máximos y clases previstas antes de registrar notas.`,
          }
        : clean;
    await tx.query('UPDATE evaluation_plans SET active=false WHERE owner_id=$1 AND active=true', [
      ownerId,
    ]);
    await tx.query(
      'INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,true) ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config,active=true,revision=evaluation_plans.revision+1',
      [ownerId, saved.period, JSON.stringify(saved)],
    );
    await service.log(tx, ownerId, 'plan.updated', saved.period, before, saved);
    return saved;
  });
}
