import { randomUUID } from 'node:crypto';
import { openBackupBundle, type BackupVerificationReport } from './account-backup-bundle';
import { SECTIONS } from './backup';
import { freezeRules } from './closed-rules';
import {
  documents,
  isRestored,
  sameDocument,
  signRestored,
  signedByServer,
} from './course-documents';
import type { DBAdapter } from './db';
import type { EvaluationProfileConfig } from './evaluation-profile';
import { AppError, type CourseClosingArchive } from './model';
import type { RegistroService } from './service';

/**
 * Devuelve al registro un respaldo descargado antes. Todo o nada, dentro de una transacción, y solo
 * en un año escolar sin cursos: nunca escribe encima de lo que hay.
 *
 * Restaura cada tabla que se exporta (`SECTIONS` de backup.ts) con las columnas que traiga el
 * archivo, así que una tabla o una columna nueva entra sin tocar este módulo.
 */
export type RestoreExecutionMode =
  'sql-dry-run' | 'restore-into-empty' | 'restore-as-new-workspace';

export interface RestoreBackupOptions {
  /** Cuenta que tiene la sesión. */
  accountOwnerId: string;
  /** El año escolar vacío que recibe el respaldo con `restore-into-empty`. */
  targetWorkspaceOwnerId: string;
  /** El año escolar que se crea con `restore-as-new-workspace`. */
  targetSchoolYear?: string;
  /** `sql-dry-run` prueba el contenido sin elegir destino. */
  mode: RestoreExecutionMode;
  /** Hace lo mismo que al restaurar, con el mismo destino, y lo deshace al final. */
  dryRun?: boolean;
  alwaysRemapUuids?: boolean;
  /** Aplica el límite de estudiantes de la cuenta. */
  service?: Pick<RegistroService, 'activeStudentCount' | 'assertStudentLimit'>;
}

export interface RestoreTableStats {
  courses: number;
  specificCompetencies: number;
  students: number;
  scheduledSessions: number;
  sessions: number;
  attendance: number;
  criteria: number;
  activities: number;
  grades: number;
  quickGradeBatches: number;
  quickGradeColumns: number;
  quickGradeScores: number;
  recoveries: number;
  followups: number;
  closingArchives: number;
}

export interface RestoreBackupResult {
  mode: RestoreExecutionMode;
  committed: boolean;
  targetOwnerId: string;
  schoolYear: string;
  remappedUuidCount: number;
  /** Actas que volvieron sin poder demostrar que las emitió este sistema. */
  uncertifiedArchives: number;
  /** El respaldo es de una versión que no exportaba todo lo que hoy se guarda. */
  olderFormat: boolean;
  verification: BackupVerificationReport;
  inserted: RestoreTableStats;
}

type Row = Record<string, unknown>;
type Section = keyof typeof SECTIONS;
type Payload = Partial<Record<Section, Row[]>> & {
  schoolYear: string;
  /** Registro del que salió: entra en la firma de sus actas. */
  ownerId?: string;
  closingArchives?: CourseClosingArchive[];
};

/** Cuentan lo que pasó en el registro original; el restaurado empieza su propio historial. */
const NOT_RESTORED: readonly Section[] = ['audit', 'courseHandovers'];
/** Las crea la aplicación en cada año escolar: las del respaldo ocupan su lugar. */
const REPLACED: readonly Section[] = [
  'periodScorePlans',
  'curriculumSequences',
  'plans',
  'evaluationProfiles',
  'teacherTimetable',
  'teacherProfile',
];
/** Nombres que usaban los respaldos anteriores. */
const FORMER_NAMES: Partial<Record<Section, Record<string, string>>> = {
  sessions: { session_date: 'date' },
  scheduledSessions: { session_date: 'date' },
  activities: { activity_date: 'date' },
};
const ROWS_PER_QUERY = 2_000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 36 && value.search(UUID) === 0;

