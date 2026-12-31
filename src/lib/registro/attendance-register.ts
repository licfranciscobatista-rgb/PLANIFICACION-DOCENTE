/** Registro oficial de asistencia: clases, semanas, meses y total de cada estudiante. */
import {
  type AttendanceMark,
  type AttendanceRow,
  type AttendanceView,
  type CourseAttendance,
  type CourseRegisterSummary,
  PERIOD_START,
  type Student,
} from '../model';
import { round, sessionStatus } from '../engine';
import classCalendar from '../data/class-schedule-2026-27.json';
import { num, str } from '../values';
import { courseHeading } from './shared';
import type { RegistroService } from '../service';

const monthNames = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

export async function registerSummary(
  service: RegistroService,
  ownerId: string,
  courseId: string,
): Promise<CourseRegisterSummary> {
  await service.ensureOwner(ownerId);
  const c = await service.requireCourse(ownerId, courseId);
  const calendarThrough = ['5A', '5B', '5C'].includes(str(c.code))
    ? { rows: [{ date: classCalendar.through }] }
    : await service.db.query(
        'SELECT max(session_date)::text AS date FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2',
        [ownerId, courseId],
      );
  const roster = await service.roster(ownerId, courseId);
  const result = await service.db.query(
    `SELECT slots.session_date::text AS date,slots.block,slots.scheduled,s.id,s.lesson_type,s.topic,a.student_id,a.status,a.behavior,a.behavior_max,a.comment
 FROM (
  SELECT session_date,block,true AS scheduled FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date >= $3
  UNION
  SELECT s.session_date,s.block,EXISTS(SELECT 1 FROM scheduled_sessions cal WHERE cal.owner_id=s.owner_id AND cal.course_id=s.course_id AND cal.session_date=s.session_date AND cal.block=s.block) AS scheduled
   FROM class_sessions s WHERE s.owner_id=$1 AND s.course_id=$2 AND s.session_date >= $3
 ) slots
 LEFT JOIN class_sessions s ON s.owner_id=$1 AND s.course_id=$2 AND s.session_date=slots.session_date AND s.block=slots.block
 LEFT JOIN attendance a ON a.session_id=s.id AND a.owner_id=$1
 ORDER BY slots.session_date,slots.block,a.student_id`,
    [ownerId, courseId, PERIOD_START],
  );
  type SessionDraft = {
    id: string;
    date: string;
    block: number;
    scheduled: boolean;
    lessonType: AttendanceView['session']['lessonType'];
    topic: string;
    marks: AttendanceRow['status'][];
    rows: {
      studentId: string;
      status: AttendanceRow['status'];
      behavior: number | null;
      behaviorMax: number | null;
      comment: string;
    }[];
  };
  const withdrawnFrom = new Map<string, string>();
  for (const row of result.rows)
    if (row.student_id && row.status === 'R' && !withdrawnFrom.has(str(row.student_id)))
      withdrawnFrom.set(str(row.student_id), str(row.date));
  const sessions = new Map<string, SessionDraft>();
  for (const r of result.rows) {
    const id = `${str(r.date)}:${Number(r.block)}`;
    let s = sessions.get(id);
    if (!s) {
      s = {
        id,
        date: str(r.date),
        block: Number(r.block),
        scheduled: Boolean(r.scheduled),
        lessonType: (r.lesson_type as SessionDraft['lessonType']) ?? 'teoria',
        topic: str(r.topic),
        marks: [],
        rows: [],
      };
      sessions.set(id, s);
    }
    if (r.student_id) {
      const studentId = str(r.student_id);
      const retirementDate = withdrawnFrom.get(studentId);
      const status =
        retirementDate && str(r.date) >= retirementDate
          ? 'R'
          : ((r.status as AttendanceRow['status']) ?? null);
      const behavior = status === 'R' ? null : num(r.behavior);
      s.marks.push(status);
      s.rows.push({
        studentId,
        status,
        behavior,
        behaviorMax: status === 'R' ? null : num(r.behavior_max),
        comment: str(r.comment),
      });
    }
  }
  const today = service.today();
  const summaryRows = new Map(
    roster.map((student) => [
      student.id,
      {
        student,
        present: 0,
        absent: 0,
        late: 0,
        excused: 0,
        withdrawn: 0,
        pending: 0,
        sessions: 0,
        behaviorSum: 0,
        behaviorMax: 0,
        behaviorCount: 0,
        behaviorComments: 0,
      },
    ]),
  );
  const sessionRows: CourseRegisterSummary['sessions'] = [];
  type MonthStudent = {
    student: Student;
    marks: AttendanceRow['status'][];
    present: number;
    absent: number;
    late: number;
    excused: number;
    withdrawn: number;
    pending: number;
  };
  type MonthDraft = {
    key: string;
    label: string;
    startDate: string;
    endDate: string;
    taught: number;
    notTaught: number;
    slots: { date: string; block: number | null }[];
    rows: Map<string, MonthStudent>;
  };
  const monthly = new Map<string, MonthDraft>();
  type WeekStudent = {
    student: Student;
    marks: AttendanceRow['status'][];
    present: number;
    absent: number;
    late: number;
    excused: number;
    withdrawn: number;
    pending: number;
  };
  type WeekDraft = {
    startDate: string;
    endDate: string;
    taught: number;
    notTaught: number;
    slots: { date: string; block: number }[];
    rows: Map<string, WeekStudent>;
  };
  const weekly = new Map<string, WeekDraft>();
  const dailySessions = new Map<string, SessionDraft[]>();
  for (const s of sessions.values()) {
    const status = sessionStatus(s.date, s.marks, today, s.scheduled);
    const byStudent = new Map(s.rows.map((row) => [row.studentId, row]));
    const daySessions = dailySessions.get(s.date) ?? [];
    daySessions.push(s);
    dailySessions.set(s.date, daySessions);
    const counts = { P: 0, A: 0, T: 0, E: 0, marked: 0, behaviorRecorded: 0 };
    if (status === 'impartida') {
      for (const [studentId, student] of summaryRows) {
        const recorded = byStudent.get(studentId);
        const retirementDate = withdrawnFrom.get(studentId);
        const mark = retirementDate && s.date >= retirementDate ? 'R' : (recorded?.status ?? null);
        const behavior = mark === 'R' ? null : (recorded?.behavior ?? null);
        if (mark !== 'R') student.sessions++;
        if (mark === 'P') {
          counts.P++;
          student.present++;
        } else if (mark === 'A') {
          counts.A++;
          student.absent++;
        } else if (mark === 'T') {
          counts.T++;
          student.late++;
        } else if (mark === 'E') {
          counts.E++;
          student.excused++;
        } else if (mark === 'R') student.withdrawn++;
        else student.pending++;
        if (mark !== null) counts.marked++;
        if (behavior !== null && mark !== 'A' && mark !== 'E' && mark !== 'R') {
          student.behaviorSum += behavior;
          student.behaviorMax += recorded?.behaviorMax ?? 10;
          student.behaviorCount++;
          counts.behaviorRecorded++;
        }
        if (recorded?.comment.trim()) student.behaviorComments++;
      }
    }
    sessionRows.push({
      date: s.date,
      block: s.block,
      lessonType: s.lessonType,
      topic: s.topic,
      status,
      scheduled: s.scheduled,
      present: counts.P,
      absent: counts.A,
      late: counts.T,
      excused: counts.E,
      marked: counts.marked,
      behaviorRecorded: counts.behaviorRecorded,
    });
    const monday = new Date(`${s.date}T00:00:00Z`);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const startDate = monday.toISOString().slice(0, 10);
    let week = weekly.get(startDate);
    if (!week) {
      const sunday = new Date(monday);
      sunday.setUTCDate(sunday.getUTCDate() + 6);
      week = {
        startDate,
        endDate: sunday.toISOString().slice(0, 10),
        taught: 0,
        notTaught: 0,
        slots: [],
        rows: new Map(
          roster.map((student) => [
            student.id,
            {
              student,
              marks: [],
              present: 0,
              absent: 0,
              late: 0,
              excused: 0,
              withdrawn: 0,
              pending: 0,
            },
          ]),
        ),
      };
      weekly.set(startDate, week);
    }
    if (status === 'impartida') {
      week.taught++;
      week.slots.push({ date: s.date, block: s.block });
      for (const weeklyRow of week.rows.values()) {
        const retirementDate = withdrawnFrom.get(weeklyRow.student.id);
        const mark =
          retirementDate && s.date >= retirementDate
            ? 'R'
            : (byStudent.get(weeklyRow.student.id)?.status ?? null);
        weeklyRow.marks.push(mark);
        if (mark === 'P') weeklyRow.present++;
        else if (mark === 'A') weeklyRow.absent++;
        else if (mark === 'T') weeklyRow.late++;
        else if (mark === 'E') weeklyRow.excused++;
        else if (mark === 'R') weeklyRow.withdrawn++;
        else weeklyRow.pending++;
      }
    } else if (status === 'no_impartida') week.notTaught++;
  }
  const combineDailyMarks = (marks: AttendanceRow['status'][]): AttendanceRow['status'] => {
    if (!marks.length || marks.some((mark) => mark === null)) return null;
    if (marks.every((mark) => mark === 'R')) return 'R';
    const active = marks.filter(
      (mark): mark is Exclude<AttendanceRow['status'], null> => mark !== 'R',
    );
    if (active.some((mark) => mark === 'A') && active.some((mark) => mark === 'P' || mark === 'T'))
      return 'T';
    if (active.some((mark) => mark === 'T')) return 'T';
    if (active.some((mark) => mark === 'P')) return 'P';
    if (active.every((mark) => mark === 'E')) return 'E';
    if (active.some((mark) => mark === 'A')) return 'A';
    return null;
  };
  for (const [date, daySessions] of [...dailySessions.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const worked = daySessions.filter(
      (item) => sessionStatus(item.date, item.marks, today, item.scheduled) === 'impartida',
    );
    const monthKey = date.slice(0, 7);
    let month = monthly.get(monthKey);
    if (!month) {
      const year = Number(monthKey.slice(0, 4)),
        monthNumber = Number(monthKey.slice(5, 7));
      const monthLastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
      month = {
        key: monthKey,
        label: `${monthNames[monthNumber - 1]} ${year}`,
        startDate: `${monthKey}-01`,
        endDate: `${monthKey}-${String(monthLastDay).padStart(2, '0')}`,
        taught: 0,
        notTaught: 0,
        slots: [],
        rows: new Map(
          roster.map((person) => [
            person.id,
            {
              student: person,
              marks: [],
              present: 0,
              absent: 0,
              late: 0,
              excused: 0,
              withdrawn: 0,
              pending: 0,
            },
          ]),
        ),
      };
      monthly.set(monthKey, month);
    }
    if (worked.length) {
      month.taught++;
      month.slots.push({ date, block: null });
      for (const monthlyRow of month.rows.values()) {
        const retirementDate = withdrawnFrom.get(monthlyRow.student.id);
        const mark =
          retirementDate && date >= retirementDate
            ? 'R'
            : combineDailyMarks(
                worked.map(
                  (slot) =>
                    slot.rows.find((row) => row.studentId === monthlyRow.student.id)?.status ??
                    null,
                ),
              );
        monthlyRow.marks.push(mark);
        if (mark === 'P') monthlyRow.present++;
        else if (mark === 'A') monthlyRow.absent++;
        else if (mark === 'T') monthlyRow.late++;
        else if (mark === 'E') monthlyRow.excused++;
        else if (mark === 'R') monthlyRow.withdrawn++;
        else monthlyRow.pending++;
      }
    } else if (
      daySessions.some(
        (item) => sessionStatus(item.date, item.marks, today, item.scheduled) === 'no_impartida',
      )
    )
      month.notTaught++;
  }
  sessionRows.sort((a, b) => a.date.localeCompare(b.date) || a.block - b.block);
  const rows: CourseRegisterSummary['rows'] = [...summaryRows.values()]
    .filter((r) => r.student.active || r.sessions > 0)
    .map((r) => {
      const workedDays = r.sessions;
      const attendanceCount = r.present + r.late - Math.floor(r.late / 3);
      return {
        student: r.student,
        present: r.present,
        absent: r.absent,
        late: r.late,
        excused: r.excused,
        withdrawn: r.withdrawn,
        pending: r.pending,
        sessions: r.sessions,
        attendancePercent:
          workedDays && r.pending === 0 ? round((attendanceCount / workedDays) * 100) : null,
        behaviorAverage: r.behaviorCount ? round(r.behaviorSum / r.behaviorCount) : null,
        behaviorPercent: r.behaviorMax ? round((r.behaviorSum / r.behaviorMax) * 100) : null,
        behaviorCount: r.behaviorCount,
        behaviorComments: r.behaviorComments,
      };
    });
  const taught = sessionRows.filter((s) => s.status === 'impartida').length;
  const months: CourseRegisterSummary['months'] = [...monthly.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((month) => ({
      key: month.key,
      label: month.label,
      startDate: month.startDate,
      endDate: month.endDate,
      taught: month.taught,
      notTaught: month.notTaught,
      slots: month.slots,
      rows: [...month.rows.values()]
        .filter((row) => row.student.active || month.taught > 0)
        .map((row) => {
          const absenceEquivalent = row.absent + Math.floor(row.late / 3);
          const totalAttendance = row.present + row.late - Math.floor(row.late / 3);
          const workedDays = month.taught - row.withdrawn;
          return {
            student: row.student,
            marks: row.marks,
            present: row.present,
            absent: row.absent,
            late: row.late,
            excused: row.excused,
            withdrawn: row.withdrawn,
            pending: row.pending,
            attended: row.present + row.late,
            totalAttendance,
            absenceEquivalent,
            attendancePercent:
              workedDays && row.pending === 0 ? round((totalAttendance / workedDays) * 100) : null,
          };
        }),
    }));
  const weeks: CourseRegisterSummary['weeks'] = [...weekly.values()]
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map((week) => ({
      ...week,
      rows: [...week.rows.values()]
        .filter((row) => row.student.active || week.taught > 0)
        .map((row) => {
          // La semana cuenta cada tardanza como asistencia. La equivalencia de tres tardanzas
          // por una ausencia se aplica en el registro mensual y en el resumen del año.
          const attended = row.present + row.late;
          const workedDays = week.taught - row.withdrawn;
          return {
            student: row.student,
            marks: row.marks,
            present: row.present,
            absent: row.absent,
            late: row.late,
            excused: row.excused,
            withdrawn: row.withdrawn,
            pending: row.pending,
            attended,
            totalAttendance: attended,
            attendancePercent:
              workedDays && row.pending === 0 ? round((attended / workedDays) * 100) : null,
          };
        }),
    }));
  return {
    course: courseHeading(c),
    calendarThrough: str(calendarThrough.rows[0]?.date) || classCalendar.through,
    totals: {
      sessions: sessionRows.length,
      taught,
      notTaught: sessionRows.filter((s) => s.status === 'no_impartida').length,
      scheduled: sessionRows.filter((s) => s.status === 'programada').length,
      notScheduled: sessionRows.filter((s) => s.status === 'no_programada').length,
    },
    sessions: sessionRows,
    months,
    weeks,
    rows,
  };
}

/**
 * Marcas de cada estudiante por período, en orden de fecha. El período de una clase lo dan las
 * fechas con las que se calcula ese curso.
 */
export async function courseAttendance(
  service: RegistroService,
  ownerId: string,
  courseId: string,
): Promise<CourseAttendance> {
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, courseId);
  const [plans, marks] = await Promise.all([
    service.coursePlans(ownerId, courseId),
    service.db.query(
      `SELECT s.session_date::text AS date,s.block,a.student_id,
         CASE WHEN w.date IS NOT NULL AND s.session_date>=w.date THEN 'R' ELSE a.status END AS status,
         a.behavior,a.behavior_max,a.participation,a.participation_max,a.comment
       FROM attendance a JOIN class_sessions s ON s.id=a.session_id AND s.owner_id=a.owner_id
       LEFT JOIN (SELECT x.student_id,min(y.session_date) AS date FROM attendance x JOIN class_sessions y ON y.id=x.session_id AND y.owner_id=x.owner_id
         WHERE x.owner_id=$1 AND x.course_id=$2 AND x.status='R' GROUP BY x.student_id) w ON w.student_id=a.student_id
       WHERE a.owner_id=$1 AND a.course_id=$2 ORDER BY s.session_date,s.block,a.student_id`,
      [ownerId, courseId],
    ),
  ]);
  const records = marks.rows.map((row) => ({
    studentId: str(row.student_id),
    date: str(row.date),
    block: Number(row.block),
    status: (row.status ?? null) as AttendanceMark,
    behavior: num(row.behavior),
    behaviorMax: Number(row.behavior_max),
    participation: num(row.participation),
    participationMax: Number(row.participation_max),
    comment: str(row.comment),
  }));
  // Una clase cuenta como impartida cuando alguien tiene una marca que no sea retiro.
  const slot = (item: { date: string; block: number }) => `${item.date}:${item.block}`;
  const taught = new Set(
    records.filter((item) => item.status && item.status !== 'R').map((item) => slot(item)),
  );
  return {
    periods: plans.map(({ period, startDate, endDate }) => ({ period, startDate, endDate })),
    records: records.filter((item) => taught.has(slot(item))),
  };
}
