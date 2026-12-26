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
 * Resume la nota del período con la misma regla que muestra el informe por estudiante:
 * libro oficial en cuatro partes, perfil de evaluación (si cambia la nota), captura
 * directa exclusiva o, por defecto, el acumulado del plan con puntos extra.
 */
export function periodGrade(report: StudentReport, useProfileGrade: boolean): PeriodGradeSummary {
  useProfileGrade = report.profileApplies ?? useProfileGrade;
  if (report.parts?.length) {
    return accumulated(
      report.provisionalTotal,
      report.total === null,
      'Libro oficial en cuatro partes',
    );
  }
  const profile = report.profileGrade;
  if (useProfileGrade && profile) {
    if (profile.score === null)
      return {
        value: 'Pendiente',
        detail: 'Todavía no hay notas en este período.',
        inProgress: true,
      };
    return {
      value: profile.label,
      detail: `${formatNumber(profile.score)} / 100${profile.provisional ? ' · provisional: faltan notas' : ''}`,
      inProgress: profile.provisional,
    };
  }
  if (report.directEvaluationMode === 'exclusive' && report.directEvaluation) {
    return accumulated(
      report.directEvaluation.accumulated,
      report.directEvaluation.total === null,
      'Captura directa del período',
    );
  }
  return accumulated(report.provisionalTotal, report.total === null, 'Plan del período con extra');
}

