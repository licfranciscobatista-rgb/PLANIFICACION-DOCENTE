/** Cuentas de docentes: límite de la gratuita y administración de planes. */
import { z } from 'zod';
import type { DBAdapter } from '../db';
import {
  AppError,
  FREE_STUDENT_LIMIT,
  type AccountPlan,
  type AccountSummary,
  type AccountList,
  maskEmail,
} from '../model';
import { requireDate } from '../engine';
import { str } from '../values';
import { parse } from './shared';
import type { RegistroService } from '../service';

type AuthUserSource = {
  table: 'user' | 'users_sync';
  name: 'name' | null;
  created: 'createdAt' | 'created_at' | null;
  deleted: 'deletedAt' | 'deleted_at' | null;
};
type AuthUser = {
  id: string;
  email: string;
  name: string;
  createdDay: string | null;
  createdMs: number | null;
};
/** Se consulta una vez por servicio. */
const authSources = new WeakMap<object, Promise<AuthUserSource | null>>();
/** Momento en que se publicaron los planes: las cuentas anteriores conservan el acceso completo. */
const PLANS_STARTED_MS = Date.parse('2026-12-16T16:44:43Z');

export async function activeStudentCount(
  service: RegistroService,
  ownerId: string,
  tx: DBAdapter = service.db,
) {
  const row = (
    await tx.query(
      'SELECT count(*)::int AS n FROM students WHERE owner_id IN (SELECT owner_id FROM workspaces WHERE coalesce(teacher_owner,owner_id)=(SELECT coalesce(teacher_owner,owner_id) FROM workspaces WHERE owner_id=$1)) AND active',
      [ownerId],
    )
  ).rows[0];
  return Number(row?.n ?? 0);
}

function effectivePlan(
  service: RegistroService,
  row: Record<string, unknown> | undefined,
  students: number,
): AccountPlan {
  const paidUntil = str(row?.paid_until) || null;
  let status: AccountPlan['status'] = 'free';
  if (!service.options.enforcePlans) status = 'paid';
  else if (str(row?.status) === 'paid')
    status = paidUntil && paidUntil < service.today() ? 'expired' : 'paid';
  return {
    status,
    paidUntil,
    students,
    studentLimit: status === 'paid' ? null : FREE_STUDENT_LIMIT,
  };
}

/** Plan de la cuenta: gratuita (hasta 10 estudiantes), pagada o vencida. */
export async function accountPlan(
  service: RegistroService,
  ownerId: string,
  tx: DBAdapter = service.db,
): Promise<AccountPlan> {
  service.validateOwner(ownerId);
  const row = (
    await tx.query(
      'SELECT status,paid_until::text AS paid_until FROM account_plans WHERE owner_id=(SELECT coalesce(teacher_owner,owner_id) FROM workspaces WHERE owner_id=$1)',
      [ownerId],
    )
  ).rows[0];
  return effectivePlan(service, row, await service.activeStudentCount(ownerId, tx));
}

/** Impide que una cuenta sin pago pase del límite; nunca borra lo que ya tenía. */
export async function assertStudentLimit(
  service: RegistroService,
  ownerId: string,
  tx: DBAdapter,
  before: number,
) {
  if (!service.options.enforcePlans) return;
  const plan = await service.accountPlan(ownerId, tx);
  if (plan.studentLimit === null || plan.students <= plan.studentLimit) return;
  if (plan.students <= before) return;
  throw new AppError(
    402,
    `La cuenta gratuita permite hasta ${plan.studentLimit} estudiantes y con este cambio tendrías ${plan.students}. Activa el plan completo para agregar más.`,
    'PLAN_LIMIT',
  );
}

