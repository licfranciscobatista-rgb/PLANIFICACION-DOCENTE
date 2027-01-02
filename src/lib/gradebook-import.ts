import { payloadHash } from './engine';
import { lockCourse } from './course-documents';
import { AppError, type Activity, type Course, type GradeRow } from './model';
import {
  RECOVERY_PERIODS,
  type CourseAnnualRecoverySummary,
  type RecoveryPeriodKey,
} from './recovery';
import { parseScore, round2 } from './rounding';
import type { RegistroService } from './service';
import { columnLetter, openWorkbook, type SheetRows } from './workbook-reader';

/**
 * Vuelve a traer al registro lo que el docente editó en el libro de calificaciones descargado.
 *
 * El libro lleva oculto qué decía cada celda al descargarse. Con eso se distinguen tres casos: lo que
 * el docente cambió en Excel, que se importa; lo que cambió en el registro después de descargar, que
 * se respeta; y lo que cambió en los dos lados, que no se toca y se avisa. Una columna solo se
 * reconoce por el identificador de su actividad: nunca se adivina por su posición ni por su título.
 */
export type GradebookImportIssueSeverity = 'blocked' | 'warning';

export type GradebookImportIssueCode =
  | 'WORKBOOK_WITHOUT_BASE'
  | 'COURSE_MISMATCH'
  | 'COURSE_ARCHIVED_READ_ONLY'
  | 'PERIOD_CLOSED_READ_ONLY'
  | 'UNKNOWN_STUDENT'
  | 'STUDENT_IDENTITY_CONFLICT'
  | 'ACTIVITY_NOT_FOUND'
  | 'DUPLICATE_COLUMN'
  | 'CHANGED_SINCE_DOWNLOAD'
  | 'INVALID_NUMBER'
  | 'SCORE_OUT_OF_RANGE'
  | 'RECOVERY_OUT_OF_RANGE'
  | 'QUALITATIVE_COURSE_UNSUPPORTED'
  | 'COMPLETIVO_NOT_ALLOWED_FOR_LEVEL'
  | 'INSTRUMENT_ACTIVITY_SKIPPED';

export interface GradebookImportIssue {
  sheet: string;
  row: number;
  column: string;
  student: string;
  code: GradebookImportIssueCode;
  severity: GradebookImportIssueSeverity;
  message: string;
}

export interface GradeCellDiff {
  activityId: string;
  activityTitle: string;
  period: string;
  maxPoints: number;
  studentId: string;
  studentNumber: number;
  studentName: string;
  previousScore: number | null;
  nextScore: number | null;
  changeKind: 'added' | 'updated' | 'cleared';
}

const RECOVERY_FIELDS = [
  'rp1',
  'rp2',
  'rp3',
  'rp4',
  'completivoExam',
  'extraordinarioExam',
] as const;
export type RecoveryFieldKey = (typeof RECOVERY_FIELDS)[number];
const RECOVERY_NAMES: Record<RecoveryFieldKey, string> = {
  rp1: 'la RP de P1',
  rp2: 'la RP de P2',
  rp3: 'la RP de P3',
  rp4: 'la RP de P4',
  completivoExam: 'el examen Completivo',
  extraordinarioExam: 'el examen Extraordinario',
};
/** Encabezados de la sábana anual que se pueden editar. */
const RECOVERY_HEADERS: Record<RecoveryFieldKey, string[]> = {
  rp1: ['rp1'],
  rp2: ['rp2'],
  rp3: ['rp3'],
  rp4: ['rp4'],
  completivoExam: ['ex. completivo', 'examen completivo', 'prueba completiva'],
  extraordinarioExam: ['ex. extraordinario', 'examen extraordinario', 'prueba extraordinaria'],
};

export interface RecoveryCellDiff {
  studentId: string;
  studentNumber: number;
  studentName: string;
  field: RecoveryFieldKey;
  previousValue: number | null;
  nextValue: number | null;
}

