import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import {
  AppError,
  type Activity,
  type Course,
  type GradeRow,
} from './model';
import {
  RECOVERY_PERIODS,
  type CourseAnnualRecoverySummary,
  type RecoveryPeriodKey,
  type StudentRecoveryRecord,
} from './recovery';
import type { RegistroService } from './service';

export type GradebookImportIssueSeverity = 'blocked' | 'warning';

export type GradebookImportIssueCode =
  | 'INVALID_XLSX'
  | 'COURSE_MISMATCH'
  | 'COURSE_ARCHIVED_READ_ONLY'
  | 'PERIOD_CLOSED_READ_ONLY'
  | 'UNKNOWN_STUDENT'
  | 'STUDENT_IDENTITY_CONFLICT'
  | 'INVALID_NUMBER'
  | 'SCORE_OUT_OF_RANGE'
  | 'RECOVERY_OUT_OF_RANGE'
  | 'QUALITATIVE_COURSE_UNSUPPORTED'
  | 'COMPLETIVO_NOT_ALLOWED_FOR_LEVEL'
  | 'INSTRUMENT_ACTIVITY_SKIPPED'
  | 'CONFLICTING_RECOVERY_VALUES';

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

export type RecoveryFieldKey =
  | 'rp1'
  | 'rp2'
  | 'rp3'
  | 'rp4'
  | 'completivoExam'
  | 'extraordinarioExam';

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
  metaIntegritySha256: string | null;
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

const MAX_XLSX_BYTES = 25 * 1024 * 1024;
const MAX_UNCOMPRESSED_XML_BYTES = 60 * 1024 * 1024;
const PENDING_TOKENS = new Set(['', '—', '-', '–', 'pend.', 'pend', 'pendiente', 'n/a', 's/c']);

function stripFormulaEscapePrefix(value: string): string {
  // Si Excel o el exportador antepuso apóstrofo para neutralizar '= / '+ / '- / '@, restaurar el texto limpio al comparar
  return value.startsWith("'") && value.length > 1 && /^[=+\-@]/.test(value.slice(1))
    ? value.slice(1)
    : value;
}

function parseXml(source: string, part: string): Document {
  const doc = new DOMParser({
    errorHandler: { warning: () => undefined, error: () => undefined, fatalError: () => undefined },
  }).parseFromString(source, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length || !doc.documentElement) {
    throw new AppError(400, `El archivo Excel contiene XML corrupto o malformado (${part}).`);
  }
  return doc;
}

function elementsByLocalName(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagName('*')).filter((el) => el.localName === localName);
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function colRefToIndexZeroBased(ref: string): number | null {
  const letters = /^[A-Z]+/i.exec(ref.trim())?.[0]?.toUpperCase();
  if (!letters) return null;
  let idx = 0;
  for (const ch of letters) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx - 1;
}

