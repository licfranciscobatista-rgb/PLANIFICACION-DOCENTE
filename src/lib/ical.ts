import type { Activity, Course, EvaluationPlan, TeacherTimetable } from './model';

/**
 * Calendario en formato iCalendar (RFC 5545) para abrirlo en Google Calendar,
 * Outlook o el calendario del celular. Las horas van sin zona ("hora local"),
 * así el calendario del maestro las muestra tal como están en su horario.
 */

const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export interface CalendarExportInput {
  courses: Course[];
  activities: Activity[];
  plans: EvaluationPlan[];
  timetable: TeacherTimetable | null;
  today: string;
  /** Marca de tiempo UTC del archivo, para DTSTAMP. */
  now?: Date;
}

function escapeText(value: string) {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** Corta las líneas a 75 octetos, como pide el estándar, sin partir caracteres. */
function fold(line: string) {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    const limit = parts.length ? 74 : 75;
    if (size + bytes > limit) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

const isDate = (value: string | null | undefined): value is string =>
  !!value && /^\d{4}-\d{2}-\d{2}$/.test(value.slice(0, 10));
const isTime = (value: string | null | undefined): value is string =>
  !!value && /^\d{1,2}:\d{2}/.test(value);

function compactDate(value: string) {
  return value.slice(0, 10).replace(/-/g, '');
}
function compactTime(value: string) {
  const [hours, minutes] = value.split(':');
  return `${hours!.padStart(2, '0')}${minutes!.slice(0, 2)}00`;
}
function addDays(value: string, days: number) {
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function weekday(value: string) {
  return new Date(`${value.slice(0, 10)}T12:00:00Z`).getUTCDay() || 7;
}
function stamp(now: Date) {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** Rango del año escolar: de los períodos cargados, o un año desde hoy si no hay. */
function schoolRange(plans: EvaluationPlan[], today: string) {
  const starts = plans
    .map((plan) => plan.startDate)
    .filter(isDate)
    .sort();
  const ends = plans
    .map((plan) => plan.endDate)
    .filter(isDate)
    .sort();
  const start = starts[0] ?? today;
  const end = ends.at(-1) ?? addDays(today, 365);
  return end >= start ? { start, end } : { start: today, end: addDays(today, 365) };
}

export function buildTeacherCalendar(input: CalendarExportInput) {
  const { courses, activities, plans, timetable, today } = input;
  const dtstamp = stamp(input.now ?? new Date());
  const courseById = new Map(courses.map((course) => [course.id, course]));
  const courseLabel = (id: string) => {
    const course = courseById.get(id);
    return course ? course.code || course.name : 'Curso';
  };
  const blockTimes = new Map(
    (timetable?.blockTimes ?? []).map((time) => [time.block, time] as const),
  );
  const events: string[][] = [];

  // Clases de la semana, repetidas durante el año escolar.
  const range = schoolRange(plans, today);
  for (const entry of timetable?.entries ?? []) {
    if (!courseById.has(entry.courseId)) continue;
    const time = blockTimes.get(entry.block);
    const startTime = isTime(entry.startTime) ? entry.startTime : time?.startTime;
    const endTime = isTime(entry.endTime) ? entry.endTime : time?.endTime;
    if (!isTime(startTime) || !isTime(endTime) || entry.weekday < 1 || entry.weekday > 7) continue;
    const first = addDays(range.start, (entry.weekday - weekday(range.start) + 7) % 7);
    if (first > range.end) continue;
    const course = courseById.get(entry.courseId)!;
    events.push([
      `UID:clase-${entry.id}@registro-docente`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART:${compactDate(first)}T${compactTime(startTime)}`,
      `DTEND:${compactDate(first)}T${compactTime(endTime)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${DAY_CODES[entry.weekday - 1]};UNTIL=${compactDate(range.end)}T235959`,
      `SUMMARY:${escapeText(`Clase ${courseLabel(entry.courseId)}`)}`,
      `DESCRIPTION:${escapeText(`${course.subject || course.name}, bloque ${entry.block}`)}`,
      'CATEGORIES:Clase',
    ]);
  }

  // Actividades con fecha: a la hora de su bloque si se conoce, si no, todo el día.
  for (const activity of activities) {
    if (!isDate(activity.date) || !courseById.has(activity.courseId)) continue;
    const day = activity.date.slice(0, 10);
    const time = blockTimes.get(activity.block);
    const when =
      time && isTime(time.startTime) && isTime(time.endTime)
        ? [
            `DTSTART:${compactDate(day)}T${compactTime(time.startTime)}`,
            `DTEND:${compactDate(day)}T${compactTime(time.endTime)}`,
          ]
        : [
            `DTSTART;VALUE=DATE:${compactDate(day)}`,
            `DTEND;VALUE=DATE:${compactDate(addDays(day, 1))}`,
          ];
    const details = [activity.period, activity.description].filter(Boolean).join('. ');
    events.push([
      `UID:actividad-${activity.id}@registro-docente`,
      `DTSTAMP:${dtstamp}`,
      ...when,
      `SUMMARY:${escapeText(`${courseLabel(activity.courseId)}: ${activity.title}`)}`,
      ...(details ? [`DESCRIPTION:${escapeText(details)}`] : []),
      'CATEGORIES:Actividad',
    ]);
  }

  // Inicio y cierre de cada período.
  for (const plan of plans) {
    for (const [kind, date] of [
      ['Inicio', plan.startDate],
      ['Cierre', plan.endDate],
    ] as const) {
      if (!isDate(date)) continue;
      events.push([
        `UID:periodo-${plan.period.replace(/[^A-Za-z0-9]+/g, '-')}-${kind.toLowerCase()}@registro-docente`,
        `DTSTAMP:${dtstamp}`,
        `DTSTART;VALUE=DATE:${compactDate(date)}`,
        `DTEND;VALUE=DATE:${compactDate(addDays(date, 1))}`,
        `SUMMARY:${escapeText(`${kind} del período ${plan.period}`)}`,
        'CATEGORIES:Período',
      ]);
    }
  }

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Registro docente//Calendario//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Registro docente',
    ...events.flatMap((event) => ['BEGIN:VEVENT', ...event, 'END:VEVENT']),
    'END:VCALENDAR',
  ];
  return { text: lines.map(fold).join('\r\n') + '\r\n', events: events.length };
}
