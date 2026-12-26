import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { z } from 'zod';
import type { CourseClosingArchive } from './model';
import { buildAnnualRecoveryCsv, type CourseAnnualRecoverySummary } from './recovery';
import { DEFAULT_SCHOOL_TIMEZONE, formatReportTimestamp } from './school-clock';
import { openWorkbookArchive, type WorkbookArchive } from './workbook-archive';

export type BackupIssueCode =
  | 'INVALID_ZIP'
  | 'MISSING_MANIFEST'
  | 'MALFORMED_MANIFEST'
  | 'MISSING_FILE'
  | 'UNLISTED_FILE'
  | 'HASH_MISMATCH'
  | 'INVALID_JSON'
  | 'SCHEMA_VALIDATION_FAILED'
  | 'FK_ORPHAN_STUDENT'
  | 'FK_ORPHAN_COMPETENCY'
  | 'FK_ORPHAN_ACTIVITY'
  | 'FK_ORPHAN_GRADE'
  | 'FK_GRADE_COURSE_MISMATCH'
  | 'FK_ORPHAN_SESSION'
  | 'FK_ORPHAN_ATTENDANCE'
  | 'FK_ATTENDANCE_COURSE_MISMATCH'
  | 'FK_ORPHAN_RECOVERY'
  | 'FK_ORPHAN_FOLLOWUP'
  | 'ARCHIVE_HASH_TAMPERED'
  | 'ARCHIVE_FILE_MISSING';

export interface BackupVerificationIssue {
  code: BackupIssueCode;
  path?: string;
  message: string;
}

export interface BackupEntityCounts {
  courses: number;
  students: number;
  activities: number;
  grades: number;
  sessions: number;
  attendance: number;
  closingArchives: number;
  recoveries: number;
  followups: number;
}

export interface BackupVerificationReport {
  valid: boolean;
  restorable: boolean;
  format: string | null;
  schoolYear: string | null;
  checkedFiles: number;
  manifestDigestSha256: string | null;
  entityCounts: BackupEntityCounts;
  issues: BackupVerificationIssue[];
}

export interface BuildBackupBundleInput {
  exportedWorkspace: Record<string, unknown>;
  annualSummaries?: CourseAnnualRecoverySummary[];
  now?: Date;
  timeZone?: string;
}

const courseRowSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  name: z.string(),
});

const studentRowSchema = z.object({
  id: z.string().min(1),
  course_id: z.string().min(1),
  number: z.coerce.number(),
  name: z.string(),
});

const activityRowSchema = z.object({
  id: z.string().min(1),
  course_id: z.string().min(1),
  period: z.string().optional(),
  title: z.string().optional(),
});

const gradeRowSchema = z.object({
  course_id: z.string().min(1),
  activity_id: z.string().min(1),
  student_id: z.string().min(1),
});

const sessionRowSchema = z.object({
  id: z.string().min(1),
  course_id: z.string().min(1),
});

const attendanceRowSchema = z.object({
  course_id: z.string().min(1),
  session_id: z.string().min(1),
  student_id: z.string().min(1),
});

const competencyRowSchema = z.object({
  id: z.string().min(1),
  course_id: z.string().min(1),
});

const recoveryRowSchema = z.object({
  course_id: z.string().min(1),
  student_id: z.string().min(1),
});

const followupRowSchema = z.object({
  id: z.string().min(1),
  course_id: z.string().min(1),
  student_id: z.string().min(1),
});

const archiveRowSchema = z.object({
  id: z.string().min(1),
  courseId: z.string().nullable().optional(),
  courseCode: z.string(),
  courseName: z.string(),
  period: z.string(),
  schoolYear: z.string(),
  version: z.number().int().min(1),
  markdownContent: z.string(),
  sha256: z.string().min(32),
});

export const workspaceExportSchema = z.object({
  format: z.literal('registro-docente/v1'),
  schoolYear: z.string().min(4),
  exportedAt: z.string().min(10),
  courses: z.array(courseRowSchema),
  students: z.array(studentRowSchema),
  activities: z.array(activityRowSchema),
  grades: z.array(gradeRowSchema),
  sessions: z.array(sessionRowSchema),
  attendance: z.array(attendanceRowSchema),
  specificCompetencies: z.array(competencyRowSchema).optional().default([]),
  studentRecoveries: z.array(recoveryRowSchema).optional().default([]),
  studentFollowups: z.array(followupRowSchema).optional().default([]),
  closingArchives: z.array(archiveRowSchema).optional().default([]),
});