function colIndexToLetters(zeroBased: number): string {
  let n = zeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function normalizeRelTarget(target: string): string {
  const base = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const parts: string[] = [];
  for (const p of base.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return parts.join('/');
}

interface ParsedSheet {
  name: string;
  hidden: boolean;
  /** Mapa de fila (1-based) -> arreglo disperso de textos por columna (0-based). */
  rows: Map<number, string[]>;
}

async function readWorkbookSheets(bytes: Uint8Array): Promise<ParsedSheet[]> {
  if (bytes.byteLength === 0) {
    throw new AppError(400, 'El archivo Excel está vacío.');
  }
  if (bytes.byteLength > MAX_XLSX_BYTES) {
    throw new AppError(413, 'El archivo Excel supera el límite de 25 MB.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new AppError(400, 'El archivo seleccionado no es un libro .xlsx válido.');
  }

  const wbXml = await zip.file('xl/workbook.xml')?.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  if (!wbXml || !relsXml) {
    throw new AppError(400, 'El archivo .xlsx no contiene workbook.xml o sus relaciones.');
  }

  let totalXmlChars = 0;
  const readSafeXml = async (entry: JSZip.JSZipObject, label: string): Promise<Document> => {
    const raw = await entry.async('string');
    totalXmlChars += raw.length;
    if (totalXmlChars > MAX_UNCOMPRESSED_XML_BYTES) {
      throw new AppError(413, 'El contenido descomprimido del libro Excel excede el límite seguro (60 MB).');
    }
    return parseXml(raw, label);
  };

  // Leer tabla opcional de sharedStrings.xml (generada cuando Excel/Calc re-guarda el libro)
  const sharedStrings: string[] = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    const ssDoc = await readSafeXml(ssFile, 'xl/sharedStrings.xml');
    for (const si of elementsByLocalName(ssDoc, 'si')) {
      const text = elementsByLocalName(si, 't')
        .map((t) => t.textContent ?? '')
        .join('');
      sharedStrings.push(text);
    }
  }

  const wbDoc = parseXml(wbXml, 'xl/workbook.xml');
  const relsDoc = parseXml(relsXml, 'xl/_rels/workbook.xml.rels');

  const targetByRid = new Map<string, string>();
  for (const rel of elementsByLocalName(relsDoc, 'Relationship')) {
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (id && target) targetByRid.set(id, normalizeRelTarget(target));
  }

  const parsedSheets: ParsedSheet[] = [];
  for (const sheetEl of elementsByLocalName(wbDoc, 'sheet')) {
    const name = sheetEl.getAttribute('name') ?? '';
    const hidden = sheetEl.getAttribute('state') === 'hidden';
    const rid =
      sheetEl.getAttribute('r:id') ??
      sheetEl.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id',
      ) ??
      '';
    const targetPath = targetByRid.get(rid);
    if (!targetPath) continue;
    const sheetFile = zip.file(targetPath);
    if (!sheetFile) continue;

    const sheetDoc = await readSafeXml(sheetFile, targetPath);
    const rowsMap = new Map<number, string[]>();
    let fallbackRowNum = 0;

    for (const rowEl of elementsByLocalName(sheetDoc, 'row')) {
      fallbackRowNum += 1;
      const rAttr = Number(rowEl.getAttribute('r'));
      const rowNum = Number.isInteger(rAttr) && rAttr > 0 ? rAttr : fallbackRowNum;
      const rowArr: string[] = [];
      let nextCol = 0;

      for (const cellEl of elementsByLocalName(rowEl, 'c')) {
        const refAttr = cellEl.getAttribute('r') ?? '';
        const explicitCol = colRefToIndexZeroBased(refAttr);
        const colIdx = explicitCol !== null ? explicitCol : nextCol;
        nextCol = colIdx + 1;

        const cType = cellEl.getAttribute('t');
        let textVal = '';
        if (cType === 's') {
          const vNode = elementsByLocalName(cellEl, 'v')[0];
          const sIdx = Number(vNode?.textContent ?? '');
          textVal = Number.isInteger(sIdx) ? (sharedStrings[sIdx] ?? '') : '';
        } else if (cType === 'inlineStr') {
          textVal = elementsByLocalName(cellEl, 't')
            .map((t) => t.textContent ?? '')
            .join('');
        } else if (cType === 'b') {
          const vNode = elementsByLocalName(cellEl, 'v')[0];
          textVal = vNode?.textContent === '1' ? 'TRUE' : 'FALSE';
        } else {
          // Cubre celdas numéricas puras y fórmulas cacheadas (<f>...</f><v>88.5</v>)
          const vNode = elementsByLocalName(cellEl, 'v')[0];
          textVal = vNode?.textContent ?? '';
        }
        rowArr[colIdx] = textVal;
      }
      rowsMap.set(rowNum, rowArr);
    }

    parsedSheets.push({ name, hidden, rows: rowsMap });
  }

  return parsedSheets;
}

function parseScoreToken(
  raw: string | undefined,
): { kind: 'empty' } | { kind: 'number'; value: number } | { kind: 'invalid'; raw: string } {
  const trimmed = (raw ?? '').trim();
  if (PENDING_TOKENS.has(trimmed.toLowerCase())) {
    return { kind: 'empty' };
  }
  // Aceptar coma decimal española ("87,5" -> 87.5) si no tiene separadores de miles ambiguos
  const normalized = trimmed.replace(',', '.');
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(normalized)) {
    return { kind: 'invalid', raw: trimmed };
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { kind: 'invalid', raw: trimmed };
  }
  return { kind: 'number', value: Math.round((num + Number.EPSILON) * 100) / 100 };
}

