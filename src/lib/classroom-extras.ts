import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from './db';
import {
  AppError,
  FAMILY_MESSAGE_CATEGORIES,
  RESOURCE_KINDS,
  type FamilyMessage,
  type FamilyMessageCategory,
  type TeachingResource,
  type TeachingResourceKind,
} from './model';

/**
 * Comunicación con familias y biblioteca de recursos. Cada docente solo ve y cambia lo suyo; las
 * tablas se crean vacías si no existen, igual que la bitácora del estudiante.
 */
export interface ExtrasContext {
  db: DBAdapter;
  ownerId: string;
  readOnly: boolean;
  requireCourse: (courseId: string, tx: DBAdapter) => Promise<void>;
  studentIds: (courseId: string, tx: DBAdapter) => Promise<string[]>;
  log: (
    tx: DBAdapter,
    operation: string,
    entityId: string,
    before: unknown,
    after: unknown,
  ) => Promise<void>;
}

const EXTRAS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS family_messages (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL,
    course_id uuid NOT NULL,
    student_id uuid,
    category text NOT NULL,
    subject text NOT NULL CHECK(length(trim(subject)) BETWEEN 1 AND 200),
    body text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'borrador' CHECK(status IN ('borrador','enviado')),
    channel text NOT NULL DEFAULT '',
    sent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_family_messages_owner ON family_messages(owner_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS teaching_resources (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL,
    course_id uuid,
    title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 200),
    url text NOT NULL CHECK(length(url) BETWEEN 1 AND 2000),
    kind text NOT NULL,
    folder text NOT NULL DEFAULT 'General',
    tags jsonb NOT NULL DEFAULT '[]'::jsonb,
    notes text NOT NULL DEFAULT '',
    favorite boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_teaching_resources_owner ON teaching_resources(owner_id, created_at DESC);
`;

async function ensureTables(ctx: ExtrasContext) {
  if (ctx.readOnly) return;
  await ctx.db.exec(EXTRAS_SCHEMA);
}

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

/* Comunicación con familias */

const messageFields =
  'id, course_id, student_id, category, subject, body, status, channel, sent_at::text AS sent_at, created_at::text AS created_at, updated_at::text AS updated_at';

function messageFromRow(row: Record<string, unknown>): FamilyMessage {
  return {
    id: text(row.id),
    courseId: text(row.course_id),
    studentId: row.student_id ? text(row.student_id) : null,
    category: text(row.category) as FamilyMessageCategory,
    subject: text(row.subject),
    body: text(row.body),
    status: text(row.status) === 'enviado' ? 'enviado' : 'borrador',
    channel: text(row.channel),
    sentAt: row.sent_at ? text(row.sent_at) : null,
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
  };
}

const messageSchema = z.object({
  id: z.string().uuid().optional(),
  courseId: z.string().uuid(),
  studentId: z.string().uuid().nullable(),
  category: z.enum(FAMILY_MESSAGE_CATEGORIES.map((item) => item.id) as [string, ...string[]]),
  subject: z.string().trim().min(1, 'Escribe el asunto del mensaje.').max(200),
  body: z.string().max(6000).default(''),
  status: z.enum(['borrador', 'enviado']).default('borrador'),
  channel: z.string().trim().max(40).default(''),
});

export async function listFamilyMessages(ctx: ExtrasContext): Promise<FamilyMessage[]> {
  await ensureTables(ctx);
  const rows = (
    await ctx.db.query(
      `SELECT ${messageFields} FROM family_messages WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 500`,
      [ctx.ownerId],
    )
  ).rows;
  return rows.map(messageFromRow);
}

export async function saveFamilyMessage(
  ctx: ExtrasContext,
  input: unknown,
): Promise<FamilyMessage> {
  await ensureTables(ctx);
  const result = messageSchema.safeParse(input);
  if (!result.success)
    throw new AppError(400, result.error.issues[0]?.message ?? 'Revisa los datos del mensaje.');
  const value = result.data;
  return ctx.db.transaction(async (tx) => {
    await ctx.requireCourse(value.courseId, tx);
    if (value.studentId && !(await ctx.studentIds(value.courseId, tx)).includes(value.studentId))
      throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
    const sentAt = value.status === 'enviado' ? 'now()' : 'NULL';
    if (value.id) {
      const existing = (
        await tx.query(
          `SELECT ${messageFields} FROM family_messages WHERE id=$1 AND owner_id=$2 FOR UPDATE`,
          [value.id, ctx.ownerId],
        )
      ).rows[0];
      if (!existing) throw new AppError(404, 'No se encontró el mensaje.', 'NOT_FOUND');
      const before = messageFromRow(existing);
      const keepSentAt = before.status === 'enviado' && value.status === 'enviado';
      const updated = messageFromRow(
        (
          await tx.query(
            `UPDATE family_messages
             SET course_id=$3, student_id=$4, category=$5, subject=$6, body=$7, status=$8, channel=$9,
                 sent_at=${keepSentAt ? 'sent_at' : sentAt}, updated_at=now()
             WHERE id=$1 AND owner_id=$2
             RETURNING ${messageFields}`,
            [
              value.id,
              ctx.ownerId,
              value.courseId,
              value.studentId,
              value.category,
              value.subject,
              value.body.trim(),
              value.status,
              value.channel,
            ],
          )
        ).rows[0]!,
      );
      await ctx.log(tx, 'family-message.updated', updated.id, before, updated);
      return updated;
    }
    const inserted = messageFromRow(
      (
        await tx.query(
          `INSERT INTO family_messages(id, owner_id, course_id, student_id, category, subject, body, status, channel, sent_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,${sentAt})
           RETURNING ${messageFields}`,
          [
            randomUUID(),
            ctx.ownerId,
            value.courseId,
            value.studentId,
            value.category,
            value.subject,
            value.body.trim(),
            value.status,
            value.channel,
          ],
        )
      ).rows[0]!,
    );
    await ctx.log(tx, 'family-message.created', inserted.id, null, inserted);
    return inserted;
  });
}

export async function deleteFamilyMessage(
  ctx: ExtrasContext,
  id: unknown,
): Promise<{ deleted: true; id: string }> {
  await ensureTables(ctx);
  const parsed = z.string().uuid().safeParse(id);
  if (!parsed.success) throw new AppError(400, 'Mensaje no válido.');
  return ctx.db.transaction(async (tx) => {
    const removed = (
      await tx.query(
        `DELETE FROM family_messages WHERE id=$1 AND owner_id=$2 RETURNING ${messageFields}`,
        [parsed.data, ctx.ownerId],
      )
    ).rows[0];
    if (!removed) throw new AppError(404, 'No se encontró el mensaje.', 'NOT_FOUND');
    await ctx.log(tx, 'family-message.deleted', parsed.data, messageFromRow(removed), null);
    return { deleted: true as const, id: parsed.data };
  });
}

/* Biblioteca de recursos */

const resourceFields =
  'id, course_id, title, url, kind, folder, tags, notes, favorite, created_at::text AS created_at, updated_at::text AS updated_at';

function resourceFromRow(row: Record<string, unknown>): TeachingResource {
  const tags = Array.isArray(row.tags) ? row.tags.map(text).filter(Boolean) : [];
  return {
    id: text(row.id),
    courseId: row.course_id ? text(row.course_id) : null,
    title: text(row.title),
    url: text(row.url),
    kind: text(row.kind) as TeachingResourceKind,
    folder: text(row.folder) || 'General',
    tags,
    notes: text(row.notes),
    favorite: Boolean(row.favorite),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
  };
}

/** Solo enlaces web: evita que un enlace guardado ejecute código al abrirlo. */
const webUrl = z
  .string()
  .trim()
  .min(1, 'Pega el enlace del recurso.')
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  }, 'El enlace debe empezar con https:// o http://.');

const resourceSchema = z.object({
  id: z.string().uuid().optional(),
  courseId: z.string().uuid().nullable(),
  title: z.string().trim().min(1, 'Escribe el nombre del recurso.').max(200),
  url: webUrl,
  kind: z.enum(RESOURCE_KINDS.map((item) => item.id) as [string, ...string[]]),
  folder: z.string().trim().max(80).default('General'),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  notes: z.string().max(2000).default(''),
  favorite: z.boolean().default(false),
});

export async function listTeachingResources(ctx: ExtrasContext): Promise<TeachingResource[]> {
  await ensureTables(ctx);
  const rows = (
    await ctx.db.query(
      `SELECT ${resourceFields} FROM teaching_resources WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 1000`,
      [ctx.ownerId],
    )
  ).rows;
  return rows.map(resourceFromRow);
}

export async function saveTeachingResource(
  ctx: ExtrasContext,
  input: unknown,
): Promise<TeachingResource> {
  await ensureTables(ctx);
  const result = resourceSchema.safeParse(input);
  if (!result.success)
    throw new AppError(400, result.error.issues[0]?.message ?? 'Revisa los datos del recurso.');
  const value = result.data;
  const folder = value.folder || 'General';
  return ctx.db.transaction(async (tx) => {
    if (value.courseId) await ctx.requireCourse(value.courseId, tx);
    // $1 id, $2 owner, $3 curso, $4 título, $5 enlace, $6 tipo, $7 carpeta, $8 etiquetas, $9 notas, $10 favorito
    const values = [
      value.courseId,
      value.title,
      value.url,
      value.kind,
      folder,
      JSON.stringify([...new Set(value.tags)]),
      value.notes.trim(),
      value.favorite,
    ];
    if (value.id) {
      const existing = (
        await tx.query(
          `SELECT ${resourceFields} FROM teaching_resources WHERE id=$1 AND owner_id=$2 FOR UPDATE`,
          [value.id, ctx.ownerId],
        )
      ).rows[0];
      if (!existing) throw new AppError(404, 'No se encontró el recurso.', 'NOT_FOUND');
      const updated = resourceFromRow(
        (
          await tx.query(
            `UPDATE teaching_resources
             SET course_id=$3, title=$4, url=$5, kind=$6, folder=$7, tags=$8::jsonb, notes=$9, favorite=$10, updated_at=now()
             WHERE id=$1 AND owner_id=$2
             RETURNING ${resourceFields}`,
            [value.id, ctx.ownerId, ...values],
          )
        ).rows[0]!,
      );
      await ctx.log(tx, 'resource.updated', updated.id, resourceFromRow(existing), updated);
      return updated;
    }
    const inserted = resourceFromRow(
      (
        await tx.query(
          `INSERT INTO teaching_resources(id, owner_id, course_id, title, url, kind, folder, tags, notes, favorite)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
           RETURNING ${resourceFields}`,
          [randomUUID(), ctx.ownerId, ...values],
        )
      ).rows[0]!,
    );
    await ctx.log(tx, 'resource.created', inserted.id, null, inserted);
    return inserted;
  });
}

export async function deleteTeachingResource(
  ctx: ExtrasContext,
  id: unknown,
): Promise<{ deleted: true; id: string }> {
  await ensureTables(ctx);
  const parsed = z.string().uuid().safeParse(id);
  if (!parsed.success) throw new AppError(400, 'Recurso no válido.');
  return ctx.db.transaction(async (tx) => {
    const removed = (
      await tx.query(
        `DELETE FROM teaching_resources WHERE id=$1 AND owner_id=$2 RETURNING ${resourceFields}`,
        [parsed.data, ctx.ownerId],
      )
    ).rows[0];
    if (!removed) throw new AppError(404, 'No se encontró el recurso.', 'NOT_FOUND');
    await ctx.log(tx, 'resource.deleted', parsed.data, resourceFromRow(removed), null);
    return { deleted: true as const, id: parsed.data };
  });
}