/** Deshace la transacción de una prueba y lleva fuera su resultado. */
class DryRun {
  constructor(readonly result: RestoreBackupResult) {}
}

export async function restoreAccountBackupBundle(
  db: DBAdapter,
  zipBytes: Uint8Array,
  options: RestoreBackupOptions,
): Promise<RestoreBackupResult> {
  const { report: verification, content } = await openBackupBundle(zipBytes);
  if (!verification.valid || !verification.restorable || !content)
    throw new AppError(
      422,
      `No se restauró nada: ${verification.issues[0]?.message ?? 'el respaldo no está completo.'}`,
      'INVALID_BACKUP_BUNDLE',
    );
  const payload = content as Payload;
  try {
    return await db.transaction(async (tx) => {
      const result = await restore(tx, payload, options, verification);
      if (!result.committed) throw new DryRun(result);
      return result;
    });
  } catch (error) {
    if (error instanceof DryRun) return error.result;
    // Un dato que la base no admite: el archivo se editó o es de otro programa.
    if (/^(22|23)/.test((error as { code?: string }).code ?? ''))
      throw new AppError(
        422,
        'El respaldo tiene datos que no son válidos. No se restauró nada.',
        'INVALID_BACKUP_BUNDLE',
      );
    throw error;
  }
}

async function restore(
  tx: DBAdapter,
  payload: Payload,
  options: RestoreBackupOptions,
  verification: BackupVerificationReport,
): Promise<RestoreBackupResult> {
  const { accountOwnerId: account, service } = options;
  await tx.query('INSERT INTO workspaces(owner_id) VALUES($1) ON CONFLICT DO NOTHING', [account]);
  // Primero se bloquean los años de la cuenta y después se leen: la segunda de dos restauraciones a
  // la vez tiene que ver lo que guardó la primera.
  const years = 'FROM workspaces WHERE coalesce(teacher_owner,owner_id)=$1 ORDER BY owner_id';
  await tx.query(`SELECT 1 ${years} FOR UPDATE`, [account]);
  const spaces = (
    await tx.query<{ owner_id: string; school_year: string }>(
      `SELECT owner_id,school_year ${years}`,
      [account],
    )
  ).rows;
  const target = await destination(tx, payload, options, spaces);
  const studentsBefore = (await service?.activeStudentCount(target.owner, tx)) ?? 0;

  const sections = (Object.keys(SECTIONS) as Section[]).filter(
    (section) => !NOT_RESTORED.includes(section),
  );
  const columns = await tableColumns(tx, [
    ...sections.map((section) => SECTIONS[section] as string),
    ARCHIVES,
  ]);
  const rows = new Map(sections.map((section) => [section, rowsOf(payload, section)] as const));
  if (!rows.get('plans')!.length)
    throw new AppError(
      422,
      'El respaldo no trae los períodos del año. No se restauró nada.',
      'INVALID_BACKUP_BUNDLE',
    );
  // Lo que el respaldo no trae se queda como está.
  for (const section of REPLACED)
    if (rows.get(section)!.length)
      await tx.query(`DELETE FROM ${SECTIONS[section]} WHERE owner_id=$1`, [target.owner]);
  const archives = payload.closingArchives ?? [];
  const ids = await identifiers(tx, [...rows, ['closingArchives', archives]] as const, columns, {
    owner: target.owner,
    criteria: rows.get('criteria')!,
    replaceAll: Boolean(options.alwaysRemapUuids) || options.mode === 'sql-dry-run',
  });

  // Las referencias entre tablas se comprueban juntas al final, no según el orden de los bloques.
  await tx.query('SET CONSTRAINTS ALL DEFERRED');
  const inserted = new Map<Section, number>();
  for (const [section, all] of rows) {
    const table = SECTIONS[section];
    const names = columns.get(table)!;
    // Los niveles de un criterio van con él: si ya estaba en el catálogo, sus niveles también.
    const key = section === 'criterionValues' ? 'criterion_id' : 'id';
    const pending = all.filter((row) => !ids.alreadyHere(row[key]));
    await insertRows(tx, table, names, pending, (row) => ({
      ...ids.replace(row),
      ...(names.includes('id') && !row.id ? { id: randomUUID() } : {}),
      ...(section === 'evaluationProfiles' ? { school_year: target.year } : {}),
      // Un curso cerrado no admite escrituras: se cierra otra vez cuando ya tiene sus datos.
      ...(section === 'courses' ? { archived: false, archived_at: null, closed_periods: [] } : {}),
      owner_id: target.owner,
    }));
    inserted.set(section, pending.length);
  }
  await service?.assertStudentLimit(target.owner, tx, studentsBefore);
  await closeCourses(tx, target.owner, rows.get('courses')!.map(ids.replace));
  const uncertified = await restoreArchives(tx, {
    payload,
    owner: target.owner,
    spaces: spaces.map((space) => space.owner_id),
    columns: columns.get(ARCHIVES)!,
    ids,
  });
  await tx.query('SET CONSTRAINTS ALL IMMEDIATE');

  const count = (section: Section) => inserted.get(section) ?? 0;
  const stats: RestoreTableStats = {
    courses: count('courses'),
    specificCompetencies: count('specificCompetencies'),
    students: count('students'),
    scheduledSessions: count('scheduledSessions'),
    sessions: count('sessions'),
    attendance: count('attendance'),
    criteria: count('criteria'),
    activities: count('activities'),
    grades: count('grades'),
    quickGradeBatches: count('quickGradeBatches'),
    quickGradeColumns: count('quickGradeColumns'),
    quickGradeScores: count('quickGradeScores'),
    recoveries: count('studentRecoveries'),
    followups: count('studentFollowups'),
    closingArchives: archives.length,
  };
  await tx.query(
    `INSERT INTO audit_entries(id,owner_id,operation,entity_id,after_data) VALUES($1,$2,'workspace.backup.restored',$3,$4::jsonb)`,
    [
      randomUUID(),
      target.owner,
      target.year,
      JSON.stringify({
        mode: options.mode,
        sourceSchoolYear: payload.schoolYear,
        manifestDigestSha256: verification.manifestDigestSha256,
        remappedUuidCount: ids.replaced,
        uncertifiedArchives: uncertified,
        stats,
      }),
    ],
  );
  return {
    mode: options.mode,
    committed: options.mode !== 'sql-dry-run' && !options.dryRun,
    targetOwnerId: target.owner,
    schoolYear: target.year,
    remappedUuidCount: ids.replaced,
    uncertifiedArchives: uncertified,
    olderFormat: sections.some((section) => !Array.isArray(payload[section])),
    verification,
    inserted: stats,
  };
}