/** Devuelve el valor numérico 0–100 coherente con `periodGrade`, o null si está pendiente. */
export function numericPeriodScore(report: StudentReport, useProfileGrade: boolean): number | null {
  useProfileGrade = report.profileApplies ?? useProfileGrade;
  if (report.parts?.length) return report.provisionalTotal;
  if (useProfileGrade && report.profileGrade) return report.profileGrade.score;
  if (report.directEvaluationMode === 'exclusive' && report.directEvaluation) {
    return report.directEvaluation.accumulated;
  }
  return report.provisionalTotal;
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

/** Actividades sin nota registrada, las más recientes primero. */
export function pendingActivities(grades: StudentReport['grades']): GradedActivity[] {
  return grades
    .filter((grade) => grade.score === null && grade.included)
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

/** Porcentajes 0–100 de participación, comportamiento y disciplina para un reporte. */
export function dailyDimensionPercentages(report: StudentReport): {
  participation: number | null;
  behavior: number | null;
  discipline: number | null;
} {
  const dailyCat = report.categories.find((cat) => cat.key === 'participation');
  const max = report.plan.categories.find((cat) => cat.key === 'participation')?.dailyMax ?? 10;
  if (dailyCat?.dailyBreakdown) {
    const pct = (earned: number, possible: number) =>
      possible > 0 ? round2((earned / possible) * 100) : null;
    return {
      participation: pct(
        dailyCat.dailyBreakdown.participation.rawEarned,
        dailyCat.dailyBreakdown.participation.rawPossible,
      ),
      behavior: pct(
        dailyCat.dailyBreakdown.behavior.rawEarned,
        dailyCat.dailyBreakdown.behavior.rawPossible,
      ),
      discipline: pct(
        dailyCat.dailyBreakdown.discipline.rawEarned,
        dailyCat.dailyBreakdown.discipline.rawPossible,
      ),
    };
  }
  const taught = report.timeline.filter((entry) => entry.sessionStatus === 'impartida');
  const avgPct = (key: 'participation' | 'behavior' | 'discipline') => {
    const vals = taught
      .map((entry) => entry[key])
      .filter((value): value is number => value !== null);
    if (!vals.length || max <= 0) return null;
    return round2((vals.reduce((sum, item) => sum + item, 0) / vals.length / max) * 100);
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

/** Datos para el Radar por Competencias (0–100) con referencia del curso. */
export function competencyRadarData(
  report: StudentReport,
  benchmark?: StudentCourseBenchmark | null,
): RadarAxisPoint[] {
  const benchMap = new Map(
    (benchmark?.competencies ?? []).map((item) => [item.key, item.averagePercentage] as const),
  );
  return report.competencies.map((comp) => ({
    axis: comp.label.replace(/^Competencia\s+/i, ''),
    student: comp.percentage === null ? 0 : Math.max(0, Math.min(100, round2(comp.percentage))),
    course: benchMap.get(comp.key) ?? null,
    hasStudentData: comp.percentage !== null,
  }));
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
 */
export function studentRiskAssessment(
  report: StudentReport,
  options: {
    passingScore?: number;
    useProfileGrade: boolean;
    previousPeriodScore?: number | null;
  },
): StudentRiskAssessment {
  const passingScore = options.passingScore ?? 70;
  // Con el período en curso los puntos acumulados no son la nota: no se comparan con el mínimo.
  const score = closedPeriodScore(report, options.useProfileGrade);
  const accumulatedScore = numericPeriodScore(report, options.useProfileGrade);
  const attendance = report.attendance.percent;
  const pending = pendingActivities(report.grades);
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

  if (score !== null) {
    if (score < passingScore) {
      elevate('apoyo_prioritario');
      reasons.push(
        `Rendimiento actual (${formatNumber(score)} / 100) por debajo del mínimo aprobatorio (${formatNumber(passingScore)}).`,
      );
      focusAreas.push(`Alcanzar el mínimo aprobatorio de ${formatNumber(passingScore)} puntos.`);
    } else if (score < passingScore + 5) {
      elevate('atencion');
      reasons.push(
        `Rendimiento en zona límite (${formatNumber(score)} / 100, cerca del mínimo ${formatNumber(passingScore)}).`,
      );
    }
  }
  // Llegar a 85 puntos ya es sobresaliente aunque el período siga abierto.
  if (accumulatedScore !== null && accumulatedScore >= 85) {
    strengths.push(`Desempeño académico sobresaliente (${formatNumber(accumulatedScore)} / 100).`);
  }

  if (attendance !== null) {
    if (attendance < 80) {
      elevate('apoyo_prioritario');
      reasons.push(
        `Asistencia crítica (${formatNumber(attendance)} %; umbral mínimo recomendado 80 %).`,
      );
      focusAreas.push('Regularizar la asistencia a clases impartidas.');
    } else if (attendance < 85) {
      elevate('atencion');
      reasons.push(`Asistencia en seguimiento (${formatNumber(attendance)} %).`);
      focusAreas.push('Mejorar la constancia en asistencia.');
    } else if (attendance >= 92) {
      strengths.push(`Asistencia constante (${formatNumber(attendance)} %).`);
    }
  }

  if (report.attendance.late >= 3) {
    elevate('atencion');
    reasons.push(
      `${report.attendance.late} tardanzas registradas (cada 3 tardanzas equivalen a 1 ausencia).`,
    );
    focusAreas.push('Reforzar la puntualidad al inicio de la jornada.');
  }

  if (
    score !== null &&
    options.previousPeriodScore !== null &&
    options.previousPeriodScore !== undefined &&
    options.previousPeriodScore - score >= 10
  ) {
    elevate('atencion');
    reasons.push(
      `Descenso de ${formatNumber(options.previousPeriodScore - score)} puntos respecto al período anterior.`,
    );
  }

  const includedCount = report.grades.filter((item) => item.included).length;
  if (pending.length >= 3 || (includedCount >= 4 && pending.length / includedCount >= 0.35)) {
    elevate('atencion');
    reasons.push(`${pending.length} actividades pendientes de calificación o entrega.`);
    const titles = pending
      .slice(0, 3)
      .map((item) => item.title)
      .join(', ');
    focusAreas.push(`Completar actividades pendientes: ${titles}.`);
  } else if (includedCount >= 3 && pending.length === 0) {
    strengths.push('Cumplimiento completo de las actividades del período.');
  }

  for (const comp of report.competencies) {
    if (comp.percentage === null) continue;
    if (comp.percentage >= 85 && strengths.length < 5) {
      strengths.push(`${comp.label} (${formatNumber(comp.percentage)} %).`);
    } else if (comp.percentage < passingScore && focusAreas.length < 6) {
      focusAreas.push(`Reforzar ${comp.label} (${formatNumber(comp.percentage)} %).`);
    }
  }

  if (daily.behavior !== null && daily.behavior >= 88 && strengths.length < 5) {
    strengths.push(`Comportamiento positivo en aula (${formatNumber(daily.behavior)} %).`);
  }
  if (daily.participation !== null && daily.participation >= 85 && strengths.length < 5) {
    strengths.push(`Participación activa en clase (${formatNumber(daily.participation)} %).`);
  }
  if (daily.participation !== null && daily.participation < 60 && focusAreas.length < 6) {
    focusAreas.push('Fomentar mayor participación oral y práctica en clase.');
  }

  const meta = RISK_LEVEL_META[level];
  return {
    level,
    label: meta.label,
    summary: meta.description,
    reasons,
    strengths: strengths.slice(0, 5),
    focusAreas: focusAreas.slice(0, 6),
  };
}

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
