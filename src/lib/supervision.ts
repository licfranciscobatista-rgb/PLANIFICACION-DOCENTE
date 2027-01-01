import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from './db';
import { AppError } from './model';
import { ledgerGrade } from './profile-grade';
import { RegistroService } from './service';

const uuid = z.string().uuid();
const emailAddress = z.string().trim().toLowerCase().max(254).email();
const filters = z.object({
  id: uuid,
  courseId: uuid.optional(),
  view: z.enum(['grades', 'attendance', 'executive']).optional(),
  period: z.enum(['P1', 'P2', 'P3', 'P4', 'ANUAL']).optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

export async function inviteSupervisor(
  db: DBAdapter,
  owner: { id: string; name: string; email: string },
  address: unknown,
) {
  const email = emailAddress.safeParse(address);
  if (!email.success) throw new AppError(400, 'Escribe un correo válido.');
  if (email.data === owner.email.trim().toLowerCase())
    throw new AppError(400, 'Usa el correo de la persona que revisará tu registro.');
  const code = randomBytes(32).toString('base64url');
  await db.transaction(async (tx) => {
    const workspace = await tx.query(
      'SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE',
      [owner.id],
    );
    if (!workspace.rows.length)
      throw new AppError(404, 'Abre tu registro antes de crear una invitación.');
    const alreadyInvited = await tx.query(
      `SELECT 1 FROM supervision_access WHERE owner_id=$1 AND email=$2 AND revoked_at IS NULL
       AND coalesce(access_expires_at, invite_expires_at) > now() LIMIT 1`,
      [owner.id, email.data],
    );
    if (alreadyInvited.rows.length)
      throw new AppError(409, 'Ya hay una invitación o un acceso vigente para este correo.');
    await tx.query(
      `INSERT INTO supervision_access (id, owner_id, owner_label, email, code_hash)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        randomUUID(),
        owner.id,
        owner.name.trim().slice(0, 150) || 'Docente',
        email.data,
        hashCode(code),
      ],
    );
  });
  return { code };
}

export async function claimSupervision(
  db: DBAdapter,
  viewer: { id: string; email: string },
  input: unknown,
) {
  const code = typeof input === 'string' ? input.trim() : '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(code))
    throw new AppError(400, 'El código de invitación no es válido.');
  const result = await db.query(
    `UPDATE supervision_access SET viewer_id=$1, access_expires_at=now()+interval '30 days', code_hash=NULL
     WHERE code_hash=$2 AND email=$3 AND owner_id<>$1 AND viewer_id IS NULL
       AND invite_expires_at>now() AND revoked_at IS NULL RETURNING id`,
    [viewer.id, hashCode(code), viewer.email.trim().toLowerCase()],
  );
  if (!result.rows.length)
    throw new AppError(403, 'La invitación no está disponible para esta cuenta.');
  return {};
}

export async function revokeSupervision(db: DBAdapter, ownerId: string, id: unknown) {
  if (!uuid.safeParse(id).success) throw new AppError(400, 'El acceso no es válido.');
  const result = await db.query(
    'UPDATE supervision_access SET revoked_at=now(), code_hash=NULL WHERE owner_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING id',
    [ownerId, id],
  );
  if (!result.rows.length) throw new AppError(404, 'No se encontró el acceso.');
  return {};
}

export async function listSupervision(db: DBAdapter, actorId: string, viewerId = actorId) {
  const outgoing = await db.query<{
    id: string;
    email: string;
    claimed: boolean;
    expiresAt: string;
  }>(
    `SELECT id, email, viewer_id IS NOT NULL AS claimed, coalesce(access_expires_at, invite_expires_at)::text AS "expiresAt"
     FROM supervision_access WHERE owner_id=$1 AND revoked_at IS NULL
       AND coalesce(access_expires_at, invite_expires_at)>now() ORDER BY invite_expires_at DESC`,
    [actorId],
  );
  const incoming = await db.query<{ id: string; label: string; expiresAt: string }>(
    `SELECT id,owner_label AS label,access_expires_at::text AS "expiresAt" FROM supervision_access
     WHERE viewer_id=$1 AND revoked_at IS NULL AND access_expires_at>now() ORDER BY owner_label`,
    [viewerId],
  );
  return { outgoing: outgoing.rows, incoming: incoming.rows };
}

export async function readSupervision(db: DBAdapter, actorId: string, input: unknown) {
  const parsed = filters.safeParse(input);
  if (!parsed.success) throw new AppError(400, 'Selecciona un registro, curso y período válidos.');
  const { id, courseId, period, view, month } = parsed.data;
  return db.transaction(async (tx) => {
    await tx.exec('SET TRANSACTION READ ONLY');
    const {
      rows: [access],
    } = await tx.query<{ owner_id: string }>(
      'SELECT owner_id FROM supervision_access WHERE id=$1 AND viewer_id=$2 AND revoked_at IS NULL AND access_expires_at>now()',
      [id, actorId],
    );
    if (!access)
      throw new AppError(404, 'El acceso ha vencido o no está disponible para esta cuenta.');
    const ownerId = access.owner_id;
    const courses = (
      await tx.query<{ id: string; code: string; name: string }>(
        'SELECT id,code,name FROM courses WHERE owner_id=$1 AND NOT archived ORDER BY code',
        [ownerId],
      )
    ).rows;
    if (!view) {
      const periods = (
        await tx.query<{ period: string }>(
          `SELECT period, bool_or(active) AS current FROM (
          SELECT period,active FROM evaluation_plans WHERE owner_id=$1
          UNION ALL SELECT period,false FROM period_score_plans WHERE owner_id=$1
         ) plans GROUP BY period ORDER BY current DESC,period`,
          [ownerId],
        )
      ).rows.map((row) => row.period);
      return { courses, periods };
    }
    if (!courses.some((course) => course.id === courseId))
      throw new AppError(404, 'El curso no está disponible en este registro.');
    const service = new RegistroService(tx, { readOnly: true });
    if (view === 'executive') {
      return await service.courseExecutiveReport(ownerId, courseId!, period);
    }
    if (view === 'attendance') {
      const result = await service.registerSummary(ownerId, courseId!);
      const months = result.months.map((item) => item.key);
      const selected = month
        ? result.months.find((item) => item.key === month)
        : (result.months.findLast((item) => item.taught > 0) ?? result.months[0]);
      return {
        months,
        month: selected?.key,
        columns: [
          ...(selected?.slots.map((slot) => slot.date.slice(8, 10)) ?? []),
          'Presentes',
          'Ausencias',
          'Tardanzas',
          'Excusas',
        ],
        rows:
          selected?.rows.map((row) => ({
            number: row.student.number,
            name: row.student.name,
            values: [...row.marks, row.present, row.absent, row.late, row.excused],
          })) ?? [],
      };
    }
    const ledger = await service.teacherLedger(ownerId, period, courseId!);
    const columns =
      ledger.directPlan?.enabled && !ledger.directPlan.columns.some((column) => column.category)
        ? ledger.directPlan.columns.map((column) => ({ key: column.id, label: column.label }))
        : ledger.groups.flatMap((group) => group.columns);
    return {
      columns: [...columns.map((column) => column.label), 'Total del período', 'Estado'],
      rows: ledger.rows.map((row) => {
        const scores = new Map(row.scores.map((score) => [score.key, score.points]));
        return {
          number: row.student.number,
          name: row.student.name,
          values: [
            ...columns.map((column) => scores.get(column.key) ?? null),
            ledgerGrade(row).score,
            ledgerGrade(row).complete ? 'Completo' : 'Provisional',
          ],
        };
      }),
    };
  });
}