/** Tabla de usuarios del inicio de sesión (Neon Auth), si existe en esta base. */
function authUserSource(service: RegistroService) {
  const known = authSources.get(service);
  if (known) return known;
  const source = (async () => {
    try {
      const columns = (
        await service.db.query(
          "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='neon_auth' AND table_name IN ('user','users_sync')",
        )
      ).rows;
      for (const table of ['user', 'users_sync'] as const) {
        const names = new Set(
          columns.filter((c) => str(c.table_name) === table).map((c) => str(c.column_name)),
        );
        if (!names.has('id') || !names.has('email')) continue;
        return {
          table,
          name: names.has('name') ? 'name' : null,
          created: (['createdAt', 'created_at'] as const).find((n) => names.has(n)) ?? null,
          deleted: (['deletedAt', 'deleted_at'] as const).find((n) => names.has(n)) ?? null,
        } satisfies AuthUserSource;
      }
    } catch {
      // Sin acceso al esquema de inicio de sesión: se usan solo las cuentas del registro.
    }
    return null;
  })();
  authSources.set(service, source);
  return source;
}

/** Usuarios registrados en el inicio de sesión, aunque nunca hayan abierto el registro. */
async function authUsers(service: RegistroService, ownerId?: string): Promise<AuthUser[]> {
  const source = await authUserSource(service);
  if (!source) return [];
  const created = source.created ? `"${source.created}"` : null;
  const sql =
    `SELECT id::text AS id, coalesce(email,'') AS email, ` +
    `${source.name ? `coalesce("${source.name}",'')` : "''"} AS name, ` +
    `${created ? `${created}::date::text` : 'NULL'} AS created_day, ` +
    `${created ? `(extract(epoch from ${created})*1000)::float8` : 'NULL'} AS created_ms ` +
    `FROM neon_auth."${source.table}" WHERE ` +
    `${source.deleted ? `"${source.deleted}" IS NULL` : 'true'}` +
    `${ownerId ? ' AND id::text=$1' : ''} LIMIT 5000`;
  try {
    const rows = (await service.db.query(sql, ownerId ? [ownerId] : [])).rows;
    return rows.map((row) => ({
      id: str(row.id),
      email: str(row.email),
      name: str(row.name),
      createdDay: str(row.created_day) || null,
      createdMs:
        row.created_ms === null || row.created_ms === undefined ? null : Number(row.created_ms),
    }));
  } catch {
    return [];
  }
}

/** Quien ya estaba registrado cuando llegaron los planes conserva el acceso completo. */
function registeredBeforePlans(service: RegistroService, user: AuthUser | undefined) {
  return Boolean(
    user?.createdMs !== null && user?.createdMs !== undefined && user.createdMs < PLANS_STARTED_MS,
  );
}

/** Guarda el correo y el nombre de la cuenta para que el administrador la reconozca. */
export async function touchAccount(
  service: RegistroService,
  ownerId: string,
  email: string,
  name: string,
) {
  if (service.options.readOnly || !service.options.enforcePlans) return;
  await service.ensureOwner(ownerId);
  const existing = (
    await service.db.query('SELECT email,name FROM account_plans WHERE owner_id=$1', [ownerId])
  ).rows[0];
  const cleanEmail = email.slice(0, 320),
    cleanName = name.slice(0, 250);
  if (existing) {
    if (str(existing.email) !== cleanEmail || str(existing.name) !== cleanName)
      await service.db.query('UPDATE account_plans SET email=$2,name=$3 WHERE owner_id=$1', [
        ownerId,
        cleanEmail,
        cleanName,
      ]);
    return;
  }
  const [user] = await authUsers(service, ownerId);
  await service.db.query(
    'INSERT INTO account_plans(owner_id,status,email,name) VALUES($1,$2,$3,$4) ON CONFLICT(owner_id) DO NOTHING',
    [ownerId, registeredBeforePlans(service, user) ? 'paid' : 'free', cleanEmail, cleanName],
  );
}

/**
 * Cuentas registradas para el administrador. Por privacidad el correo sale recortado;
 * para encontrar a un cliente se escribe su correo completo y debe coincidir exacto.
 */
