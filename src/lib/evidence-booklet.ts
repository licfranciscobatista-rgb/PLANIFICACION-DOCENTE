import { PDFDocument, StandardFonts, type PDFPage } from 'pdf-lib';
import { ACTIVITY_CATEGORY_LABELS } from './activity-labels';
import { METHOD_LABELS } from './evaluation-profile';
import {
  COMPETENCY_GROUPS,
  type Activity,
  type RubricCriterion,
  type SpecificCompetency,
  type StudentFollowup,
  type StudentReport,
  type TeacherProfile,
} from './model';
import {
  CONTENT_W,
  C_AMBER,
  C_BG,
  C_BLUE,
  C_INK,
  C_LINE,
  C_MUTED,
  C_RED,
  C_TEAL,
  M,
  PAGE_H,
  PAGE_W,
  RECOVERED_NOTE,
  drawHeader,
  drawKpiRow,
  drawSignatures,
  fitText,
  issuedNow,
  pdfText,
  shortDate,
  wrapText,
  type PdfFont,
  type PdfFonts,
} from './pdf-kit';
import { round2 } from './rounding';
import {
  FOLLOWUP_KIND_LABELS,
  closedPeriodScore,
  filterFollowupsForAudience,
  numericPeriodScore,
} from './student-profile';
import { plural } from './plural';

/** Lo que hace falta para armar el cuadernillo: un tramo por cada período pedido. */
export interface EvidenceBooklet {
  course: { code: string; name: string; subject: string };
  schoolYear: string;
  teacherProfile: TeacherProfile;
  passingScore: number;
  useProfileGrade: boolean;
  competencies: SpecificCompetency[];
  periods: {
    period: string;
    startDate: string;
    endDate: string;
    activities: Activity[];
    /** Un informe por estudiante, en orden de lista. */
    reports: StudentReport[];
    followups: StudentFollowup[];
  }[];
}
type BookletPeriod = EvidenceBooklet['periods'][number];
type Grade = StudentReport['grades'][number];

export interface ActivityEvidence {
  number: number;
  activity: Activity;
  instrument: string;
  competency: string;
  /** Estudiantes a quienes les corresponde la actividad y cuántos ya tienen nota. */
  expected: number;
  graded: number;
  average: number | null;
  /** Con nota por debajo del mínimo del curso, llevado al valor de la actividad. */
  below: number;
  criteria: { label: string; levels: { label: string; points: number; count: number }[] }[];
}

/** Resume cada actividad del período con las mismas notas que usan los informes. */
export function activityEvidence(
  { activities, reports }: BookletPeriod,
  booklet: Pick<EvidenceBooklet, 'competencies' | 'passingScore'>,
): ActivityEvidence[] {
  const byActivity = new Map<string, Grade[]>();
  for (const report of reports)
    for (const grade of report.grades) {
      // Un estudiante retirado conserva las notas que ya tenía, pero no se le espera ninguna más.
      if (grade.score === null && !(report.student.active && grade.included)) continue;
      const list = byActivity.get(grade.activityId) ?? [];
      list.push(grade);
      byActivity.set(grade.activityId, list);
    }
  return activities
    .filter((activity) => byActivity.has(activity.id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'es'))
    .map((activity, index) => {
      const grades = byActivity.get(activity.id)!;
      const scores = grades.flatMap((grade) => (grade.score === null ? [] : [grade.score]));
      const minimum = (booklet.passingScore / 100) * activity.maxPoints;
      return {
        number: index + 1,
        activity,
        instrument: activity.instrument.trim() || METHOD_LABELS[activity.scoringMode],
        competency: competencyName(activity, booklet.competencies),
        expected: grades.length,
        graded: scores.length,
        average: scores.length
          ? round2(scores.reduce((sum, score) => sum + score, 0) / scores.length)
          : null,
        below: scores.filter((score) => score < minimum).length,
        criteria: activity.rubric.map((criterion) => criterionResults(criterion, grades)),
      };
    });
}

function competencyName(activity: Activity, competencies: SpecificCompetency[]) {
  const specific = competencies.find((item) => item.id === activity.specificCompetencyId);
  if (specific) return [specific.code, specific.label].filter(Boolean).join(' · ');
  const keys = new Set([
    activity.competency,
    ...activity.rubric.map((criterion) => criterion.competency),
    ...activity.indicatorPoints.map((item) => item.competency),
  ]);
  return COMPETENCY_GROUPS.filter((group) => keys.has(group.key))
    .map((group) => group.label)
    .join(' · ');
}

