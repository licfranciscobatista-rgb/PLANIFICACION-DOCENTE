import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  shortCompetency,
  type Course,
  type CourseExecutiveReport,
  type PeriodEvolution,
  type StudentFollowup,
  type StudentReport,
  type TeacherProfile,
} from './model';
import {
  FOLLOWUP_KIND_LABELS,
  RISK_LEVEL_META,
  familyRiskLabel,
  filterFollowupsForAudience,
  riskStatus,
  gradedActivities,
  gradedInWords,
  settledGrade,
  studentRiskAssessment,
} from './student-profile';
import { LEVEL_NAMES, levelCode, type LevelCode } from './profile-grade';
import type { YearOutcome } from './recovery';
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
  C_TEAL_LIGHT,
  C_WHITE,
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
} from './pdf-kit';
import { defaultTeacherProfile, documentHeading } from './teacher-config';
import { plural } from './plural';

// Dos decimales, como se calcula: con uno, un 69.96 se leería como 70.
const numFmt = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const fmt = (value: number | null | undefined) =>
  value === null || value === undefined ? 'Pend.' : numFmt.format(value);
/** Los tres niveles de la escala en palabras, del menor al mayor, y cómo se dibujan. */
const LEVELS: LevelCode[] = ['I', 'P', 'L'];
const levelShare = (code: LevelCode) => (LEVELS.indexOf(code) + 1) / LEVELS.length;
const LEVEL_COLORS: Record<LevelCode, ReturnType<typeof rgb>> = {
  I: C_RED,
  P: C_AMBER,
  L: C_TEAL,
};

/** Docente, asignatura del curso y año escolar: la línea bajo el nombre del centro. */
const teacherLine = (teacher: TeacherProfile, ...details: string[]) =>
  [
    `Docente: ${teacher.fullName || 'Docente titular'}`,
    ...details,
    teacher.schoolYear && `Año escolar ${teacher.schoolYear}`,
  ]
    .filter(Boolean)
    .join(' · ');