function sha256Bytes(data: Uint8Array | Buffer | string): string {
  const h = createHash('sha256');
  if (typeof data === 'string') h.update(data, 'utf8');
  else h.update(data);
  return h.digest('hex');
}

const EXPORT_PATH = 'backup/workspace-export.json';
/** Un año con 10 cursos de 40 estudiantes ronda los 45 MB descomprimido. */
const BUNDLE_LIMITS = {
  maxEntries: 5_000,
  maxEntryBytes: 100 * 1024 * 1024,
  maxTotalBytes: 150 * 1024 * 1024,
};
/**
 * Ese mismo año tiene 1,2 millones de valores. Leer un JSON ocupa mucho más que su texto: 88 KB
 * comprimidos de `{}` agotaban la memoria del servidor.
 */
const MAX_JSON_VALUES = 3_000_000;
/** Basta para saber qué pasa; un archivo hecho a propósito podría traer cientos de miles. */
const MAX_ISSUES = 100;

function parseExport(bytes: Uint8Array): unknown {
  let values = 0;
  // Cada valor va precedido de una coma, una llave o un corchete.
  for (const byte of bytes) if (byte === 0x2c || byte === 0x7b || byte === 0x5b) values++;
  if (values > MAX_JSON_VALUES) throw new Error('Demasiados valores para un respaldo.');
  return JSON.parse(new TextDecoder().decode(bytes));
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'item';
}

export function archiveMarkdownPath(
  archive: Pick<CourseClosingArchive, 'schoolYear' | 'courseCode' | 'period' | 'version' | 'id'>,
): string {
  const file = [
    safeSegment(archive.schoolYear),
    safeSegment(archive.courseCode),
    safeSegment(archive.period),
    `v${archive.version}`,
    safeSegment(archive.id),
  ].join('-');
  return `actas/${file}.md`;
}

/**
 * Empaqueta en un `.zip` verificable:
 * - `backup/workspace-export.json` (respaldo completo del año escolar)
 * - `actas/*.md` + `actas/INDEX.json` (todas las actas inmutables)
 * - `sabanas/*.csv` (resúmenes CSV de sábanas anuales de cada curso)
 * - `bundle-metadata.json` (sello horario America/Santo_Domingo y conteos)
 * - `MANIFEST.sha256` (hash SHA-256 de cada archivo interno)
 */
