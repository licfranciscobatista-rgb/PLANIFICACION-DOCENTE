import type {
  AttendanceMark,
  CourseExecutiveReport,
  FollowupKind,
  FollowupVisibility,
  StudentCourseBenchmark,
  StudentFollowup,
  StudentReport,
  StudentRiskLevel,
} from './model';
import { averagesEvaluated, gradeSource, LEVEL_NAMES, levelCode } from './profile-grade';
import type { YearOutcome } from './recovery';
import { hasOwnNumber } from './student-identity';

// Datos derivados del informe por estudiante para la ficha de perfil.
// No se calcula ninguna nota nueva: se reutiliza lo que ya entrega el informe.

export const ATTENDANCE_STATUS_LABELS: Record<Exclude<AttendanceMark, null>, string> = {
  P: 'Presente',
  A: 'Ausente',
  T: 'Tardanza',
  E: 'Excusa',
  R: 'Retiro voluntario',
};

export const FOLLOWUP_KIND_LABELS: Record<FollowupKind, string> = {
  nota_docente: 'Nota docente',
  reunion_padres: 'Reunión con padres',
  acuerdo: 'Acuerdo / Compromiso',
  plan_refuerzo: 'Plan de refuerzo',
  orientacion: 'Orientación / Psicología',
};

export const FOLLOWUP_VISIBILITY_LABELS: Record<FollowupVisibility, string> = {
  docente: 'Solo docente (privado)',
  padres: 'Visible para padres',
  direccion: 'Visible para dirección',
  todos: 'Padres y dirección',
};

export const RISK_LEVEL_META: Record<
  StudentRiskLevel,
  { label: string; shortLabel: string; description: string }
> = {
  en_ruta: {
    label: 'En ruta',
    shortLabel: 'En ruta',
    description: 'Mantiene rendimiento y asistencia dentro de los parámetros esperados.',
  },
  atencion: {
    label: 'En seguimiento',
    shortLabel: 'Seguimiento',
    description: 'Presenta indicadores que conviene acompañar de cerca antes del cierre.',
  },
  apoyo_prioritario: {
    label: 'Apoyo prioritario',
    shortLabel: 'Prioritario',
    description: 'Requiere acompañamiento oportuno en rendimiento o asistencia.',
  },
};

/** Un identificador creado por la app conserva la identidad, pero el docente no necesita verlo. */
export const isGeneratedStudentId = (externalId: string) => !hasOwnNumber({ externalId });

const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const formatNumber = (value: number) => numberFormat.format(value);
const round2 = (value: number) => Math.round(value * 100) / 100;
const average = (values: number[]) =>
  values.length ? round2(values.reduce((sum, item) => sum + item, 0) / values.length) : null;

export interface PeriodGradeSummary {
  /** Texto principal: la nota o «Pendiente». */
  value: string;
  /** Aclaración breve: escala, estado o motivo. */
  detail: string;
  /** Verdadero mientras falten notas para cerrar el período. */
  inProgress: boolean;
}

/**
 * Resume la nota del período para mostrarla. De dónde sale lo decide `gradeSource`.
 */
export function periodGrade(report: StudentReport, useProfileGrade: boolean): PeriodGradeSummary {
  const source = gradeSource(report, useProfileGrade);
  if (source === 'parts')
    return accumulated(
      report.provisionalTotal,
      report.total === null,
      'Libro oficial en cuatro partes',
    );
  if (source === 'direct')
    return accumulated(
      report.directEvaluation?.accumulated ?? null,
      (report.directEvaluation?.total ?? null) === null,
      'Captura directa del período',
    );
  if (source === 'profile') {
    const profile = report.profileGrade!;
    if (profile.score === null)
      return {
        value: 'Pendiente',
        detail:
          report.provisionalTotal === null
            ? 'Todavía no hay notas en este período.'
            : 'Hay notas registradas; la del período todavía no está.',
        inProgress: true,
      };
    return {
      value: profile.label,
      detail: `${formatNumber(profile.score)} / 100${profile.provisional ? ' · provisional: faltan notas' : ''}`,
      inProgress: profile.provisional,
    };
  }
  return accumulated(report.provisionalTotal, report.total === null, 'Plan del período con extra');
}

/** Devuelve el valor numérico 0–100 coherente con `periodGrade`, o null si está pendiente. */
export function numericPeriodScore(report: StudentReport, useProfileGrade: boolean): number | null {
  const source = gradeSource(report, useProfileGrade);
  if (source === 'profile') return report.profileGrade!.score;
  if (source === 'direct') return report.directEvaluation?.accumulated ?? null;
  return report.provisionalTotal;
}

