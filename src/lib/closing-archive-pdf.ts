import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { SCHOOL_SHIFT_LABELS, getEducationLevelSpec, type EducationLevelKey } from './minerd';
import type { Course, CourseClosingArchive, TeacherProfile } from './model';
import {
  raisedFrom,
  stageScores,
  type CourseAnnualRecoverySummary,
  type FinalStage,
} from './recovery';
import { fitText, pdfText } from './pdf-kit';
import { round2 } from './rounding';
import { DEFAULT_SCHOOL_TIMEZONE, formatReportTimestamp } from './school-clock';
import { plural } from './plural';

export interface ClosingArchivePdfInput {
  archive?: CourseClosingArchive | null;
  annualSummary?: CourseAnnualRecoverySummary | null;
  course?: Pick<
    Course,
    | 'id'
    | 'code'
    | 'name'
    | 'educationLevel'
    | 'gradeLevel'
    | 'section'
    | 'subject'
    | 'shift'
    | 'schoolYear'
    | 'closedPeriods'
  > | null;
  teacherProfile: TeacherProfile;
  schoolYear?: string;
  demo?: boolean;
  now?: Date;
  timeZone?: string;
}

interface NormalizedPdfRow {
  number: number;
  matricula: string;
  name: string;
  active: boolean;
  p1: string;
  p2: string;
  p3: string;
  p4: string;
  cf: string;
  completivo: string;
  extraordinario: string;
  attendance: string;
  attendanceAlert: boolean;
  status: string;
  /** El docente elevó su nota final al mínimo. */
  raised: boolean;
}

/** La nota que se elevó lleva un asterisco, y la situación dice cuál era la exacta. */
const raisedStatus = (exact: number | undefined) => `Promovido*, exacta ${exact}`;

/** Lo que el acta guardó del curso el día en que se emitió. */
interface ArchiveSummaryShape {
  rows?: ArchiveSummaryRowShape[];
  teacher?: Partial<TeacherProfile>;
  subject?: string;
  shift?: string;
  handover?: { recipientEmail: string };
}
interface ArchiveSummaryRowShape {
  student?: { id?: string; number?: number; name?: string; active?: boolean };
  matricula?: string;
  periods?: {
    period?: string;
    label?: string;
    original?: number | null;
    recovery?: number | null;
    inProgress?: boolean;
  }[];
  marks?: Record<string, number>;
  final?: string | number | null;
  /** Falta en las actas emitidas antes de guardar la CF aparte de la nota final. */
  cf?: string | number | null;
  status?: string | null;
  completivo?: number | null;
  extraordinario?: number | null;
  attendance?: number | null;
  raised?: { exact?: number; stage?: FinalStage };
}

// Carta horizontal (Landscape): ideal para sábana oficial MINERD con 12 columnas + firmas
const PAGE_WIDTH = 792;
const PAGE_HEIGHT = 612;
const MARGIN_X = 28;
const TABLE_WIDTH = PAGE_WIDTH - MARGIN_X * 2; // 736 pt
const HEADER_TOP_Y = 456;
const HEADER_HEIGHT = 20;
const ROW_HEIGHT = 15.5;
const ROWS_PER_PAGE = 21; // 21 * 15.5 = 325.5 pt -> deja ~130 pt abajo para firmas y pie SHA-256

const COLOR_INK = rgb(0.09, 0.13, 0.18);
const COLOR_MUTED = rgb(0.38, 0.43, 0.49);
const COLOR_NAVY = rgb(0.11, 0.22, 0.36);
const COLOR_HEADER_BG = rgb(0.12, 0.23, 0.37);
const COLOR_ZEBRA = rgb(0.96, 0.97, 0.98);
const COLOR_ALERT_BG = rgb(0.99, 0.92, 0.92);
const COLOR_ALERT_TEXT = rgb(0.65, 0.11, 0.11);
const COLOR_BORDER = rgb(0.76, 0.8, 0.85);
const COLOR_WHITE = rgb(1, 1, 1);

function formatPeriodCell(
  val: number | string | null | undefined,
  rp: number | null | undefined,
): string {
  if (val === null || val === undefined || val === '') return '—';
  const base = String(val);
  if (rp !== null && rp !== undefined) return `${base} (RP:${rp})`;
  return base;
}