function scoresEqual(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) < 1e-6;
}

function findHeaderRow(sheet: ParsedSheet): { rowNum: number; headers: string[] } | null {
  for (const [rowNum, cells] of sheet.rows.entries()) {
    const joined = cells.map((c) => normalizeText(c ?? '')).filter(Boolean);
    if (
      joined.some((h) => h === 'estudiante' || h === 'nombre del estudiante') &&
      joined.some((h) => h.startsWith('n.') || h === 'no' || h === 'matricula')
    ) {
      return { rowNum, headers: cells.map((c) => (c ?? '').trim()) };
    }
  }
  return null;
}

export interface AnalyzeGradebookImportInput {
  bytes: Uint8Array;
  course: Course;
  activities: Activity[];
  gradesByActivity: Record<string, GradeRow[]>;
  annualSummary: CourseAnnualRecoverySummary;
  /** Permite autorizar explícitamente limpiar notas existentes cuando una celda viene vacía/`Pend.`. */
  allowClearExistingScores?: boolean;
}

/**
 * Analiza un libro `.xlsx` (incluyendo libros editados y re-guardados en Excel/Calc)
 * y genera una vista previa celda por celda sin tocar la base de datos.
 */
export async function previewGradebookWorkbookImport(
  input: AnalyzeGradebookImportInput,
): Promise<GradebookImportPreview> {
  const {
    bytes,
    course,
    activities,
    gradesByActivity,
    annualSummary,
    allowClearExistingScores = false,
  } = input;

  const sheets = await readWorkbookSheets(bytes);
  const issues: GradebookImportIssue[] = [];
  const gradeChanges: GradeCellDiff[] = [];
  const recoveryChanges: RecoveryCellDiff[] = [];

  if (course.archived) {
    issues.push({
      sheet: 'Libro',
      row: 1,
      column: 'A',
      student: '',
      code: 'COURSE_ARCHIVED_READ_ONLY',
      severity: 'blocked',
      message: `El curso ${course.code} está archivado en modo solo lectura (COURSE_LOCKED). Restáuralo antes de importar calificaciones.`,
    });
  }

  if (annualSummary.qualitativeOnly) {
    issues.push({
      sheet: 'Libro',
      row: 1,
      column: 'A',
      student: '',
      code: 'QUALITATIVE_COURSE_UNSUPPORTED',
      severity: 'blocked',
      message: `El curso ${course.code} es de evaluación cualitativa descriptiva; no admite importación masiva de puntajes numéricos.`,
    });
  }

  // Leer metadatos ocultos _meta si existen
  const metaSheet = sheets.find((s) => s.name === '_meta');
  const metaKv = new Map<string, string>();
  if (metaSheet) {
    for (const [rNum, cells] of metaSheet.rows.entries()) {
      if (rNum === 1) continue;
      const k = (cells[0] ?? '').trim();
      const v = (cells[1] ?? '').trim();
      if (k) metaKv.set(k, v);
    }
  }

  const metaCourseId = metaKv.get('courseId') ?? '';
  const metaCourseCode = metaKv.get('courseCode') ?? '';
  const metaIntegritySha256 = metaKv.get('integritySha256') || null;

  if (
    (metaCourseId && metaCourseId !== course.id) &&
    (metaCourseCode && normalizeText(metaCourseCode) !== normalizeText(course.code))
  ) {
    issues.push({
      sheet: '_meta',
      row: 3,
      column: 'B',
      student: '',
      code: 'COURSE_MISMATCH',
      severity: 'blocked',
      message: `El libro Excel pertenece al curso "${metaCourseCode}" y no coincide con "${course.code}".`,
    });
  }

  let metaActivities: { id: string; period: string; title: string; maxPoints: number }[] = [];
  const rawActJson = metaKv.get('activityIdsJson');
  if (rawActJson) {
    try {
      metaActivities = JSON.parse(rawActJson) as typeof metaActivities;
    } catch {
      metaActivities = [];
    }
  }

  // Índices de estudiantes del curso para emparejamiento exacto y detección de conflictos
  const studentById = new Map(course.students.map((s) => [s.id, s]));
  const studentByExternalId = new Map(
    course.students
      .filter((s) => s.externalId.trim().length > 0)
      .map((s) => [s.externalId.trim().toLowerCase(), s]),
  );
  const studentByNumber = new Map(course.students.map((s) => [s.number, s]));
  const studentByNormName = new Map(course.students.map((s) => [normalizeText(s.name), s]));

  const FOOTER_PREFIXES = [
    'firma ',
    'firma:',
    'coordinacion ',
    'direccion ',
    'revision ',
    'sello ',
    'observaciones:',
    'nota:',
  ];

  function matchStudentRow(
    sheetName: string,
    rowNum: number,
    numRaw: string,
    matRaw: string,
    nameRaw: string,
  ) {
    const cleanNum = numRaw.trim();
    const cleanMat = stripFormulaEscapePrefix(matRaw.trim());
    const cleanName = stripFormulaEscapePrefix(nameRaw.trim());
    const parsedNum = cleanNum.length > 0 && /^\d+$/.test(cleanNum) ? Number(cleanNum) : Number.NaN;

    if (!cleanMat && !cleanName && !Number.isFinite(parsedNum)) return null;

    const normFirstCells = [normalizeText(cleanNum), normalizeText(cleanMat), normalizeText(cleanName)];
    if (
      normFirstCells.some((cellText) =>
        FOOTER_PREFIXES.some((prefix) => cellText.startsWith(prefix)),
      )
    ) {
      return null;
    }

    const byMat =
      (cleanMat && studentByExternalId.get(cleanMat.toLowerCase())) ||
      (cleanMat && studentById.get(cleanMat)) ||
      null;
    const byName = cleanName ? (studentByNormName.get(normalizeText(cleanName)) ?? null) : null;
    const byNum = Number.isInteger(parsedNum) && parsedNum > 0 ? (studentByNumber.get(parsedNum) ?? null) : null;

    if (byMat && byName && byMat.id !== byName.id) {
      issues.push({
        sheet: sheetName,
        row: rowNum,
        column: 'B',
        student: cleanName || cleanMat,
        code: 'STUDENT_IDENTITY_CONFLICT',
        severity: 'blocked',
        message: `Conflicto de identidad en fila ${rowNum}: la matrícula "${cleanMat}" pertenece a "${byMat.name}", pero la fila dice "${cleanName}".`,
      });
      return null;
    }

    const resolved = byMat ?? byName ?? byNum;
    if (!resolved) {
      issues.push({
        sheet: sheetName,
        row: rowNum,
        column: 'C',
        student: cleanName || cleanMat || `#${numRaw}`,
        code: 'UNKNOWN_STUDENT',
        severity: 'blocked',
        message: `El estudiante "${cleanName || cleanMat}" (fila ${rowNum}) no existe en la nómina de ${course.code}.`,
      });
      return null;
    }

    if (byNum && byNum.id !== resolved.id && cleanName && !byMat) {
      // Si buscó por nombre pero el número era de otro alumno, se acepta el nombre/matrícula sin conflicto,
      // pero si solo coincidió por número y el nombre es distinto a ese alumno, bloquear!
    }
    if (!byMat && !byName && byNum && cleanName && normalizeText(byNum.name) !== normalizeText(cleanName)) {
      issues.push({
        sheet: sheetName,
        row: rowNum,
        column: 'C',
        student: cleanName,
        code: 'STUDENT_IDENTITY_CONFLICT',
        severity: 'blocked',
        message: `El N.º ${parsedNum} corresponde a "${byNum.name}", no a "${cleanName}".`,
      });
      return null;
    }

    return resolved;
  }

  const closedPeriods = new Set(course.closedPeriods ?? []);
  const matchedStudentsSet = new Set<string>();
  const matchedActivitiesSet = new Set<string>();
  let unchangedGrades = 0;

  // 1. Inspeccionar hojas de períodos P1, P2, P3, P4
  for (const period of RECOVERY_PERIODS) {
    const sheet = sheets.find((s) => s.name.toUpperCase() === period);
    if (!sheet) continue;
    const headerInfo = findHeaderRow(sheet);
    if (!headerInfo) continue;

    const { rowNum: headerRow, headers } = headerInfo;
    const normHeaders = headers.map((h) => normalizeText(h));
    const numCol = normHeaders.findIndex((h) => h.startsWith('n.') || h === 'no' || h === 'numero');
    const matCol = normHeaders.findIndex((h) => h === 'matricula' || h === 'id');
    const nameCol = normHeaders.findIndex((h) => h === 'estudiante' || h === 'nombre del estudiante');

    const periodActs = activities
      .filter((a) => a.courseId === course.id && a.period === period && a.activeForGrading !== false)
      .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));

    const periodMetaActs = metaActivities.filter((m) => m.period === period);

    // Mapear columnas `Act.N: ...` a la actividad real del curso
    const colToActivity = new Map<number, Activity>();
    headers.forEach((rawH, colIdx) => {
      const actMatch = /^Act\.(\d+):\s*(.+?)(?:\s*\(\d+(?:\.\d+)?p\))?$/i.exec(rawH.trim());
      if (!actMatch) return;
      const ordinal = Number(actMatch[1]) - 1;
      const titleSnippet = normalizeText(actMatch[2] ?? '');

      let targetAct: Activity | undefined;
      const metaCandidate = periodMetaActs[ordinal];
      if (metaCandidate) {
        targetAct = periodActs.find((a) => a.id === metaCandidate.id);
      }
      if (!targetAct) {
        targetAct =
          periodActs.find((a) => normalizeText(a.title).startsWith(titleSnippet)) ??
          periodActs[ordinal];
      }
      if (targetAct) {
        colToActivity.set(colIdx, targetAct);
        matchedActivitiesSet.add(targetAct.id);
      }
    });

    const warnedInstrumentActs = new Set<string>();
    const isPeriodLocked = closedPeriods.has('ANUAL') || closedPeriods.has(period);

    for (const [rNum, cells] of sheet.rows.entries()) {
      if (rNum <= headerRow) continue;
      const st = matchStudentRow(
        sheet.name,
        rNum,
        numCol >= 0 ? (cells[numCol] ?? '') : '',
        matCol >= 0 ? (cells[matCol] ?? '') : '',
        nameCol >= 0 ? (cells[nameCol] ?? '') : '',
      );
      if (!st) continue;
      matchedStudentsSet.add(st.id);

      for (const [colIdx, act] of colToActivity.entries()) {
        const colLetter = colIndexToLetters(colIdx);
        const token = parseScoreToken(cells[colIdx]);
        const currentRow = (gradesByActivity[act.id] ?? []).find((g) => g.studentId === st.id);
        const prevScore = currentRow?.score ?? null;

        if (act.scoringMode !== 'points') {
          if (
            token.kind === 'number' &&
            !scoresEqual(prevScore, token.value) &&
            !warnedInstrumentActs.has(act.id)
          ) {
            warnedInstrumentActs.add(act.id);
            issues.push({
              sheet: sheet.name,
              row: rNum,
              column: colLetter,
              student: st.name,
              code: 'INSTRUMENT_ACTIVITY_SKIPPED',
              severity: 'warning',
              message: `La actividad "${act.title}" se evalúa por ${act.scoringMode} (criterios); sus niveles se editan en la matriz de criterios y se omiten en la importación plana.`,
            });
          }
          continue;
        }

        if (token.kind === 'invalid') {
          issues.push({
            sheet: sheet.name,
            row: rNum,
            column: colLetter,
            student: st.name,
            code: 'INVALID_NUMBER',
            severity: 'blocked',
            message: `Valor no numérico "${token.raw}" en "${act.title}" para ${st.name}.`,
          });
          continue;
        }

        const nextScore = token.kind === 'empty' ? null : token.value;
        if (nextScore === null && prevScore !== null && !allowClearExistingScores) {
          // Por seguridad, una celda vacía no borra una nota ya guardada a menos que se pida explícitamente
          unchangedGrades += 1;
          continue;
        }

        if (nextScore !== null && (nextScore < 0 || nextScore > act.maxPoints)) {
          issues.push({
            sheet: sheet.name,
            row: rNum,
            column: colLetter,
            student: st.name,
            code: 'SCORE_OUT_OF_RANGE',
            severity: 'blocked',
            message: `La nota ${nextScore} en "${act.title}" supera el rango permitido (0 a ${act.maxPoints}).`,
          });
          continue;
        }

        if (scoresEqual(prevScore, nextScore)) {
          if (prevScore !== null) unchangedGrades += 1;
          continue;
        }

        if (isPeriodLocked) {
          issues.push({
            sheet: sheet.name,
            row: rNum,
            column: colLetter,
            student: st.name,
            code: 'PERIOD_CLOSED_READ_ONLY',
            severity: 'blocked',
            message: `El período ${period} está cerrado en solo lectura (PERIOD_LOCKED); no se puede modificar "${act.title}" para ${st.name}.`,
          });
          continue;
        }

        gradeChanges.push({
          activityId: act.id,
          activityTitle: act.title,
          period,
          maxPoints: act.maxPoints,
          studentId: st.id,
          studentNumber: st.number,
          studentName: st.name,
          previousScore: prevScore,
          nextScore,
          changeKind:
            prevScore === null ? 'added' : nextScore === null ? 'cleared' : 'updated',
        });
      }
    }
  }

  // 2. Inspeccionar hoja Sabana_Anual para RP1..RP4, Completivo y Extraordinario
  const annualSheet = sheets.find(
    (s) => normalizeText(s.name).replace(/_/g, ' ') === 'sabana anual',
  );
  if (annualSheet && !annualSummary.qualitativeOnly) {
    const headerInfo = findHeaderRow(annualSheet);
    if (headerInfo) {
      const { rowNum: headerRow, headers } = headerInfo;
      const normHeaders = headers.map((h) => normalizeText(h));
      const numCol = normHeaders.findIndex((h) => h.startsWith('n.') || h === 'no');
      const matCol = normHeaders.findIndex((h) => h === 'matricula');
      const nameCol = normHeaders.findIndex((h) => h === 'estudiante');

      const candidateFieldColumns: {
        field: RecoveryFieldKey;
        colIdx: number;
        lockPeriod?: RecoveryPeriodKey;
      }[] = [
        { field: 'rp1', colIdx: normHeaders.findIndex((h) => h === 'rp1'), lockPeriod: 'P1' },
        { field: 'rp2', colIdx: normHeaders.findIndex((h) => h === 'rp2'), lockPeriod: 'P2' },
        { field: 'rp3', colIdx: normHeaders.findIndex((h) => h === 'rp3'), lockPeriod: 'P3' },
        { field: 'rp4', colIdx: normHeaders.findIndex((h) => h === 'rp4'), lockPeriod: 'P4' },
        {
          field: 'completivoExam',
          colIdx: normHeaders.findIndex(
            (h) =>
              h === 'ex. completivo' ||
              h === 'examen completivo' ||
              h === 'prueba completiva',
          ),
        },
        {
          field: 'extraordinarioExam',
          colIdx: normHeaders.findIndex(
            (h) =>
              h === 'ex. extraordinario' ||
              h === 'examen extraordinario' ||
              h === 'prueba extraordinaria',
          ),
        },
      ];
      const fieldColumns = candidateFieldColumns.filter((item) => item.colIdx >= 0);

      const summaryByStudent = new Map(annualSummary.rows.map((r) => [r.student.id, r]));

      for (const [rNum, cells] of annualSheet.rows.entries()) {
        if (rNum <= headerRow) continue;
        const st = matchStudentRow(
          annualSheet.name,
          rNum,
          numCol >= 0 ? (cells[numCol] ?? '') : '',
          matCol >= 0 ? (cells[matCol] ?? '') : '',
          nameCol >= 0 ? (cells[nameCol] ?? '') : '',
        );
        if (!st) continue;
        matchedStudentsSet.add(st.id);

        const existingRec = summaryByStudent.get(st.id)?.recovery;
        for (const fc of fieldColumns) {
          const colLetter = colIndexToLetters(fc.colIdx);
          const token = parseScoreToken(cells[fc.colIdx]);
          if (token.kind === 'invalid') {
            issues.push({
              sheet: annualSheet.name,
              row: rNum,
              column: colLetter,
              student: st.name,
              code: 'INVALID_NUMBER',
              severity: 'blocked',
              message: `Valor inválido "${token.raw}" en ${fc.field} para ${st.name}.`,
            });
            continue;
          }

          const prevVal = existingRec ? existingRec[fc.field] : null;
          const nextVal = token.kind === 'empty' ? (allowClearExistingScores ? null : prevVal) : token.value;
          if (scoresEqual(prevVal, nextVal)) continue;

          if (
            nextVal !== null &&
            (fc.field === 'completivoExam' || fc.field === 'extraordinarioExam') &&
            !annualSummary.hasCompletivoExtraordinario
          ) {
            issues.push({
              sheet: annualSheet.name,
              row: rNum,
              column: colLetter,
              student: st.name,
              code: 'COMPLETIVO_NOT_ALLOWED_FOR_LEVEL',
              severity: 'blocked',
              message: `El nivel educativo de ${course.code} no admite pruebas Completivas ni Extraordinarias.`,
            });
            continue;
          }

          if (nextVal !== null && (nextVal < 0 || nextVal > 100)) {
            issues.push({
              sheet: annualSheet.name,
              row: rNum,
              column: colLetter,
              student: st.name,
              code: 'RECOVERY_OUT_OF_RANGE',
              severity: 'blocked',
              message: `El puntaje ${nextVal} en ${fc.field} para ${st.name} debe estar entre 0 y 100.`,
            });
            continue;
          }

          const isLocked =
            closedPeriods.has('ANUAL') ||
            (fc.lockPeriod !== undefined && closedPeriods.has(fc.lockPeriod));
          if (isLocked) {
            issues.push({
              sheet: annualSheet.name,
              row: rNum,
              column: colLetter,
              student: st.name,
              code: 'PERIOD_CLOSED_READ_ONLY',
              severity: 'blocked',
              message: `No se puede modificar ${fc.field} de ${st.name} porque el período o cierre anual está bloqueado.`,
            });
            continue;
          }

          recoveryChanges.push({
            studentId: st.id,
            studentNumber: st.number,
            studentName: st.name,
            field: fc.field,
            previousValue: prevVal,
            nextValue: nextVal,
          });
        }
      }
    }
  }

  const blockedIssues = issues.filter((i) => i.severity === 'blocked').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const addedGrades = gradeChanges.filter((g) => g.changeKind === 'added').length;
  const updatedGrades = gradeChanges.filter((g) => g.changeKind === 'updated').length;
  const clearedGrades = gradeChanges.filter((g) => g.changeKind === 'cleared').length;

  return {
    courseId: course.id,
    courseCode: course.code,
    metaIntegritySha256,
    canApply:
      blockedIssues === 0 && (gradeChanges.length > 0 || recoveryChanges.length > 0),
    summary: {
      inspectedSheets: sheets.filter((s) => !s.hidden).map((s) => s.name),
      matchedStudents: matchedStudentsSet.size,
      activitiesMatched: matchedActivitiesSet.size,
      addedGrades,
      updatedGrades,
      clearedGrades,
      unchangedGrades,
      recoveryChanges: recoveryChanges.length,
      blockedIssues,
      warnings,
    },
    gradeChanges,
    recoveryChanges,
    issues,
  };
}