function criterionResults(criterion: RubricCriterion, grades: Grade[]) {
  const levels = criterion.levels.map(({ label, points }) => ({ label, points, count: 0 }));
  for (const grade of grades) {
    const level = levels[grade.criterionLevels?.[criterion.id] ?? -1];
    if (level) level.count++;
  }
  return { label: criterion.label, levels };
}

const LANDSCAPE: [number, number] = [PAGE_H, PAGE_W];
const FLOOR = 46;
const amount = (value: number) =>
  new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 }).format(value);

/** Escribe de arriba abajo y abre otra página cuando lo siguiente ya no cabe entero. */
class Flow {
  page!: PDFPage;
  y = 0;
  constructor(
    private readonly doc: PDFDocument,
    private readonly fonts: PdfFonts,
  ) {}

  open(page: PDFPage, y: number) {
    this.page = page;
    this.y = y;
  }

  need(height: number) {
    if (this.y - height >= FLOOR) return;
    this.open(this.doc.addPage([PAGE_W, PAGE_H]), PAGE_H - M);
  }

  write(
    value: string,
    options: {
      size?: number;
      font?: PdfFont;
      color?: typeof C_INK;
      indent?: number;
      lines?: number;
    } = {},
  ) {
    const { size = 8.5, font = this.fonts.regular, color = C_INK, indent = 0, lines = 1 } = options;
    for (const line of wrapText(value, font, size, CONTENT_W - indent, lines)) {
      this.need(size + 3);
      this.y -= size;
      this.page.drawText(line, { x: M + indent, y: this.y, size, font, color });
      this.y -= 3.5;
    }
  }

  heading(value: string, note = '') {
    this.need(60);
    this.y -= 8;
    this.write(value, { size: 12, font: this.fonts.bold });
    if (note) this.write(note, { size: 8, color: C_MUTED, lines: 2 });
    this.y -= 4;
  }

  table(columns: { label: string; width: number; right?: boolean }[], rows: string[][]) {
    const { regular, bold } = this.fonts;
    const cells = (values: string[], font: PdfFont, color: typeof C_INK) => {
      let x = M;
      values.forEach((value, index) => {
        const column = columns[index]!;
        const text = fitText(value, font, 7.4, column.width - 8);
        const shift = column.right ? column.width - 4 - font.widthOfTextAtSize(text, 7.4) : 4;
        this.page.drawText(text, { x: x + shift, y: this.y - 10.5, size: 7.4, font, color });
        x += column.width;
      });
      this.y -= 15;
    };
    const header = () => {
      this.page.drawRectangle({
        x: M,
        y: this.y - 15,
        width: CONTENT_W,
        height: 15,
        color: C_BG,
      });
      cells(
        columns.map((column) => column.label),
        bold,
        C_MUTED,
      );
    };
    this.need(45);
    header();
    for (const row of rows) {
      const before = this.page;
      this.need(15);
      if (this.page !== before) header();
      cells(row, regular, C_INK);
      this.page.drawLine({
        start: { x: M, y: this.y },
        end: { x: M + CONTENT_W, y: this.y },
        thickness: 0.4,
        color: C_LINE,
      });
    }
    this.y -= 8;
  }
}

