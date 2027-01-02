import type { Course, TeacherTimetable } from './model';

/**
 * Zona horaria escolar oficial por defecto (República Dominicana · UTC-4, sin cambio de horario).
 * Todos los reportes, bitácoras y el reloj interno de la aplicación usan esta zona horaria
 * salvo que se indique otra explícitamente.
 */
export const DEFAULT_SCHOOL_TIMEZONE = 'America/Santo_Domingo';

export interface ActiveSchoolBlockInfo {
  block: number;
  startTime: string;
  endTime: string;
  minutesLeft: number;
  courseId: string | null;
  courseCode: string | null;
}

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function parseMinutes(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Devuelve hora, minuto y día de semana (1=Lun .. 7=Dom) en la zona horaria escolar. */
export function schoolClockParts(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): { weekday: number; hour: number; minute: number; second: number; totalMinutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const weekday = WEEKDAY_MAP[byType.get('weekday') ?? ''] ?? 1;
  const hour = Number(byType.get('hour') ?? 0) % 24;
  const minute = Number(byType.get('minute') ?? 0);
  const second = Number(byType.get('second') ?? 0);
  return { weekday, hour, minute, second, totalMinutes: hour * 60 + minute };
}

/** Formatea la fecha actual como YYYY-MM-DD en la zona horaria escolar. */
export function schoolDateIso(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  return `${byType.get('year')}-${byType.get('month')}-${byType.get('day')}`;
}

/** Formatea la hora corta (ej.: "08:42 a. m.") para sellos de incidencias. */
export function formatSchoolTimeShort(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): string {
  return new Intl.DateTimeFormat('es-DO', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(now);
}

/** Formatea la hora en vivo (ej.: "08:42:15 a. m."). */
export function formatSchoolTime(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): string {
  return new Intl.DateTimeFormat('es-DO', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(now);
}

/** Formatea fecha corta (ej.: "lun, 14 dic"). */
export function formatSchoolDateShort(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): string {
  return new Intl.DateTimeFormat('es-DO', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(now);
}

/**
 * Sello oficial de fecha y hora para reportes y exportaciones CSV/PDF.
 * Ej.: "14/12/2026 · 08:42 a. m. (America/Santo_Domingo)"
 */
export function formatReportTimestamp(
  now: Date = new Date(),
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): string {
  const dateStr = new Intl.DateTimeFormat('es-DO', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(now);
  const timeStr = new Intl.DateTimeFormat('es-DO', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(now);
  return `${dateStr} · ${timeStr} (${timeZone})`;
}

/** Día y hora en pocas palabras: «2 ene, 8:15 a. m.». */
export const formatMoment = (value: string | number, timeZone = DEFAULT_SCHOOL_TIMEZONE) =>
  new Date(value).toLocaleString('es-DO', {
    timeZone,
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

/**
 * Detecta si la hora actual cae dentro de un bloque configurado en "Mi jornada",
 * indicando el bloque activo, el curso asignado (si existe) y los minutos restantes.
 */
export function activeSchoolBlock(
  now: Date,
  timetable: TeacherTimetable | null | undefined,
  courses: Pick<Course, 'id' | 'code'>[],
  timeZone: string = DEFAULT_SCHOOL_TIMEZONE,
): ActiveSchoolBlockInfo | null {
  if (!timetable?.blockTimes?.length) return null;
  const { weekday, totalMinutes } = schoolClockParts(now, timeZone);
  if (weekday < 1 || weekday > 5) return null;

  for (const slot of timetable.blockTimes) {
    const start = parseMinutes(slot.startTime);
    const end = parseMinutes(slot.endTime);
    if (start === null || end === null) continue;
    if (totalMinutes >= start && totalMinutes < end) {
      const entry = timetable.entries.find(
        (item) => item.weekday === weekday && item.block === slot.block,
      );
      const matchedCourse = entry ? courses.find((c) => c.id === entry.courseId) : undefined;
      return {
        block: slot.block,
        startTime: slot.startTime,
        endTime: slot.endTime,
        minutesLeft: Math.max(1, end - totalMinutes),
        courseId: matchedCourse?.id ?? null,
        courseCode: matchedCourse?.code ?? null,
      };
    }
  }
  return null;
}
