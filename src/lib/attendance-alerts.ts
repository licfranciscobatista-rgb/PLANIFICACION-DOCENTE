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
  /** Clases marcadas necesarias para dar un nivel; por defecto ATTENDANCE_MIN_CLASSES. */
  minimum?: number;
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
    level: marked >= (counts.minimum ?? ATTENDANCE_MIN_CLASSES) ? attendanceLevel(percent) : null,
  };
}

export interface AttendanceAlert {
  courseId: string;
  courseCode: string;
  /** Mes juzgado, AAAA-MM, y su nombre para mostrar. */
  monthKey: string;
  monthLabel: string;
  studentId: string;
  number: number;
  name: string;
  percent: number;
  marked: number;
  pending: number;
  missed: number;
  level: Exclude<AttendanceLevel, 'bien'>;
}

/** Un mes necesita al menos una semana de clases marcadas para que el porcentaje diga algo. */
export const ATTENDANCE_MIN_MONTH_DAYS = 4;

export interface MonthAttendanceRow {
  student: { id: string; number: number; name: string; active?: boolean };
  present: number;
  absent: number;
  late: number;
  excused: number;
  withdrawn: number;
  pending: number;
}

export interface MonthAttendance {
  key: string;
  label: string;
  /** Días con clase impartida en el mes. */
  taught: number;
  rows: MonthAttendanceRow[];
}

/**
 * Asistencia de un mes, por día trabajado como el registro oficial. Solo juzga
 * ese mes: el 80 % del curso se decide al cierre del año, con todas sus clases.
 */
export function monthStanding(month: Pick<MonthAttendance, 'taught'>, row: MonthAttendanceRow) {
  return attendanceStanding({
    present: row.present,
    absent: row.absent,
    late: row.late,
    excused: row.excused,
    pending: row.pending,
    sessions: Math.max(0, month.taught - row.withdrawn),
    minimum: ATTENDANCE_MIN_MONTH_DAYS,
  });
}

/** El mes más reciente, hasta hoy, con días suficientes; si ninguno llega, el último con clases. */
export function monthToJudge<T extends MonthAttendance>(months: T[], today: string): T | null {
  const past = months
    .filter((month) => month.taught > 0 && month.key <= today.slice(0, 7))
    .sort((a, b) => a.key.localeCompare(b.key));
  return (
    [...past].reverse().find((month) => month.taught >= ATTENDANCE_MIN_MONTH_DAYS) ??
    past.at(-1) ??
    null
  );
}

export function monthAlerts(
  course: { courseId: string; courseCode: string },
  month: MonthAttendance,
): AttendanceAlert[] {
  const alerts: AttendanceAlert[] = [];
  for (const row of month.rows) {
    if (row.student.active === false) continue;
    const standing = monthStanding(month, row);
    if (standing.level !== 'critica' && standing.level !== 'seguimiento') continue;
    alerts.push({
      ...course,
      monthKey: month.key,
      monthLabel: month.label,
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
  return alerts;
}

export interface AttendanceAlertSource {
  courseId: string;
  courseCode: string;
  months: MonthAttendance[];
}

/** Estudiantes activos bajo 85 % en el último mes con clases de cada curso, los más bajos primero. */
export function attendanceAlerts(
  sources: AttendanceAlertSource[],
  today: string,
): AttendanceAlert[] {
  return sources
    .flatMap((source) => {
      const month = monthToJudge(source.months, today);
      return month ? monthAlerts(source, month) : [];
    })
    .sort(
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
    ? `bajo ${ATTENDANCE_MINIMUM} %`
    : level === 'seguimiento'
      ? 'en seguimiento'
      : 'al día';