/** Las filas del PDF. Las de un acta emitida dicen lo mismo que su documento .md. */
export function closingPdfRows(
  archive: CourseClosingArchive | null | undefined,
  annualSummary: CourseAnnualRecoverySummary | null | undefined,
  course: ClosingArchivePdfInput['course'],
): NormalizedPdfRow[] {
  const rosterMap = new Map<string, string>();
  if (course && 'students' in course && Array.isArray((course as Course).students)) {
    for (const s of (course as Course).students) {
      rosterMap.set(s.id, s.externalId);
    }
  }

  // Si viene un acta cerrada con summary JSON, priorizar el snapshot inmutable del acta
  const summaryObj = archivedSummary(archive);

  if (summaryObj?.rows && Array.isArray(summaryObj.rows)) {
    return summaryObj.rows.map((r, idx) => {
      const periods = Array.isArray(r.periods) ? r.periods : [];
      const findP = (key: string) => {
        const p = periods.find((item) => item.period === key);
        if (!p) return '—';
        // Una suma parcial no es la nota del período; solo el acta de entrega dice cuánto llevaba.
        const partial =
          archive!.archiveType === 'handover' && typeof p.original === 'number'
            ? `${p.original} (en curso)`
            : 'En curso';
        return formatPeriodCell(p.inProgress ? partial : p.label, p.recovery ?? null);
      };
      const attNum = typeof r.attendance === 'number' ? r.attendance : null;
      let computedAtt = attNum;
      if (computedAtt === null && r.marks) {
        const pCount = Number(r.marks.P ?? 0);
        const aCount = Number(r.marks.A ?? 0);
        const tCount = Number(r.marks.T ?? 0);
        const eCount = Number(r.marks.E ?? 0);
        const total = pCount + aCount + tCount + eCount;
        // La misma regla del registro; con clases sin marcar, el porcentaje sigue pendiente.
        if (total > 0 && !r.marks.pendiente)
          computedAtt = round2(((pCount + tCount - Math.floor(tCount / 3)) / total) * 100);
      }
      // Un acta anterior solo guardó la nota final: su PDF sigue diciendo lo mismo que su documento.
      const cf = r.cf === undefined ? r.final : r.cf;
      const raisedStage = r.raised && (r.cf === undefined ? 'CF' : r.raised.stage);
      const stage = (key: FinalStage, value: string | number | null | undefined) =>
        value === undefined || value === null || value === 'Pendiente'
          ? '—'
          : `${value}${raisedStage === key ? '*' : ''}`;
      return {
        number: Number(r.student?.number ?? idx + 1),
        matricula: String(r.matricula || r.student?.id?.slice(0, 8) || idx + 1),
        name: String(r.student?.name ?? `Estudiante ${idx + 1}`),
        active: r.student?.active !== false,
        p1: findP('P1'),
        p2: findP('P2'),
        p3: findP('P3'),
        p4: findP('P4'),
        cf: stage('CF', cf),
        completivo: stage('CC', r.completivo),
        extraordinario: stage('CE', r.extraordinario),
        attendance: computedAtt !== null ? `${computedAtt}%` : '—',
        attendanceAlert: computedAtt !== null && computedAtt < 80,
        status: r.raised
          ? raisedStatus(r.raised.exact)
          : String(r.status || (r.student?.active === false ? 'Retirado' : 'Registrado')),
        raised: Boolean(r.raised),
      };
    });
  }

  if (annualSummary) {
    const qual = annualSummary.qualitativeOnly;
    return annualSummary.rows.map((r) => {
      const findP = (key: 'P1' | 'P2' | 'P3' | 'P4') => {
        const p = r.periods.find((item) => item.period === key);
        if (!p) return '—';
        if (p.inProgress) return 'En curso';
        const val = qual ? p.label : p.effective;
        return formatPeriodCell(val, qual ? null : p.recovery);
      };
      const exact = raisedFrom(r);
      const stages = stageScores(r);
      const finalOf = (stage: FinalStage) =>
        stages[stage] === null
          ? '—'
          : `${stages[stage]}${exact !== null && r.nearPassing?.stage === stage ? '*' : ''}`;
      return {
        number: r.student.number,
        matricula: rosterMap.get(r.student.id) || r.student.id.slice(0, 8),
        name: r.student.name,
        active: r.student.active,
        p1: findP('P1'),
        p2: findP('P2'),
        p3: findP('P3'),
        p4: findP('P4'),
        cf: qual ? r.finalLabel : finalOf('CF'),
        completivo: qual || !annualSummary.hasCompletivoExtraordinario ? '—' : finalOf('CC'),
        extraordinario: qual || !annualSummary.hasCompletivoExtraordinario ? '—' : finalOf('CE'),
        attendance: r.attendancePercent !== null ? `${r.attendancePercent}%` : '—',
        attendanceAlert: r.attendanceWarning,
        status: !r.student.active
          ? 'Retirado (R)'
          : exact !== null
            ? raisedStatus(exact)
            : r.statusLabel,
        raised: exact !== null,
      };
    });
  }

  return [];
}