export async function buildStudentFamilyPdf(input: {
  /** De quién es la asignatura del encabezado. Sin él, la del perfil del docente. */
  course?: Pick<Course, 'subject' | 'educationLevel'>;
  report: StudentReport;
  periodEvolution: PeriodEvolution[];
  /** Cómo terminó el año, si ya terminó: encabeza el informe en lugar de la situación del período. */
  outcome?: YearOutcome | null;
  followups: StudentFollowup[];
  teacherProfile?: TeacherProfile;
  useProfileGrade: boolean;
  passingScore: number;
  demo?: boolean;
}): Promise<Uint8Array> {
  const { report, periodEvolution, useProfileGrade, passingScore, demo = false } = input;
  const teacher = input.teacherProfile ?? defaultTeacherProfile();
  const familyFollowups = filterFollowupsForAudience(input.followups, 'padres');
  // Un nivel sin nota numérica se informa con sus palabras: ni puntos, ni porcentajes, ni mínimo.
  const words = gradedInWords(report, useProfileGrade);
  const grade = settledGrade(report, useProfileGrade, { words: true });
  const graded = gradedActivities(report.grades);
  const risk = studentRiskAssessment(report, {
    passingScore,
    useProfileGrade,
    outcome: input.outcome,
  });

  const doc = await PDFDocument.create();
  doc.setTitle(`Informe para padres - ${report.student.name}`);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([PAGE_W, PAGE_H]);

  let y = drawHeader(
    page,
    regular,
    bold,
    'INFORME VISUAL DE PROGRESO PARA PADRES Y TUTORES',
    teacher.schoolName || 'Centro Educativo',
    teacherLine(teacher, documentHeading(input.course, teacher).subject),
    [
      `Estudiante: ${report.student.name}`,
      `Curso ${report.course.code} (${report.course.name}) · N.º ${report.student.number}`,
      `Período ${report.plan.period} (${shortDate(report.plan.startDate)} al ${shortDate(report.plan.endDate)})`,
      issuedNow(),
    ],
    demo,
  );

  // Status banner
  const statusColor =
    risk.level === 'en_ruta' ? C_TEAL : risk.level === 'atencion' ? C_AMBER : C_RED;
  page.drawRectangle({
    x: M,
    y: y - 34,
    width: CONTENT_W,
    height: 34,
    color: C_TEAL_LIGHT,
    borderColor: statusColor,
    borderWidth: 0.8,
  });
  page.drawRectangle({ x: M, y: y - 34, width: 4, height: 34, color: statusColor });
  page.drawText(pdfText(`Estado general: ${familyRiskLabel(risk)}`), {
    x: M + 12,
    y: y - 14,
    size: 9.5,
    font: bold,
    color: statusColor,
  });
  page.drawText(fitText(risk.summary, regular, 8, CONTENT_W - 20), {
    x: M + 12,
    y: y - 26,
    size: 8,
    font: regular,
    color: C_INK,
  });
  y -= 46;

  // KPIs
  y = drawKpiRow(page, regular, bold, y, [
    {
      label: `${words ? 'Valoración' : 'Nota'} ${report.plan.period}`,
      value: grade.value,
      note: grade.detail,
      accent: C_TEAL,
    },
    {
      label: 'Asistencia',
      // Sin porcentaje puede haber clases: falta marcar alguna.
      value:
        report.attendance.percent !== null
          ? `${fmt(report.attendance.percent)} %`
          : report.attendance.sessions
            ? 'Por completar'
            : 'Sin clases',
      note: `${plural(report.attendance.present, 'presente')} de ${plural(report.attendance.sessions, 'clase')}`,
      accent: C_BLUE,
    },
    {
      label: 'Ausencias / Tardanzas',
      value: `${report.attendance.absent} / ${report.attendance.late}`,
      note: plural(report.attendance.excused, 'excusa'),
      accent: C_AMBER,
    },
    {
      label: 'Actividades',
      value: `${graded.length} / ${report.grades.length}`,
      note: `Calificadas en ${report.plan.period}`,
      accent: C_TEAL,
    },
  ]);

  // Two side-by-side vector charts: Period Evolution + Competencies/Categories
  const chartGap = 14;
  const halfW = (CONTENT_W - chartGap) / 2;
  const chartH = 148;
  const leftX = M;
  const rightX = M + halfW + chartGap;

  // Chart 1: Evolution P1-P4
  page.drawRectangle({
    x: leftX,
    y: y - chartH,
    width: halfW,
    height: chartH,
    color: C_WHITE,
    borderColor: C_LINE,
    borderWidth: 0.7,
  });
  page.drawText('Evolución por períodos (P1-P4)', {
    x: leftX + 10,
    y: y - 15,
    size: 9,
    font: bold,
    color: C_INK,
  });
  const plotX = leftX + 26;
  const plotY = y - chartH + 24;
  const plotW = halfW - 38;
  const plotH = chartH - 52;
  // Grid lines & passing score line
  const axis = words
    ? LEVELS.map((code) => [levelShare(code), code] as const)
    : ([0, 50, 100] as const).map((pct) => [pct / 100, String(pct)] as const);
  for (const [share, label] of axis) {
    const gy = plotY + share * plotH;
    page.drawLine({
      start: { x: plotX, y: gy },
      end: { x: plotX + plotW, y: gy },
      thickness: 0.4,
      color: C_LINE,
    });
    page.drawText(label, {
      x: leftX + 6,
      y: gy - 3,
      size: 6.5,
      font: regular,
      color: C_MUTED,
    });
  }
  if (!words) {
    const passY = plotY + (passingScore / 100) * plotH;
    page.drawLine({
      start: { x: plotX, y: passY },
      end: { x: plotX + plotW, y: passY },
      thickness: 0.7,
      color: C_RED,
      dashArray: [3, 2],
    });
  }
  const periods = periodEvolution;
  const legend = [
    ...(words ? [LEVELS.map((code) => `${code}: ${LEVEL_NAMES[code]}`).join(' · ')] : []),
    ...(periods.some((item) => item.recovered) ? ['* Con recuperación'] : []),
  ].join(' · ');
  if (legend)
    page.drawText(pdfText(legend), {
      x: plotX,
      y: y - chartH + 3.5,
      size: 6.2,
      font: regular,
      color: C_MUTED,
    });
  const slotW = plotW / Math.max(1, periods.length);
  periods.forEach((item, idx) => {
    const bx = plotX + idx * slotW + slotW * 0.24;
    const bw = Math.min(28, slotW * 0.52);
    if (item.score !== null) {
      const code = words ? levelCode(item.score) : null;
      const bh = Math.max(2, (code ? levelShare(code) : Math.min(100, item.score) / 100) * plotH);
      page.drawRectangle({
        x: bx,
        y: plotY,
        width: bw,
        height: bh,
        color: code ? LEVEL_COLORS[code] : item.score >= passingScore ? C_TEAL : C_RED,
      });
      const label = `${code ?? fmt(item.score)}${item.recovered ? '*' : ''}`;
      const labelWidth = bold.widthOfTextAtSize(label, 6.8);
      const labelX = bx + (bw - labelWidth) / 2;
      // Con fondo: la línea del mínimo pasaba por encima de las notas que quedan cerca de él.
      page.drawRectangle({
        x: labelX - 1.5,
        y: plotY + bh + 1.5,
        width: labelWidth + 3,
        height: 7.5,
        color: C_WHITE,
      });
      page.drawText(label, {
        x: labelX,
        y: plotY + bh + 3,
        size: 6.8,
        font: bold,
        color: C_INK,
      });
    }
    page.drawText(item.period, {
      x: bx + (bw - bold.widthOfTextAtSize(item.period, 7.5)) / 2,
      y: plotY - 12,
      size: 7.5,
      font: bold,
      color: C_MUTED,
    });
  });

  // Chart 2: Competencies / Categories horizontal bars
  page.drawRectangle({
    x: rightX,
    y: y - chartH,
    width: halfW,
    height: chartH,
    color: C_WHITE,
    borderColor: C_LINE,
    borderWidth: 0.7,
  });
  // Como en la pantalla: solo las competencias que ya tienen algo evaluado.
  const assessed = report.competencies.filter((c) => c.percentage !== null);
  const barItems = assessed.length
    ? assessed.slice(0, 6).map((c) => ({
        label: shortCompetency(c.label),
        pct: c.percentage,
      }))
    : (words ? [] : report.categories.slice(0, 6)).map((c) => ({
        label: c.label,
        pct: c.points !== null && c.weight > 0 ? Math.round((c.points / c.weight) * 100) : null,
      }));
  page.drawText(
    words
      ? 'Dominio por competencia'
      : assessed.length
        ? 'Dominio por competencia (%)'
        : 'Avance por categoría (%)',
    {
      x: rightX + 10,
      y: y - 15,
      size: 9,
      font: bold,
      color: C_INK,
    },
  );
  if (barItems.length > 0) {
    let by = y - 34;
    const labelW = 92;
    const barMaxW = halfW - labelW - (words ? 60 : 44);
    for (const item of barItems) {
      page.drawText(fitText(item.label, regular, 7.2, labelW - 4), {
        x: rightX + 10,
        y: by,
        size: 7.2,
        font: regular,
        color: C_INK,
      });
      page.drawRectangle({
        x: rightX + labelW + 8,
        y: by - 1,
        width: barMaxW,
        height: 8,
        color: C_BG,
      });
      const code = words && item.pct !== null ? levelCode(item.pct) : null;
      if (item.pct !== null) {
        const w = (code ? levelShare(code) : Math.min(100, Math.max(0, item.pct)) / 100) * barMaxW;
        page.drawRectangle({
          x: rightX + labelW + 8,
          y: by - 1,
          width: w,
          height: 8,
          color: code ? LEVEL_COLORS[code] : item.pct >= passingScore ? C_TEAL : C_AMBER,
        });
      }
      page.drawText(code ? LEVEL_NAMES[code] : item.pct === null ? 'Pend.' : `${fmt(item.pct)}%`, {
        x: rightX + labelW + 12 + barMaxW,
        y: by,
        size: 7,
        font: bold,
        color: C_MUTED,
      });
      by -= 18;
    }
  } else {
    page.drawText('Sin competencias o categorías evaluadas todavía.', {
      x: rightX + 10,
      y: y - 42,
      size: 8,
      font: regular,
      color: C_MUTED,
    });
  }
  y -= chartH + 14;

  // Stacked attendance bar
  const totalAtt =
    report.attendance.present +
    report.attendance.late +
    report.attendance.excused +
    report.attendance.absent;
  page.drawText('Distribución de asistencia en el período', {
    x: M,
    y,
    size: 8.5,
    font: bold,
    color: C_INK,
  });
  y -= 14;
  if (totalAtt > 0) {
    let ax = M;
    const segments = [
      {
        count: report.attendance.present,
        color: C_TEAL,
        label: `Presente (${report.attendance.present})`,
      },
      {
        count: report.attendance.late,
        color: C_AMBER,
        label: `Tardanza (${report.attendance.late})`,
      },
      {
        count: report.attendance.excused,
        color: C_BLUE,
        label: `Excusa (${report.attendance.excused})`,
      },
      {
        count: report.attendance.absent,
        color: C_RED,
        label: `Ausente (${report.attendance.absent})`,
      },
    ];
    for (const seg of segments) {
      if (seg.count <= 0) continue;
      const w = (seg.count / totalAtt) * CONTENT_W;
      page.drawRectangle({ x: ax, y: y - 4, width: w, height: 10, color: seg.color });
      ax += w;
    }
    y -= 16;
    page.drawText(pdfText(segments.map((s) => s.label).join('   ·   ')), {
      x: M,
      y,
      size: 7.5,
      font: regular,
      color: C_MUTED,
    });
  } else {
    page.drawText('Todavía no se han registrado clases impartidas en este período.', {
      x: M,
      y,
      size: 8,
      font: regular,
      color: C_MUTED,
    });
  }
  y -= 18;

  // Strengths & Focus Areas
  const boxH = 104;
  const drawBulletBox = (
    x: number,
    titleText: string,
    bullets: string[],
    emptyText: string,
    accent: ReturnType<typeof rgb>,
  ) => {
    page.drawRectangle({
      x,
      y: y - boxH,
      width: halfW,
      height: boxH,
      color: C_BG,
      borderColor: C_LINE,
      borderWidth: 0.7,
    });
    page.drawRectangle({ x, y: y - 3, width: halfW, height: 3, color: accent });
    page.drawText(pdfText(titleText), {
      x: x + 10,
      y: y - 16,
      size: 8.8,
      font: bold,
      color: C_INK,
    });
    let ty = y - 30;
    if (bullets.length === 0) {
      page.drawText(fitText(emptyText, regular, 7.8, halfW - 20), {
        x: x + 10,
        y: ty,
        size: 7.8,
        font: regular,
        color: C_MUTED,
      });
    } else {
      for (const bullet of bullets.slice(0, 4)) {
        for (const line of wrapText(`- ${bullet}`, regular, 7.6, halfW - 20, 2)) {
          if (ty < y - boxH + 8) break;
          page.drawText(line, { x: x + 10, y: ty, size: 7.6, font: regular, color: C_INK });
          ty -= 10;
        }
      }
    }
  };
  drawBulletBox(
    leftX,
    'Logros destacados',
    risk.strengths,
    'Los logros se destacarán conforme avance el período.',
    C_TEAL,
  );
  drawBulletBox(
    rightX,
    'Áreas para reforzar en casa',
    risk.focusAreas,
    'Sin aspectos pendientes de refuerzo en este momento.',
    C_AMBER,
  );
  y -= boxH + 16;

  // Family follow-ups & agreements
  page.drawText('Acuerdos y observaciones compartidas con la familia', {
    x: M,
    y,
    size: 9.2,
    font: bold,
    color: C_INK,
  });
  y -= 14;
  if (familyFollowups.length === 0) {
    page.drawText('Sin acuerdos ni observaciones familiares registradas para este estudiante.', {
      x: M,
      y,
      size: 8,
      font: regular,
      color: C_MUTED,
    });
  } else {
    for (const item of familyFollowups.slice(0, 4)) {
      if (y < 120) break;
      const meta = `${shortDate(item.entryDate)} · ${FOLLOWUP_KIND_LABELS[item.kind]}${item.resolved ? ' · Cumplido' : ''}`;
      page.drawText(fitText(`${item.title} (${meta})`, bold, 8, CONTENT_W), {
        x: M,
        y,
        size: 8,
        font: bold,
        color: C_INK,
      });
      y -= 11;
      if (item.notes) {
        for (const line of wrapText(item.notes, regular, 7.6, CONTENT_W, 2)) {
          page.drawText(line, { x: M + 8, y, size: 7.6, font: regular, color: C_MUTED });
          y -= 10;
        }
      }
      y -= 4;
    }
  }

  // Signatures at bottom
  drawSignatures(page, regular, bold, 42, [
    { name: teacher.fullName || 'Docente titular', role: 'Firma del docente' },
    { name: 'Padre, madre o tutor', role: 'Firma y fecha de recibido' },
  ]);

  return doc.save();
}

