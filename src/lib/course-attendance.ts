import type { CourseAttendance, StudentReport } from './model';
import { round2 } from './rounding';

export type AttendanceTally = StudentReport['attendance'];

/**
 * Cuenta la asistencia de cada estudiante en un tramo de fechas, igual que el informe: tres
 * tardanzas valen una ausencia, R no cuenta desde el retiro y una clase sin marca deja el porcentaje
 * pendiente en lugar de suponerlo.
 */
export function attendanceTally(
  { records }: Pick<CourseAttendance, 'records'>,
  studentIds: readonly string[],
  range?: { startDate: string; endDate: string },
): Map<string, AttendanceTally> {
  const classes = new Map<string, Map<string, string | null>>();
  for (const item of records) {
    if (range && (item.date < range.startDate || item.date > range.endDate)) continue;
    const key = `${item.date}:${item.block}`;
    if (!classes.has(key)) classes.set(key, new Map());
    classes.get(key)!.set(item.studentId, item.status);
  }
  const withdrawnFrom = new Map<string, string>();
  for (const { studentId, date, status } of records)
    if (status === 'R' && !(withdrawnFrom.get(studentId)! <= date))
      withdrawnFrom.set(studentId, date);
  return new Map(
    studentIds.map((id) => {
      const tally = { present: 0, absent: 0, late: 0, excused: 0, pending: 0, sessions: 0 };
      const withdrawn = withdrawnFrom.get(id);
      for (const [key, marks] of classes) {
        const mark = marks.get(id) ?? null;
        if (mark === 'R' || (withdrawn && key.slice(0, 10) >= withdrawn)) continue;
        tally.sessions++;
        if (mark === 'P') tally.present++;
        else if (mark === 'A') tally.absent++;
        else if (mark === 'T') tally.late++;
        else if (mark === 'E') tally.excused++;
        else tally.pending++;
      }
      const credited = tally.present + tally.late - Math.floor(tally.late / 3);
      return [
        id,
        {
          ...tally,
          percent:
            tally.sessions && !tally.pending ? round2((credited / tally.sessions) * 100) : null,
        },
      ];
    }),
  );
}
