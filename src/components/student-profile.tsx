'use client';

import { useMemo, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, FileText, Printer } from 'lucide-react';
import { useRemote } from '@/lib/client';
import type { Course, EvaluationPlan, StudentReport } from '@/lib/model';
import { profileChangesGrade } from '@/lib/profile-grade';
import { attendanceEvents, gradedActivities, neighbours, periodGrade } from '@/lib/student-profile';
import { useEvaluationProfile } from './evaluation-profile-context';

const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const formatNumber = (value: number | null) =>
  value === null ? 'Pendiente' : numberFormat.format(value);
const formatDate = (value: string) => {
  const [year, month, day] = value.split('-');
  return day && month && year ? `${day}/${month}/${year}` : value;
};
const shortDate = new Intl.DateTimeFormat('es-DO', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const formatShortDate = (value: string) => {
  const [year, month, day] = value.split('-').map(Number);
  return year && month && day
    ? shortDate.format(new Date(Date.UTC(year, month - 1, day))).replace('.', '')
    : value;
};
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase() || 'E';

const FIRST_EVENTS = 10;
const FIRST_ACTIVITIES = 8;

export default function StudentProfilePanel({
  course,
  studentId,
  plans,
  onBack,
  onSelectStudent,
  onOpenReport,
}: {
  course: Course;
  studentId: string;
  plans: EvaluationPlan[];
  onBack: () => void;
  onSelectStudent: (studentId: string) => void;
  onOpenReport: () => void;
}) {
  const student = course.students.find((item) => item.id === studentId);
  if (!student) {
    return (
      <section className="panel empty-state">
        <h1>Perfil del estudiante</h1>
        <p>Este estudiante ya no figura en la lista de {course.code}.</p>
        <button className="button secondary" type="button" onClick={onBack}>
          <ArrowLeft size={16} /> Volver a la lista
        </button>
      </section>
    );
  }
  return (
    <StudentProfileContent
      key={`${course.id}:${student.id}`}
      course={course}
      student={student}
      plans={plans}
      onBack={onBack}
      onSelectStudent={onSelectStudent}
      onOpenReport={onOpenReport}
    />
  );
}

function StudentProfileContent({
  course,
  student,
  plans,
  onBack,
  onSelectStudent,
  onOpenReport,
}: {
  course: Course;
  student: Course['students'][number];
  plans: EvaluationPlan[];
  onBack: () => void;
  onSelectStudent: (studentId: string) => void;
  onOpenReport: () => void;
}) {
  const useProfileGrade = profileChangesGrade(useEvaluationProfile());
  const params = useMemo(
    () => ({ courseId: course.id, studentId: student.id }),
    [course.id, student.id],
  );
  const { data: report, error, loading } = useRemote<StudentReport>('report', params);
  const [allEvents, setAllEvents] = useState(false);
  const [allActivities, setAllActivities] = useState(false);
  const { previous, next, position, total } = neighbours(course.students, student.id);
  const orderedPlans = useMemo(
    () => [...plans].sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [plans],
  );

  const events = report ? attendanceEvents(report.timeline) : [];
  const graded = report ? gradedActivities(report.grades) : [];
  const grade = report ? periodGrade(report, useProfileGrade) : null;
  const categoryLabels = new Map<string, string>([
    ...(report?.plan.categories ?? []).map((category) => [category.key, category.label] as const),
    ['extra', 'Puntos extra'] as const,
  ]);

  return (
    <section className="student-profile" aria-labelledby="student-profile-title">
      <div className="section-heading student-profile-heading">
        <div className="student-profile-identity">
          <span className="student-profile-avatar" aria-hidden="true">
            {initials(student.name)}
          </span>
          <div>
            <p className="eyebrow">ESTUDIANTES · PERFIL · {course.code}</p>
            <h1 id="student-profile-title">{student.name}</h1>
            <p className="muted">
              N.º {student.number} · ID {student.externalId} · {course.name}
            </p>
          </div>
          <span className={'pill ' + (student.active ? '' : 'provisional')}>
            {student.active ? 'Activo' : 'Inactivo'}
          </span>
        </div>
        <div className="toolbar student-profile-toolbar">
          <button className="button secondary" type="button" onClick={onBack}>
            <ArrowLeft size={16} /> Volver a la lista
          </button>
          <button
            className="button secondary"
            type="button"
            disabled={!previous}
            onClick={() => previous && onSelectStudent(previous.id)}
            title={previous ? `Ver a ${previous.name}` : undefined}
          >
            <ChevronLeft size={16} /> Anterior
          </button>
          <span className="muted student-profile-position">
            {position} de {total}
          </span>
          <button
            className="button secondary"
            type="button"
            disabled={!next}
            onClick={() => next && onSelectStudent(next.id)}
            title={next ? `Ver a ${next.name}` : undefined}
          >
            Siguiente <ChevronRight size={16} />
          </button>
          <button
            className="button secondary"
            type="button"
            disabled={!report}
            onClick={() => window.print()}
          >
            <Printer size={16} /> Imprimir
          </button>
        </div>
      </div>

      {error && (
        <div className="notice error" role="alert">
          {String(error)}
        </div>
      )}
      {loading && (
        <div className="loading-state" role="status">
          Cargando el perfil del estudiante…
        </div>
      )}

      {report && grade && !loading && (
        <>
          <div className="metrics compact student-profile-metrics">
            <div className="metric">
              <span>Nota del período · {report.plan.period}</span>
              <strong>{grade.value}</strong>
              <small>{grade.detail}</small>
            </div>
            <div className="metric">
              <span>Asistencia</span>
              <strong>
                {report.attendance.percent === null
                  ? 'Sin clases'
                  : `${formatNumber(report.attendance.percent)} %`}
              </strong>
              <small>
                {report.attendance.present} presentes de {report.attendance.sessions} clases
              </small>
            </div>
            <div className="metric">
              <span>Ausencias</span>
              <strong>{report.attendance.absent}</strong>
              <small>{report.attendance.excused} con excusa</small>
            </div>
            <div className="metric">
              <span>Tardanzas</span>
              <strong>{report.attendance.late}</strong>
              <small>
                {report.attendance.pending
                  ? `${report.attendance.pending} clases sin marcar`
                  : 'Todas las clases marcadas'}
              </small>
            </div>
            <div className="metric">
              <span>Actividades calificadas</span>
              <strong>
                {graded.length} / {report.grades.length}
              </strong>
              <small>En el período {report.plan.period}</small>
            </div>
          </div>

          <div className="student-profile-grid">
            <section className="panel" aria-labelledby="student-profile-periods">
              <h2 id="student-profile-periods">Calificaciones por período</h2>
              <div
                className="table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Calificaciones por período"
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Período</th>
                      <th>Fechas</th>
                      <th>Asistencia</th>
                      <th>Nota</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orderedPlans.map((plan) => (
                      <PeriodRow
                        key={plan.period}
                        courseId={course.id}
                        studentId={student.id}
                        plan={plan}
                        currentReport={plan.period === report.plan.period ? report : null}
                        useProfileGrade={useProfileGrade}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="panel" aria-labelledby="student-profile-competencies">
              <h2 id="student-profile-competencies">Competencias · {report.plan.period}</h2>
              {report.competencies.length ? (
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Competencias del período"
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Competencia</th>
                        <th>Puntos</th>
                        <th>Logro</th>
                        <th>Notas puestas</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.competencies.map((competency) => (
                        <tr key={competency.key}>
                          <td>{competency.label}</td>
                          <td>
                            {formatNumber(competency.points)} / {formatNumber(competency.possible)}
                          </td>
                          <td>
                            {competency.percentage === null
                              ? 'Pendiente'
                              : `${formatNumber(competency.percentage)} %`}
                          </td>
                          <td>
                            {competency.graded} de {competency.graded + competency.pending}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted">Todavía no hay actividades vinculadas a competencias.</p>
              )}
            </section>
          </div>

          <section className="panel" aria-labelledby="student-profile-events">
            <h2 id="student-profile-events">
              Ausencias, tardanzas y observaciones · {report.plan.period}
            </h2>
            <p className="muted">
              Clases impartidas en las que no estuvo presente a tiempo o en las que se anotó un
              comentario.
            </p>
            {events.length ? (
              <>
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Ausencias, tardanzas y observaciones"
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Fecha</th>
                        <th>Bloque</th>
                        <th>Asistencia</th>
                        <th>Observación</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(allEvents ? events : events.slice(0, FIRST_EVENTS)).map((entry) => (
                        <tr key={`${entry.date}:${entry.block}`}>
                          <td>{formatDate(entry.date)}</td>
                          <td>B{entry.block}</td>
                          <td>{entry.statusLabel ?? 'Sin marcar'}</td>
                          <td>{entry.comment.trim() || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {events.length > FIRST_EVENTS && (
                  <button
                    className="text-button"
                    type="button"
                    aria-expanded={allEvents}
                    onClick={() => setAllEvents((value) => !value)}
                  >
                    {allEvents ? 'Mostrar menos' : `Ver las ${events.length} anotaciones`}
                  </button>
                )}
              </>
            ) : (
              <p className="muted">Sin ausencias, tardanzas ni observaciones en este período.</p>
            )}
          </section>

          <section className="panel" aria-labelledby="student-profile-activities">
            <h2 id="student-profile-activities">Actividades calificadas · {report.plan.period}</h2>
            {graded.length ? (
              <>
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Actividades calificadas"
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Actividad</th>
                        <th>Fecha</th>
                        <th>Categoría</th>
                        <th>Nota</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(allActivities ? graded : graded.slice(0, FIRST_ACTIVITIES)).map(
                        (activity) => (
                          <tr key={activity.activityId}>
                            <td>{activity.title}</td>
                            <td>{formatDate(activity.date)}</td>
                            <td>{categoryLabels.get(activity.category) ?? activity.category}</td>
                            <td>
                              {formatNumber(activity.score)} / {formatNumber(activity.maxPoints)}
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
                {graded.length > FIRST_ACTIVITIES && (
                  <button
                    className="text-button"
                    type="button"
                    aria-expanded={allActivities}
                    onClick={() => setAllActivities((value) => !value)}
                  >
                    {allActivities ? 'Mostrar menos' : `Ver las ${graded.length} actividades`}
                  </button>
                )}
              </>
            ) : (
              <p className="muted">Todavía no tiene notas en este período.</p>
            )}
          </section>

          <div className="notice student-profile-report-link">
            <FileText size={16} aria-hidden="true" />
            <span>
              El detalle por categorías, rúbricas y gráficos está en el informe completo.{' '}
              <button className="text-button" type="button" onClick={onOpenReport}>
                Abrir el informe de {student.name}
              </button>
            </span>
          </div>
        </>
      )}
    </section>
  );
}

function PeriodRow({
  courseId,
  studentId,
  plan,
  currentReport,
  useProfileGrade,
}: {
  courseId: string;
  studentId: string;
  plan: EvaluationPlan;
  currentReport: StudentReport | null;
  useProfileGrade: boolean;
}) {
  const params = useMemo(
    () => ({ courseId, studentId, period: plan.period }),
    [courseId, studentId, plan.period],
  );
  const remote = useRemote<StudentReport>('report', params, currentReport === null);
  const report = currentReport ?? remote.data;
  const grade = report ? periodGrade(report, useProfileGrade) : null;
  return (
    <tr>
      <td>
        <strong>{plan.period}</strong>
        {currentReport && <span className="pill student-profile-current">Actual</span>}
      </td>
      <td>
        {formatShortDate(plan.startDate)} – {formatShortDate(plan.endDate)}
      </td>
      <td>
        {remote.error && !currentReport
          ? 'No disponible'
          : !report
            ? 'Cargando…'
            : report.attendance.percent === null
              ? 'Sin clases'
              : `${formatNumber(report.attendance.percent)} %`}
      </td>
      <td>
        {remote.error && !currentReport ? (
          'No disponible'
        ) : grade ? (
          <>
            <strong>{grade.value}</strong>
            {grade.inProgress && grade.value !== 'Pendiente' && (
              <small className="muted"> · en proceso</small>
            )}
          </>
        ) : (
          'Cargando…'
        )}
      </td>
    </tr>
  );
}
