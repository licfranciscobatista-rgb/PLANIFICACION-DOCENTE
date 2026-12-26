import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createTestDatabase, initializeDatabase, type DBAdapter } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { dataset } from './support/api-matrix';
import { PERIODS, randomCourse } from './support/random-course';

/**
 * `schema.sql` se ejecuta en cada despliegue sobre la base en uso. Aquí se parte de versiones reales
 * anteriores (tests/fixtures/schema), con un registro completo dentro, y se migra varias veces.
 */
const root = path.join(os.tmpdir(), `registro-migraciones-${randomUUID()}`);
const fixtures = 'tests/fixtures/schema';
const options = { today: () => '2027-06-20' };
const owner = 'docente';
/** El detalle por criterio se completa a partir de las notas y rúbricas ya guardadas. */
const derived = ['grade_criterion_ratings', 'activity_criteria', 'evaluation_criterion_values'];
let source: DBAdapter;
let course: Awaited<ReturnType<typeof randomCourse>>;

type Row = Record<string, unknown>;
interface Queryable {
  query<R>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

async function columnsOf(db: Queryable) {
  const tables = new Map<string, string[]>();
  for (const row of (
    await db.query<{ table_name: string; column_name: string }>(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,ordinal_position",
    )
  ).rows)
    tables.set(row.table_name, [...(tables.get(row.table_name) ?? []), row.column_name]);
  return tables;
}
/** Filas de una tabla, solo con las columnas pedidas, en un orden estable. */
async function rowsOf(db: Queryable, table: string, columns: string[]) {
  const list = columns.map((name) => `"${name}"`).join(',');
  return (
    await db.query<{ row: Row }>(
      `SELECT to_jsonb(t) AS row FROM (SELECT ${list} FROM ${table}) t ORDER BY to_jsonb(t)::text`,
    )
  ).rows.map(({ row }) => row);
}
async function reports(db: DBAdapter) {
  const service = new RegistroService(db, options);
  const result: unknown[] = [];
  for (const period of Object.keys(PERIODS))
    for (const student of course.students)
      result.push(await service.report(owner, course.course.id, student.id, period));
  result.push((await service.annualRecovery(owner, course.course.id)).rows);
  result.push((await service.registerSummary(owner, course.course.id)).totals);
  return result;
}

before(async () => {
  await mkdir(root, { recursive: true });
  source = await createTestDatabase();
  const service = new RegistroService(source, options);
  // Otra cuenta en la misma base, con un período cerrado, un curso archivado y un acta.
  await dataset(
    source,
    new RegistroService(source, { today: () => '2026-11-20' }),
    'docente-con-cierres',
    'BASE',
  );
  course = await randomCourse(source, service, owner, { seed: 31, students: 5, code: 'MIG' });
});
after(async () => {
  await source?.close();
  assert.ok(root.startsWith(os.tmpdir()));
  await rm(root, { recursive: true, force: true });
});

for (const file of [
  '2026-12-15-inicial.sql',
  '2026-12-16-actas.sql',
  '2026-12-17-cierre-libre.sql',
])
  test(`migrar desde ${file} conserva los datos y las notas`, async () => {
    const dataPath = path.join(root, file.replace('.sql', ''));
    const old = new PGlite(dataPath);
    await old.exec(`BEGIN;${await readFile(path.join(fixtures, file), 'utf8')};COMMIT;`);
    const tables = await columnsOf(old);
    const current = await columnsOf(source);
    // Copia solo lo que esa versión sabía guardar, sin activar sus candados.
    const copyInto = async (db: Queryable & { exec(sql: string): Promise<unknown> }) => {
      await db.exec('SET session_replication_role=replica');
      for (const [table, columns] of tables) {
        const shared = columns.filter((name) => current.get(table)?.includes(name));
        const rows = await rowsOf(source, table, shared);
        const list = shared.map((name) => `"${name}"`).join(',');
        if (rows.length)
          await db.query(
            `INSERT INTO ${table}(${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,
            [JSON.stringify(rows)],
          );
      }
      await db.exec('SET session_replication_role=DEFAULT');
    };
    await copyInto(old);
    const original = new Map<string, Row[]>();
    for (const [table, columns] of tables) original.set(table, await rowsOf(old, table, columns));
    await old.close();

    // Abrir la base con la versión actual la migra; después se repite como en otros despliegues.
    const db = await createTestDatabase(dataPath);
    try {
      const migrated = async () => {
        const state: Record<string, Row[]> = {};
        for (const [table, columns] of await columnsOf(db))
          state[table] = await rowsOf(db, table, columns);
        return state;
      };
      const first = await migrated();
      await initializeDatabase(db);
      await initializeDatabase(db);
      assert.deepEqual(await migrated(), first, 'repetir la migración no debe cambiar nada');

      for (const [table, columns] of tables) {
        const now = (await rowsOf(db, table, columns)).map((row) => JSON.stringify(row));
        const kept = new Set(now);
        const lost = original.get(table)!.filter((row) => !kept.has(JSON.stringify(row)));
        assert.deepEqual(lost, [], `filas perdidas o cambiadas en ${table}`);
        if (!derived.includes(table))
          assert.equal(now.length, original.get(table)!.length, `filas añadidas en ${table}`);
      }
      // Las mismas notas que si esos datos se hubieran registrado siempre en la versión actual.
      const reference = await createTestDatabase();
      try {
        await copyInto(reference);
        await initializeDatabase(reference);
        assert.deepEqual(await reports(db), await reports(reference));
      } finally {
        await reference.close();
      }
      const service = new RegistroService(db, options);
      assert.ok((await service.exportData(owner)).students.length);
    } finally {
      await db.close();
    }
  });

test('hay una versión anterior guardada por cada prueba de migración', async () => {
  assert.equal((await readdir(fixtures)).length, 3);
});