/**
 * En los niveles sin nota numérica, el resultado se dice con palabras: Logrado, En proceso, Iniciado.
 * Las cuatro partes y el cuadro directo son puntos, así que conservan sus cifras.
 */
export const gradedInWords = (report: StudentReport, useProfileGrade: boolean) =>
  Boolean(report.profileGrade?.qualitative) && gradeSource(report, useProfileGrade) === 'profile';

/**
 * La nota del período como quedó: con la recuperación si la hubo, y diciendo cuál era antes. Con
 * `words`, un nivel cualitativo se dice sin su número, como corresponde ante la familia.
 */
export function settledGrade(
  report: StudentReport,
  useProfileGrade: boolean,
  { words = false } = {},
): PeriodGradeSummary {
  const grade = periodGrade(report, useProfileGrade);
  const onlyWords = words && gradedInWords(report, useProfileGrade);
  const { recovery, profileGrade: profile } = report;
  if (recovery) {
    const before = numericPeriodScore(report, useProfileGrade)!;
    const applies = gradeSource(report, useProfileGrade) === 'profile';
    return {
      value: applies ? recovery.label : `${formatNumber(recovery.score)} / 100`,
      detail: onlyWords
        ? recovery.label === profile!.label
          ? 'Con recuperación'
          : `Antes de recuperar, ${profile!.label}`
        : `${applies ? `${formatNumber(recovery.score)} / 100; antes` : 'Antes'} de recuperar, ${formatNumber(before)}`,
      inProgress: false,
    };
  }
  return onlyWords && profile!.score !== null
    ? {
        ...grade,
        detail: grade.inProgress
          ? 'Provisional: falta evaluar'
          : Object.values(LEVEL_NAMES).join(' · '),
      }
    : grade;
}

/**
 * Nota del período solo cuando ya está cerrada. Mientras falten notas, los puntos acumulados
 * (por ejemplo 25 de 100 a mitad de período) no se pueden comparar con el mínimo aprobatorio.
 */
export function closedPeriodScore(report: StudentReport, useProfileGrade: boolean): number | null {
  if (periodGrade(report, useProfileGrade).inProgress) return null;
  return numericPeriodScore(report, useProfileGrade);
}

function accumulated(
  value: number | null,
  inProgress: boolean,
  source: string,
): PeriodGradeSummary {
  if (value === null)
    return {
      value: 'Pendiente',
      detail: 'Todavía no hay notas en este período.',
      inProgress: true,
    };
  return {
    value: `${formatNumber(value)} / 100`,
    detail: `${source} · ${inProgress ? 'en proceso' : 'completo'}`,
    inProgress,
  };
}

export type ProfileEvent = StudentReport['timeline'][number] & { statusLabel: string | null };

/**
 * Clases impartidas en las que el estudiante faltó, llegó tarde, presentó excusa o se retiró,
 * y cualquier clase con un comentario. Las más recientes primero.
 */
export function attendanceEvents(timeline: StudentReport['timeline']): ProfileEvent[] {
  return timeline
    .filter(
      (entry) =>
        entry.sessionStatus === 'impartida' &&
        ((entry.status !== null && entry.status !== 'P') || entry.comment.trim() !== ''),
    )
    .map((entry) => ({
      ...entry,
      statusLabel: entry.status ? ATTENDANCE_STATUS_LABELS[entry.status] : null,
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.block - a.block);
}

export interface AttendanceHeatmapCell {
  date: string;
  block: number;
  status: AttendanceMark;
  statusLabel: string;
  comment: string;
}

/** Sesiones impartidas en orden cronológico para el mapa visual de asistencia. */
export function attendanceHeatmap(timeline: StudentReport['timeline']): AttendanceHeatmapCell[] {
  return timeline
    .filter((entry) => entry.sessionStatus === 'impartida')
    .map((entry) => ({
      date: entry.date,
      block: entry.block,
      status: entry.status,
      statusLabel: entry.status ? ATTENDANCE_STATUS_LABELS[entry.status] : 'Sin marcar',
      comment: entry.comment.trim(),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.block - b.block);
}

export type GradedActivity = StudentReport['grades'][number];

/** Actividades con nota registrada, las más recientes primero. */
export function gradedActivities(grades: StudentReport['grades']): GradedActivity[] {
  return grades
    .filter((grade) => grade.score !== null)
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'es'));
}

/**
 * Actividades que le faltan al estudiante, las más recientes primero. Las que el docente todavía no
 * ha calificado a nadie no son un pendiente suyo.
 */
export function pendingActivities(grades: StudentReport['grades']): GradedActivity[] {
  return grades
    .filter((grade) => grade.score === null && grade.included && grade.gradedInCourse !== false)
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'es'));
}