const archivedSummary = (archive: CourseClosingArchive | null | undefined) =>
  archive?.summary && typeof archive.summary === 'object'
    ? (archive.summary as ArchiveSummaryShape)
    : null;

const COLUMNS: {
  key: keyof NormalizedPdfRow;
  label: string;
  width: number;
  align?: 'left' | 'center';
}[] = [
  { key: 'number', label: 'N.º', width: 24, align: 'center' },
  { key: 'matricula', label: 'Matrícula', width: 64, align: 'left' },
  { key: 'name', label: 'Nombre del Estudiante', width: 172, align: 'left' },
  { key: 'p1', label: 'P1 / RP1', width: 54, align: 'center' },
  { key: 'p2', label: 'P2 / RP2', width: 54, align: 'center' },
  { key: 'p3', label: 'P3 / RP3', width: 54, align: 'center' },
  { key: 'p4', label: 'P4 / RP4', width: 54, align: 'center' },
  { key: 'cf', label: 'CF', width: 38, align: 'center' },
  { key: 'completivo', label: 'Comp.', width: 40, align: 'center' },
  { key: 'extraordinario', label: 'Extra.', width: 40, align: 'center' },
  { key: 'attendance', label: 'Asist.', width: 42, align: 'center' },
  { key: 'status', label: 'Situación Final', width: 100, align: 'left' },
];

function drawCellText(
  page: PDFPage,
  text: string,
  x: number,
  y: number,
  width: number,
  font: PDFFont,
  size: number,
  align: 'left' | 'center',
  color = COLOR_INK,
) {
  const fitted = fitText(text, font, size, width - 6);
  const textWidth = font.widthOfTextAtSize(fitted, size);
  const drawX = align === 'center' ? x + Math.max(3, (width - textWidth) / 2) : x + 4;
  page.drawText(fitted, { x: drawX, y, size, font, color });
}

/** En qué va el curso cuando se imprime la sábana, que no es un acta. */
function closedLabel(closed: string[]) {
  if (closed.includes('ANUAL')) return 'con el año cerrado';
  const periods = [...closed].sort();
  if (!periods.length) return 'sin cerrar';
  return periods.length === 1
    ? `con ${periods[0]} cerrado`
    : `con ${periods.slice(0, -1).join(', ')} y ${periods.at(-1)} cerrados`;
}

