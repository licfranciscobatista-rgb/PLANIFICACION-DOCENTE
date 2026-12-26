import type { DBAdapter, QueryResult } from './db';

type Row = Record<string, unknown>;

/** Texto de cada consulta por estudiante y la posición de su parámetro. */
const studentQueries = new Map<string, number>();

/**
 * Marca una consulta que filtra por un estudiante en `$position`. Dentro de un informe de curso,
 * `batchReader` la ejecuta una vez para toda la lista en lugar de una vez por estudiante.
 */
export function perStudent(sql: string, position: number) {
  studentQueries.set(sql, position);
  return sql;
}

/** La misma consulta para cada estudiante de la lista, en un solo viaje a la base. */
function forEveryStudent(sql: string, position: number) {
  const parameter = new RegExp(`\\$${position}(?!\\d)`, 'g');
  return `SELECT batch_student.id::text AS batch_student_id,batch_rows.*
 FROM unnest($${position}::uuid[]) AS batch_student(id)
 CROSS JOIN LATERAL (
  SELECT row_number() OVER () AS batch_order,batch_query.*
  FROM (${sql.replace(parameter, 'batch_student.id')}) batch_query
 ) batch_rows
 ORDER BY batch_rows.batch_order`;
}

/** Listas que ya cubre cada lector, para no apilar un lector sobre otro. */
const coverage = new WeakMap<DBAdapter, Set<string>>();

const computed = new WeakMap<DBAdapter, Map<string, Promise<unknown>>>();
/**
 * Un cálculo que varias partes del mismo informe necesitan: con un lector de curso se hace una sola
 * vez. El resultado se comparte, así que no se modifica.
 */
export function onceForReader<T>(db: DBAdapter, key: unknown, work: () => Promise<T>): Promise<T> {
  if (!coverage.has(db)) return work();
  const results = computed.get(db) ?? new Map<string, Promise<unknown>>();
  computed.set(db, results);
  const name = JSON.stringify(key);
  const saved = (results.get(name) as Promise<T> | undefined) ?? work();
  results.set(name, saved);
  return saved;
}

/**
 * Lector de vida corta para un informe que recorre todo un curso. Repite cada consulta una sola
 * vez y agrupa las marcadas con `perStudent`. Las reglas de cálculo no cambian: reciben las mismas
 * filas, en el mismo orden, que recibirían consultando a cada estudiante por separado.
 *
 * No lo guardes entre peticiones: sus datos son los del momento en que se leyeron.
 */
export function batchReader(db: DBAdapter, studentIds: string[]): DBAdapter {
  const known = new Set(studentIds);
  const students = [...known];
  const covered = coverage.get(db);
  if (covered && students.every((id) => covered.has(id))) return db;

  const single = new Map<string, Promise<QueryResult<Row>>>();
  const batches = new Map<string, Promise<Map<string, Row[]>>>();

  const load = (sql: string, params: unknown[]) => {
    const key = sql + '\n' + JSON.stringify(params);
    let saved = single.get(key);
    if (!saved) {
      saved = db.query<Row>(sql, params);
      single.set(key, saved);
    }
    return saved;
  };
  const loadBatch = (sql: string, position: number, params: unknown[]) => {
    const shared = params.map((value, index) => (index === position - 1 ? students : value));
    const key = sql + '\n' + JSON.stringify(params.filter((_, index) => index !== position - 1));
    let saved = batches.get(key);
    if (!saved) {
      saved = db.query<Row>(forEveryStudent(sql, position), shared).then(({ rows }) => {
        const byStudent = new Map<string, Row[]>(students.map((id) => [id, []]));
        for (const { batch_student_id: id, batch_order: _order, ...row } of rows)
          byStudent.get(String(id))?.push(row);
        return byStudent;
      });
      batches.set(key, saved);
    }
    return saved;
  };

  const reader: DBAdapter = {
    async query<R>(sql: string, params: unknown[] = []) {
      if (!/^\s*(SELECT|WITH)\b/i.test(sql))
        throw new Error('El lector de informes no admite escrituras.');
      const position = studentQueries.get(sql);
      const student = position ? String(params[position - 1]) : '';
      // Cada llamada recibe su propia copia: un informe no puede alterar las filas de otro.
      if (position && known.has(student)) {
        const rows = (await loadBatch(sql, position, params)).get(student) ?? [];
        return { rows: structuredClone(rows) as R[], rowCount: rows.length };
      }
      const { rows, rowCount } = await load(sql, params);
      return { rows: structuredClone(rows) as R[], rowCount };
    },
    async exec() {
      throw new Error('El lector de informes no admite escrituras.');
    },
    transaction: (work) => work(reader),
    async close() {},
  };
  coverage.set(reader, known);
  return reader;
}