export async function buildAccountBackupBundle(input: BuildBackupBundleInput): Promise<{
  bytes: Uint8Array;
  fileName: string;
  manifestSha256: string;
  fileCount: number;
}> {
  const {
    exportedWorkspace,
    annualSummaries = [],
    now = new Date(),
    timeZone = DEFAULT_SCHOOL_TIMEZONE,
  } = input;

  const parsed = workspaceExportSchema.parse(exportedWorkspace);
  const files = new Map<string, Uint8Array>();
  const enc = new TextEncoder();

  // 1. JSON íntegro del espacio anual
  const workspaceJson = JSON.stringify(exportedWorkspace, null, 2);
  files.set('backup/workspace-export.json', enc.encode(workspaceJson));

  // 2. Actas .md inmutables + índice
  const archives = parsed.closingArchives;
  const archiveIndex = archives.map((a) => {
    const relPath = archiveMarkdownPath(a);
    files.set(relPath, enc.encode(a.markdownContent));
    return {
      id: a.id,
      courseId: a.courseId ?? null,
      courseCode: a.courseCode,
      courseName: a.courseName,
      schoolYear: a.schoolYear,
      period: a.period,
      version: a.version,
      sha256: a.sha256,
      path: relPath,
    };
  });
  files.set('actas/INDEX.json', enc.encode(JSON.stringify(archiveIndex, null, 2)));

  // 3. Sábanas anuales en CSV
  for (const summary of annualSummaries) {
    const csv = buildAnnualRecoveryCsv(summary);
    const csvPath = `sabanas/${safeSegment(summary.course.code)}-sabana-anual.csv`;
    files.set(csvPath, enc.encode(csv));
  }

  // 4. Metadatos del paquete
  const bundleMetadata = {
    bundleFormat: 'registro-docente-backup-bundle/v1',
    schoolYear: parsed.schoolYear,
    generatedAtIso: now.toISOString(),
    generatedAtSchoolClock: formatReportTimestamp(now, timeZone),
    counts: {
      courses: parsed.courses.length,
      students: parsed.students.length,
      activities: parsed.activities.length,
      grades: parsed.grades.length,
      sessions: parsed.sessions.length,
      attendance: parsed.attendance.length,
      closingArchives: archives.length,
      annualCsvSheets: annualSummaries.length,
    },
  };
  files.set('bundle-metadata.json', enc.encode(JSON.stringify(bundleMetadata, null, 2)));

  // 5. Construir MANIFEST.sha256 determinista ordenado por ruta
  const sortedPaths = [...files.keys()].sort((a, b) => a.localeCompare(b));
  const manifestLines = sortedPaths.map((relPath) => {
    const hash = sha256Bytes(files.get(relPath)!);
    return `${hash}  ${relPath}`;
  });
  const manifestContent = manifestLines.join('\n') + '\n';
  const manifestSha256 = sha256Bytes(manifestContent);

  const zip = new JSZip();
  for (const relPath of sortedPaths) {
    zip.file(relPath, files.get(relPath)!);
  }
  zip.file('MANIFEST.sha256', enc.encode(manifestContent));

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const fileName = `respaldo-integral-${safeSegment(parsed.schoolYear)}.zip`;

  return {
    bytes,
    fileName,
    manifestSha256,
    fileCount: sortedPaths.length + 1,
  };
}

function emptyCounts(): BackupEntityCounts {
  return {
    courses: 0,
    students: 0,
    activities: 0,
    grades: 0,
    sessions: 0,
    attendance: 0,
    closingArchives: 0,
    recoveries: 0,
    followups: 0,
  };
}

/**
 * Comprueba un respaldo sin tocar la base: huella SHA-256 de cada archivo contra MANIFEST.sha256,
 * esquema, referencias entre tablas y cada acta `.md`. `content` es lo exportado, si se pudo leer.
 */
export async function openBackupBundle(zipBytes: Uint8Array): Promise<{
  report: BackupVerificationReport;
  content: Record<string, unknown> | null;
}> {
  const unreadable = (message: string): { report: BackupVerificationReport; content: null } => ({
    report: {
      valid: false,
      restorable: false,
      format: null,
      schoolYear: null,
      checkedFiles: 0,
      manifestDigestSha256: null,
      entityCounts: emptyCounts(),
      issues: [{ code: 'INVALID_ZIP', message }],
    },
    content: null,
  });
  let zip: WorkbookArchive;
  try {
    zip = await openWorkbookArchive(zipBytes, BUNDLE_LIMITS);
  } catch {
    return unreadable('El archivo no es un paquete .zip válido o está truncado.');
  }
  try {
    let content: Record<string, unknown> | null = null;
    const report = await verifyContents(zip, (data) => (content = data));
    return { report, content };
  } catch {
    // Pasó el límite al descomprimirse o una parte está dañada: no se lee más.
    return unreadable('El paquete está dañado o es demasiado grande para ser un respaldo.');
  }
}

export const verifyBackupBundle = async (zipBytes: Uint8Array) =>
  (await openBackupBundle(zipBytes)).report;

