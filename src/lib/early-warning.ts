import {
  ATTENDANCE_MIN_CLASSES,
  ATTENDANCE_MIN_MONTH_DAYS,
  ATTENDANCE_MINIMUM,
  attendanceStanding,
  monthToJudge,
  type AttendanceCounts,
} from './attendance-alerts';
import type { DBAdapter } from './db';
import type { FollowupKind, StudentRiskLevel } from './model';

/**
 * Alerta temprana: cruza asistencia, evaluaciones seguidas bajo el mínimo y acuerdos sin cerrar para
 * avisar antes de que el estudiante llegue a Completivo o Extraordinario. Cada alerta dice por qué
 * apareció y si ya hay una intervención en marcha.
 */
export type WarningLevel = Exclude<StudentRiskLevel, 'en_ruta'>;
export type WarningKind = 'asistencia' | 'evaluaciones' | 'seguimiento';

export interface WarningSignal {
  kind: WarningKind;
  level: WarningLevel;
  text: string;
}
export interface OpenFollowup {
  id: string;
  kind: FollowupKind;
  title: string;
  entryDate: string;
}
export interface EarlyWarning {
  courseId: string;
  courseCode: string;
  studentId: string;
  number: number;
  name: string;
  level: WarningLevel;
  signals: WarningSignal[];
  /** Citación, acuerdo o plan reciente que sigue abierto: alguien ya se está ocupando. */
  intervention: OpenFollowup | null;
}

/** Dos evaluaciones seguidas bajo el mínimo piden atención; tres, prioridad. */
export const FAILED_STREAK = 2;
export const FAILED_STREAK_URGENT = 3;
/** Un acuerdo abierto más tiempo que esto necesita que alguien lo retome. */
export const FOLLOWUP_STALE_DAYS = 14;
const RECENT_EVALUATIONS = 6;
const NAMED_EVALUATIONS = 3;
const FOLLOWUP_KINDS = ['reunion_padres', 'acuerdo', 'plan_refuerzo'] as const;
const FOLLOWUP_NAMES: Partial<Record<FollowupKind, string>> = {
  reunion_padres: 'Citación',
  acuerdo: 'Acuerdo',
  plan_refuerzo: 'Plan de refuerzo',
};

export interface MonthCounts extends Omit<AttendanceCounts, 'minimum'> {
  /** AAAA-MM. */
  key: string;
}
export interface Evaluation {
  title: string;
  date: string;
  period: string;
  /** Porcentaje obtenido del valor de la actividad. */
  percent: number;
}

const MONTHS =
  'enero,febrero,marzo,abril,mayo,junio,julio,agosto,septiembre,octubre,noviembre,diciembre'.split(
    ',',
  );
const monthName = (key: string) => MONTHS[Number(key.slice(5, 7)) - 1]!;
const dayMonth = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

function sum(months: MonthCounts[]): AttendanceCounts {
  const total = { present: 0, absent: 0, late: 0, excused: 0, pending: 0, sessions: 0 };
  for (const month of months)
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += month[key];
  return total;
}

/**
 * Asistencia por días trabajados, como el registro oficial. Se avisa si el acumulado ya está bajo el
 * mínimo, o si el último mes con clases va mal o peor que los anteriores.
 */
export function attendanceSignal(
  months: MonthCounts[],
  judgedMonth: string | null,
): WarningSignal | null {
  const total = attendanceStanding({ ...sum(months), minimum: ATTENDANCE_MIN_CLASSES });
  if (total.level === 'critica')
    return {
      kind: 'asistencia',
      level: 'apoyo_prioritario',
      text: `Asistencia acumulada de ${total.percent} %, bajo el ${ATTENDANCE_MINIMUM} % que exige el MINERD.`,
    };
  const current = months.find((month) => month.key === judgedMonth);
  if (!current) return null;
  const month = attendanceStanding({ ...current, minimum: ATTENDANCE_MIN_MONTH_DAYS });
  const before = attendanceStanding({
    ...sum(months.filter((item) => item.key < current.key)),
    minimum: ATTENDANCE_MIN_MONTH_DAYS,
  });
  const falling = before.percent !== null && month.percent! < before.percent;
  const name = monthName(current.key);
  if (month.level === 'critica')
    return {
      kind: 'asistencia',
      level: falling && total.level === 'seguimiento' ? 'apoyo_prioritario' : 'atencion',
      text: `Asistió al ${month.percent} % de los días de ${name}${falling ? ` (antes, ${before.percent} %)` : ''}.`,
    };
  if (month.level === 'seguimiento' && falling)
    return {
      kind: 'asistencia',
      level: 'atencion',
      text: `Asistencia bajando: ${month.percent} % en ${name}, antes ${before.percent} %.`,
    };
  return null;
}

