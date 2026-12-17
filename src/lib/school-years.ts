import { randomUUID } from 'node:crypto';
import { AppError } from './model';
import { SCHOOL_YEAR } from './evaluation-profile';
import { plan } from './engine';
import type { DBAdapter } from './db';

export function yearForWorkspace(owner: string) {
  return /^school:(\d{4}-\d{4}):/.exec(owner)?.[1] ?? SCHOOL_YEAR;
}

// The client supplies only a year. Resolve the internal workspace from the authenticated account.
export async function yearOwner(db: DBAdapter, account: string, url: string) {
  const year = new URL(url).searchParams.get('schoolYear');
  if (!year || year === SCHOOL_YEAR) return account;
  const row = (
    await db.query<{ owner_id: string }>(
      'SELECT owner_id FROM workspaces WHERE teacher_owner=$1 AND school_year=$2',
      [account, year],
    )
  ).rows[0];
  if (!row) throw new AppError(404, 'Este año escolar no existe en tu cuenta. Vuelve a Inicio.');
  return row.owner_id;
}

export async function schoolYears(db: DBAdapter, account: string) {
  return (
    await db.query<{ school_year: string }>(
      'SELECT school_year FROM workspaces WHERE owner_id=$1 OR teacher_owner=$1 ORDER BY school_year',
      [account],
    )
  ).rows.map((r) => r.school_year);
}

export async function startSchoolYear(
  db: DBAdapter,
  account: string,
  source: string,
  input: unknown,
) {
  return db.transaction(async (tx) => {
    await tx.query('SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE', [account]);
    const last = (await schoolYears(tx, account)).at(-1);
    if (!last) throw new AppError(409, 'Primero inicializa tu registro.');
    const y = Number(last.slice(5)),
      year = y + '-' + (y + 1);
    if (input !== year || y > 2098)
      throw new AppError(409, 'Actualiza la página y comprueba el próximo año escolar.');
    const id = 'school:' + year + ':' + randomUUID();
    await tx.query('INSERT INTO workspaces(owner_id,teacher_owner,school_year) VALUES($1,$2,$3)', [
      id,
      account,
      year,
    ]);
    const config = { ...plan(), period: 'P1', startDate: y + '-08-01', endDate: y + '-10-31' };
    await tx.query(
      'INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,true)',
      [id, 'P1', JSON.stringify(config)],
    );
    await tx.query(
      `INSERT INTO teacher_profiles(owner_id,full_name,school_name,subject,education_level,regional,district,school_code,shift)
      SELECT $1,full_name,school_name,subject,education_level,regional,district,school_code,shift FROM teacher_profiles WHERE owner_id=$2`,
      [id, source],
    );
    await tx.query(
      `INSERT INTO teacher_timetables(owner_id,block_times) SELECT $1,block_times FROM teacher_timetables WHERE owner_id=$2`,
      [id, source],
    );
    await tx.query(
      `INSERT INTO audit_entries(id,owner_id,operation,entity_id,after_data) VALUES($1,$2,'school-year.created',$3,$4)`,
      [randomUUID(), id, year, JSON.stringify({ year })],
    );
    return year;
  });
}