export async function listAccounts(service: RegistroService, query = ''): Promise<AccountList> {
  const rows = (
    await service.db.query(
      "SELECT w.owner_id, w.created_at::date::text AS created_at, coalesce(a.email,'') AS email, coalesce(a.name,'') AS name, a.status, a.paid_until::text AS paid_until, (SELECT count(*)::int FROM students s WHERE s.owner_id IN (SELECT owner_id FROM workspaces WHERE owner_id=w.owner_id OR teacher_owner=w.owner_id) AND s.active) AS students FROM workspaces w LEFT JOIN account_plans a ON a.owner_id=w.owner_id WHERE w.teacher_owner IS NULL LIMIT 5000",
    )
  ).rows;
  // Todos los usuarios que se registraron en la web, hayan abierto o no el registro.
  const users = new Map((await authUsers(service)).map((user) => [user.id, user]));
  const all: { fullEmail: string; summary: AccountSummary }[] = rows.map((row) => {
    const user = users.get(str(row.owner_id));
    users.delete(str(row.owner_id));
    const email = user?.email || str(row.email);
    const plan =
      row.status === null || row.status === undefined
        ? { status: registeredBeforePlans(service, user) ? 'paid' : 'free' }
        : row;
    return {
      fullEmail: email.toLowerCase(),
      summary: {
        ownerId: str(row.owner_id),
        email: maskEmail(email),
        name: user?.name || str(row.name),
        createdAt: user?.createdDay || str(row.created_at).slice(0, 10),
        started: true,
        ...effectivePlan(
          service,
          { ...plan, paid_until: row.paid_until },
          Number(row.students ?? 0),
        ),
      },
    };
  });
  for (const user of users.values())
    all.push({
      fullEmail: user.email.toLowerCase(),
      summary: {
        ownerId: user.id,
        email: maskEmail(user.email),
        name: user.name,
        createdAt: user.createdDay ?? '',
        started: false,
        ...effectivePlan(
          service,
          { status: registeredBeforePlans(service, user) ? 'paid' : 'free' },
          0,
        ),
      },
    });
  all.sort((a, b) => b.summary.createdAt.localeCompare(a.summary.createdAt));
  const text = query.trim().toLowerCase().slice(0, 320);
  const matches = !text
    ? all
    : text.includes('@')
      ? all.filter((item) => item.fullEmail === text)
      : all.filter(
          (item) =>
            item.summary.name.toLowerCase().includes(text) ||
            item.summary.email.toLowerCase().includes(text),
        );
  const count = (status: AccountSummary['status']) =>
    all.filter((item) => item.summary.status === status).length;
  return {
    accounts: matches.map((item) => item.summary),
    totals: { paid: count('paid'), free: count('free'), expired: count('expired') },
  };
}

export async function setAccountPlan(
  service: RegistroService,
  input: unknown,
): Promise<AccountList> {
  const v = parse(
    z.object({
      ownerId: z.string().min(1).max(200),
      status: z.enum(['free', 'paid']),
      paidUntil: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
    }),
    input,
  );
  if (v.paidUntil) requireDate(v.paidUntil);
  const hasWorkspace = (
    await service.db.query('SELECT owner_id FROM workspaces WHERE owner_id=$1', [v.ownerId])
  ).rows[0];
  if (!hasWorkspace) {
    // Se registró en la web pero aún no abre el registro: se prepara su espacio para activarlo.
    if (!(await authUsers(service, v.ownerId)).length)
      throw new AppError(404, 'No se encontró esa cuenta.');
    await service.ensureOwner(v.ownerId);
  }
  await service.db.transaction(async (tx) => {
    const before =
      (
        await tx.query(
          'SELECT status,paid_until::text AS paid_until FROM account_plans WHERE owner_id=(SELECT coalesce(teacher_owner,owner_id) FROM workspaces WHERE owner_id=$1)',
          [v.ownerId],
        )
      ).rows[0] ?? null;
    const paidUntil = v.status === 'paid' ? v.paidUntil : null;
    await tx.query(
      'INSERT INTO account_plans(owner_id,status,paid_until) VALUES($1,$2,$3) ON CONFLICT(owner_id) DO UPDATE SET status=EXCLUDED.status,paid_until=EXCLUDED.paid_until,updated_at=now()',
      [v.ownerId, v.status, paidUntil],
    );
    await service.log(tx, v.ownerId, 'account-plan.saved', v.ownerId, before, {
      status: v.status,
      paid_until: paidUntil,
    });
  });
  return service.listAccounts();
}
