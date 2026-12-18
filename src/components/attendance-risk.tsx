'use client';

import { TriangleAlert } from 'lucide-react';
import { useRemote } from '@/lib/client';
import {
  ATTENDANCE_MINIMUM,
  attendanceAlertCounts,
  attendanceLevelLabel,
  type AttendanceAlert,
} from '@/lib/attendance-alerts';

const VISIBLE = 6;

/**
 * Aviso en Inicio con los estudiantes que faltaron mucho en el último mes con clases.
 * No juzga el curso completo: el 80 % del año se decide al cierre.
 */
export default function AttendanceRiskPanel({
  onOpenCourse,
}: {
  onOpenCourse: (courseId: string) => void;
}) {
  const remote = useRemote<AttendanceAlert[]>('attendance-alerts');
  const alerts = remote.data ?? [];
  if (!alerts.length) return null;
  const counts = attendanceAlertCounts(alerts);
  const courses = [...new Map(alerts.map((alert) => [alert.courseId, alert.courseCode])).entries()];
  const monthLabels = [...new Set(alerts.map((alert) => alert.monthLabel))];
  const oneMonth = monthLabels.length === 1 ? monthLabels[0] : null;
  return (
    <section
      className={`panel attendance-risk-panel attendance-risk-${counts.critica ? 'critica' : 'seguimiento'}`}
      aria-labelledby="attendance-risk-title"
    >
      <div className="attendance-risk-heading">
        <TriangleAlert size={18} aria-hidden="true" />
        <div>
          <h2 id="attendance-risk-title">
            Asistencia baja{oneMonth ? ` en ${oneMonth}` : ' este mes'}
          </h2>
          <p>
            {counts.critica > 0 &&
              `${counts.critica} ${counts.critica === 1 ? 'estudiante' : 'estudiantes'} bajo ${ATTENDANCE_MINIMUM} %. `}
            {counts.seguimiento > 0 &&
              `${counts.seguimiento} entre ${ATTENDANCE_MINIMUM} % y 85 %. `}
            Es la asistencia del mes, no la nota del curso: el 80 % del año se decide al cierre.
          </p>
        </div>
      </div>
      <ul className="attendance-risk-list">
        {alerts.slice(0, VISIBLE).map((alert) => (
          <li key={`${alert.courseId}:${alert.studentId}`}>
            <button
              type="button"
              className={`attendance-risk-item attendance-level-${alert.level}`}
              onClick={() => onOpenCourse(alert.courseId)}
              aria-label={`${alert.name}, ${alert.courseCode}: ${alert.percent} % de asistencia en ${alert.monthLabel}, ${attendanceLevelLabel(alert.level)}, ${alert.missed} faltas. Abrir el registro mensual.`}
            >
              <strong>{alert.percent} %</strong>
              <span>{alert.name}</span>
              <small>
                {alert.courseCode}, {alert.missed} {alert.missed === 1 ? 'falta' : 'faltas'}
                {oneMonth ? '' : ` en ${alert.monthLabel}`}
              </small>
            </button>
          </li>
        ))}
      </ul>
      <div className="attendance-risk-actions">
        {alerts.length > VISIBLE && <span className="muted">y {alerts.length - VISIBLE} más.</span>}
        {courses.map(([courseId, code]) => (
          <button
            key={courseId}
            type="button"
            className="button secondary"
            onClick={() => onOpenCourse(courseId)}
          >
            Ver registro de {code}
          </button>
        ))}
      </div>
    </section>
  );
}