/** El año escolar que recibe los datos. Nunca uno que ya tenga cursos. */
async function destination(
  tx: DBAdapter,
  payload: Payload,
  { mode, targetWorkspaceOwnerId, targetSchoolYear, accountOwnerId }: RestoreBackupOptions,
  spaces: { owner_id: string; school_year: string }[],
) {
  if (mode === 'sql-dry-run') {
    const owner = `dry-run:${randomUUID()}`;
    await tx.query('INSERT INTO workspaces(owner_id,school_year) VALUES($1,$2)', [
      owner,
      payload.schoolYear,
    ]);
    return { owner, year: payload.schoolYear };
  }
  if (mode === 'restore-into-empty') {
    const space = spaces.find((item) => item.owner_id === targetWorkspaceOwnerId);
    if (!space) throw new AppError(403, 'Ese año escolar no es de tu cuenta.', 'FORBIDDEN');
    const { rows } = await tx.query('SELECT 1 FROM courses WHERE owner_id=$1 LIMIT 1', [
      space.owner_id,
    ]);
    if (rows.length)
      throw new AppError(
        409,
        'Este año escolar ya tiene cursos, y un respaldo no se escribe encima de ellos. Restáuralo en otro año escolar.',
        'WORKSPACE_NOT_EMPTY',
      );
    if (space.school_year !== payload.schoolYear)
      throw new AppError(
        409,
        `Este respaldo es de ${payload.schoolYear} y tienes abierto ${space.school_year}. Restáuralo como copia en otro año escolar.`,
        'SCHOOL_YEAR_MISMATCH',
      );
    return { owner: space.owner_id, year: space.school_year };
  }
  const year = targetSchoolYear?.trim().replace('–', '-') || payload.schoolYear;
  const [, start, end] = /^(\d{4})-(\d{4})$/.exec(year) ?? [];
  if (!start || Number(end) !== Number(start) + 1)
    throw new AppError(400, 'Escribe el año escolar con sus dos años seguidos, como 2025-2026.');
  const years = spaces.map((space) => space.school_year).sort();
  if (years.includes(year))
    throw new AppError(
      409,
      `Ya tienes el año escolar ${year}. Elige uno que no exista en tu cuenta.`,
      'SCHOOL_YEAR_EXISTS',
    );
  if (year !== payload.schoolYear && year > years.at(-1)!)
    throw new AppError(
      409,
      `${year} todavía no ha empezado en tu cuenta. Si la copia ocupa su lugar, no podrás abrirlo vacío cuando llegue. Elige un año anterior.`,
      'FUTURE_SCHOOL_YEAR',
    );
  const owner = `school:${year}:${randomUUID()}`;
  await tx.query('INSERT INTO workspaces(owner_id,teacher_owner,school_year) VALUES($1,$2,$3)', [
    owner,
    accountOwnerId,
    year,
  ]);
  return { owner, year };
}