export async function buildCourseFinalPdf(input: {
  executive: CourseExecutiveReport;
  teacherProfile?: TeacherProfile;
  demo?: boolean;
}): Promise<Uint8Array> {
  const { executive, demo = false } = input;
  const teacher = input.teacherProfile ?? defaultTeacherProfile();
  const heading = documentHeading(executive.course, teacher);
  const doc = await PDFDocument.create();
  doc.setTitle(`Reporte Final Dirección - ${executive.course.code}`);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const periodLabel =
    executive.period === 'ANUAL' ? 'Consolidado anual (P1-P4)' : `Período ${executive.period}`;

  // PAGE 1: Executive Dashboard + Charts + Priority Students
  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  let y = drawHeader(
    p1,
    regular,
    bold,
    'REPORTE FINAL PARA DIRECCIÓN Y SUPERVISIÓN',
    teacher.schoolName || 'Centro Educativo',
    teacherLine(teacher, heading.subject, heading.level),
    [
      `Curso: ${executive.course.code} - ${executive.course.name}`,
      periodLabel,
      `Fecha de corte: ${shortDate(executive.generatedAt)}${executive.noRetention ? '' : ` · Mínimo: ${executive.passingScore} pts`}`,
      ...(executive.noRetention ? ['En este grado nadie repite'] : []),
      issuedNow(),
    ],
    demo,
  );

  const s = executive.summary;
  y = drawKpiRow(p1, regular, bold, y, [
    {
      label: 'Matrícula activa',
      value: String(s.activeStudents),
      note: `${s.totalStudents} total`,
    },
    {
      label: 'Promedio curso',
      value: s.averageGrade === null ? 'Pend.' : `${fmt(s.averageGrade)}`,
      note: !executive.noRetention
        ? `${s.passingCount} aprueban · ${s.failingCount} reprob.`
        : executive.period === 'ANUAL'
          ? plural(s.passingCount, 'promovido')
          : `${s.passingCount} en lo esperado · ${s.failingCount} no`,
    },
    {
      label: 'Aprobación',
      value: s.passingRate === null ? 'Pend.' : `${fmt(s.passingRate)} %`,
      note: `${s.pendingCount} sin nota`,
      accent: C_TEAL,
    },
    {
      label: 'Asistencia media',
      value:
        s.averageAttendance !== null
          ? `${fmt(s.averageAttendance)} %`
          : s.taughtSessions
            ? 'Por completar'
            : 'Sin clases',
      note: plural(s.taughtSessions, 'clase impartida', 'clases impartidas'),
      accent: C_BLUE,
    },
    {
      label: 'En seguimiento',
      value: String(s.atRiskCount + s.attentionCount),
      note: `${s.atRiskCount} priorit. · ${s.attentionCount} seg.`,
      accent: s.atRiskCount > 0 ? C_RED : C_AMBER,
    },
  ]);

  // Charts row: Distribution + Competencies
  const chartGap = 14;
  const halfW = (CONTENT_W - chartGap) / 2;
  const chartH = 152;
  const leftX = M;
  const rightX = M + halfW + chartGap;

  // Chart 1: Grade distribution
  p1.drawRectangle({
    x: leftX,
    y: y - chartH,
    width: halfW,
    height: chartH,
    color: C_WHITE,
    borderColor: C_LINE,
    borderWidth: 0.7,
  });
  p1.drawText('Distribución de calificaciones', {
    x: leftX + 10,
    y: y - 15,
    size: 9,
    font: bold,
    color: C_INK,
  });
  const maxCount = Math.max(1, ...executive.gradeDistribution.map((d) => d.count));
  const distColors = [C_RED, C_AMBER, C_BLUE, C_TEAL];
  const dPlotX = leftX + 14;
  const dPlotY = y - chartH + 26;
  const dPlotW = halfW - 28;
  const dPlotH = chartH - 56;
  const dSlot = dPlotW / executive.gradeDistribution.length;
  executive.gradeDistribution.forEach((bucket, idx) => {
    const bw = Math.min(34, dSlot * 0.6);
    const bx = dPlotX + idx * dSlot + (dSlot - bw) / 2;
    const bh = bucket.count > 0 ? Math.max(4, (bucket.count / maxCount) * dPlotH) : 1;
    p1.drawRectangle({
      x: bx,
      y: dPlotY,
      width: bw,
      height: bh,
      color: distColors[idx] ?? C_TEAL,
    });
    const cStr = String(bucket.count);
    p1.drawText(cStr, {
      x: bx + (bw - bold.widthOfTextAtSize(cStr, 7.5)) / 2,
      y: dPlotY + bh + 3,
      size: 7.5,
      font: bold,
      color: C_INK,
    });
    const bLabel = fitText(bucket.bucket, regular, 6.8, dSlot);
    p1.drawText(bLabel, {
      x: bx + (bw - regular.widthOfTextAtSize(bLabel, 6.8)) / 2,
      y: dPlotY - 12,
      size: 6.8,
      font: regular,
      color: C_MUTED,
    });
  });

  // Chart 2: Competency averages
  p1.drawRectangle({
    x: rightX,
    y: y - chartH,
    width: halfW,
    height: chartH,
    color: C_WHITE,
    borderColor: C_LINE,
    borderWidth: 0.7,
  });
  p1.drawText('Logro promedio por competencia (%)', {
    x: rightX + 10,
    y: y - 15,
    size: 9,
    font: bold,
    color: C_INK,
  });
  if (executive.competencyAverages.length > 0) {
    let cy = y - 34;
    const labelW = 92;
    const barMaxW = halfW - labelW - 44;
    for (const item of executive.competencyAverages.slice(0, 6)) {
      p1.drawText(fitText(shortCompetency(item.label), regular, 7.1, labelW - 4), {
        x: rightX + 10,
        y: cy,
        size: 7.1,
        font: regular,
        color: C_INK,
      });
      p1.drawRectangle({
        x: rightX + labelW + 8,
        y: cy - 1,
        width: barMaxW,
        height: 8,
        color: C_BG,
      });
      if (item.averagePercentage !== null) {
        const w = (Math.min(100, item.averagePercentage) / 100) * barMaxW;
        p1.drawRectangle({
          x: rightX + labelW + 8,
          y: cy - 1,
          width: w,
          height: 8,
          color: item.averagePercentage >= executive.passingScore ? C_TEAL : C_AMBER,
        });
      }
      p1.drawText(item.averagePercentage === null ? 'Pend.' : `${fmt(item.averagePercentage)}%`, {
        x: rightX + labelW + 12 + barMaxW,
        y: cy,
        size: 7,
        font: bold,
        color: C_MUTED,
      });
      cy -= 18;
    }
  } else {
    p1.drawText('Sin competencias asignadas en este corte.', {
      x: rightX + 10,
      y: y - 42,
      size: 8,
      font: regular,
      color: C_MUTED,
    });
  }
  y -= chartH + 14;

  // Period trends summary strip
  p1.drawText('Resumen comparativo por períodos (P1-P4)', {
    x: M,
    y,
    size: 9,
    font: bold,
    color: C_INK,
  });
  y -= 12;
  const trendW = CONTENT_W / Math.max(1, executive.periodTrends.length);
  executive.periodTrends.forEach((tr, idx) => {
    const tx = M + idx * trendW;
    p1.drawRectangle({
      x: tx,
      y: y - 34,
      width: trendW - 6,
      height: 34,
      color: C_BG,
      borderColor: C_LINE,
      borderWidth: 0.6,
    });
    p1.drawText(tr.period, { x: tx + 8, y: y - 12, size: 8.5, font: bold, color: C_TEAL });
    p1.drawText(
      `Prom: ${fmt(tr.averageGrade)}  ·  Aprob: ${tr.passingRate === null ? '—' : `${fmt(tr.passingRate)}%`}`,
      {
        x: tx + 8,
        y: y - 22,
        size: 7,
        font: regular,
        color: C_INK,
      },
    );
    p1.drawText(
      `Asistencia media: ${tr.averageAttendance === null ? '—' : `${fmt(tr.averageAttendance)}%`}`,
      {
        x: tx + 8,
        y: y - 31,
        size: 6.8,
        font: regular,
        color: C_MUTED,
      },
    );
  });
  y -= 48;

  // Priority attention students
  const priority = executive.students.filter(
    (row) => row.student.active && row.riskLevel !== 'en_ruta',
  );
  p1.drawText(`Estudiantes en seguimiento y apoyo prioritario (${priority.length})`, {
    x: M,
    y,
    size: 9.2,
    font: bold,
    color: C_INK,
  });
  y -= 14;
  if (priority.length === 0) {
    p1.drawText(
      'Todos los estudiantes activos se encuentran en ruta según los indicadores actuales.',
      {
        x: M,
        y,
        size: 8,
        font: regular,
        color: C_TEAL,
      },
    );
  } else {
    for (const row of priority.slice(0, 12)) {
      if (y < 60) break;
      const badge = RISK_LEVEL_META[row.riskLevel].shortLabel.toUpperCase();
      const color = row.riskLevel === 'apoyo_prioritario' ? C_RED : C_AMBER;
      p1.drawText(
        fitText(
          `${String(row.student.number).padStart(2, '0')}. ${row.student.name} [${badge}]`,
          bold,
          7.8,
          CONTENT_W * 0.48,
        ),
        { x: M, y, size: 7.8, font: bold, color },
      );
      p1.drawText(
        fitText(
          `Nota: ${row.selectedGradeLabel} · Asist: ${row.attendancePercent === null ? '—' : `${fmt(row.attendancePercent)}%`} · ${row.riskReasons[0] ?? ''}`,
          regular,
          7.3,
          CONTENT_W * 0.5,
        ),
        { x: M + CONTENT_W * 0.49, y, size: 7.3, font: regular, color: C_MUTED },
      );
      y -= 14;
    }
  }

  // PAGE 2+: Consolidated Student Roster Table + Official Signatures
  const rowsPerPage = 32;
  const totalPages = Math.max(1, Math.ceil(executive.students.length / rowsPerPage));
  const periodsCols = executive.availablePeriods.slice(0, 4);

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const page = doc.addPage([PAGE_W, PAGE_H]);
    let ty = drawHeader(
      page,
      regular,
      bold,
      'SÁBANA CONSOLIDADA FINAL',
      `${executive.course.code} · ${executive.course.name}`,
      `${periodLabel} · Página ${pageIdx + 2} de ${totalPages + 1}`,
      [teacher.schoolName || 'Centro Educativo', teacher.fullName || 'Docente titular'],
      demo,
    );

    const cols = [
      { label: 'N.', w: 22 },
      { label: 'Estudiante', w: 158 },
      ...periodsCols.map((p) => ({ label: p, w: 36 })),
      { label: 'Final', w: 40 },
      { label: 'Asist.', w: 42 },
      { label: 'Aus/T', w: 38 },
      { label: 'Estado', w: 62 },
    ];
    // Header row
    page.drawRectangle({ x: M, y: ty - 16, width: CONTENT_W, height: 16, color: C_TEAL_LIGHT });
    let cx = M + 4;
    for (const col of cols) {
      page.drawText(col.label, { x: cx, y: ty - 11, size: 7.5, font: bold, color: C_INK });
      cx += col.w;
    }
    ty -= 18;

    const slice = executive.students.slice(pageIdx * rowsPerPage, (pageIdx + 1) * rowsPerPage);
    slice.forEach((row, idx) => {
      if (idx % 2 === 1) {
        page.drawRectangle({ x: M, y: ty - 15, width: CONTENT_W, height: 15, color: C_BG });
      }
      const values = [
        String(row.student.number).padStart(2, '0'),
        `${row.student.name}${row.student.active ? '' : ' (Inact.)'}`,
        ...periodsCols.map((p) =>
          row.openPeriods.includes(p)
            ? 'En curso'
            : `${fmt(row.periodGrades[p])}${row.beforeRecovery[p] === undefined ? '' : '†'}`,
        ),
        `${fmt(row.finalAverage)}${row.raisedFrom === null ? '' : '*'}`,
        row.attendancePercent === null ? '—' : `${fmt(row.attendancePercent)}%`,
        `${row.absences}/${row.tardies}`,
        riskStatus(row),
      ];
      let rx = M + 4;
      values.forEach((val, vIdx) => {
        const col = cols[vIdx]!;
        const color =
          vIdx === values.length - 1
            ? row.riskLevel === 'apoyo_prioritario'
              ? C_RED
              : row.riskLevel === 'atencion'
                ? C_AMBER
                : C_TEAL
            : C_INK;
        page.drawText(fitText(val, vIdx === 1 ? bold : regular, 7.2, col.w - 4), {
          x: rx,
          y: ty - 11,
          size: 7.2,
          font: vIdx === 1 || vIdx === values.length - 1 ? bold : regular,
          color,
        });
        rx += col.w;
      });
      page.drawLine({
        start: { x: M, y: ty - 15 },
        end: { x: M + CONTENT_W, y: ty - 15 },
        thickness: 0.3,
        color: C_LINE,
      });
      ty -= 15;
    });

    const raised = slice.filter((row) => row.raisedFrom !== null);
    const notes = [
      slice.some((row) => periodsCols.some((p) => row.beforeRecovery[p] !== undefined)) &&
        RECOVERED_NOTE,
      slice.some((row) => row.finalProvisional && row.finalAverage !== null) &&
        'La nota final es provisional mientras falten períodos por calificar: promedia los que ya tienen nota.',
      raised.length > 0 &&
        `* Nota final elevada por decisión del docente. Notas exactas: ${raised.map((row) => `N.º ${row.student.number}, ${fmt(row.raisedFrom)}`).join('; ')}.`,
    ].filter((note) => note !== false);
    for (const line of notes.flatMap((note) => wrapText(note, regular, 7.2, CONTENT_W))) {
      ty -= 11;
      page.drawText(line, { x: M, y: ty, size: 7.2, font: regular, color: C_INK });
    }

    if (pageIdx === totalPages - 1) {
      drawSignatures(page, regular, bold, 42, [
        { name: teacher.fullName || 'Docente titular', role: 'Firma del docente' },
        { name: 'Coordinación pedagógica', role: 'Revisión y acompañamiento' },
        { name: 'Dirección del centro', role: 'Recibido y sello' },
      ]);
    }
  }

  return doc.save();
}