async function verifyContents(
  zip: WorkbookArchive,
  onContent: (content: Record<string, unknown>) => void,
): Promise<BackupVerificationReport> {
  const issues: BackupVerificationIssue[] = [];
  const report = (issue: BackupVerificationIssue) => {
    if (issues.length < MAX_ISSUES) issues.push(issue);
  };
  let checkedFiles = 0;
  let manifestDigestSha256: string | null = null;
  const invalid = (): BackupVerificationReport => ({
    valid: false,
    restorable: false,
    format: null,
    schoolYear: null,
    checkedFiles,
    manifestDigestSha256,
    entityCounts: emptyCounts(),
    issues,
  });
  const manifestText = await zip.text('MANIFEST.sha256');
  if (manifestText === null) {
    report({
      code: 'MISSING_MANIFEST',
      path: 'MANIFEST.sha256',
      message: 'El paquete no contiene MANIFEST.sha256 para verificar su integridad.',
    });
    return invalid();
  }

  manifestDigestSha256 = sha256Bytes(manifestText);
  const expectedHashes = new Map<string, string>();

  for (const rawLine of manifestText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})\s{2}(.+)$/i.exec(line);
    if (!match) {
      report({
        code: 'MALFORMED_MANIFEST',
        path: 'MANIFEST.sha256',
        message: `Línea con formato inválido en MANIFEST.sha256: "${line.slice(0, 60)}"`,
      });
      continue;
    }
    expectedHashes.set(match[2]!, match[1]!.toLowerCase());
  }

  // Archivos reales dentro del zip (ignorando entradas de carpeta y MANIFEST.sha256)
  const actualPaths = zip.names.filter((name) => name !== 'MANIFEST.sha256');

  for (const actual of actualPaths) {
    if (!expectedHashes.has(actual)) {
      report({
        code: 'UNLISTED_FILE',
        path: actual,
        message: `Archivo no listado en MANIFEST.sha256 detectado dentro del paquete: ${actual}`,
      });
    }
  }

  let exported: Uint8Array | null = null;
  for (const [relPath, expectedHash] of expectedHashes.entries()) {
    const contentBytes = await zip.bytes(relPath);
    if (!contentBytes) {
      report({
        code: 'MISSING_FILE',
        path: relPath,
        message: `Falta el archivo declarado en MANIFEST.sha256: ${relPath}`,
      });
      continue;
    }
    checkedFiles += 1;
    if (relPath === EXPORT_PATH) exported = contentBytes;
    const actualHash = sha256Bytes(contentBytes);
    if (actualHash !== expectedHash) {
      report({
        code: 'HASH_MISMATCH',
        path: relPath,
        message: `El hash SHA-256 de ${relPath} no coincide (esperado ${expectedHash.slice(0, 12)}..., actual ${actualHash.slice(0, 12)}...).`,
      });
    }
  }

  exported ??= await zip.bytes(EXPORT_PATH);
  if (!exported) {
    if (!issues.some((i) => i.path === 'backup/workspace-export.json')) {
      report({
        code: 'MISSING_FILE',
        path: 'backup/workspace-export.json',
        message: 'Falta backup/workspace-export.json en el paquete de respaldo.',
      });
    }
    return invalid();
  }

  let rawExport: unknown;
  try {
    rawExport = parseExport(exported);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    report({
      code: 'INVALID_JSON',
      path: 'backup/workspace-export.json',
      message: 'backup/workspace-export.json contiene JSON malformado.',
    });
    return invalid();
  }

  const parsedResult = workspaceExportSchema.safeParse(rawExport);
  if (!parsedResult.success) {
    report({
      code: 'SCHEMA_VALIDATION_FAILED',
      path: 'backup/workspace-export.json',
      message: `Estructura del respaldo inválida: ${parsedResult.error.issues[0]?.message ?? 'fallo de esquema'}`,
    });
    return invalid();
  }

  onContent(rawExport as Record<string, unknown>);
  const data = parsedResult.data;
  const counts: BackupEntityCounts = {
    courses: data.courses.length,
    students: data.students.length,
    activities: data.activities.length,
    grades: data.grades.length,
    sessions: data.sessions.length,
    attendance: data.attendance.length,
    closingArchives: data.closingArchives.length,
    recoveries: data.studentRecoveries.length,
    followups: data.studentFollowups.length,
  };

  // Validación dry-run de integridad referencial cruzada
  const courseIds = new Set(data.courses.map((c) => c.id));
  const studentCourseById = new Map<string, string>();
  for (const st of data.students) {
    studentCourseById.set(st.id, st.course_id);
    if (!courseIds.has(st.course_id)) {
      report({
        code: 'FK_ORPHAN_STUDENT',
        message: `Estudiante ${st.id} (${st.name}) apunta a un curso inexistente (${st.course_id}).`,
      });
    }
  }

  for (const comp of data.specificCompetencies) {
    if (!courseIds.has(comp.course_id)) {
      report({
        code: 'FK_ORPHAN_COMPETENCY',
        message: `Competencia ${comp.id} apunta a un curso inexistente (${comp.course_id}).`,
      });
    }
  }

  const activityCourseById = new Map<string, string>();
  for (const act of data.activities) {
    activityCourseById.set(act.id, act.course_id);
    if (!courseIds.has(act.course_id)) {
      report({
        code: 'FK_ORPHAN_ACTIVITY',
        message: `Actividad ${act.id} apunta a un curso inexistente (${act.course_id}).`,
      });
    }
  }

  for (const g of data.grades) {
    const actCourse = activityCourseById.get(g.activity_id);
    const stCourse = studentCourseById.get(g.student_id);
    if (!courseIds.has(g.course_id) || !actCourse || !stCourse) {
      report({
        code: 'FK_ORPHAN_GRADE',
        message: `Calificación huérfana (activity=${g.activity_id}, student=${g.student_id}, course=${g.course_id}).`,
      });
    } else if (actCourse !== g.course_id || stCourse !== g.course_id) {
      report({
        code: 'FK_GRADE_COURSE_MISMATCH',
        message: `Calificación cruza cursos distintos (grade=${g.course_id}, activity=${actCourse}, student=${stCourse}).`,
      });
    }
  }

  const sessionCourseById = new Map<string, string>();
  for (const ses of data.sessions) {
    sessionCourseById.set(ses.id, ses.course_id);
    if (!courseIds.has(ses.course_id)) {
      report({
        code: 'FK_ORPHAN_SESSION',
        message: `Sesión de clase ${ses.id} apunta a un curso inexistente (${ses.course_id}).`,
      });
    }
  }

  for (const att of data.attendance) {
    const sesCourse = sessionCourseById.get(att.session_id);
    const stCourse = studentCourseById.get(att.student_id);
    if (!courseIds.has(att.course_id) || !sesCourse || !stCourse) {
      report({
        code: 'FK_ORPHAN_ATTENDANCE',
        message: `Marca de asistencia huérfana (session=${att.session_id}, student=${att.student_id}).`,
      });
    } else if (sesCourse !== att.course_id || stCourse !== att.course_id) {
      report({
        code: 'FK_ATTENDANCE_COURSE_MISMATCH',
        message: `Asistencia mezcla sesión y estudiante de cursos distintos (${sesCourse} vs ${stCourse}).`,
      });
    }
  }

  for (const rec of data.studentRecoveries) {
    const stCourse = studentCourseById.get(rec.student_id);
    if (!courseIds.has(rec.course_id) || stCourse !== rec.course_id) {
      report({
        code: 'FK_ORPHAN_RECOVERY',
        message: `Registro de recuperación huérfano o con curso discordante (student=${rec.student_id}).`,
      });
    }
  }

  for (const fol of data.studentFollowups) {
    const stCourse = studentCourseById.get(fol.student_id);
    if (!courseIds.has(fol.course_id) || stCourse !== fol.course_id) {
      report({
        code: 'FK_ORPHAN_FOLLOWUP',
        message: `Seguimiento ${fol.id} huérfano o con curso discordante (student=${fol.student_id}).`,
      });
    }
  }

  // Verificar actas .md dentro del JSON y dentro de actas/*.md
  for (const arch of data.closingArchives) {
    const computed = sha256Bytes(arch.markdownContent);
    if (computed !== arch.sha256.toLowerCase()) {
      report({
        code: 'ARCHIVE_HASH_TAMPERED',
        message: `El acta ${arch.id} (${arch.courseCode} · ${arch.period}) no supera la verificación SHA-256.`,
      });
    }
    const mdPath = archiveMarkdownPath(arch);
    if (!zip.names.includes(mdPath)) {
      report({
        code: 'ARCHIVE_FILE_MISSING',
        path: mdPath,
        message: `El acta ${arch.id} figura en el respaldo JSON pero falta su archivo ${mdPath}.`,
      });
    }
  }

  const valid = issues.length === 0;
  return {
    valid,
    restorable: valid,
    format: data.format,
    schoolYear: data.schoolYear,
    checkedFiles,
    manifestDigestSha256,
    entityCounts: counts,
    issues,
  };
}
