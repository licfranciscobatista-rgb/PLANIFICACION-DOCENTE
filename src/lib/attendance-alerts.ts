/**
 * Alertas de asistencia según la regla MINERD: el estudiante necesita al menos
 * 80 % de asistencia acumulada para aprobar. Los mismos cortes que usa el
 * informe por estudiante: bajo 80 % es crítica, de 80 % a menos de 85 % es
 * seguimiento.
 */

export const ATTENDANCE_MINIMUM = 80;
export const ATTENDANCE_WATCH = 85;
/** Con menos clases marcadas, una sola ausencia mueve demasiado el porcentaje. */
export const ATTENDANCE_MIN_CLASSES = 10;

export type AttendanceLevel = 'critica' | 'seguimiento' | 'bien';

export function attendanceLevel(percent: number | null | undefined): AttendanceLevel | null {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) return null;
  if (percent < ATTENDANCE_MINIMUM) return 'critica';
  if (percent < ATTENDANCE_WATCH) return 'seguimiento';
  return 'bien';
}

export interface AttendanceCounts {
  present: number;
  absent: number;
  late: number;
  excused: number;
  pending: number;
  /** Clases impartidas antes de un retiro (las marcas R no cuentan). */
  sessions: number;
}

export interface AttendanceStanding {
  /** Porcentaje sobre las clases ya marcadas; null si no hay ninguna. */
  percent: number | null;
  marked: number;
  pending: number;
  /** Ausencias, excusas y una por cada tres tardanzas. */
  missed: number;
  /** Nivel solo cuando hay clases suficientes para que el porcentaje signifique algo. */
  level: AttendanceLevel | null;
}

/**
 * Asistencia acumulada sobre las clases que ya tienen marca. Una marca en blanco
 * (o un estudiante inscrito tarde) no borra el porcentaje: queda fuera de la cuenta.
 */
export function attendanceStanding(counts: AttendanceCounts): AttendanceStanding {
  const marked = Math.max(0, counts.sessions - counts.pending);
  const lateAbsences = Math.floor(counts.late / 3);
  const credited = counts.present + counts.late - lateAbsences;
  const percent = marked ? Math.round((credited / marked) * 1000) / 10 : null;
  return {
    percent,
    marked,
    pending: counts.pending,
    missed: counts.absent + counts.excused + lateAbsences,
    level: marked >= ATTENDANCE_MIN_CLASSES ? attendanceLevel(percent) : null,
  };
}

export interface AttendanceAlert {
  courseId: string;
  courseCode: string;
  studentId: string;
  number: number;
  name: string;
  percent: number;
  marked: number;
  pending: number;
  missed: number;
  level: Exclude<AttendanceLevel, 'bien'>;
}

export interface AttendanceAlertSource {
  courseId: string;
  courseCode: string;
  rows: (AttendanceCounts & {
    student: { id: string; number: number; name: string; active?: boolean };
  })[];
}

/** Estudiantes activos con asistencia acumulada bajo 85 %, los más bajos primero. */
export function attendanceAlerts(sources: AttendanceAlertSource[]): AttendanceAlert[] {
  const alerts: AttendanceAlert[] = [];
  for (const source of sources) {
    for (const row of source.rows) {
      if (row.student.active === false) continue;
      const standing = attendanceStanding(row);
      if (standing.level !== 'critica' && standing.level !== 'seguimiento') continue;
      alerts.push({
        courseId: source.courseId,
        courseCode: source.courseCode,
        studentId: row.student.id,
        number: row.student.number,
        name: row.student.name,
        percent: standing.percent!,
        marked: standing.marked,
        pending: standing.pending,
        missed: standing.missed,
        level: standing.level,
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

export const attendanceLevelLabel = (level: AttendanceLevel) =>
  level === 'critica'
    ? `bajo el mínimo de ${ATTENDANCE_MINIMUM} %`
    : level === 'seguimiento'
      ? 'en seguimiento'
      : 'al día';