/** Cuadernillo de un período (o de todo el año) para acompañamiento, supervisión y portafolio. */
export async function buildEvidenceBooklet(
  booklet: EvidenceBooklet,
  { demo = false }: { demo?: boolean } = {},
): Promise<Uint8Array> {
  const { course, teacherProfile: teacher, periods } = booklet;
  const doc = await PDFDocument.create();
  doc.setTitle(pdfText(`Cuadernillo de evidencias · ${course.code}`));
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
  const flow = new Flow(doc, fonts);
  for (const period of periods) {
    const evidence = activityEvidence(period, booklet);
    drawSummary(flow, doc, fonts, booklet, period, evidence, demo);
    flow.heading(
      `Evidencias de ${period.period}`,
      'Cada actividad con el instrumento, los criterios y los resultados del curso.',
    );
    for (const item of evidence) drawActivity(flow, fonts, item);
    drawFollowups(flow, period);
    flow.need(70);
    drawSignatures(flow.page, fonts.regular, fonts.bold, Math.max(FLOOR, flow.y - 62), [
      { name: teacher.fullName || 'Docente', role: 'Docente' },
      { name: 'Coordinación pedagógica', role: 'Revisión' },
      { name: 'Dirección del centro', role: 'Firma y sello' },
    ]);
    drawMatrix(doc, fonts, booklet, period, evidence);
    // Cede el turno entre un período y otro para no detener a los demás docentes conectados.
    await new Promise((resolve) => setImmediate(resolve));
  }
  const pages = doc.getPages();
  pages.forEach((page, index) => {
    const note = `${course.code} · Cuadernillo de evidencias · Página ${index + 1} de ${pages.length}`;
    page.drawText(fitText(note, fonts.regular, 7, CONTENT_W), {
      x: M,
      y: 22,
      size: 7,
      font: fonts.regular,
      color: C_MUTED,
    });
  });
  return doc.save();
}