/** Evaluaciones de la más reciente a la más antigua. La racha debe llegar al período activo. */
export function evaluationSignal(
  evaluations: Evaluation[],
  passingScore: number,
  activePeriod: string,
): WarningSignal | null {
  if (evaluations[0]?.period !== activePeriod) return null;
  const passed = evaluations.findIndex((item) => item.percent >= passingScore);
  const failed = passed < 0 ? evaluations : evaluations.slice(0, passed);
  if (failed.length < FAILED_STREAK) return null;
  const titles = failed.slice(0, NAMED_EVALUATIONS).map((item) => `«${item.title}»`);
  const rest = failed.length - titles.length;
  const names = titles.join(', ') + (rest ? ` y ${rest} más` : '');
  return {
    kind: 'evaluaciones',
    level: failed.length >= FAILED_STREAK_URGENT ? 'apoyo_prioritario' : 'atencion',
    text: `Sus últimas ${failed.length} evaluaciones quedaron bajo el mínimo: ${names}.`,
  };
}

export function followupSignal(open: OpenFollowup[], today: string): WarningSignal | null {
  const oldest = open.reduce<OpenFollowup | null>(
    (first, item) => (!first || item.entryDate < first.entryDate ? item : first),
    null,
  );
  if (!oldest || daysBetween(oldest.entryDate, today) <= FOLLOWUP_STALE_DAYS) return null;
  return {
    kind: 'seguimiento',
    level: 'atencion',
    text: `${FOLLOWUP_NAMES[oldest.kind] ?? 'Seguimiento'} del ${dayMonth(oldest.entryDate)} sin cerrar: «${oldest.title}».`,
  };
}

/** Una señal urgente, o dos señales distintas a la vez, piden prioridad. */
export function warningLevel(signals: WarningSignal[]): WarningLevel {
  return signals.length > 1 || signals.some((signal) => signal.level === 'apoyo_prioritario')
    ? 'apoyo_prioritario'
    : 'atencion';
}

/** Primero lo urgente y, dentro de cada grupo, lo que nadie ha empezado a atender. */
export function sortWarnings(warnings: EarlyWarning[]): EarlyWarning[] {
  const rank = (item: EarlyWarning) =>
    (item.level === 'apoyo_prioritario' ? 0 : 2) + (item.intervention ? 1 : 0);
  return [...warnings].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      b.signals.length - a.signals.length ||
      a.courseCode.localeCompare(b.courseCode, 'es') ||
      a.number - b.number,
  );
}

/**
 * Días trabajados de cada estudiante por mes, con la misma regla que el registro oficial: una marca
 * por fecha, T si asistió a un bloque y faltó a otro, y nada desde la fecha de un retiro.
 */
const MONTHLY_ATTENDANCE = `
  WITH marks AS (
    SELECT a.session_id,s.course_id,s.session_date,a.student_id,a.status
    FROM attendance a JOIN class_sessions s ON s.id=a.session_id
    WHERE a.owner_id=$1 AND a.course_id=ANY($2::uuid[])
  ), withdrawn AS (
    SELECT student_id,min(session_date) AS date FROM marks WHERE status='R' GROUP BY student_id
  ), worked AS (
    SELECT DISTINCT m.session_id,m.course_id,m.session_date
    FROM marks m LEFT JOIN withdrawn x ON x.student_id=m.student_id
    WHERE m.status IN ('P','A','T','E') AND (x.date IS NULL OR m.session_date<x.date)
  ), daily AS (
    SELECT p.course_id,p.id AS student_id,w.session_date,CASE
      WHEN bool_or(a.status IS NULL) THEN NULL
      WHEN bool_or(a.status='A') AND bool_or(a.status IN ('P','T')) THEN 'T'
      WHEN bool_or(a.status='T') THEN 'T'
      WHEN bool_or(a.status='P') THEN 'P'
      WHEN bool_or(a.status='A') THEN 'A' ELSE 'E' END AS mark
    FROM worked w JOIN students p ON p.course_id=w.course_id AND p.owner_id=$1 AND p.active
    LEFT JOIN marks a ON a.session_id=w.session_id AND a.student_id=p.id
    LEFT JOIN withdrawn x ON x.student_id=p.id
    WHERE x.date IS NULL OR w.session_date<x.date
    GROUP BY p.course_id,p.id,w.session_date
  )
  SELECT course_id,student_id,to_char(session_date,'YYYY-MM') AS key,count(*)::int AS sessions,
    count(*) FILTER (WHERE mark='P')::int AS present,count(*) FILTER (WHERE mark='A')::int AS absent,
    count(*) FILTER (WHERE mark='T')::int AS late,count(*) FILTER (WHERE mark='E')::int AS excused,
    count(*) FILTER (WHERE mark IS NULL)::int AS pending
  FROM daily GROUP BY course_id,student_id,key ORDER BY key`;

