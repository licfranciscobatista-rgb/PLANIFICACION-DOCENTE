import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { EDUCATION_LEVEL_SPECS, SCHOOL_SHIFT_LABELS, getEducationLevelSpec } from './minerd';
import { attendanceTally } from './course-attendance';
import type {
  Activity,
  Course,
  CourseAttendance,
  GradeRow,
  SpecificCompetency,
  TeacherProfile,
} from './model';
import { scaleLabel } from './profile-grade';
import {
  RECOVERY_PERIODS,
  type AnnualPeriodCell,
  type CourseAnnualRecoverySummary,
  type RecoveryPeriodKey,
  type FinalStage,
} from './recovery';
import { round2 } from './rounding';
import { DEFAULT_SCHOOL_TIMEZONE, formatReportTimestamp } from './school-clock';

export interface PeriodStudentExtraMetrics {
  participation?: number | null;
  behavior?: number | null;
  discipline?: number | null;
}

export interface GradebookWorkbookInput {
  course: Course;
  teacherProfile: TeacherProfile;
  schoolYear: string;
  annualSummary: CourseAnnualRecoverySummary;
  activities?: Activity[];
  specificCompetencies?: SpecificCompetency[];
  gradesByActivity?: Record<string, GradeRow[]>;
  dailyMetricsByPeriod?: Partial<
    Record<RecoveryPeriodKey, Record<string, PeriodStudentExtraMetrics>>
  >;
  /** Marcas del curso: con ellas el libro incluye la asistencia por período. */
  attendance?: CourseAttendance;
  now?: Date;
  timeZone?: string;
}

export interface InspectedGradebookWorkbook {
  sheets: { name: string; state: 'visible' | 'hidden'; rowCount: number }[];
  integritySha256: string;
  meta: {
    format: string;
    courseId: string;
    courseCode: string;
    schoolYear: string;
    educationLevel: string;
    studentIds: string[];
    activityIds: string[];
  };
}

type CellStyleKind = 'normal' | 'title' | 'header' | 'muted' | 'alert' | 'number' | 'integer';

interface SheetCell {
  value: string | number | null;
  style?: CellStyleKind;
}

interface SheetSpec {
  name: string;
  hidden?: boolean;
  colWidths: number[];
  rows: SheetCell[][];
}

const STYLE_INDEX: Record<CellStyleKind, number> = {
  normal: 0,
  title: 1,
  header: 2,
  muted: 3,
  alert: 4,
  number: 5,
  integer: 6,
};

function escapeXml(value: string): string {
  // oxlint-disable no-control-regex -- elimina caracteres de control no permitidos en XML 1.0
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  // oxlint-enable no-control-regex
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetters(colIndexOneBased: number): string {
  let n = colIndexOneBased;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildWorksheetXml(sheet: SheetSpec): string {
  const colsXml = sheet.colWidths.length
    ? `<cols>${sheet.colWidths
        .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
        .join('')}</cols>`
    : '';

  const rowsXml = sheet.rows
    .map((cells, rIdx) => {
      const rowNumber = rIdx + 1;
      const cellsXml = cells
        .map((cell, cIdx) => {
          const ref = `${colLetters(cIdx + 1)}${rowNumber}`;
          const sIdx = STYLE_INDEX[cell.style ?? 'normal'];
          if (cell.value === null || cell.value === undefined || cell.value === '') {
            return sIdx > 0 ? `<c r="${ref}" s="${sIdx}"/>` : '';
          }
          if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
            const numStyle = cell.style ? sIdx : STYLE_INDEX.number;
            return `<c r="${ref}" s="${numStyle}"><v>${cell.value}</v></c>`;
          }
          const strVal = escapeXml(String(cell.value));
          return `<c r="${ref}" s="${sIdx}" t="inlineStr"><is><t xml:space="preserve">${strVal}</t></is></c>`;
        })
        .filter(Boolean)
        .join('');
      return `<row r="${rowNumber}">${cellsXml}</row>`;
    })
    .join('');

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"/></sheetViews>` +
    colsXml +
    `<sheetData>${rowsXml}</sheetData>` +
    `</worksheet>`
  );
}

function buildStylesXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="4">` +
    `<font><sz val="10"/><color rgb="FF1E293B"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="10"/><color rgb="FF991B1B"/><name val="Calibri"/></font>` +
    `</fonts>` +
    `<fills count="4">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A5F"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="2">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border>` +
    `<left style="thin"><color rgb="FFCBD5E1"/></left>` +
    `<right style="thin"><color rgb="FFCBD5E1"/></right>` +
    `<top style="thin"><color rgb="FFCBD5E1"/></top>` +
    `<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>` +
    `<diagonal/>` +
    `</border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="7">` +
    // 0: normal
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>` +
    // 1: title
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    // 2: header
    `<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 3: muted
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    // 4: alert
    `<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 5: number
    `<xf numFmtId="2" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>` +
    // 6: integer
    `<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>` +
    `</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`
  );
}

function formatCellPeriodValue(
  cell: AnnualPeriodCell | undefined,
  qualitativeOnly: boolean,
  course: Course,
): string | number {
  if (!cell || cell.effective === null) return cell?.inProgress ? 'En curso' : '—';
  if (qualitativeOnly) {
    if (course.evaluationProfile) {
      return scaleLabel(course.evaluationProfile.scale, cell.effective).label;
    }
    return cell.label || String(cell.effective);
  }
  return cell.effective;
}

function computeIntegrityPayload(input: GradebookWorkbookInput): string {
  const canonical = {
    courseId: input.course.id,
    courseCode: input.course.code,
    schoolYear: input.schoolYear,
    educationLevel: input.course.educationLevel ?? null,
    qualitativeOnly: input.annualSummary.qualitativeOnly,
    passingScore: input.annualSummary.passingScore,
    students: input.annualSummary.rows.map((r) => ({
      id: r.student.id,
      number: r.student.number,
      name: r.student.name,
      active: r.student.active,
      periods: r.periods.map((p) => ({
        period: p.period,
        original: p.original,
        recovery: p.recovery,
        effective: p.effective,
        inProgress: p.inProgress,
      })),
      annualAverage: r.annualAverage,
      completivoFinal: r.completivoFinal,
      extraordinarioFinal: r.extraordinarioFinal,
      finalScore: r.finalScore,
      attendancePercent: r.attendancePercent,
      status: r.status,
    })),
    activities: (input.activities ?? []).map((a) => ({
      id: a.id,
      period: a.period,
      title: a.title,
      maxPoints: a.maxPoints,
      scoringMode: a.scoringMode,
    })),
  };
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export async function buildGradebookWorkbook(
  input: GradebookWorkbookInput,
): Promise<{ bytes: Uint8Array; integritySha256: string; fileName: string }> {
  const {
    course,
    teacherProfile,
    schoolYear,
    annualSummary,
    activities = [],
    specificCompetencies = [],
    gradesByActivity = {},
    dailyMetricsByPeriod = {},
    attendance,
    now = new Date(),
    timeZone = DEFAULT_SCHOOL_TIMEZONE,
  } = input;

  const stamp = formatReportTimestamp(now, timeZone);
  const integritySha256 = computeIntegrityPayload(input);
  const levelSpec = getEducationLevelSpec(
    course.educationLevel ?? annualSummary.course.educationLevel,
  );
  const levelLabel = levelSpec?.label ?? (course.educationLevel || 'No especificado');
  const shiftLabel = course.shift
    ? SCHOOL_SHIFT_LABELS[course.shift]
    : teacherProfile.shift || 'No especificada';
  const isTechnical =
    (course.educationLevel ?? annualSummary.course.educationLevel) === 'secundaria_c2_tecnico';
  const qualitativeOnly = annualSummary.qualitativeOnly;

  const courseCompetencies = specificCompetencies.length
    ? [...specificCompetencies].sort((a, b) => a.position - b.position)
    : (levelSpec?.defaultCompetencies ?? []).map((item, idx) => ({
        id: `default-${idx + 1}`,
        courseId: course.id,
        position: idx + 1,
        code: item.code,
        label: item.label,
      }));

  const studentById = new Map(course.students.map((s) => [s.id, s]));

  // 1. Portada
  const coverSheet: SheetSpec = {
    name: 'Portada',
    colWidths: [30, 56],
    rows: [
      [{ value: `Libro de calificaciones · ${course.code}`, style: 'title' }],
      [{ value: 'Documento interno de apoyo al Registro de Grado', style: 'muted' }],
      [],
      [
        { value: 'Campo Institucional', style: 'header' },
        { value: 'Valor Registrado', style: 'header' },
      ],
      [{ value: 'Centro Educativo' }, { value: teacherProfile.schoolName || 'Sin especificar' }],
      [{ value: 'Código de Centro' }, { value: teacherProfile.schoolCode || 'Sin especificar' }],
      [
        { value: 'Regional / Distrito Educativo' },
        {
          value: `${teacherProfile.regional || '—'} / ${teacherProfile.district || '—'}`,
        },
      ],
      [{ value: 'Docente Responsable' }, { value: teacherProfile.fullName || 'Sin especificar' }],
      [{ value: 'Curso / Código' }, { value: `${course.code} — ${course.name}` }],
      [
        { value: 'Asignatura / Módulo' },
        { value: course.subject || annualSummary.course.subject || 'Sin especificar' },
      ],
      [{ value: 'Nivel / Ciclo / Modalidad' }, { value: levelLabel }],
      [
        { value: 'Grado y Sección' },
        { value: `${course.gradeLevel || '—'} ${course.section || ''}`.trim() },
      ],
      [{ value: 'Tanda / Jornada' }, { value: shiftLabel }],
      [{ value: 'Año Escolar' }, { value: schoolYear }],
      [
        { value: 'Régimen de Evaluación' },
        {
          value: qualitativeOnly
            ? 'Cualitativo (Logrado / En Proceso / Iniciado — sin promedios numéricos)'
            : isTechnical
              ? `Resultados de Aprendizaje (RA) · Mínimo aprobatorio ${annualSummary.passingScore}`
              : `Competencias Específicas (0–100) · Mínimo aprobatorio ${annualSummary.passingScore}`,
        },
      ],
      [
        { value: 'Matrícula Total / Activos' },
        {
          value: `${annualSummary.rows.length} registrados (${annualSummary.rows.filter((r) => r.student.active).length} activos)`,
        },
      ],
      [{ value: 'Emitido (Hora Escolar RD)' }, { value: stamp }],
      [{ value: 'Huella de Integridad (SHA-256)' }, { value: integritySha256 }],
      ...(attendance
        ? [
            [],
            ...[
              'Hoja «Carga»: un estudiante por fila, con enteros para digitar o pegar en SIGERD.',
              'La nota exacta va al lado. «Revisar» avisa si redondear cambia la condición.',
              'Compara los encabezados con la plantilla vigente antes de cargar.',
            ].map((value): SheetCell[] => [{ value, style: 'muted' }]),
          ]
        : []),
    ],
  };

  // 2. Pestañas P1, P2, P3, P4
  /** Las actividades de un período en el orden de sus columnas: `Act.1` es la primera. */
  const columnsOf = (period: RecoveryPeriodKey) =>
    activities
      .filter((a) => a.period === period && a.activeForGrading !== false)
      .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const periodSheets: SheetSpec[] = RECOVERY_PERIODS.map((period) => {
    const periodActs = columnsOf(period);

    const compHeaders = courseCompetencies.map((c) =>
      isTechnical && !c.code.startsWith('RA')
        ? `RA (${c.code})`
        : `${c.code} · ${c.label.slice(0, 22)}`,
    );
    const actHeaders = periodActs.map(
      (a, idx) => `Act.${idx + 1}: ${a.title.slice(0, 24)} (${a.maxPoints}p)`,
    );

    const headers: SheetCell[] = [
      { value: 'N.º', style: 'header' },
      { value: 'Matrícula', style: 'header' },
      { value: 'Estudiante', style: 'header' },
      { value: 'Estado', style: 'header' },
      ...actHeaders.map((h): SheetCell => ({ value: h, style: 'header' })),
      ...compHeaders.map((h): SheetCell => ({ value: h, style: 'header' })),
      ...(dailyMetricsByPeriod[period]
        ? [
            { value: 'Participación', style: 'header' as const },
            { value: 'Conducta', style: 'header' as const },
          ]
        : []),
      { value: qualitativeOnly ? `Valoración ${period}` : `Nota ${period}`, style: 'header' },
      { value: qualitativeOnly ? 'Observación' : `RP ${period}`, style: 'header' },
      { value: qualitativeOnly ? `Nivel ${period}` : `Efectiva ${period}`, style: 'header' },
    ];

    const dataRows: SheetCell[][] = annualSummary.rows.map((row) => {
      const rosterStudent = studentById.get(row.student.id);
      const pCell = row.periods.find((p) => p.period === period);
      const extras = dailyMetricsByPeriod[period]?.[row.student.id];

      const actCells: SheetCell[] = periodActs.map((act) => {
        const gRow = (gradesByActivity[act.id] ?? []).find((g) => g.studentId === row.student.id);
        if (!gRow || gRow.score === null) return { value: 'Pend.' };
        return { value: gRow.score, style: 'number' };
      });

      const compCells: SheetCell[] = courseCompetencies.map((comp, idx) => {
        const match =
          pCell?.competencies.find(
            (c) =>
              c.key.toLowerCase() === comp.code.toLowerCase() ||
              c.key === comp.id ||
              c.label.toLowerCase() === comp.label.toLowerCase(),
          ) ?? pCell?.competencies[idx];
        // Antes de recuperar, como la «Nota» que promedia; con la RP, la «Efectiva».
        const score = match?.original ?? null;
        if (score === null) return { value: '—' };
        if (qualitativeOnly) {
          return {
            value: course.evaluationProfile
              ? scaleLabel(course.evaluationProfile.scale, score).label
              : String(score),
          };
        }
        return { value: score, style: 'number' };
      });

      const belowMin =
        !qualitativeOnly &&
        pCell?.effective !== null &&
        pCell?.effective !== undefined &&
        !pCell.inProgress &&
        pCell.effective < annualSummary.passingScore;

      return [
        { value: row.student.number, style: 'integer' },
        { value: rosterStudent?.externalId || row.student.id },
        { value: row.student.name },
        { value: row.student.active ? 'Activo' : 'Retirado (R)' },
        ...actCells,
        ...compCells,
        ...(dailyMetricsByPeriod[period]
          ? [{ value: extras?.participation ?? '—' }, { value: extras?.behavior ?? '—' }]
          : []),
        {
          value: qualitativeOnly
            ? formatCellPeriodValue(pCell, true, course)
            : (pCell?.original ?? '—'),
        },
        {
          value: qualitativeOnly
            ? pCell?.inProgress
              ? 'En curso'
              : 'Cualitativo'
            : (pCell?.recovery ?? '—'),
        },
        {
          value: formatCellPeriodValue(pCell, qualitativeOnly, course),
          style: belowMin
            ? 'alert'
            : typeof formatCellPeriodValue(pCell, qualitativeOnly, course) === 'number'
              ? 'number'
              : 'normal',
        },
      ];
    });

    const colWidths = [
      6,
      16,
      30,
      13,
      ...actHeaders.map(() => 18),
      ...compHeaders.map(() => 18),
      ...(dailyMetricsByPeriod[period] ? [14, 12] : []),
      14,
      14,
      15,
    ];

    return {
      name: period,
      colWidths,
      rows: [
        [
          {
            value: `${course.code} — ${course.name} · Registro del Período ${period} (${schoolYear})`,
            style: 'title',
          },
        ],
        [
          {
            value: `Docente: ${teacherProfile.fullName || '—'} · Emitido: ${stamp}`,
            style: 'muted',
          },
        ],
        [],
        headers,
        ...dataRows,
      ],
    };
  });

  // 3. Pestaña Sábana Anual y Recuperación
  const compFinalHeaders = courseCompetencies.map((c) =>
    isTechnical ? `Final ${c.code}` : `PC · ${c.code}`,
  );
  const annualHeaders: SheetCell[] = [
    { value: 'N.º', style: 'header' },
    { value: 'Matrícula', style: 'header' },
    { value: 'Estudiante', style: 'header' },
    { value: 'Estado', style: 'header' },
    { value: 'P1', style: 'header' },
    { value: 'RP1', style: 'header' },
    { value: 'P2', style: 'header' },
    { value: 'RP2', style: 'header' },
    { value: 'P3', style: 'header' },
    { value: 'RP3', style: 'header' },
    { value: 'P4', style: 'header' },
    { value: 'RP4', style: 'header' },
    ...compFinalHeaders.map((h): SheetCell => ({ value: h, style: 'header' })),
    { value: qualitativeOnly ? 'Síntesis Anual' : 'CF', style: 'header' },
    { value: 'Completivo (50/50)', style: 'header' },
    { value: 'Extraordinario (30/70)', style: 'header' },
    { value: '% Asistencia', style: 'header' },
    { value: 'Alerta <80 %', style: 'header' },
    { value: 'Situación Final', style: 'header' },
  ];

  const annualRows: SheetCell[][] = annualSummary.rows.map((row) => {
    const rosterStudent = studentById.get(row.student.id);
    const p1 = row.periods.find((p) => p.period === 'P1');
    const p2 = row.periods.find((p) => p.period === 'P2');
    const p3 = row.periods.find((p) => p.period === 'P3');
    const p4 = row.periods.find((p) => p.period === 'P4');

    const compFinals: SheetCell[] = courseCompetencies.map((comp, idx) => {
      const match =
        row.competencyFinals.find(
          (cf) =>
            cf.key.toLowerCase() === comp.code.toLowerCase() ||
            cf.label.toLowerCase() === comp.label.toLowerCase(),
        ) ?? row.competencyFinals[idx];
      if (!match || match.score === null) return { value: '—' };
      if (qualitativeOnly) {
        return {
          value: course.evaluationProfile
            ? scaleLabel(course.evaluationProfile.scale, match.score).label
            : String(match.score),
        };
      }
      return { value: match.score, style: 'number' };
    });

    const isFailedOrAlert =
      row.attendanceWarning || row.status === 'aplazado' || row.status === 'reprobado_asistencia';

    return [
      { value: row.student.number, style: 'integer' },
      { value: rosterStudent?.externalId || row.student.id },
      { value: row.student.name },
      { value: row.student.active ? 'Activo' : 'Retirado (R)' },
      { value: formatCellPeriodValue(p1, qualitativeOnly, course) },
      { value: qualitativeOnly ? 'N/A' : (row.recovery.rp1 ?? '—') },
      { value: formatCellPeriodValue(p2, qualitativeOnly, course) },
      { value: qualitativeOnly ? 'N/A' : (row.recovery.rp2 ?? '—') },
      { value: formatCellPeriodValue(p3, qualitativeOnly, course) },
      { value: qualitativeOnly ? 'N/A' : (row.recovery.rp3 ?? '—') },
      { value: formatCellPeriodValue(p4, qualitativeOnly, course) },
      { value: qualitativeOnly ? 'N/A' : (row.recovery.rp4 ?? '—') },
      ...compFinals,
      {
        value: qualitativeOnly ? row.finalLabel || 'Cualitativo' : (row.annualAverage ?? '—'),
      },
      {
        value:
          qualitativeOnly || !annualSummary.hasCompletivoExtraordinario
            ? 'N/A'
            : (row.completivoFinal ?? '—'),
      },
      {
        value:
          qualitativeOnly || !annualSummary.hasCompletivoExtraordinario
            ? 'N/A'
            : (row.extraordinarioFinal ?? '—'),
      },
      {
        value: row.attendancePercent === null ? '—' : row.attendancePercent,
        style: row.attendanceWarning ? 'alert' : 'number',
      },
      {
        value: row.attendanceWarning ? 'ALERTA (<80 %)' : 'OK',
        style: row.attendanceWarning ? 'alert' : 'normal',
      },
      {
        value: row.statusLabel,
        style: isFailedOrAlert ? 'alert' : 'normal',
      },
    ];
  });

  const annualSheet: SheetSpec = {
    name: 'Sabana_Anual',
    colWidths: [
      6,
      16,
      30,
      13,
      10,
      10,
      10,
      10,
      10,
      10,
      10,
      10,
      ...compFinalHeaders.map(() => 14),
      14,
      18,
      20,
      14,
      16,
      24,
    ],
    rows: [
      [
        {
          value: `SÁBANA ANUAL Y RECUPERACIÓN · ${course.code} — ${course.name} (${schoolYear})`,
          style: 'title',
        },
      ],
      [
        {
          value: `Nivel: ${levelLabel} · Mínimo asistencia: ${annualSummary.minAttendancePercent}% · Emitido: ${stamp}`,
          style: 'muted',
        },
      ],
      [],
      annualHeaders,
      ...annualRows,
      [],
      [
        { value: 'Firma Docente: ________________________', style: 'muted' },
        { value: '' },
        { value: 'Coordinación Pedagógica: ________________________', style: 'muted' },
        { value: '' },
        { value: 'Dirección del Centro: ________________________', style: 'muted' },
      ],
    ],
  };

  // 4. Hoja oculta _meta. Guarda qué actividad es cada columna y qué decía cada celda al descargar:
  // al volver a subir el libro se sabe qué editó el docente y qué cambió mientras tanto en el registro.
  const scoreOf = (activityId: string, studentId: string) =>
    gradesByActivity[activityId]?.find((grade) => grade.studentId === studentId)?.score ?? null;
  const metaSheet: SheetSpec = {
    name: '_meta',
    hidden: true,
    colWidths: [24, 80],
    rows: [
      [
        { value: 'key', style: 'header' },
        { value: 'value', style: 'header' },
      ],
      [{ value: 'format' }, { value: 'registro-docente-gradebook/v1' }],
      [{ value: 'courseId' }, { value: course.id }],
      [{ value: 'courseCode' }, { value: course.code }],
      [{ value: 'schoolYear' }, { value: schoolYear }],
      [
        { value: 'educationLevel' },
        { value: course.educationLevel ?? annualSummary.course.educationLevel ?? '' },
      ],
      [{ value: 'exportedAt' }, { value: now.toISOString() }],
      [{ value: 'integritySha256' }, { value: integritySha256 }],
      [
        { value: 'studentIdsJson' },
        {
          value: JSON.stringify(
            annualSummary.rows.map((r) => ({
              id: r.student.id,
              externalId: studentById.get(r.student.id)?.externalId ?? '',
              number: r.student.number,
              name: r.student.name,
            })),
          ),
        },
      ],
      ...RECOVERY_PERIODS.map((period): SheetCell[] => [
        { value: `columns:${period}` },
        { value: JSON.stringify(columnsOf(period).map((a) => a.id)) },
      ]),
      // Una fila por actividad: Excel no admite más de 32 767 caracteres en una celda, y un curso con
      // libreta diaria pasa de 300 actividades.
      ...activities.map((a): SheetCell[] => [
        { value: `activity:${a.id}` },
        {
          value: JSON.stringify({
            title: a.title,
            scores: annualSummary.rows.map((row) => scoreOf(a.id, row.student.id)),
          }),
        },
      ]),
      [
        { value: 'recoveries' },
        {
          value: JSON.stringify(
            annualSummary.rows.map(({ recovery: r }) => [
              r.rp1,
              r.rp2,
              r.rp3,
              r.rp4,
              r.completivoExam,
              r.extraordinarioExam,
            ]),
          ),
        },
      ],
    ],
  };

  const students = annualSummary.rows.map((row) => row.student.id);
  const matricula = (id: string) => studentById.get(id)?.externalId ?? id;
  const header = (value: string): SheetCell => ({ value, style: 'header' });
  /** Entero para digitar. Redondear no aprueba a nadie: un 69.5 va como 69 si no se elevó. */
  const whole = (value: number | null) => {
    if (value === null) return null;
    const rounded = Math.round(round2(value));
    const { passingScore } = annualSummary;
    return value < passingScore && rounded >= passingScore ? Math.floor(value) : rounded;
  };
  const integer = (value: number | null): SheetCell => ({ value: whole(value), style: 'integer' });

  // Asistencia de cada período y del año, con las mismas cuentas que el informe del estudiante.
  const yearTally = attendance && attendanceTally(attendance, students);
  const tallies = attendance
    ? [
        ...attendance.periods.map((range) => ({
          label: range.period,
          byStudent: attendanceTally(attendance, students, range),
        })),
        { label: 'Año', byStudent: yearTally! },
      ].filter(({ byStudent }) => [...byStudent.values()].some((item) => item.sessions))
    : [];
  const attendanceSheet: SheetSpec = {
    name: 'Asistencia',
    colWidths: [6, 18, 30, 13, ...tallies.flatMap(() => [10, 8, 8, 8, 8, 10])],
    rows: [
      [
        header('N.º'),
        header('Matrícula'),
        header('Estudiante'),
        header('Estado'),
        ...tallies.flatMap(({ label }) =>
          ['clases', 'P', 'T', 'A', 'E', '%'].map((name) => header(`${label} ${name}`)),
        ),
      ],
      ...annualSummary.rows.map((row): SheetCell[] => [
        { value: row.student.number, style: 'integer' },
        { value: matricula(row.student.id) },
        { value: row.student.name },
        { value: row.student.active ? 'Activo' : 'Retirado (R)' },
        ...tallies.flatMap(({ byStudent }): SheetCell[] => {
          const item = byStudent.get(row.student.id)!;
          return [
            ...[item.sessions, item.present, item.late, item.absent, item.excused].map(
              (value): SheetCell => ({ value, style: 'integer' }),
            ),
            {
              value: item.percent,
              style:
                item.percent !== null && item.percent < annualSummary.minAttendancePercent
                  ? 'alert'
                  : 'number',
            },
          ];
        }),
      ]),
    ],
  };

  // Hoja para digitar o pegar en otro sistema: encabezados en la primera fila, un estudiante por
  // fila, sin celdas combinadas. Cada nota va en entero y, donde decide la promoción, también exacta.
  const finalKeys = [
    ...new Map(
      annualSummary.rows.flatMap((row) =>
        row.periods
          .flatMap((cell) => cell.competencies)
          .map((item) => [item.key, item.label] as const),
      ),
    ),
  ];
  const uploadSheet: SheetSpec = {
    name: 'Carga',
    colWidths: [
      6,
      18,
      30,
      13,
      ...finalKeys.flatMap(() => [10, 10, 10, 10, 12]),
      ...RECOVERY_PERIODS.map(() => 9),
      9,
      11,
      13,
      15,
      24,
      9,
      9,
      9,
      9,
      9,
      12,
      46,
    ],
    rows: [
      [
        header('N.º'),
        header('Matrícula'),
        header('Estudiante'),
        header('Estado'),
        ...finalKeys.flatMap(([, label]) =>
          [...RECOVERY_PERIODS, 'final'].map((part) => header(`${label} ${part}`)),
        ),
        ...RECOVERY_PERIODS.map((period) => header(period)),
        header('CF'),
        header('CF exacta'),
        header('Completivo'),
        header('Extraordinario'),
        header('Situación'),
        ...['Clases', 'Presente', 'Tardanza', 'Ausente', 'Excusa', '% asistencia'].map(header),
        header('Revisar'),
      ],
      ...annualSummary.rows.map((row): SheetCell[] => {
        const cell = (period: string) => row.periods.find((item) => item.period === period);
        const closed = (period: string) => (cell(period)?.inProgress ? undefined : cell(period));
        const shownAs = (value: number | null | undefined): SheetCell =>
          value === null || value === undefined
            ? { value: null }
            : qualitativeOnly && course.evaluationProfile
              ? { value: scaleLabel(course.evaluationProfile.scale, value).label }
              : integer(value);
        const marks = yearTally?.get(row.student.id);
        const near = row.nearPassing;
        const raised = near?.choice === 'raised';
        const finalAt = (stage: FinalStage, value: number | null) =>
          shownAs(raised && near.stage === stage ? row.finalScore : value);
        return [
          { value: row.student.number, style: 'integer' },
          { value: matricula(row.student.id) },
          { value: row.student.name },
          { value: row.student.active ? 'Activo' : 'Retirado (R)' },
          ...finalKeys.flatMap(([key]) => [
            ...RECOVERY_PERIODS.map((period) =>
              shownAs(closed(period)?.competencies.find((item) => item.key === key)?.effective),
            ),
            shownAs(row.competencyFinals.find((item) => item.key === key)?.score),
          ]),
          ...RECOVERY_PERIODS.map((period) => shownAs(closed(period)?.effective)),
          finalAt('CF', row.annualAverage),
          { value: qualitativeOnly ? null : row.annualAverage, style: 'number' },
          finalAt('CC', row.completivoFinal),
          finalAt('CE', row.extraordinarioFinal),
          { value: row.statusLabel },
          ...[marks?.sessions, marks?.present, marks?.late, marks?.absent, marks?.excused].map(
            (value): SheetCell => ({ value: value ?? null, style: 'integer' }),
          ),
          { value: row.attendancePercent, style: 'number' },
          {
            value: [
              row.annualProvisional ? 'Faltan períodos por calificar' : '',
              raised
                ? `Elevada a ${row.finalScore} por decisión del docente; la exacta es ${near.exact}`
                : near && near.choice === null
                  ? `Terminó con ${near.exact}: falta decidir si se eleva a ${annualSummary.passingScore}`
                  : !qualitativeOnly &&
                      row.finalScore !== null &&
                      row.finalScore < annualSummary.passingScore &&
                      Math.round(row.finalScore) >= annualSummary.passingScore
                    ? `La exacta es ${row.finalScore}: sin elevarla no va como ${annualSummary.passingScore}`
                    : '',
            ]
              .filter(Boolean)
              .join('. '),
          },
        ];
      }),
    ],
  };

  const allSheets: SheetSpec[] = [
    coverSheet,
    ...periodSheets,
    annualSheet,
    ...(attendance ? [attendanceSheet, uploadSheet] : []),
    metaSheet,
  ];

  const zip = new JSZip();

  const contentTypesOverrides = allSheets
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      contentTypesOverrides +
      `</Types>`,
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
  );

  const workbookSheetsXml = allSheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"${s.hidden ? ' state="hidden"' : ''}/>`,
    )
    .join('');

  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${workbookSheetsXml}</sheets>` +
      `</workbook>`,
  );

  const workbookRelsXml =
    allSheets
      .map(
        (_, idx) =>
          `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
      )
      .join('') +
    `<Relationship Id="rId${allSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;

  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      workbookRelsXml +
      `</Relationships>`,
  );

  zip.file('xl/styles.xml', buildStylesXml());

  for (let idx = 0; idx < allSheets.length; idx++) {
    zip.file(`xl/worksheets/sheet${idx + 1}.xml`, buildWorksheetXml(allSheets[idx]!));
  }

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const safeCode = course.code.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const safeYear = schoolYear.replace(/[^0-9-]+/g, '');
  const fileName = `libro-calificaciones-${safeCode}-${safeYear || 'anual'}.xlsx`;

  return { bytes, integritySha256, fileName };
}

function parseXmlChecked(source: string, partName: string): Document {
  const doc = new DOMParser({
    errorHandler: { warning: () => undefined, error: () => undefined, fatalError: () => undefined },
  }).parseFromString(source, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length || !doc.documentElement) {
    throw new Error(`XML inválido en libro de calificaciones (${partName}).`);
  }
  return doc;
}

function localElements(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagName('*')).filter((el) => el.localName === localName);
}

/**
 * Inspecciona y verifica la estructura OpenXML y metadatos ocultos `_meta` de un `.xlsx`
 * generado por `buildGradebookWorkbook`.
 */
export async function inspectGradebookWorkbook(
  bytes: Uint8Array,
): Promise<InspectedGradebookWorkbook> {
  const zip = await JSZip.loadAsync(bytes);
  const wbXml = await zip.file('xl/workbook.xml')?.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  const stylesXml = await zip.file('xl/styles.xml')?.async('string');
  if (!wbXml || !relsXml || !stylesXml) {
    throw new Error('El archivo .xlsx no contiene la estructura OpenXML requerida.');
  }

  const wbDoc = parseXmlChecked(wbXml, 'xl/workbook.xml');
  const relsDoc = parseXmlChecked(relsXml, 'xl/_rels/workbook.xml.rels');
  parseXmlChecked(stylesXml, 'xl/styles.xml');

  const targetByRid = new Map<string, string>();
  for (const rel of localElements(relsDoc, 'Relationship')) {
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (id && target) targetByRid.set(id, `xl/${target.replace(/^\/+/, '')}`);
  }

  const sheets: { name: string; state: 'visible' | 'hidden'; rowCount: number }[] = [];
  const metaKv = new Map<string, string>();

  for (const sheetEl of localElements(wbDoc, 'sheet')) {
    const name = sheetEl.getAttribute('name') ?? '';
    const state = sheetEl.getAttribute('state') === 'hidden' ? 'hidden' : 'visible';
    const rid = sheetEl.getAttribute('r:id') ?? '';
    const targetPath = targetByRid.get(rid);
    if (!targetPath) throw new Error(`Falta relación OpenXML para la hoja ${name}.`);
    const sheetXml = await zip.file(targetPath)?.async('string');
    if (!sheetXml) throw new Error(`No existe el archivo ${targetPath} en el paquete .xlsx.`);
    const sheetDoc = parseXmlChecked(sheetXml, targetPath);
    const rows = localElements(sheetDoc, 'row');
    sheets.push({ name, state, rowCount: rows.length });

    if (name === '_meta') {
      for (const rowEl of rows.slice(1)) {
        const cells = localElements(rowEl, 'c');
        if (cells.length >= 2) {
          const k = localElements(cells[0]!, 't')[0]?.textContent ?? '';
          const v = localElements(cells[1]!, 't')[0]?.textContent ?? '';
          if (k) metaKv.set(k, v);
        }
      }
    }
  }

  const studentIdsRaw = metaKv.get('studentIdsJson');
  const parsedStudents = studentIdsRaw ? (JSON.parse(studentIdsRaw) as { id: string }[]) : [];
  const eduKey = metaKv.get('educationLevel') ?? '';
  if (eduKey && !(eduKey in EDUCATION_LEVEL_SPECS)) {
    throw new Error(`Nivel educativo no reconocido en _meta: ${eduKey}`);
  }

  return {
    sheets,
    integritySha256: metaKv.get('integritySha256') ?? '',
    meta: {
      format: metaKv.get('format') ?? '',
      courseId: metaKv.get('courseId') ?? '',
      courseCode: metaKv.get('courseCode') ?? '',
      schoolYear: metaKv.get('schoolYear') ?? '',
      educationLevel: eduKey,
      studentIds: parsedStudents.map((s) => s.id),
      activityIds: [...metaKv.keys()].flatMap((key) => /^activity:(.+)$/.exec(key)?.[1] ?? []),
    },
  };
}