function drawSummary(
  flow: Flow,
  doc: PDFDocument,
  { regular, bold }: PdfFonts,
  booklet: EvidenceBooklet,
  { period, startDate, endDate, reports }: BookletPeriod,
  evidence: ActivityEvidence[],
  demo: boolean,
) {
  const { course, teacherProfile: teacher, useProfileGrade, passingScore } = booklet;
  const page = doc.addPage([PAGE_W, PAGE_H]);
  const top = drawHeader(
    page,
    regular,
    bold,
    'CUADERNILLO DE EVIDENCIAS',
    teacher.schoolName || 'Centro educativo',
    [
      `Docente: ${teacher.fullName || 'Sin especificar'}`,
      course.subject || teacher.subject,
      `Año escolar ${booklet.schoolYear}`,
    ]
      .filter(Boolean)
      .join(' · '),
    [
      `${course.code} · ${course.name}`,
      `${period} (${shortDate(startDate)} al ${shortDate(endDate)})`,
      issuedNow(),
    ],
    demo,
  );
  const active = reports.filter((report) => report.student.active);
  // Con recuperación, igual que en el reporte a Dirección y en la sábana.
  const closed = active.flatMap(
    (report) => report.recovery?.score ?? closedPeriodScore(report, useProfileGrade) ?? [],
  );
  const attendance = active.flatMap((report) => report.attendance.percent ?? []);
  const mean = (values: number[]) =>
    values.length ? round2(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
  const graded = evidence.reduce((sum, item) => sum + item.graded, 0);
  const expected = evidence.reduce((sum, item) => sum + item.expected, 0);
  const average = mean(closed);
  const present = mean(attendance);
  flow.open(
    page,
    drawKpiRow(page, regular, bold, top, [
      { label: 'Estudiantes activos', value: String(active.length) },
      {
        label: 'Actividades con evidencia',
        value: String(evidence.length),
        note: `${graded} de ${plural(expected, 'nota registrada', 'notas registradas')}`,
      },
      {
        label: 'Promedio del período',
        value: average === null ? 'En curso' : amount(average),
        note: closed.length
          ? `${closed.filter((score) => score < passingScore).length} bajo ${passingScore}`
          : 'Faltan notas por registrar',
        accent: C_BLUE,
      },
      {
        label: 'Asistencia del curso',
        value: present === null ? 'Pendiente' : `${amount(present)} %`,
        accent: C_AMBER,
      },
    ]),
  );
  flow.heading('Actividades del período');
  if (!evidence.length) {
    flow.write('Todavía no hay actividades para evaluar en este período.', { color: C_MUTED });
    return;
  }
  flow.table(
    [
      { label: 'N.º', width: 26 },
      { label: 'Fecha', width: 52 },
      { label: 'Actividad', width: 176 },
      { label: 'Competencia', width: 126 },
      { label: 'Con nota', width: 48, right: true },
      { label: 'Valor', width: 46, right: true },
      { label: 'Promedio', width: 66, right: true },
    ],
    evidence.map((item) => [
      String(item.number),
      shortDate(item.activity.date),
      item.activity.title,
      item.competency || 'Sin asignar',
      `${item.graded} de ${item.expected}`,
      amount(item.activity.maxPoints),
      item.average === null
        ? '—'
        : `${amount(item.average)} (${percentOf(item.average, item.activity.maxPoints)})`,
    ]),
  );
}

const percentOf = (value: number, maximum: number) =>
  maximum > 0 ? `${Math.round((value / maximum) * 100)} %` : '—';

function drawActivity(flow: Flow, { bold }: PdfFonts, item: ActivityEvidence) {
  const { activity } = item;
  flow.need(74);
  flow.y -= 4;
  flow.write(`${item.number}. ${activity.title}`, { size: 10, font: bold, lines: 2 });
  flow.write(
    [
      shortDate(activity.date),
      ACTIVITY_CATEGORY_LABELS[activity.category],
      item.instrument,
      `${amount(activity.maxPoints)} puntos`,
    ].join(' · '),
    { size: 8, color: C_MUTED },
  );
  for (const [label, value, lines] of [
    ['Competencia', item.competency, 2],
    ['Indicador', activity.indicator, 2],
    ['Propósito', activity.purpose, 2],
    ['Evidencia', activity.evidence, 2],
    ['Descripción', activity.description, 4],
  ] as const)
    if (value.trim()) flow.write(`${label}: ${value}`, { size: 8, lines });
  flow.write(
    item.average === null
      ? `Sin notas registradas (${plural(item.expected, 'pendiente')}).`
      : `Resultados: ${item.graded} de ${item.expected} con nota, promedio ${amount(item.average)} de ` +
          `${amount(activity.maxPoints)} (${percentOf(item.average, activity.maxPoints)}), ` +
          `${item.below} bajo el mínimo.`,
    { size: 8, font: bold, color: item.below > item.graded / 2 ? C_RED : C_TEAL, lines: 2 },
  );
  if (item.criteria.length)
    flow.table(
      [
        { label: 'Criterio', width: 230 },
        { label: 'Estudiantes en cada nivel', width: CONTENT_W - 230 },
      ],
      item.criteria.map((criterion) => [
        criterion.label,
        criterion.levels.map((level) => `${level.label}: ${level.count}`).join(' · '),
      ]),
    );
  else if (activity.indicatorPoints.length)
    flow.table(
      [
        { label: 'Indicador', width: CONTENT_W - 60 },
        { label: 'Puntos', width: 60, right: true },
      ],
      activity.indicatorPoints.map((point) => [
        [point.code, point.label].filter(Boolean).join(' · '),
        amount(point.points),
      ]),
    );
  else flow.y -= 6;
}

function drawFollowups(flow: Flow, { followups, reports }: BookletPeriod) {
  // Las observaciones privadas del docente nunca salen en un documento para terceros.
  const shared = filterFollowupsForAudience(followups, 'direccion').sort((a, b) =>
    a.entryDate.localeCompare(b.entryDate),
  );
  if (!shared.length) return;
  const names = new Map(reports.map(({ student }) => [student.id, student.name]));
  flow.heading(
    'Seguimiento y acuerdos',
    'Solo lo que el docente marcó como visible para dirección.',
  );
  for (const item of shared) {
    flow.need(38);
    flow.write(
      `${shortDate(item.entryDate)} · ${names.get(item.studentId) ?? 'Estudiante'} · ` +
        `${FOLLOWUP_KIND_LABELS[item.kind]}${item.resolved ? ' · Cumplido' : ''}`,
      { size: 7.6, color: C_MUTED },
    );
    flow.write(item.title, { lines: 2 });
    if (item.notes) flow.write(item.notes, { size: 8, color: C_MUTED, lines: 4 });
    flow.y -= 4;
  }
}

/** Hasta 40 estudiantes por hoja: una sección completa cabe en una sola. */
const MATRIX_ROWS = 40;
const NAME_W = 168;
const CELL_W = 34;
const TOTAL_W = 46;

/** Sábana de resultados: un estudiante por fila y una actividad por columna. */
function drawMatrix(
  doc: PDFDocument,
  { regular, bold }: PdfFonts,
  { course, passingScore, useProfileGrade }: EvidenceBooklet,
  { period, reports }: BookletPeriod,
  evidence: ActivityEvidence[],
) {
  if (!evidence.length || !reports.length) return;
  const [width, height] = LANDSCAPE;
  const perPage = Math.floor((width - M * 2 - NAME_W - TOTAL_W * 2) / CELL_W);
  const room = height - M - 52 - FLOOR - 14;
  const rowHeight = Math.min(13.5, Math.max(room / reports.length, room / MATRIX_ROWS));
  for (let from = 0; from < evidence.length; from += perPage) {
    const columns = evidence.slice(from, from + perPage);
    for (let start = 0; start < reports.length; start += MATRIX_ROWS) {
      const page = doc.addPage(LANDSCAPE);
      const cell = (
        value: string,
        x: number,
        y: number,
        w: number,
        font = regular,
        color = C_INK,
      ) => {
        const text = fitText(value, font, 7.4, w - 4);
        page.drawText(text, {
          x: x + (w - font.widthOfTextAtSize(text, 7.4)) / 2,
          y,
          size: 7.4,
          font,
          color,
        });
      };
      page.drawText(pdfText(`Anexo · Resultados por estudiante · ${course.code} · ${period}`), {
        x: M,
        y: height - M - 4,
        size: 12,
        font: bold,
        color: C_INK,
      });
      page.drawText(
        pdfText(
          'Cada columna es la actividad con ese número en la lista. Debajo, su valor. En rojo, bajo el mínimo.',
        ),
        { x: M, y: height - M - 18, size: 8, font: regular, color: C_MUTED },
      );
      let y = height - M - 46;
      const table = NAME_W + columns.length * CELL_W + TOTAL_W * 2;
      page.drawRectangle({ x: M, y: y - 6, width: table, height: 26, color: C_BG });
      page.drawText('Estudiante', { x: M + 4, y: y + 2, size: 7.4, font: bold, color: C_MUTED });
      columns.forEach((item, index) => {
        const x = M + NAME_W + index * CELL_W;
        cell(String(item.number), x, y + 8, CELL_W, bold);
        cell(amount(item.activity.maxPoints), x, y - 2, CELL_W, regular, C_MUTED);
      });
      const end = M + NAME_W + columns.length * CELL_W;
      cell(period, end, y + 2, TOTAL_W, bold);
      cell('Asist.', end + TOTAL_W, y + 2, TOTAL_W, bold);
      y -= 6;
      for (const report of reports.slice(start, start + MATRIX_ROWS)) {
        y -= rowHeight;
        const { student } = report;
        const grades = new Map(report.grades.map((grade) => [grade.activityId, grade.score]));
        const label = `${student.number}. ${student.name}${student.active ? '' : ' (inactivo)'}`;
        page.drawText(fitText(label, regular, 7.4, NAME_W - 8), {
          x: M + 4,
          y: y + 3.5,
          size: 7.4,
          font: regular,
          color: student.active ? C_INK : C_MUTED,
        });
        columns.forEach(({ activity }, index) => {
          const score = grades.get(activity.id) ?? null;
          const low = score !== null && score < (passingScore / 100) * activity.maxPoints;
          cell(
            score === null ? '—' : amount(score),
            M + NAME_W + index * CELL_W,
            y + 3.5,
            CELL_W,
            regular,
            low ? C_RED : C_INK,
          );
        });
        const final = report.recovery?.score ?? closedPeriodScore(report, useProfileGrade);
        const partial = numericPeriodScore(report, useProfileGrade);
        cell(
          final !== null
            ? `${amount(final)}${report.recovery ? '†' : ''}`
            : partial === null
              ? '—'
              : `${amount(partial)}*`,
          end,
          y + 3.5,
          TOTAL_W,
          bold,
          final !== null && final < passingScore ? C_RED : C_INK,
        );
        const { percent } = report.attendance;
        cell(percent === null ? '—' : `${amount(percent)} %`, end + TOTAL_W, y + 3.5, TOTAL_W);
        page.drawLine({
          start: { x: M, y },
          end: { x: M + table, y },
          thickness: 0.4,
          color: C_LINE,
        });
      }
      const notes = ['* Puntos acumulados: el período sigue en curso.'];
      if (reports.some((report) => report.recovery)) notes.push(RECOVERED_NOTE);
      page.drawText(pdfText(notes.join('   ')), {
        x: M,
        y: y - 14,
        size: 7,
        font: regular,
        color: C_MUTED,
      });
    }
  }
}
