import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  createPostgresDatabase,
  createTestDatabase,
  initializeDatabase,
  type DBAdapter,
} from '../../src/lib/db';

export interface Engine {
  db: DBAdapter;
  /** Solo en PostgreSQL: cierra desde el servidor las conexiones abiertas. */
  cutConnections?: () => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Motores para las pruebas de concurrencia. PGlite siempre está disponible, pero atiende una
 * transacción a la vez. Con `TEST_DATABASE_URL` se usa además un PostgreSQL de verdad, donde las
 * transacciones sí se cruzan. Cada ejecución crea su propia base y la borra al terminar.
 */
export const engines: Record<string, () => Promise<Engine>> = {
  PGlite: async () => {
    const db = await createTestDatabase();
    return { db, close: () => db.close() };
  },
};

const target = process.env.TEST_DATABASE_URL;
if (target) {
  const url = new URL(target);
  // Nunca contra un servidor remoto: aquí se crean y se borran bases completas.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error('TEST_DATABASE_URL solo admite un PostgreSQL de este equipo.');
  engines.PostgreSQL = async () => {
    const name = `prueba_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: target, max: 1 });
    await admin.query(`CREATE DATABASE ${name}`);
    const own = new URL(target);
    own.pathname = `/${name}`;
    const db = createPostgresDatabase(own.toString());
    await initializeDatabase(db);
    return {
      db,
      cutConnections: async () => {
        await admin.query(
          // Solo las de clientes: el mantenimiento automático de PostgreSQL no es nuestro.
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND backend_type='client backend'",
          [name],
        );
      },
      close: async () => {
        await db.close();
        await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
        await admin.end();
      },
    };
  };
}

/**
 * Detiene la primera consulta que coincide con `match` hasta llamar a `open`. Permite repetir
 * siempre el mismo cruce entre dos operaciones en lugar de depender de la suerte.
 */
export function gate(db: DBAdapter, match: RegExp) {
  let arrive!: () => void;
  let open!: () => void;
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const opened = new Promise<void>((resolve) => (open = resolve));
  let used = false;
  const wrap = (inner: DBAdapter): DBAdapter => ({
    async query(sql, params) {
      if (!used && match.test(sql)) {
        used = true;
        arrive();
        await opened;
      }
      return inner.query(sql, params);
    },
    exec: (sql) => inner.exec(sql),
    transaction: (work) => inner.transaction((tx) => work(wrap(tx))),
    close: () => inner.close(),
  });
  return { db: wrap(db), reached, open };
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