/** Situación de una fila del reporte del curso. Sin notas ni clases no se afirma que va bien. */
export function riskStatus(row: CourseExecutiveReport['students'][number]) {
  const empty =
    row.riskLevel === 'en_ruta' &&
    row.selectedGradeLabel === 'Pendiente' &&
    row.attendancePercent === null &&
    !(row.gradedActivities + row.absences + row.tardies);
  return empty ? 'Sin datos' : RISK_LEVEL_META[row.riskLevel].shortLabel;
}

/** Si el período tiene algún dato. Uno vacío no se interpreta como buen ni mal rendimiento. */
export const hasEvidence = (report: StudentReport) =>
  report.attendance.percent !== null ||
  report.grades.some((item) => item.score !== null) ||
  report.competencies.some((item) => item.graded > 0) ||
  report.categories.some((item) => item.graded > 0);

/** Porcentaje de actividades incluidas que ya cuentan con calificación (0–100). */
export function completionPercent(report: StudentReport): number | null {
  const included = report.grades.filter((item) => item.included);
  if (!included.length) return null;
  const done = included.filter((item) => item.score !== null).length;
  return round2((done / included.length) * 100);
}

/**
 * Porcentajes 0–100 de participación, comportamiento y disciplina, sobre las clases valoradas. Sin
 * ninguna valoración el resultado es `null`: no evaluar no es un cero.
 */
export function dailyDimensionPercentages(report: StudentReport): {
  participation: number | null;
  behavior: number | null;
  discipline: number | null;
} {
  const observed = report.categories.find((cat) => cat.key === 'participation')?.dailyObserved;
  // Comportamiento y disciplina son un solo aspecto cuando el plan reparte la valoración diaria.
  if (observed) return { ...observed, discipline: null };
  const max = report.plan.categories.find((cat) => cat.key === 'participation')?.dailyMax ?? 10;
  const avgPct = (key: 'participation' | 'behavior' | 'discipline') => {
    const counted = report.timeline.filter(
      (entry) =>
        entry.sessionStatus === 'impartida' && entry[key] !== null && !entry.skipped?.includes(key),
    );
    // El cero de una ausencia solo cuenta junto a alguna valoración del docente.
    const assessed = counted.some((entry) => entry.status !== 'A' && entry.status !== 'E');
    if (!assessed || max <= 0) return null;
    return round2(
      (counted.reduce((sum, entry) => sum + entry[key]!, 0) / counted.length / max) * 100,
    );
  };
  return {
    participation: avgPct('participation'),
    behavior: avgPct('behavior'),
    discipline: avgPct('discipline'),
  };
}

export interface RadarAxisPoint {
  axis: string;
  student: number;
  course: number | null;
  hasStudentData: boolean;
}

/** Datos para el gráfico Radar 360° (6 dimensiones normalizadas 0–100). */
export function studentRadarData(
  report: StudentReport,
  useProfileGrade: boolean,
  benchmark?: StudentCourseBenchmark | null,
): RadarAxisPoint[] {
  const score = numericPeriodScore(report, useProfileGrade);
  const daily = dailyDimensionPercentages(report);
  const completion = completionPercent(report);
  const clamp = (value: number | null) =>
    value === null ? 0 : Math.max(0, Math.min(100, round2(value)));

  return [
    {
      axis: 'Rendimiento',
      student: clamp(score),
      course: benchmark?.averageGrade ?? null,
      hasStudentData: score !== null,
    },
    {
      axis: 'Asistencia',
      student: clamp(report.attendance.percent),
      course: benchmark?.averageAttendance ?? null,
      hasStudentData: report.attendance.percent !== null,
    },
    {
      axis: 'Participación',
      student: clamp(daily.participation),
      course: benchmark?.averageParticipation ?? null,
      hasStudentData: daily.participation !== null,
    },
    {
      axis: 'Comportamiento',
      student: clamp(daily.behavior),
      course: benchmark?.averageBehavior ?? null,
      hasStudentData: daily.behavior !== null,
    },
    {
      axis: 'Disciplina',
      student: clamp(daily.discipline),
      course: benchmark?.averageDiscipline ?? null,
      hasStudentData: daily.discipline !== null,
    },
    {
      axis: 'Entregas',
      student: clamp(completion),
      course: benchmark?.averageCompletion ?? null,
      hasStudentData: completion !== null,
    },
  ];
}

