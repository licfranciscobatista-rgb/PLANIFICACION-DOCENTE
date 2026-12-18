/**
 * Alertas de asistencia según la regla MINERD: el estudiante necesita al menos
 * 80 % de asistencia acumulada para aprobar. Los mismos cortes que usa el
 * informe por estudiante: bajo 80 % es crítica, de 80 % a menos de 85 % es
 * seguimiento.
 */

export const ATTENDANCE_MINIMUM = 80;
export const ATTENDANCE_WATCH = 85;

export type AttendanceLevel = 'critica' | 'seguimiento' | 'bien';

export function attendanceLevel(percent: number | null | undefined): AttendanceLevel | null {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) return null;
  if (percent < ATTENDANCE_MINIMUM) return 'critica';
  if (percent < ATTENDANCE_WATCH) return 'seguimiento';
  return 'bien';
}

export interface AttendanceAlert {
  courseId: string;
  courseCode: string;
  studentId: string;
  number: number;
  name: string;
  percent: number;
  level: Exclude<AttendanceLevel, 'bien'>;
}

export interface AttendanceAlertSource {
  courseId: string;
  courseCode: string;
  rows: {
    student: { id: string; number: number; name: string; active?: boolean };
    attendancePercent: number | null;
  }[];
}

/** Estudiantes activos con asistencia acumulada bajo 85 %, los más bajos primero. */
export function attendanceAlerts(sources: AttendanceAlertSource[]): AttendanceAlert[] {
  const alerts: AttendanceAlert[] = [];
  for (const source of sources) {
    for (const row of source.rows) {
      if (row.student.active === false) continue;
      const level = attendanceLevel(row.attendancePercent);
      if (level !== 'critica' && level !== 'seguimiento') continue;
      alerts.push({
        courseId: source.courseId,
        courseCode: source.courseCode,
        studentId: row.student.id,
        number: row.student.number,
        name: row.student.name,
        percent: row.attendancePercent!,
        level,
      });
    }
  }
  return alerts.sort(
    (a, b) =>
      a.percent - b.percent || a.courseCode.localeCompare(b.courseCode) || a.number - b.number,
  );
}

export function attendanceAlertCounts(alerts: AttendanceAlert[]) {
  return {
    critica: alerts.filter((alert) => alert.level === 'critica').length,
    seguimiento: alerts.filter((alert) => alert.level === 'seguimiento').length,
  };
}
