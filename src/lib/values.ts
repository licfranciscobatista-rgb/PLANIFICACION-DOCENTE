import type { z } from 'zod';
import { AppError } from './model';

/** Valores que llegan de la base de datos o del navegador, convertidos y comprobados. */
export type Row = Record<string, unknown>;

export const num = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

export const str = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value);

/** Un campo jsonb: PostgreSQL lo entrega ya leído y algunas consultas lo devuelven como texto. */
export const json = <T>(value: unknown, fallback: T): T =>
  value === null || value === undefined
    ? fallback
    : typeof value === 'string'
      ? (JSON.parse(value) as T)
      : (value as T);

/** Los datos de una solicitud según su esquema, o un 400 con el primer motivo. */
export function parse<T>(schema: z.ZodType<T>, value: unknown, prefix = ''): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError(400, prefix + result.error.issues[0]!.message);
  return result.data;
}
