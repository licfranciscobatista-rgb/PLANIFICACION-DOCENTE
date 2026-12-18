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

/** Aviso en Inicio con los estudiantes cerca o por debajo del 80 % de asistencia. */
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
  return (
    <section
      className={`panel attendance-risk-panel attendance-risk-${counts.critica ? 'critica' : 'seguimiento'}`}
      aria-labelledby="attendance-risk-title"
    >
      <div className="attendance-risk-heading">
        <TriangleAlert size={18} aria-hidden="true" />
        <div>
          <h2 id="attendance-risk-title">Asistencia en riesgo</h2>
          <p>
            {counts.critica > 0 &&
              `${counts.critica} ${counts.critica === 1 ? 'estudiante' : 'estudiantes'} bajo ${ATTENDANCE_MINIMUM} %, el mínimo para aprobar. `}
            {counts.seguimiento > 0 &&
              `${counts.seguimiento} en seguimiento, entre ${ATTENDANCE_MINIMUM} % y 85 %.`}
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
              aria-label={`${alert.name}, ${alert.courseCode}: ${alert.percent} % de asistencia, ${attendanceLevelLabel(alert.level)}, ${alert.missed} faltas. Abrir el registro mensual.`}
            >
              <strong>{alert.percent} %</strong>
              <span>{alert.name}</span>
              <small>
                {alert.courseCode}, {alert.missed} {alert.missed === 1 ? 'falta' : 'faltas'}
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