/**
 * Ejecuta la importación validada del Libro Excel `.xlsx` aplicando únicamente las celdas
 * con cambios reales mediante los métodos transaccionales y auditados de `RegistroService`.
 */
export async function applyGradebookWorkbookImport(input: {
  service: RegistroService;
  ownerId: string;
  courseId: string;
  bytes: Uint8Array;
  allowClearExistingScores?: boolean;
}): Promise<GradebookImportApplyResult> {
  const { service, ownerId, courseId, bytes, allowClearExistingScores = false } = input;

  const [boot, annualSummary] = await Promise.all([
    service.bootstrap(ownerId),
    service.annualRecovery(ownerId, courseId),
  ]);

  const allCourses = [...boot.courses, ...(boot.archivedCourses ?? [])];
  const course = allCourses.find((c) => c.id === courseId);
  if (!course) {
    throw new AppError(404, 'No se encontró el curso destino para importar el libro Excel.', 'NOT_FOUND');
  }

  const courseActivities = boot.activities.filter((a) => a.courseId === courseId);
  const gradeViews = await Promise.all(
    courseActivities.map((act) => service.grades(ownerId, act.id)),
  );
  const gradesByActivity: Record<string, GradeRow[]> = {};
  const revisionByActivity = new Map<string, number>();
  for (const view of gradeViews) {
    gradesByActivity[view.activity.id] = view.rows;
    revisionByActivity.set(view.activity.id, view.activity.revision);
  }

  const preview = await previewGradebookWorkbookImport({
    bytes,
    course,
    activities: courseActivities,
    gradesByActivity,
    annualSummary,
    allowClearExistingScores,
  });

  if (preview.summary.blockedIssues > 0) {
    const firstBlocked = preview.issues.find((i) => i.severity === 'blocked')!;
    throw new AppError(
      422,
      `Importación bloqueada (${firstBlocked.sheet}, fila ${firstBlocked.row}): ${firstBlocked.message}`,
      firstBlocked.code,
    );
  }

  // Agrupar cambios de notas por actividad conservando intactos los comentarios y demás alumnos
  const changesByActivity = new Map<string, GradeCellDiff[]>();
  for (const diff of preview.gradeChanges) {
    const arr = changesByActivity.get(diff.activityId) ?? [];
    arr.push(diff);
    changesByActivity.set(diff.activityId, arr);
  }

  let appliedActivities = 0;
  let appliedGradeCells = 0;
  for (const [activityId, diffs] of changesByActivity.entries()) {
    const existingRows = gradesByActivity[activityId] ?? [];
    const diffByStudent = new Map(diffs.map((d) => [d.studentId, d]));
    const mergedRows = existingRows.map((row) => {
      const diff = diffByStudent.get(row.studentId);
      return {
        studentId: row.studentId,
        score: diff ? diff.nextScore : row.score,
        ...(row.criterionLevels ? { criterionLevels: row.criterionLevels } : {}),
        comment: row.comment,
      };
    });

    await service.saveGrades(ownerId, {
      requestId: `xlsx-import:${activityId}:${randomUUID()}`,
      activityId,
      revision: revisionByActivity.get(activityId) ?? 0,
      rows: mergedRows,
    });
    appliedActivities += 1;
    appliedGradeCells += diffs.length;
  }

  // Agrupar cambios de recuperación por estudiante conservando los demás campos de StudentRecoveryRecord
  let appliedRecoveryStudents = 0;
  if (preview.recoveryChanges.length > 0) {
    const recByStudent = new Map<string, StudentRecoveryRecord>();
    for (const row of annualSummary.rows) {
      recByStudent.set(row.student.id, { ...row.recovery });
    }
    const touchedStudentIds = new Set<string>();
    for (const rDiff of preview.recoveryChanges) {
      const current = recByStudent.get(rDiff.studentId);
      if (!current) continue;
      current[rDiff.field] = rDiff.nextValue;
      touchedStudentIds.add(rDiff.studentId);
    }

    const recoveryRows = [...touchedStudentIds].map((sid) => recByStudent.get(sid)!);
    if (recoveryRows.length > 0) {
      await service.saveRecoveries(ownerId, {
        courseId,
        rows: recoveryRows,
      });
      appliedRecoveryStudents = recoveryRows.length;
    }
  }

  return {
    preview,
    appliedActivities,
    appliedGradeCells,
    appliedRecoveryStudents,
  };
}