export interface StudentRiskAssessment {
  level: StudentRiskLevel;
  label: string;
  summary: string;
  reasons: string[];
  strengths: string[];
  focusAreas: string[];
}

/**
 * Diagnóstico explicable de alerta temprana basado en reglas transparentes:
 * rendimiento vs. nota mínima, asistencia, tardanzas, pendientes y evolución.
 *
 * El rendimiento es el del período ya recuperado. Cuando el año terminó (`outcome`), la situación
 * general es la final: lo que faltó en un período deja de reclamarse a quien ya fue promovido.
 */
export function studentRiskAssessment(
  report: StudentReport,
  options: {
    passingScore?: number;
    useProfileGrade: boolean;
    previousPeriodScore?: number | null;
    outcome?: YearOutcome | null;
  },
): StudentRiskAssessment {
  const { useProfileGrade, outcome, previousPeriodScore = null } = options;
  const passingScore = options.passingScore ?? 70;
  const words = gradedInWords(report, useProfileGrade);
  const { recovery } = report;
  // Con el período en curso los puntos acumulados no son la nota: no se comparan con el mínimo.
  const score = recovery?.score ?? closedPeriodScore(report, useProfileGrade);
  const accumulatedScore = numericPeriodScore(report, useProfileGrade);
  const attendance = report.attendance.percent;
  const pending = pendingActivities(report.grades);
  const evaluatedCount =
    pending.length + report.grades.filter((item) => item.included && item.score !== null).length;
  const daily = dailyDimensionPercentages(report);

  let level: StudentRiskLevel = 'en_ruta';
  const elevate = (next: StudentRiskLevel) => {
    const rank: Record<StudentRiskLevel, number> = {
      en_ruta: 0,
      atencion: 1,
      apoyo_prioritario: 2,
    };
    if (rank[next] > rank[level]) level = next;
  };

  const reasons: string[] = [];
  const strengths: string[] = [];
  const focusAreas: string[] = [];

  if (recovery && accumulatedScore !== null) {
    const improved = words
      ? levelCode(recovery.score) !== levelCode(accumulatedScore)
      : accumulatedScore < passingScore && recovery.score >= passingScore;
    const [from, to] = words
      ? [`«${report.profileGrade!.label}»`, `«${recovery.label}»`]
      : [formatNumber(accumulatedScore), formatNumber(recovery.score)];
    if (improved) strengths.push(`Recuperó el período: pasó de ${from} a ${to}.`);
  }

  if (outcome) {
    if (!outcome.promoted) elevate('apoyo_prioritario');
    if (words) {
      // Donde nadie repite, terminar promovido no quita que le haga falta acompañamiento.
      const code = levelCode(outcome.score);
      if (code !== 'L') elevate(code === 'I' ? 'apoyo_prioritario' : 'atencion');
    } else if (outcome.score < passingScore) {
      reasons.push(
        `Nota final (${formatNumber(outcome.score)} / 100) por debajo del mínimo aprobatorio (${formatNumber(passingScore)}).`,
      );
    }
    if (outcome.nextExam) focusAreas.push(`Preparar el examen ${outcome.nextExam}.`);
  } else {
    if (score !== null && words) {
      const code = levelCode(score);
      if (code === 'L') {
        strengths.push('Logró los aprendizajes esperados del período.');
      } else {
        elevate(code === 'I' ? 'apoyo_prioritario' : 'atencion');
        reasons.push(
          `${code === 'I' ? 'Está iniciando' : 'Está en proceso de lograr'} los aprendizajes esperados del período.`,
        );
      }
    } else if (score !== null && score < passingScore) {
      elevate('apoyo_prioritario');
      reasons.push(
        `Rendimiento actual (${formatNumber(score)} / 100) por debajo del mínimo aprobatorio (${formatNumber(passingScore)}).`,
      );
      focusAreas.push(`Alcanzar el mínimo aprobatorio de ${formatNumber(passingScore)} puntos.`);
    } else if (score !== null && score < passingScore + 5) {
      elevate('atencion');
      reasons.push(
        `Rendimiento en zona límite (${formatNumber(score)} / 100, cerca del mínimo ${formatNumber(passingScore)}).`,
      );
    }

    // Falta evaluar, pero un promedio bajo de lo que ya se evaluó no es ir «en ruta».
    const soFar =
      score === null &&
      accumulatedScore !== null &&
      gradeSource(report, useProfileGrade) === 'profile' &&
      averagesEvaluated(report.profileGrade!.method)
        ? accumulatedScore
        : null;
    if (soFar !== null && (words ? levelCode(soFar) !== 'L' : soFar < passingScore)) {
      elevate('atencion');
      reasons.push(
        words
          ? `En lo evaluado hasta ahora va en «${LEVEL_NAMES[levelCode(soFar)]}».`
          : `Lo evaluado hasta ahora promedia ${formatNumber(soFar)} / 100.`,
      );
    }

    if (attendance !== null && attendance < 80) {
      elevate('apoyo_prioritario');
      reasons.push(
        `Asistencia crítica (${formatNumber(attendance)} %; umbral mínimo recomendado 80 %).`,
      );
      focusAreas.push('Regularizar la asistencia a clases impartidas.');
    } else if (attendance !== null && attendance < 85) {
      elevate('atencion');
      reasons.push(`Asistencia en seguimiento (${formatNumber(attendance)} %).`);
      focusAreas.push('Mejorar la constancia en asistencia.');
    }

    if (report.attendance.late >= 3) {
      elevate('atencion');
      reasons.push(
        `${report.attendance.late} tardanzas registradas (cada 3 tardanzas equivalen a 1 ausencia).`,
      );
      focusAreas.push('Reforzar la puntualidad al inicio de la jornada.');
    }

    if (score !== null && previousPeriodScore !== null) {
      if (
        words &&
        score < previousPeriodScore &&
        levelCode(score) !== levelCode(previousPeriodScore)
      ) {
        elevate('atencion');
        reasons.push('Bajó de nivel respecto al período anterior.');
      } else if (!words && previousPeriodScore - score >= 10) {
        elevate('atencion');
        reasons.push(
          `Descenso de ${formatNumber(previousPeriodScore - score)} puntos respecto al período anterior.`,
        );
      }
    }

    if (pending.length >= 3 || (evaluatedCount >= 4 && pending.length / evaluatedCount >= 0.35)) {
      elevate('atencion');
      reasons.push(`${pending.length} actividades pendientes de calificación o entrega.`);
      const titles = pending
        .slice(0, 3)
        .map((item) => item.title)
        .join(', ');
      focusAreas.push(`Completar actividades pendientes: ${titles}.`);
    }
  }

  // Llegar a 85 puntos ya es sobresaliente aunque el período siga abierto.
  if (!words && accumulatedScore !== null && accumulatedScore >= 85) {
    strengths.push(`Desempeño académico sobresaliente (${formatNumber(accumulatedScore)} / 100).`);
  }
  if (attendance !== null && attendance >= 92) {
    strengths.push(`Asistencia constante (${formatNumber(attendance)} %).`);
  }
  if (evaluatedCount >= 3 && pending.length === 0) {
    strengths.push('Cumplimiento completo de las actividades del período.');
  }

  for (const comp of report.competencies) {
    if (comp.percentage === null) continue;
    const code = levelCode(comp.percentage);
    const mastery = words ? LEVEL_NAMES[code].toLowerCase() : `${formatNumber(comp.percentage)} %`;
    const achieved = words ? code === 'L' : comp.percentage >= 85;
    if (achieved && strengths.length < 5) {
      strengths.push(`${comp.label} (${mastery}).`);
    } else if ((words ? code !== 'L' : comp.percentage < passingScore) && focusAreas.length < 6) {
      focusAreas.push(`Reforzar ${comp.label} (${mastery}).`);
    }
  }

  const share = (value: number) => (words ? '' : ` (${formatNumber(value)} %)`);
  if (daily.behavior !== null && daily.behavior >= 88 && strengths.length < 5) {
    strengths.push(`Comportamiento positivo en aula${share(daily.behavior)}.`);
  }
  if (daily.participation !== null && daily.participation >= 85 && strengths.length < 5) {
    strengths.push(`Participación activa en clase${share(daily.participation)}.`);
  }
  if (daily.participation !== null && daily.participation < 60 && focusAreas.length < 6) {
    focusAreas.push('Fomentar mayor participación oral y práctica en clase.');
  }

  const meta = RISK_LEVEL_META[level];
  const yearResult =
    outcome &&
    (words
      ? `Nivel final del año: ${outcome.label}.${level === 'en_ruta' ? '' : ' Necesita acompañamiento.'}`
      : `Nota final del año: ${formatNumber(outcome.score)}.`);
  return {
    level,
    label: outcome?.statusLabel ?? meta.label,
    summary: yearResult || meta.description,
    reasons,
    strengths: strengths.slice(0, 5),
    focusAreas: focusAreas.slice(0, 6),
  };
}