function rowsOf(payload: Payload, section: Section): Row[] {
  const rows = payload[section];
  if (!Array.isArray(rows)) return [];
  const former = Object.entries(FORMER_NAMES[section] ?? {});
  return rows.map((row) => ({
    ...row,
    ...Object.fromEntries(former.map(([name, before]) => [name, row[name] ?? row[before]])),
  }));
}

async function tableColumns(tx: DBAdapter, tables: string[]) {
  const columns = new Map<string, string[]>(tables.map((table) => [table, []]));
  const { rows } = await tx.query<{ table: string; column: string }>(
    `SELECT table_name AS table,column_name AS column FROM information_schema.columns
     WHERE table_schema='public' AND table_name=ANY($1::text[]) ORDER BY ordinal_position`,
    [tables],
  );
  for (const row of rows) columns.get(row.table)!.push(row.column);
  return columns;
}

/**
 * Los identificadores del respaldo se conservan, salvo los que ya usa otro registro de esta base: esos
 * se cambian en todas partes donde aparezcan, también dentro de una rúbrica o del horario.
 */
async function identifiers(
  tx: DBAdapter,
  sections: readonly (readonly [string, readonly { id?: unknown }[]])[],
  columns: Map<string, string[]>,
  { owner, criteria, replaceAll }: { owner: string; criteria: Row[]; replaceAll: boolean },
) {
  const known = new Set(
    sections
      .flatMap(([, rows]) => rows.map((row) => row.id).filter(isUuid))
      .map((id) => id.toLowerCase()),
  );
  // El catálogo no admite dos criterios con el mismo nombre: se usa el que ya tenía el año. Cada
  // actividad guarda su propia copia de los niveles, así que sus notas no cambian.
  const catalog = new Map(
    (
      await tx.query<{ id: string; label: string }>(
        'SELECT id::text AS id,label FROM evaluation_criteria WHERE owner_id=$1',
        [owner],
      )
    ).rows.map((row) => [row.label, row.id]),
  );
  const sameLabel = new Map<string, string>();
  for (const row of criteria) {
    const id = catalog.get(String(row.label));
    if (id && isUuid(row.id)) sameLabel.set(row.id.toLowerCase(), id);
  }
  const tables = [...columns].filter(([, names]) => names.includes('id')).map(([table]) => table);
  const taken = new Map(
    (
      await tx.query<{ id: string; owner_id: string }>(
        tables
          .map((table) => `SELECT id::text AS id,owner_id FROM ${table} WHERE id=ANY($1::uuid[])`)
          .join(' UNION ALL '),
        [[...known]],
      )
    ).rows.map((row) => [row.id, row.owner_id]),
  );
  const changed = new Map<string, string>();
  for (const id of known)
    if (sameLabel.has(id)) changed.set(id, sameLabel.get(id)!);
    else if (replaceAll || (taken.has(id) && taken.get(id) !== owner))
      changed.set(id, randomUUID());
  const swap = (text: string) => text.replace(UUID, (id) => changed.get(id.toLowerCase()) ?? id);
  return {
    replaced: changed.size,
    /** El año escolar conserva algo de antes, como un acta o un criterio del catálogo. */
    alreadyHere: (id: unknown) =>
      isUuid(id) &&
      (sameLabel.has(id.toLowerCase()) ||
        (taken.get(id.toLowerCase()) === owner && !changed.has(id.toLowerCase()))),
    replace: <T extends object>(row: T): T =>
      changed.size ? (JSON.parse(swap(JSON.stringify(row))) as T) : row,
    one: (id: string | null) => (id === null ? null : swap(id)),
  };
}

