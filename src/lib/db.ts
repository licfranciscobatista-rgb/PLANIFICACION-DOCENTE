import { Pool } from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface QueryResult<R> {
  rows: R[];
  rowCount: number;
}
export interface DBAdapter {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<R>>;
  exec(sql: string): Promise<void>;
  transaction<T>(work: (tx: DBAdapter) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export async function initializeDatabase(db: DBAdapter) {
  const sql = await readFile(path.join(process.cwd(), 'src', 'lib', 'schema.sql'), 'utf8');
  await db.transaction(async (tx) => {
    // Si dos versiones arrancan a la vez, la segunda espera a que la primera termine de migrar.
    await tx.query('SELECT pg_advisory_xact_lock(20262027)');
    await tx.exec(sql);
  });
}
/** Serialización fallida y bloqueo cruzado: PostgreSQL deshizo todo y pide repetir la transacción. */
const RETRY_TRANSACTION = new Set(['40001', '40P01']);
const MAX_ATTEMPTS = 3;
type Queryable = Pick<Pool, 'query'>;

/**
 * Una conexión atiende las consultas de su transacción de una en una y en orden, aunque el código
 * las lance juntas. `finish` pasa por la misma fila: nada pendiente puede ejecutarse después del
 * cierre, ya fuera de la transacción.
 */
function inOrder(client: Queryable) {
  let last: Promise<unknown> = Promise.resolve();
  let finished = false;
  const run = (sql: string, params?: unknown[]) => {
    const next = last.then(() => client.query(sql, params));
    last = next.catch(() => undefined);
    return next;
  };
  return {
    query: ((sql: string, params?: unknown[]) =>
      finished
        ? Promise.reject(new Error('La transacción ya terminó.'))
        : run(sql, params)) as unknown as Pool['query'],
    finish: (command: 'COMMIT' | 'ROLLBACK') => {
      finished = true;
      return run(command);
    },
  };
}

export function createPostgresDatabase(connectionString: string): DBAdapter {
  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
  });
  // Neon puede cortar una conexión que está en espera. El pool la descarta y abre otra; sin este
  // aviso, Node trata el corte como un error sin atender.
  pool.on('error', (error) =>
    console.error('Base de datos: conexión en espera cortada', error.name),
  );
  const wrap = (client: Queryable, transactional = false): DBAdapter => ({
    async query<R>(sql: string, params: unknown[] = []) {
      const r = await client.query(sql, params);
      return { rows: r.rows as R[], rowCount: r.rowCount ?? 0 };
    },
    async exec(sql) {
      await client.query(sql);
    },
    async transaction<T>(work: (tx: DBAdapter) => Promise<T>) {
      if (transactional) return work(wrap(client, true));
      for (let attempt = 1; ; attempt++) {
        const c = await pool.connect();
        let broken: Error | undefined;
        try {
          await c.query('BEGIN');
          const tx = inOrder(c);
          try {
            const result = await work(wrap(tx, true));
            const { command } = await tx.finish('COMMIT');
            // Si una consulta falló y nadie lo avisó, PostgreSQL responde al COMMIT con ROLLBACK.
            if (command !== 'COMMIT')
              throw new Error('La transacción se deshizo; no se guardó nada.');
            return result;
          } catch (error) {
            // Si ni siquiera se puede deshacer, la conexión no vuelve al pool.
            await tx.finish('ROLLBACK').catch((reason: Error) => {
              broken = reason;
            });
            throw error;
          }
        } catch (error) {
          const { code } = error as { code?: string };
          if (attempt >= MAX_ATTEMPTS || !code || !RETRY_TRANSACTION.has(code)) throw error;
        } finally {
          c.release(broken);
        }
        await new Promise((resolve) => setTimeout(resolve, 25 * attempt + Math.random() * 50));
      }
    },
    async close() {
      if (!transactional) await pool.end();
    },
  });
  return wrap(pool);
}
export async function createTestDatabase(dataPath?: string): Promise<DBAdapter> {
  if (dataPath) await mkdir(path.dirname(dataPath), { recursive: true });
  const pglite = new PGlite(dataPath);
  await pglite.waitReady;
  function wrap(client: Pick<PGlite, 'query' | 'exec'>, transactional = false): DBAdapter {
    return {
      async query<R>(sql: string, params: unknown[] = []) {
        const r = await client.query<R>(sql, params);
        return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
      },
      async exec(sql) {
        await client.exec(sql);
      },
      async transaction<T>(work: (tx: DBAdapter) => Promise<T>) {
        if (transactional) return work(wrap(client, true));
        return pglite.transaction((tx) =>
          work(wrap(tx as unknown as Pick<PGlite, 'query' | 'exec'>, true)),
        );
      },
      async close() {
        if (!transactional) await pglite.close();
      },
    };
  }
  const db = wrap(pglite);
  await initializeDatabase(db);
  return db;
}
let database: Promise<DBAdapter> | undefined;
export function getDatabase(): Promise<DBAdapter> {
  if (!database)
    database = (async () => {
      // La demo no pide contraseña y siembra datos ficticios: nunca usa la base real, aunque
      // DATABASE_URL esté definida en este equipo.
      if (
        process.env.DEMO_MODE === 'true' &&
        !process.env.RENDER &&
        !process.env.RENDER_SERVICE_ID
      ) {
        const configuredName = process.env.DEMO_DATABASE_PATH;
        const databaseName =
          configuredName === 'preview' ? 'preview-clean' : configuredName || 'demo-postgres';
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(databaseName))
          throw new Error('DEMO_DATABASE_PATH debe ser un nombre simple de base local.');
        const userData =
          process.env.DEMO_DATABASE_ROOT ||
          path.join(
            process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local', 'share'),
            'RegistroDocente',
          );
        const demoPath = path.join(userData, databaseName);
        return createTestDatabase(demoPath);
      }
      if (process.env.DATABASE_URL) return createPostgresDatabase(process.env.DATABASE_URL);
      throw new Error(
        'Falta DATABASE_URL. La base local solo se permite con DEMO_MODE=true fuera de Render.',
      );
    })();
  return database;
}