export interface GradebookImportPreview {
  courseId: string;
  courseCode: string;
  /** Huella de los cambios que se muestran: al confirmar solo se guardan esos mismos. */
  previewHash: string;
  canApply: boolean;
  summary: {
    inspectedSheets: string[];
    matchedStudents: number;
    activitiesMatched: number;
    addedGrades: number;
    updatedGrades: number;
    clearedGrades: number;
    unchangedGrades: number;
    recoveryChanges: number;
    blockedIssues: number;
    warnings: number;
  };
  gradeChanges: GradeCellDiff[];
  recoveryChanges: RecoveryCellDiff[];
  issues: GradebookImportIssue[];
}

export interface GradebookImportApplyResult {
  preview: GradebookImportPreview;
  appliedActivities: number;
  appliedGradeCells: number;
  appliedRecoveryStudents: number;
}

/** El registro tal como está ahora, para compararlo con el libro. */
interface RegisterState {
  course: Pick<Course, 'id' | 'code' | 'archived' | 'closedPeriods' | 'students'>;
  activities: Activity[];
  gradesByActivity: Record<string, GradeRow[]>;
  annualSummary: CourseAnnualRecoverySummary;
}
export interface AnalyzeGradebookImportInput extends RegisterState {
  bytes: Uint8Array;
  /** Permite que una celda que el docente vació borre la nota guardada. */
  allowClearExistingScores?: boolean;
}