/** Ante la familia, «Apoyo prioritario» se dice «Requiere apoyo conjunto»; lo demás no cambia. */
export const familyRiskLabel = (risk: StudentRiskAssessment) =>
  risk.label === RISK_LEVEL_META.apoyo_prioritario.label ? 'Requiere apoyo conjunto' : risk.label;

/** Filtra las notas de seguimiento según el público que consulta o imprime el reporte. */
export function filterFollowupsForAudience(
  followups: StudentFollowup[],
  audience: 'docente' | 'padres' | 'direccion',
): StudentFollowup[] {
  if (audience === 'docente') return followups;
  if (audience === 'padres') {
    return followups.filter((item) => item.visibility === 'padres' || item.visibility === 'todos');
  }
  return followups.filter((item) => item.visibility === 'direccion' || item.visibility === 'todos');
}

/** Calcula promedios anónimos del curso a partir de los reportes del período. */
export function computeCourseBenchmark(
  reports: StudentReport[],
  useProfileGrade: boolean,
): StudentCourseBenchmark {
  const activeReports = reports.filter((item) => item.student.active);
  const pool = activeReports.length ? activeReports : reports;
  const grades = pool
    .map((item) => numericPeriodScore(item, useProfileGrade))
    .filter((value): value is number => value !== null);
  const attendances = pool
    .map((item) => item.attendance.percent)
    .filter((value): value is number => value !== null);
  const dailyAll = pool.map((item) => dailyDimensionPercentages(item));
  const completions = pool
    .map((item) => completionPercent(item))
    .filter((value): value is number => value !== null);

  const compMap = new Map<
    string,
    { key: StudentReport['competencies'][number]['key']; label: string; values: number[] }
  >();
  for (const rep of pool) {
    for (const comp of rep.competencies) {
      const bucket = compMap.get(comp.key) ?? { key: comp.key, label: comp.label, values: [] };
      if (comp.percentage !== null) bucket.values.push(comp.percentage);
      compMap.set(comp.key, bucket);
    }
  }

  const catMap = new Map<
    string,
    {
      key: StudentReport['categories'][number]['key'];
      label: string;
      weight: number;
      values: number[];
    }
  >();
  for (const rep of pool) {
    for (const cat of rep.categories) {
      const bucket = catMap.get(cat.key) ?? {
        key: cat.key,
        label: cat.label,
        weight: cat.weight,
        values: [],
      };
      if (cat.points !== null) bucket.values.push(cat.points);
      catMap.set(cat.key, bucket);
    }
  }

  return {
    studentCount: pool.length,
    averageGrade: average(grades),
    averageAttendance: average(attendances),
    averageParticipation: average(
      dailyAll.map((item) => item.participation).filter((value): value is number => value !== null),
    ),
    averageBehavior: average(
      dailyAll.map((item) => item.behavior).filter((value): value is number => value !== null),
    ),
    averageDiscipline: average(
      dailyAll.map((item) => item.discipline).filter((value): value is number => value !== null),
    ),
    averageCompletion: average(completions),
    competencies: [...compMap.values()].map((item) => ({
      key: item.key,
      label: item.label,
      averagePercentage: average(item.values),
    })),
    categories: [...catMap.values()].map((item) => ({
      key: item.key,
      label: item.label,
      weight: item.weight,
      averagePoints: average(item.values),
    })),
  };
}

/** Estudiante anterior y siguiente en la lista del curso, por número. */
export function neighbours<T extends { id: string; number: number }>(students: T[], id: string) {
  const ordered = [...students].sort((a, b) => a.number - b.number || a.id.localeCompare(b.id));
  const index = ordered.findIndex((student) => student.id === id);
  return {
    previous: index > 0 ? ordered[index - 1]! : null,
    next: index >= 0 && index < ordered.length - 1 ? ordered[index + 1]! : null,
    position: index + 1,
    total: ordered.length,
  };
}