/** Por bloques: un año de clases son decenas de miles de marcas, y una consulta por fila no termina. */
async function insertRows(
  tx: DBAdapter,
  table: string,
  known: string[],
  rows: Row[],
  prepare: (row: Row) => Row,
) {
  if (!rows.length) return;
  const present = new Set(Object.keys(prepare(rows[0]!)));
  for (const row of rows) for (const name in row) present.add(name);
  // Solo columnas que existen en la tabla: los nombres nunca salen del archivo.
  const names = known.filter((name) => present.has(name)).join(',');
  for (let start = 0; start < rows.length; start += ROWS_PER_QUERY)
    await tx.query(
      `INSERT INTO ${table}(${names}) SELECT ${names} FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,
      [JSON.stringify(rows.slice(start, start + ROWS_PER_QUERY).map(prepare))],
    );
}

async function closeCourses(tx: DBAdapter, owner: string, courses: Row[]) {
  await tx.query(
    `UPDATE courses c SET archived=coalesce(r.archived,false),
       archived_at=CASE WHEN r.archived THEN coalesce(r.archived_at,now()) END,
       closed_periods=coalesce(r.closed_periods,'{}'),lifecycle_revision=coalesce(r.lifecycle_revision,0)
     FROM jsonb_populate_recordset(NULL::courses,$2::jsonb) r WHERE c.owner_id=$1 AND c.id=r.id`,
    [owner, JSON.stringify(courses)],
  );
  // Los respaldos anteriores no traían las reglas con que se cerró cada período: se toman las que
  // vienen en el mismo archivo, antes de que el docente pueda cambiarlas.
  const { rows } = await tx.query<{ id: string; period: string; profile: unknown }>(
    `SELECT c.id,p.period,coalesce(c.evaluation_profile,(SELECT config FROM evaluation_profiles
         WHERE owner_id=$1 ORDER BY version DESC LIMIT 1)) AS profile
     FROM courses c CROSS JOIN unnest(c.closed_periods) AS p(period)
     WHERE c.owner_id=$1 AND NOT EXISTS(SELECT 1 FROM course_closed_rules r
       WHERE r.owner_id=$1 AND r.course_id=c.id AND r.period=p.period)
     ORDER BY p.period='ANUAL'`,
    [owner],
  );
  for (const row of rows)
    if (row.profile)
      await freezeRules(tx, owner, row.id, row.period, row.profile as EvaluationProfileConfig);
}

function isoDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime()))
    throw new AppError(
      422,
      'Un acta del respaldo no tiene una fecha válida.',
      'INVALID_BACKUP_BUNDLE',
    );
  return date.toISOString();
}

const ARCHIVES = 'course_closing_archives';
/**
 * Las actas vuelven con su texto intacto. Solo se firman de nuevo las que se demuestra que emitió este
 * sistema: porque la original sigue guardada en la cuenta, o porque llevan la firma del servidor. Las
 * demás quedan marcadas: cualquiera puede editar un .zip y volver a calcular sus huellas.
 */
async function restoreArchives(
  tx: DBAdapter,
  {
    payload,
    owner,
    spaces,
    columns,
    ids,
  }: {
    payload: Payload;
    owner: string;
    /** Los años escolares de la cuenta. */
    spaces: string[];
    columns: string[];
    ids: Awaited<ReturnType<typeof identifiers>>;
  },
) {
  const archives = (payload.closingArchives ?? []).filter((item) => !ids.alreadyHere(item.id));
  if (!archives.length) return 0;
  const originals = new Map<string, CourseClosingArchive>();
  for (const space of spaces) {
    // Un acta dañada no sirve para certificar otra, pero tampoco impide restaurar el resto.
    const saved = await documents(tx, space).catch((error) => {
      if (error instanceof AppError) return [];
      throw error;
    });
    for (const document of saved) if (!isRestored(document)) originals.set(document.id, document);
  }
  // La firma incluye el registro que la emitió. Uno que hoy es de otra cuenta no sirve de prueba.
  const issuer = payload.ownerId ?? '';
  const { rows } = await tx.query('SELECT 1 FROM workspaces WHERE owner_id=$1', [issuer]);
  const ownIssuer = spaces.includes(issuer) || (!rows.length && issuer.startsWith('school:'));

  let uncertified = 0;
  const pending = archives.map((archive) => {
    const original = originals.get(archive.id);
    const certified =
      (original !== undefined && sameDocument(original, archive)) ||
      (ownIssuer && signedByServer(archive, issuer));
    if (!certified) uncertified++;
    // Campo por campo, como se leerá de la base: la firma cubre exactamente estos datos.
    const restored: CourseClosingArchive = {
      id: ids.one(archive.id)!,
      courseId: ids.one(archive.courseId ?? null),
      courseCode: archive.courseCode,
      courseName: archive.courseName,
      period: archive.period,
      educationLevel: archive.educationLevel ?? null,
      studentCount: archive.studentCount ?? 0,
      sha256: archive.sha256.toLowerCase(),
      closedAt: isoDate(archive.closedAt),
      schoolYear: archive.schoolYear,
      archiveType: archive.archiveType ?? 'legacy',
      version: archive.version,
      previousArchiveId: ids.one(archive.previousArchiveId ?? null),
      sourceRevision: archive.sourceRevision == null ? null : String(archive.sourceRevision),
      createdBy: archive.createdBy ?? null,
      integritySignature: null,
      markdownContent: archive.markdownContent,
      summary: archive.summary ?? null,
    };
    return {
      id: restored.id,
      owner_id: owner,
      course_id: restored.courseId,
      course_code: restored.courseCode,
      course_name: restored.courseName,
      period: restored.period,
      education_level: restored.educationLevel,
      student_count: restored.studentCount,
      markdown_content: restored.markdownContent,
      sha256: restored.sha256,
      closed_at: restored.closedAt,
      school_year: restored.schoolYear,
      archive_type: restored.archiveType,
      version: restored.version,
      previous_archive_id: restored.previousArchiveId,
      source_revision: restored.sourceRevision,
      created_by: restored.createdBy,
      summary_json: restored.summary,
      integrity_signature:
        certified && restored.archiveType === 'legacy'
          ? null
          : signRestored(restored, owner, certified),
    };
  });
  // De la primera versión a la última: cada una puede apuntar a la anterior.
  pending.sort((a, b) => a.version - b.version);
  for (let start = 0; start < pending.length; start += 25)
    await insertRows(tx, ARCHIVES, columns, pending.slice(start, start + 25), (row) => row);
  return uncertified;
}