const EMPTY_CELL = new Set(['', '—', '-', '–', 'pend.', 'pend', 'pendiente', 'n/a', 's/c']);
const FOOTER = /^(firma[ :]|coordinacion |direccion |revision |sello |observaciones:|nota:)/;

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
/** Al exportar se antepone un apóstrofo a lo que Excel leería como fórmula. */
const withoutQuote = (value: string) => value.trim().replace(/^'(?=[=+\-@])/, '');

/** La misma nota con dos decimales, que es lo que se lee de una celda. */
const same = (a: number | null, b: number | null) =>
  a === b || (a !== null && b !== null && round2(a) === round2(b));

type CellValue = { score: number | null } | { invalid: string };
function readScore(raw: string | undefined): CellValue {
  const text = (raw ?? '').trim();
  if (EMPTY_CELL.has(text.toLowerCase())) return { score: null };
  const negative = text.startsWith('-');
  const score = parseScore(text.replace(/^[+-]/, '').replace(/^(?=[.,]\d)/, '0'));
  return score === null ? { invalid: text } : { score: round2(negative ? -score : score) };
}

interface GradebookFile {
  sheetNames: string[];
  sheets: Map<string, SheetRows>;
  meta: Map<string, string>;
}
/** Lee solo las hojas que se comparan, con los límites de `openWorkbook` contra archivos maliciosos. */
async function readGradebook(bytes: Uint8Array): Promise<GradebookFile> {
  try {
    const { sheets } = await openWorkbook(bytes);
    const read = new Map<string, SheetRows>();
    for (const sheet of sheets) {
      const name = sheet.name.toUpperCase().replace(/\s+/g, '_');
      if (['_META', 'SABANA_ANUAL', ...RECOVERY_PERIODS].includes(name) && !read.has(name))
        read.set(name, (await sheet.read()) ?? new Map());
    }
    const meta = new Map<string, string>();
    for (const row of read.get('_META')?.values() ?? [])
      meta.set(row.get(1) ?? '', row.get(2) ?? '');
    return {
      sheetNames: sheets.filter((sheet) => sheet.state === 'visible').map((sheet) => sheet.name),
      sheets: read,
      meta,
    };
  } catch (error) {
    throw new AppError(
      400,
      error instanceof Error ? error.message : 'El archivo no es un libro de Excel válido.',
    );
  }
}

/** Lo que decía el libro al descargarlo. `null` si es de otra versión o perdió su hoja oculta. */
function downloadedState(meta: Map<string, string>) {
  const list = <T>(key: string): T[] => {
    const value: unknown = JSON.parse(meta.get(key) ?? '');
    if (!Array.isArray(value)) throw new Error(key);
    return value as T[];
  };
  try {
    const position = new Map(
      list<{ id: string }>('studentIdsJson').map(({ id }, index) => [id, index] as const),
    );
    const columns = Object.fromEntries(
      RECOVERY_PERIODS.map((period) => [period, list<string>(`columns:${period}`)]),
    ) as Record<RecoveryPeriodKey, string[]>;
    const activities = new Map(
      Object.values(columns)
        .flat()
        .map((id) => {
          const saved = JSON.parse(meta.get(`activity:${id}`) ?? '') as {
            title: string;
            scores: (number | null)[];
          };
          if (!Array.isArray(saved.scores)) throw new Error(id);
          return [id, saved] as const;
        }),
    );
    const recoveries = list<(number | null)[]>('recoveries');
    return {
      columns,
      title: (activityId: string) => activities.get(activityId)?.title || 'Una actividad',
      score: (activityId: string, studentId: string) =>
        activities.get(activityId)?.scores[position.get(studentId) ?? -1] ?? null,
      recovery: (studentId: string, field: RecoveryFieldKey) =>
        recoveries[position.get(studentId) ?? -1]?.[RECOVERY_FIELDS.indexOf(field)] ?? null,
    };
  } catch {
    return null;
  }
}

/** Fila de encabezados y columna de cada dato del estudiante. */
function findHeader(rows: SheetRows) {
  for (const [number, cells] of rows) {
    const columns = [...cells].map(([column, text]) => ({ column, text, name: normalize(text) }));
    const find = (test: (name: string) => boolean) =>
      columns.find(({ name }) => test(name))?.column;
    const name = find((item) => item === 'estudiante' || item === 'nombre del estudiante');
    const order = find((item) => item.startsWith('n.') || item === 'no' || item === 'numero');
    const code = find((item) => item === 'matricula' || item === 'id');
    if (name !== undefined && (order !== undefined || code !== undefined))
      return { number, columns, name, order, code };
  }
  return null;
}

function compare(
  file: GradebookFile,
  { course, activities, gradesByActivity, annualSummary }: RegisterState,
  allowClear: boolean,
): GradebookImportPreview {
  const issues: GradebookImportIssue[] = [];
  const gradeChanges: GradeCellDiff[] = [];
  const recoveryChanges: RecoveryCellDiff[] = [];
  const matchedStudents = new Set<string>();
  const matchedActivities = new Set<string>();
  let unchangedGrades = 0;

  const report = (
    code: GradebookImportIssueCode,
    severity: GradebookImportIssueSeverity,
    message: string,
    at: Partial<Pick<GradebookImportIssue, 'sheet' | 'row' | 'column' | 'student'>> = {},
  ) =>
    issues.push({
      sheet: 'Libro',
      row: 1,
      column: 'A',
      student: '',
      ...at,
      code,
      severity,
      message,
    });

  const result = (): GradebookImportPreview => {
    const count = (severity: GradebookImportIssueSeverity) =>
      issues.filter((issue) => issue.severity === severity).length;
    const kind = (changeKind: GradeCellDiff['changeKind']) =>
      gradeChanges.filter((change) => change.changeKind === changeKind).length;
    const blockedIssues = count('blocked');
    return {
      courseId: course.id,
      courseCode: course.code,
      previewHash: payloadHash({ course: course.id, gradeChanges, recoveryChanges }),
      canApply: !blockedIssues && gradeChanges.length + recoveryChanges.length > 0,
      summary: {
        inspectedSheets: file.sheetNames,
        matchedStudents: matchedStudents.size,
        activitiesMatched: matchedActivities.size,
        addedGrades: kind('added'),
        updatedGrades: kind('updated'),
        clearedGrades: kind('cleared'),
        unchangedGrades,
        recoveryChanges: recoveryChanges.length,
        blockedIssues,
        warnings: count('warning'),
      },
      gradeChanges,
      recoveryChanges,
      issues,
    };
  };

  if (course.archived)
    report(
      'COURSE_ARCHIVED_READ_ONLY',
      'blocked',
      `${course.code} está archivado y solo se puede consultar. Restáuralo antes de importar notas.`,
    );
  if (annualSummary.qualitativeOnly)
    report(
      'QUALITATIVE_COURSE_UNSUPPORTED',
      'blocked',
      `${course.code} se evalúa sin notas numéricas, así que no admite esta importación.`,
    );
  // El código se repite cada año escolar: solo el identificador dice de qué curso es el libro.
  if (file.meta.get('courseId') && file.meta.get('courseId') !== course.id) {
    report(
      'COURSE_MISMATCH',
      'blocked',
      `Este libro es de otro curso (${file.meta.get('courseCode') || 'sin código'}) y no de ${course.code}. Si es de otro año escolar, ábrelo primero.`,
      { sheet: '_meta' },
    );
    return result();
  }
  const downloaded = downloadedState(file.meta);
  if (!downloaded) {
    report(
      'WORKBOOK_WITHOUT_BASE',
      'blocked',
      'Este libro no trae los datos para saber qué editaste. Descarga el libro actual, haz ahí los cambios y vuelve a subirlo.',
      { sheet: '_meta' },
    );
    return result();
  }

  const byId = new Map(course.students.map((student) => [student.id, student]));
  const byCode = new Map(
    course.students.map((student) => [student.externalId.trim().toLowerCase(), student]),
  );
  const byNumber = new Map(course.students.map((student) => [student.number, student]));
  const byName = new Map<string, (typeof course.students)[number] | null>();
  // Dos estudiantes con el mismo nombre no se distinguen por él.
  for (const student of course.students)
    byName.set(normalize(student.name), byName.has(normalize(student.name)) ? null : student);

  /** El estudiante de una fila, o `null` si la fila no es de un estudiante o no se puede reconocer. */
  const studentReader = (sheet: string, header: NonNullable<ReturnType<typeof findHeader>>) => {
    const seen = new Set<string>();
    return (row: number, cells: Map<number, string>) => {
      const text = (column?: number) => withoutQuote((column && cells.get(column)) || '');
      const [order, code, name] = [text(header.order), text(header.code), text(header.name)];
      if (!order && !code && !name) return null;
      if ([order, code, name].some((item) => FOOTER.test(normalize(item)))) return null;
      const at = { sheet, row, column: columnLetter(header.name), student: name || code };
      const conflict = (message: string) => {
        report('STUDENT_IDENTITY_CONFLICT', 'blocked', message, at);
        return null;
      };
      const coded = code ? (byCode.get(code.toLowerCase()) ?? byId.get(code)) : undefined;
      const named = name ? byName.get(normalize(name)) : undefined;
      const numbered = /^\d+$/.test(order) ? byNumber.get(Number(order)) : undefined;
      if (coded && named && coded.id !== named.id)
        return conflict(
          `La matrícula «${code}» es de ${coded.name}, pero esa fila dice ${name}. Corrige una de las dos.`,
        );
      const found = coded ?? named ?? numbered;
      if (!found) {
        report(
          'UNKNOWN_STUDENT',
          'blocked',
          `${name || code || `El N.º ${order}`} no está en la lista de ${course.code}.`,
          at,
        );
        return null;
      }
      if (!coded && !named && name && normalize(found.name) !== normalize(name))
        return conflict(`El N.º ${order} es ${found.name}, no ${name}.`);
      if (seen.has(found.id)) return conflict(`${found.name} aparece dos veces en esta hoja.`);
      seen.add(found.id);
      matchedStudents.add(found.id);
      return found;
    };
  };

  /**
   * Qué hacer con una celda: `undefined` si no hay nada que importar. Solo cuenta lo que el docente
   * cambió respecto a lo que decía el libro al descargarlo.
   */
  const edited = (cell: {
    raw: string | undefined;
    base: number | null;
    current: number | null;
    what: string;
    maximum: number;
    outOfRange: GradebookImportIssueCode;
    /** El período cerrado que la protege. */
    lockedBy: string | null;
    at: { sheet: string; row: number; column: string; student: string };
  }): number | null | undefined => {
    const { base, current, at, what } = cell;
    const value = readScore(cell.raw);
    if ('invalid' in value) {
      report('INVALID_NUMBER', 'blocked', `«${value.invalid}» no es una nota en ${what}.`, at);
      return undefined;
    }
    const next = value.score;
    // Vaciar una celda no borra una nota, a menos que se pida.
    if (same(next, base) || same(next, current) || (next === null && !allowClear)) return undefined;
    if (next !== null && (next < 0 || next > cell.maximum)) {
      report(
        cell.outOfRange,
        'blocked',
        `${next} no está entre 0 y ${cell.maximum} en ${what}.`,
        at,
      );
      return undefined;
    }
    if (cell.lockedBy) {
      report(
        'PERIOD_CLOSED_READ_ONLY',
        'blocked',
        `${cell.lockedBy === 'ANUAL' ? 'El año' : cell.lockedBy} está cerrado: no se puede cambiar ${what}. Reábrelo con su motivo o deja la celda como estaba.`,
        at,
      );
      return undefined;
    }
    if (current !== base) {
      report(
        'CHANGED_SINCE_DOWNLOAD',
        'warning',
        `No se importa ${what}: en el libro pusiste ${next ?? 'vacío'}, pero en el registro cambió de ${base ?? 'pendiente'} a ${current ?? 'pendiente'} después de descargarlo.`,
        at,
      );
      return undefined;
    }
    return next;
  };

  const closed = course.closedPeriods ?? [];
  const lockOf = (period?: RecoveryPeriodKey) =>
    closed.includes('ANUAL') ? 'ANUAL' : period && closed.includes(period) ? period : null;

  for (const period of RECOVERY_PERIODS) {
    const rows = file.sheets.get(period);
    const header = rows && findHeader(rows);
    if (!header) continue;
    const columns = new Map<number, { id: string; activity: Activity | undefined }>();
    for (const { column, text } of header.columns) {
      const position = Number(/^Act\.(\d+):/i.exec(text)?.[1] ?? 0);
      if (!position) continue;
      const at = { sheet: period, row: header.number, column: columnLetter(column) };
      const id = downloaded.columns[period][position - 1];
      if (!id) {
        report(
          'ACTIVITY_NOT_FOUND',
          'warning',
          `La columna «${text}» no venía en el libro que se descargó. Crea la actividad en Actividades y descarga el libro otra vez.`,
          at,
        );
        continue;
      }
      if ([...columns.values()].some((item) => item.id === id))
        report(
          'DUPLICATE_COLUMN',
          'blocked',
          `La columna «${text}» está repetida. Deja solo una.`,
          at,
        );
      const activity = activities.find(
        (item) => item.id === id && item.period === period && item.activeForGrading !== false,
      );
      columns.set(column, { id, activity });
      if (activity) matchedActivities.add(id);
    }

    const readStudent = studentReader(period, header);
    const skipped = new Map<string, { count: number; row: number; column: number }>();
    for (const [row, cells] of rows) {
      if (row <= header.number) continue;
      const student = readStudent(row, cells);
      if (!student) continue;
      for (const [column, { id, activity }] of columns) {
        const base = downloaded.score(id, student.id);
        if (!activity || activity.scoringMode !== 'points') {
          const value = readScore(cells.get(column));
          if ('score' in value && value.score !== null && !same(value.score, base)) {
            const first = skipped.get(id) ?? { count: 0, row, column };
            skipped.set(id, { ...first, count: first.count + 1 });
          }
          continue;
        }
        const current =
          gradesByActivity[id]?.find((grade) => grade.studentId === student.id)?.score ?? null;
        const next = edited({
          raw: cells.get(column),
          base,
          current,
          what: `«${activity.title}» de ${student.name}`,
          maximum: activity.maxPoints,
          outOfRange: 'SCORE_OUT_OF_RANGE',
          lockedBy: lockOf(period),
          at: { sheet: period, row, column: columnLetter(column), student: student.name },
        });
        if (next === undefined) {
          if (current !== null) unchangedGrades++;
          continue;
        }
        gradeChanges.push({
          activityId: id,
          activityTitle: activity.title,
          period,
          maxPoints: activity.maxPoints,
          studentId: student.id,
          studentNumber: student.number,
          studentName: student.name,
          previousScore: current,
          nextScore: next,
          changeKind: current === null ? 'added' : next === null ? 'cleared' : 'updated',
        });
      }
    }
    for (const [id, { count, row, column }] of skipped) {
      const activity = activities.find((item) => item.id === id);
      const at = { sheet: period, row, column: columnLetter(column) };
      const cells = count === 1 ? 'La nota que editaste' : `Las ${count} notas que editaste`;
      if (activity?.period === period && activity.activeForGrading !== false)
        report(
          'INSTRUMENT_ACTIVITY_SKIPPED',
          'warning',
          `«${activity.title}» se califica por criterios. ${cells} en Excel no se importa${count === 1 ? '' : 'n'}: elige los niveles en Calificar.`,
          at,
        );
      else
        report(
          'ACTIVITY_NOT_FOUND',
          'warning',
          `«${activity?.title ?? downloaded.title(id)}» ya no está en las calificaciones de ${period}. ${cells} en Excel no se importa${count === 1 ? '' : 'n'}.`,
          at,
        );
    }
  }

  const annual = annualSummary.qualitativeOnly ? undefined : file.sheets.get('SABANA_ANUAL');
  const header = annual && findHeader(annual);
  if (header) {
    const readStudent = studentReader('Sabana_Anual', header);
    const recoveryOf = new Map(annualSummary.rows.map((row) => [row.student.id, row.recovery]));
    const fields = RECOVERY_FIELDS.flatMap((field, index) => {
      const column = header.columns.find(({ name }) => RECOVERY_HEADERS[field].includes(name));
      return column ? [{ field, column: column.column, period: RECOVERY_PERIODS[index] }] : [];
    });
    for (const [row, cells] of annual) {
      if (row <= header.number) continue;
      const student = readStudent(row, cells);
      if (!student) continue;
      for (const { field, column, period } of fields) {
        const current = recoveryOf.get(student.id)?.[field] ?? null;
        const at = {
          sheet: 'Sabana_Anual',
          row,
          column: columnLetter(column),
          student: student.name,
        };
        const next = edited({
          raw: cells.get(column),
          base: downloaded.recovery(student.id, field),
          current,
          what: `${RECOVERY_NAMES[field]} de ${student.name}`,
          maximum: 100,
          outOfRange: 'RECOVERY_OUT_OF_RANGE',
          lockedBy: lockOf(period),
          at,
        });
        if (next === undefined) continue;
        if (next !== null && !period && !annualSummary.hasCompletivoExtraordinario) {
          report(
            'COMPLETIVO_NOT_ALLOWED_FOR_LEVEL',
            'blocked',
            `El nivel de ${course.code} no tiene Completivo ni Extraordinario.`,
            at,
          );
          continue;
        }
        recoveryChanges.push({
          studentId: student.id,
          studentNumber: student.number,
          studentName: student.name,
          field,
          previousValue: current,
          nextValue: next,
        });
      }
    }
  }
  return result();
}

/** Compara un libro con el registro, celda por celda, sin guardar nada. */
export async function previewGradebookWorkbookImport({
  bytes,
  allowClearExistingScores = false,
  ...state
}: AnalyzeGradebookImportInput): Promise<GradebookImportPreview> {
  return compare(await readGradebook(bytes), state, allowClearExistingScores);
}

async function registerState(
  service: RegistroService,
  ownerId: string,
  courseId: string,
): Promise<RegisterState> {
  const annualSummary = await service.annualRecovery(ownerId, courseId);
  const [boot, evidence] = await Promise.all([
    service.bootstrap(ownerId),
    service.courseEvidence(ownerId, courseId),
  ]);
  const course = [...boot.courses, ...(boot.archivedCourses ?? [])].find(
    (item) => item.id === courseId,
  );
  if (!course) throw new AppError(404, 'No se encontró el curso seleccionado.', 'NOT_FOUND');
  return { course, annualSummary, ...evidence };
}

/** La revisión que ve el docente antes de guardar. */
export async function reviewGradebookImport(input: {
  service: RegistroService;
  ownerId: string;
  courseId: string;
  bytes: Uint8Array;
  allowClearExistingScores?: boolean;
}): Promise<GradebookImportPreview> {
  const { service, ownerId, courseId, bytes, allowClearExistingScores = false } = input;
  const state = await registerState(service, ownerId, courseId);
  return compare(await readGradebook(bytes), state, allowClearExistingScores);
}

/**
 * Guarda los cambios revisados, todos o ninguno. El curso queda bloqueado mientras se compara y se
 * guarda, así que nadie puede cambiar una nota entre la comparación y el guardado.
 */
export async function applyGradebookWorkbookImport(input: {
  service: RegistroService;
  ownerId: string;
  courseId: string;
  bytes: Uint8Array;
  allowClearExistingScores?: boolean;
  /** `previewHash` de la revisión que confirmó el docente. */
  previewHash?: string;
}): Promise<GradebookImportApplyResult> {
  const { service, ownerId, courseId, bytes, allowClearExistingScores = false } = input;
  // El libro se lee antes de abrir la transacción: puede tardar y no necesita la base.
  const file = await readGradebook(bytes);
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, courseId);
  return service.db.transaction(async (tx) => {
    await lockCourse(tx, ownerId, courseId);
    const inside = service.within(tx);
    const state = await registerState(inside, ownerId, courseId);
    const preview = compare(file, state, allowClearExistingScores);
    const blocked = preview.issues.find((issue) => issue.severity === 'blocked');
    if (blocked)
      throw new AppError(
        422,
        `No se guardó nada. ${blocked.sheet}, fila ${blocked.row}: ${blocked.message}`,
        blocked.code,
      );
    if (input.previewHash !== undefined && input.previewHash !== preview.previewHash)
      throw new AppError(
        409,
        'El registro cambió después de que revisaste el libro. No se guardó nada: revisa los cambios otra vez.',
        'IMPORT_PREVIEW_STALE',
      );

    const byActivity = Map.groupBy(preview.gradeChanges, (change) => change.activityId);
    for (const [activityId, changes] of byActivity) {
      const saved = state.gradesByActivity[activityId] ?? [];
      const { revision } = state.activities.find((item) => item.id === activityId)!;
      await inside.saveGrades(ownerId, {
        requestId: `libro:${preview.previewHash.slice(0, 40)}:${activityId}:${revision}`,
        activityId,
        revision,
        rows: changes.map((change) => ({
          studentId: change.studentId,
          score: change.nextScore,
          comment: saved.find((grade) => grade.studentId === change.studentId)?.comment ?? '',
        })),
      });
    }
    const byStudent = Map.groupBy(preview.recoveryChanges, (change) => change.studentId);
    if (byStudent.size)
      await inside.saveRecoveries(ownerId, {
        courseId,
        rows: [...byStudent].map(([studentId, changes]) => ({
          ...state.annualSummary.rows.find((row) => row.student.id === studentId)!.recovery,
          ...Object.fromEntries(changes.map((change) => [change.field, change.nextValue])),
        })),
      });
    return {
      preview,
      appliedActivities: byActivity.size,
      appliedGradeCells: preview.gradeChanges.length,
      appliedRecoveryStudents: byStudent.size,
    };
  });
}
