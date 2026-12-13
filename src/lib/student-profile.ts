import type { AttendanceMark, StudentReport } from './model';

// Datos derivados del informe por estudiante para la ficha de perfil.
// No se calcula ninguna nota nueva: se reutiliza lo que ya entrega el informe.

export const ATTENDANCE_STATUS_LABELS: Record<Exclude<AttendanceMark, null>, string> = {
  P: 'Presente',
  A: 'Ausente',
  T: 'Tardanza',
  E: 'Excusa',
  R: 'Retiro voluntario',
};

const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const formatNumber = (value: number) => numberFormat.format(value);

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
 * perfil de evaluación (si cambia la nota), libro oficial en cuatro partes, captura
 * directa exclusiva o, por defecto, el acumulado del plan con puntos extra.
 */
export function periodGrade(report: StudentReport, useProfileGrade: boolean): PeriodGradeSummary {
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
  if (report.parts?.length) {
    return accumulated(
      report.provisionalTotal,
      report.total === null,
      'Libro oficial en cuatro partes',
    );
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

export type GradedActivity = StudentReport['grades'][number];

/** Actividades con nota registrada, las más recientes primero. */
export function gradedActivities(grades: StudentReport['grades']): GradedActivity[] {
  return grades
    .filter((grade) => grade.score !== null)
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'es'));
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