/** Las últimas evaluaciones con nota de cada estudiante. Los puntos extra no son una evaluación. */
const LATEST_EVALUATIONS = `
  SELECT student_id,title,period,date,percent FROM (
    SELECT g.student_id,a.title,a.period,a.activity_date::text AS date,
      (g.score*100/a.max_points)::float8 AS percent,
      row_number() OVER (PARTITION BY g.student_id ORDER BY a.activity_date DESC,a.created_at DESC,a.id) AS position
    FROM grades g JOIN activities a ON a.id=g.activity_id AND a.owner_id=g.owner_id
    WHERE g.owner_id=$1 AND g.course_id=ANY($2::uuid[]) AND g.score IS NOT NULL
      AND a.active_for_grading AND a.category<>'extra' AND a.activity_date<=$3::date
  ) latest WHERE position<=$4 ORDER BY student_id,position`;

export interface WarningContext {
  db: DBAdapter;
  ownerId: string;
  today: string;
  activePeriod: string;
  /** Mínimo aprobatorio de cada curso, el mismo que usan sus informes. */
  passingScore: (courseId: string) => Promise<number>;
}

/** Días de cada estudiante por mes en esos cursos. */
export async function monthlyAttendance(db: DBAdapter, ownerId: string, courseIds: string[]) {
  return (
    await db.query<MonthCounts & { course_id: string; student_id: string }>(MONTHLY_ATTENDANCE, [
      ownerId,
      courseIds,
    ])
  ).rows;
}

/** Alertas de todos los cursos abiertos del docente. No lee más por tener más estudiantes. */
export async function earlyWarnings(context: WarningContext): Promise<EarlyWarning[]> {
  const { db, ownerId, today, activePeriod } = context;
  const courses = (
    await db.query<{ id: string; code: string }>(
      `SELECT id,code FROM courses WHERE owner_id=$1 AND NOT archived AND NOT 'ANUAL'=ANY(closed_periods)`,
      [ownerId],
    )
  ).rows;
  if (!courses.length) return [];
  const ids = courses.map((course) => course.id);
  const [students, attendance, evaluations, followups, minimums] = await Promise.all([
    db.query<{ id: string; course_id: string; number: number; name: string }>(
      'SELECT id,course_id,number,name FROM students WHERE owner_id=$1 AND course_id=ANY($2::uuid[]) AND active',
      [ownerId, ids],
    ),
    monthlyAttendance(db, ownerId, ids),
    db.query<Evaluation & { student_id: string }>(LATEST_EVALUATIONS, [
      ownerId,
      ids,
      today,
      RECENT_EVALUATIONS,
    ]),
    db.query<OpenFollowup & { student_id: string }>(
      `SELECT id,student_id,kind,title,entry_date::text AS "entryDate" FROM student_followups
       WHERE owner_id=$1 AND course_id=ANY($2::uuid[]) AND NOT resolved AND kind=ANY($3::text[])
       ORDER BY entry_date DESC,created_at DESC`,
      [ownerId, ids, [...FOLLOWUP_KINDS]],
    ),
    Promise.all(ids.map((id) => context.passingScore(id))),
  ]);
  const byStudent = <T extends { student_id: string }>(rows: T[]) => {
    const groups = new Map<string, T[]>();
    for (const row of rows)
      groups.set(row.student_id, [...(groups.get(row.student_id) ?? []), row]);
    return (id: string) => groups.get(id) ?? [];
  };
  const marksOf = byStudent(attendance);
  const evaluationsOf = byStudent(evaluations.rows);
  const followupsOf = byStudent(followups.rows);
  const judged = new Map(
    ids.map((id) => {
      const taught = new Map<string, number>();
      for (const row of attendance)
        if (row.course_id === id)
          taught.set(row.key, Math.max(taught.get(row.key) ?? 0, row.sessions));
      const months = [...taught].map(([key, days]) => ({ key, taught: days, label: '', rows: [] }));
      return [id, monthToJudge(months, today)?.key ?? null];
    }),
  );
  const warnings: EarlyWarning[] = [];
  for (const student of students.rows) {
    const position = ids.indexOf(student.course_id);
    const open = followupsOf(student.id).map(({ id, kind, title, entryDate }) => ({
      id,
      kind,
      title,
      entryDate,
    }));
    const months = marksOf(student.id).filter((month) => month.key <= today.slice(0, 7));
    const signals = [
      attendanceSignal(months, judged.get(student.course_id)!),
      evaluationSignal(evaluationsOf(student.id), minimums[position]!, activePeriod),
      followupSignal(open, today),
    ].filter((signal) => signal !== null);
    if (!signals.length) continue;
    warnings.push({
      courseId: student.course_id,
      courseCode: courses[position]!.code,
      studentId: student.id,
      number: Number(student.number),
      name: student.name,
      level: warningLevel(signals),
      signals,
      intervention:
        open.find((item) => daysBetween(item.entryDate, today) <= FOLLOWUP_STALE_DAYS) ?? null,
    });
  }
  return sortWarnings(warnings);
}