export async function buildClosingArchivePdf(input: ClosingArchivePdfInput): Promise<{
  bytes: Uint8Array;
  pageCount: number;
  computedSha256: string;
  integrityVerified: boolean;
}> {
  const {
    archive = null,
    annualSummary = null,
    course = null,
    demo = false,
    now = new Date(),
    timeZone = DEFAULT_SCHOOL_TIMEZONE,
  } = input;

  // Un acta emitida conserva los datos del docente y del centro de ese día.
  const snapshot = archivedSummary(archive);
  const teacherProfile: TeacherProfile = { ...input.teacherProfile, ...snapshot?.teacher };
  if (!archive && !annualSummary) {
    throw new Error(
      'Se requiere un acta de cierre o un resumen anual del curso para generar el PDF.',
    );
  }

  const courseCode = archive?.courseCode || course?.code || annualSummary?.course.code || 'CURSO';
  const courseName =
    archive?.courseName || course?.name || annualSummary?.course.name || 'Sin nombre';
  const eduLevel = (archive?.educationLevel ||
    course?.educationLevel ||
    annualSummary?.course.educationLevel ||
    null) as EducationLevelKey | null;
  const levelSpec = getEducationLevelSpec(eduLevel);
  const levelLabel = levelSpec?.label || eduLevel || 'Nivel general';
  const schoolYear =
    archive?.schoolYear ||
    input.schoolYear ||
    course?.schoolYear ||
    teacherProfile.schoolYear ||
    '2026-2027';
  const shift = snapshot?.shift ?? course?.shift;
  const shiftLabel =
    shift && shift in SCHOOL_SHIFT_LABELS
      ? SCHOOL_SHIFT_LABELS[shift as keyof typeof SCHOOL_SHIFT_LABELS]
      : teacherProfile.shift || 'Ordinaria';
  const subjectLabel =
    snapshot?.subject ||
    course?.subject ||
    annualSummary?.course.subject ||
    teacherProfile.subject ||
    'General';

  const closureLabel = archive
    ? archive.archiveType === 'backup'
      ? `Respaldo preventivo, sin certificación · versión ${archive.version}`
      : archive.archiveType === 'handover'
        ? `Entrega parcial del curso a otro docente · versión ${archive.version}`
        : archive.period === 'ANUAL' || archive.archiveType === 'annual'
          ? `Cierre anual · versión ${archive.version}`
          : `Cierre del período ${archive.period} · versión ${archive.version}`
    : `Sábana de calificaciones y recuperación, ${closedLabel(course?.closedPeriods ?? [])}`;

  const computedSha256 = archive
    ? createHash('sha256').update(archive.markdownContent, 'utf8').digest('hex')
    : createHash('sha256')
        .update(JSON.stringify({ courseCode, schoolYear, rows: annualSummary?.rows ?? [] }), 'utf8')
        .digest('hex');

  const integrityVerified = archive ? computedSha256 === archive.sha256 : true;
  const signatureTag = archive
    ? !integrityVerified
      ? 'ALERTA: HASH NO COINCIDE'
      : archive.integritySignature?.startsWith('hmac:')
        ? 'Firma HMAC-SHA256 verificada'
        : archive.integritySignature?.startsWith('restored:')
          ? 'Restaurada de un respaldo, sin certificar'
          : 'Huella SHA-256 verificada'
    : 'Huella calculada al momento de emisión';

  const emittedStamp = formatReportTimestamp(now, timeZone);
  const closedStamp = archive?.closedAt
    ? formatReportTimestamp(new Date(archive.closedAt), timeZone)
    : emittedStamp;

  const rows = closingPdfRows(archive, annualSummary, course);
  const chunks: NormalizedPdfRow[][] = [];
  if (rows.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < rows.length; i += ROWS_PER_PAGE) {
      chunks.push(rows.slice(i, i + ROWS_PER_PAGE));
    }
  }

  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfText(`${closureLabel} - ${courseCode} (${schoolYear})`));
  pdf.setAuthor(pdfText(teacherProfile.fullName || 'Registro Docente MINERD'));
  pdf.setSubject(pdfText(`Acta de calificaciones · ${courseCode}`));

  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const totalPages = chunks.length;

  chunks.forEach((pageRows, pageIdx) => {
    const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);

    // Banda superior institucional
    page.drawRectangle({
      x: MARGIN_X,
      y: PAGE_HEIGHT - 54,
      width: TABLE_WIDTH,
      height: 32,
      color: COLOR_NAVY,
    });
    page.drawText(
      pdfText('ACTA DE CALIFICACIONES · DOCUMENTO INTERNO DE APOYO AL REGISTRO DE GRADO'),
      {
        x: MARGIN_X + 10,
        y: PAGE_HEIGHT - 36,
        size: 10.5,
        font: fontBold,
        color: COLOR_WHITE,
      },
    );
    page.drawText(pdfText(closureLabel), {
      x: MARGIN_X + 10,
      y: PAGE_HEIGHT - 48,
      size: 8.5,
      font: fontRegular,
      color: rgb(0.85, 0.9, 0.96),
    });

    if (demo) {
      const demoTag = 'MODO DEMOSTRACIÓN';
      const w = fontBold.widthOfTextAtSize(demoTag, 8);
      page.drawText(pdfText(demoTag), {
        x: PAGE_WIDTH - MARGIN_X - w - 10,
        y: PAGE_HEIGHT - 36,
        size: 8,
        font: fontBold,
        color: rgb(0.99, 0.85, 0.45),
      });
    }

    // Ficha de metadatos del centro y curso (2 filas de bloques)
    const metaBoxY = PAGE_HEIGHT - 116;
    page.drawRectangle({
      x: MARGIN_X,
      y: metaBoxY,
      width: TABLE_WIDTH,
      height: 54,
      color: COLOR_ZEBRA,
      borderColor: COLOR_BORDER,
      borderWidth: 0.7,
    });

    const line1Left = `Centro: ${teacherProfile.schoolName || 'Sin especificar'} (${teacherProfile.schoolCode || 'S/C'})  ·  Regional/Distrito: ${teacherProfile.regional || '—'}/${teacherProfile.district || '—'}`;
    const line1Right = `Año escolar: ${schoolYear}  ·  Tanda: ${shiftLabel}`;
    const line2Left = `Curso: ${courseCode} — ${courseName}  ·  Asignatura: ${subjectLabel}`;
    const line2Right = `Nivel: ${levelLabel}`;
    const line3Left = `Docente: ${teacherProfile.fullName || 'Sin especificar'}  ·  Matrícula: ${plural(rows.length, 'estudiante')} (${plural(rows.filter((r) => r.active).length, 'activo')})`;
    const line3Right = `${archive ? 'Emitida' : 'Calculada'}: ${closedStamp}`;

    page.drawText(fitText(line1Left, fontBold, 8, 460), {
      x: MARGIN_X + 8,
      y: metaBoxY + 39,
      size: 8,
      font: fontBold,
      color: COLOR_INK,
    });
    page.drawText(fitText(line1Right, fontRegular, 8, 250), {
      x: MARGIN_X + 478,
      y: metaBoxY + 39,
      size: 8,
      font: fontRegular,
      color: COLOR_INK,
    });

    page.drawText(fitText(line2Left, fontRegular, 8, 460), {
      x: MARGIN_X + 8,
      y: metaBoxY + 24,
      size: 8,
      font: fontRegular,
      color: COLOR_INK,
    });
    page.drawText(fitText(line2Right, fontRegular, 8, 250), {
      x: MARGIN_X + 478,
      y: metaBoxY + 24,
      size: 8,
      font: fontRegular,
      color: COLOR_MUTED,
    });

    page.drawText(fitText(line3Left, fontRegular, 8, 460), {
      x: MARGIN_X + 8,
      y: metaBoxY + 9,
      size: 8,
      font: fontRegular,
      color: COLOR_INK,
    });
    page.drawText(fitText(line3Right, fontRegular, 7.5, 250), {
      x: MARGIN_X + 478,
      y: metaBoxY + 9,
      size: 7.5,
      font: fontRegular,
      color: COLOR_MUTED,
    });

    // Encabezado de tabla
    page.drawRectangle({
      x: MARGIN_X,
      y: HEADER_TOP_Y,
      width: TABLE_WIDTH,
      height: HEADER_HEIGHT,
      color: COLOR_HEADER_BG,
    });

    let colX = MARGIN_X;
    for (const col of COLUMNS) {
      drawCellText(
        page,
        col.label,
        colX,
        HEADER_TOP_Y + 6,
        col.width,
        fontBold,
        7.5,
        col.align ?? 'left',
        COLOR_WHITE,
      );
      colX += col.width;
    }

    // Filas de estudiantes
    if (pageRows.length === 0) {
      const emptyY = HEADER_TOP_Y - 28;
      page.drawRectangle({
        x: MARGIN_X,
        y: emptyY,
        width: TABLE_WIDTH,
        height: 24,
        color: COLOR_WHITE,
        borderColor: COLOR_BORDER,
        borderWidth: 0.6,
      });
      drawCellText(
        page,
        'Curso sin estudiantes registrados al momento del cierre.',
        MARGIN_X,
        emptyY + 8,
        TABLE_WIDTH,
        fontRegular,
        8.5,
        'center',
        COLOR_MUTED,
      );
    } else {
      pageRows.forEach((row, rIdx) => {
        const rowY = HEADER_TOP_Y - (rIdx + 1) * ROW_HEIGHT;
        const bgColor = row.attendanceAlert
          ? COLOR_ALERT_BG
          : rIdx % 2 === 1
            ? COLOR_ZEBRA
            : COLOR_WHITE;

        page.drawRectangle({
          x: MARGIN_X,
          y: rowY,
          width: TABLE_WIDTH,
          height: ROW_HEIGHT,
          color: bgColor,
          borderColor: COLOR_BORDER,
          borderWidth: 0.45,
        });

        let x = MARGIN_X;
        for (const col of COLUMNS) {
          const val = String(row[col.key] ?? '—');
          const isAlertCol =
            row.attendanceAlert && (col.key === 'attendance' || col.key === 'status');
          drawCellText(
            page,
            val,
            x,
            rowY + 4.5,
            col.width,
            col.key === 'cf' || isAlertCol ? fontBold : fontRegular,
            7.4,
            col.align ?? 'left',
            isAlertCol ? COLOR_ALERT_TEXT : !row.active ? COLOR_MUTED : COLOR_INK,
          );
          x += col.width;
        }
      });
    }

    if (pageRows.some((row) => row.raised))
      page.drawText(
        pdfText(
          '* Nota final elevada al mínimo aprobatorio por decisión del docente. La situación indica la nota exacta.',
        ),
        {
          x: MARGIN_X + 4,
          y: HEADER_TOP_Y - pageRows.length * ROW_HEIGHT - 13,
          size: 7.4,
          font: fontRegular,
          color: COLOR_INK,
        },
      );

    // Bloques de firma oficial (en todas las hojas de cierre para validez por folio)
    const sigY = 66;
    const sigWidth = 210;
    const sigGap = (TABLE_WIDTH - sigWidth * 3) / 2;
    const signatures = [
      {
        label: snapshot?.handover ? 'Entrega' : 'Docente',
        sub: teacherProfile.fullName || 'Docente',
      },
      snapshot?.handover
        ? { label: 'Recibe', sub: snapshot.handover.recipientEmail }
        : { label: 'Coordinación pedagógica', sub: 'Revisión' },
      { label: 'Dirección del centro', sub: 'Firma y sello' },
    ];

    signatures.forEach((sig, sIdx) => {
      const sx = MARGIN_X + sIdx * (sigWidth + sigGap);
      page.drawLine({
        start: { x: sx + 10, y: sigY + 18 },
        end: { x: sx + sigWidth - 10, y: sigY + 18 },
        thickness: 0.7,
        color: COLOR_INK,
      });
      drawCellText(page, sig.label, sx, sigY + 7, sigWidth, fontBold, 7.5, 'center', COLOR_INK);
      drawCellText(page, sig.sub, sx, sigY - 3, sigWidth, fontRegular, 6.8, 'center', COLOR_MUTED);
    });

    // Pie de integridad criptográfica y numeración de folio
    page.drawLine({
      start: { x: MARGIN_X, y: 42 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: 42 },
      thickness: 0.5,
      color: COLOR_BORDER,
    });

    const hashLine = `SHA-256: ${computedSha256}  ·  ${signatureTag}${archive?.id ? `  ·  Acta ID: ${archive.id}` : ''}`;
    page.drawText(fitText(hashLine, fontRegular, 6.8, TABLE_WIDTH - 110), {
      x: MARGIN_X,
      y: 30,
      size: 6.8,
      font: fontRegular,
      color: integrityVerified ? COLOR_MUTED : COLOR_ALERT_TEXT,
    });

    page.drawText(
      fitText(
        `Impreso: ${emittedStamp}  ·  Regla asistencia MINERD: mín. 80% (3 tardanzas = 1 ausencia)`,
        fontRegular,
        6.8,
        TABLE_WIDTH - 120,
      ),
      {
        x: MARGIN_X,
        y: 19,
        size: 6.8,
        font: fontRegular,
        color: COLOR_MUTED,
      },
    );

    const pageLabel = `Página ${pageIdx + 1} de ${totalPages}`;
    const pageLabelW = fontBold.widthOfTextAtSize(pdfText(pageLabel), 7.8);
    page.drawText(pdfText(pageLabel), {
      x: PAGE_WIDTH - MARGIN_X - pageLabelW,
      y: 25,
      size: 7.8,
      font: fontBold,
      color: COLOR_INK,
    });
  });

  const bytes = await pdf.save();
  return {
    bytes,
    pageCount: totalPages,
    computedSha256,
    integrityVerified,
  };
}
