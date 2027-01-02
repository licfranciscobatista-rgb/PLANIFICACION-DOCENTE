'use client';

import { useMemo, useState } from 'react';
import { formatReportTimestamp } from '@/lib/school-clock';
import { AlertTriangle, Building2, CheckCircle2, Info, Printer, RefreshCw } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { useRemote } from '@/lib/client';
import {
  shortCompetency,
  type Course,
  type CourseExecutiveReport,
  type TeacherProfile,
} from '@/lib/model';
import { RISK_LEVEL_META, riskStatus } from '@/lib/student-profile';
import { documentHeading } from '@/lib/teacher-config';
import CourseDownloads from './course-downloads';
import CourseInsights from './course-insights';
import { plural } from '@/lib/plural';

const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const formatNum = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : numberFormat.format(value);
const formatDate = (value: string) => {
  const [year, month, day] = value.split('-');
  return day && month && year ? `${day}/${month}/${year}` : value;
};

function ScatterStudentTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: { name: string; attendance: number; grade: number } }>;
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0]?.payload;
  if (!p) return null;
  return (
    <div className="scatter-tooltip">
      <strong>{p.name}</strong>
      <div>Nota: {formatNum(p.grade)} / 100</div>
      <div>Asistencia: {formatNum(p.attendance)} %</div>
    </div>
  );
}

export default function ExecutiveReportPanel({
  courses,
  course,
  activePeriod,
  teacherProfile,
  onSelectCourse,
  onOpenStudentProfile,
}: {
  courses: Course[];
  course: Course;
  activePeriod: string;
  teacherProfile?: TeacherProfile;
  onSelectCourse: (courseId: string) => void;
  onOpenStudentProfile?: (courseId: string, studentId: string) => void;
}) {
  const [period, setPeriod] = useState<string>(activePeriod || 'ANUAL');
  const params = useMemo(() => ({ courseId: course.id, period }), [course.id, period]);
  const { data, error, loading, reload } = useRemote<CourseExecutiveReport>(
    'course-executive-report',
    params,
  );

  return (
    <section className="executive-report" aria-labelledby="executive-report-title">
      <div className="section-heading no-print">
        <div>
          <p className="eyebrow">Dirección y supervisión: reporte final</p>
          <h1 id="executive-report-title">Reporte ejecutivo del curso</h1>
          <p className="muted">
            Consolidado gráfico de aprobación, asistencia, competencias y seguimiento para entrega
            oficial a Dirección y Supervisores. Emitido: <strong>{formatReportTimestamp()}</strong>.
          </p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            className="button secondary"
            disabled={loading}
            onClick={() => reload()}
          >
            <RefreshCw size={16} className={loading ? 'spin' : ''} /> Actualizar
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={!data || loading}
            onClick={() => window.print()}
          >
            <Printer size={16} /> Imprimir
          </button>
        </div>
      </div>

      <div className="panel no-print">
        <div className="form-grid">
          <label className="field">
            Curso
            <select value={course.id} onChange={(event) => onSelectCourse(event.target.value)}>
              {courses.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.code}, {item.name} ({item.students.length} est.)
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Corte del reporte
            <select value={period} onChange={(event) => setPeriod(event.target.value)}>
              <option value="ANUAL">Consolidado anual (P1–P4)</option>
              {(data?.availablePeriods ?? ['P1', 'P2', 'P3', 'P4']).map((p) => (
                <option key={p} value={p}>
                  Período {p}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <section className="panel no-print" aria-label="Descargas del curso">
        <CourseDownloads courseId={course.id} period={period} />
      </section>
      <CourseInsights
        key={course.id + period}
        courseId={course.id}
        period={period === 'ANUAL' ? activePeriod : period}
      />

      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {loading && (
        <div className="loading-state" role="status">
          Calculando el reporte final del curso…
        </div>
      )}

      {data && !loading && (
        <ExecutiveReportView
          report={data}
          teacherProfile={teacherProfile}
          onOpenStudent={
            onOpenStudentProfile
              ? (studentId) => onOpenStudentProfile(data.course.id, studentId)
              : undefined
          }
        />
      )}
    </section>
  );
}

export function ExecutiveReportView({
  report,
  teacherProfile,
  onOpenStudent,
  readOnly = false,
}: {
  report: CourseExecutiveReport;
  teacherProfile?: TeacherProfile;
  onOpenStudent?: (studentId: string) => void;
  readOnly?: boolean;
}) {
  const { summary } = report;
  const scatterData = useMemo(() => {
    const mapPoint = (row: CourseExecutiveReport['students'][number]) => ({
      name: `${row.student.number}. ${row.student.name}`,
      attendance: row.attendancePercent ?? 0,
      grade: row.selectedGrade ?? 0,
      riskLevel: row.riskLevel,
    });
    const valid = report.students.filter(
      (row) => row.student.active && row.selectedGrade !== null && row.attendancePercent !== null,
    );
    return {
      onTrack: valid.filter((r) => r.riskLevel === 'en_ruta').map(mapPoint),
      attention: valid.filter((r) => r.riskLevel === 'atencion').map(mapPoint),
      priority: valid.filter((r) => r.riskLevel === 'apoyo_prioritario').map(mapPoint),
      total: valid.length,
    };
  }, [report.students]);

  const priorityStudents = report.students.filter(
    (row) => row.student.active && row.riskLevel !== 'en_ruta',
  );
  const hasTrends = report.periodTrends.some(
    (item) => item.averageGrade !== null || item.averageAttendance !== null,
  );
  const periodTitle =
    report.period === 'ANUAL' ? 'Consolidado anual (P1–P4)' : `Período ${report.period}`;
  const heading = documentHeading(report.course, teacherProfile);

  return (
    <div className="executive-report-body">
      <header className="profile-formal-header">
        <div>
          <p className="eyebrow">
            <Building2
              size={13}
              aria-hidden="true"
              style={{ verticalAlign: '-2px', marginRight: 5 }}
            />
            Reporte final para dirección y supervisión
          </p>
          <h2>{teacherProfile?.schoolName || 'Centro Educativo'}</h2>
          <p className="muted">
            {teacherProfile?.fullName ? `Docente: ${teacherProfile.fullName}` : 'Registro docente'}
            {heading.subject ? `. Asignatura: ${heading.subject}` : ''}
            {heading.level ? `. ${heading.level}` : ''}
            {teacherProfile?.schoolYear ? `. Año escolar ${teacherProfile.schoolYear}` : ''}
          </p>
        </div>
        <div className="profile-formal-student">
          <strong>
            Curso {report.course.code}, {report.course.name}
          </strong>
          <span>{periodTitle}</span>
          <span>
            Corte: {formatDate(report.generatedAt)}.{' '}
            {report.noRetention
              ? 'En este grado nadie repite.'
              : `Mínimo aprobatorio: ${report.passingScore} pts`}
          </span>
        </div>
      </header>

      <div className="metrics compact executive-metrics">
        <div className="metric">
          <span>Matrícula activa</span>
          <strong>{summary.activeStudents}</strong>
          <small>
            {summary.inactiveStudents > 0
              ? `${plural(summary.inactiveStudents, 'inactivo')} de ${summary.totalStudents}`
              : `${summary.totalStudents} en lista`}
          </small>
        </div>
        <div className="metric">
          <span>Promedio del curso</span>
          <strong>
            {summary.averageGrade === null
              ? 'En curso'
              : `${formatNum(summary.averageGrade)} / 100`}
          </strong>
          <small>
            {summary.passingCount} aprueban, {summary.failingCount} bajo mínimo
            {summary.pendingCount > 0 ? `, ${summary.pendingCount} con notas pendientes` : ''}
          </small>
        </div>
        <div className="metric">
          <span>Tasa de aprobación</span>
          <strong>
            {summary.passingRate === null ? 'En curso' : `${formatNum(summary.passingRate)} %`}
          </strong>
          <small>Solo notas de período cerradas</small>
        </div>
        <div className="metric">
          <span>Asistencia promedio</span>
          <strong>
            {summary.averageAttendance === null
              ? summary.taughtSessions
                ? 'Por completar'
                : 'Sin clases'
              : `${formatNum(summary.averageAttendance)} %`}
          </strong>
          <small>
            {plural(summary.taughtSessions, 'clase impartida', 'clases impartidas')}
            {summary.scheduledSessions > 0 ? ` de ${summary.scheduledSessions} prog.` : ''}
          </small>
        </div>
        <div className="metric">
          <span>Alertas de seguimiento</span>
          <strong>{summary.atRiskCount + summary.attentionCount}</strong>
          <small>
            {plural(summary.atRiskCount, 'prioritario')}, {summary.attentionCount} en seguimiento,{' '}
            {summary.onTrackCount} en ruta
          </small>
        </div>
      </div>

      <div className="student-charts-grid">
        <section className="panel student-chart-card" aria-labelledby="exec-dist-title">
          <div className="student-chart-header">
            <div>
              <h2 id="exec-dist-title">Distribución de calificaciones</h2>
              <p className="muted">Cantidad de estudiantes activos por rango de desempeño.</p>
            </div>
          </div>
          {report.gradeDistribution.some((item) => item.count > 0) ? (
            <div
              className="chart-box student-chart-box"
              role="img"
              aria-label="Distribución de calificaciones del curso"
            >
              <ResponsiveContainer width="100%" height={240}>
                <BarChart
                  data={report.gradeDistribution}
                  margin={{ top: 10, right: 16, left: -12, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip
                    formatter={(value) => [plural(Number(value), 'estudiante'), 'Cantidad']}
                  />
                  <Bar dataKey="count" name="Estudiantes" radius={[6, 6, 0, 0]} barSize={40}>
                    {report.gradeDistribution.map((entry) => (
                      <Cell key={entry.bucket} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted student-chart-empty">
              Todavía no hay notas cerradas en{' '}
              {report.period === 'ANUAL' ? 'el año' : report.period}. La distribución aparece cuando
              cada estudiante tenga todas sus notas del período.
            </p>
          )}
        </section>

        <section className="panel student-chart-card" aria-labelledby="exec-trends-title">
          <div className="student-chart-header">
            <div>
              <h2 id="exec-trends-title">Evolución del curso por período (P1–P4)</h2>
              <p className="muted">Promedio del curso, tasa de aprobación y asistencia.</p>
            </div>
          </div>
          {hasTrends ? (
            <div
              className="chart-box student-chart-box"
              role="img"
              aria-label="Evolución del curso por períodos"
            >
              <ResponsiveContainer width="100%" height={240}>
                <ComposedChart
                  data={report.periodTrends}
                  margin={{ top: 10, right: 16, left: -12, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(value) => [`${formatNum(Number(value))}`]} />
                  <Legend />
                  <ReferenceLine y={report.passingScore} stroke="#c9564b" strokeDasharray="3 3" />
                  <Bar
                    dataKey="averageGrade"
                    name="Promedio"
                    fill="#17776d"
                    radius={[6, 6, 0, 0]}
                    barSize={28}
                  />
                  <Line
                    type="monotone"
                    dataKey="passingRate"
                    name="Aprobación (%)"
                    stroke="#b57614"
                    strokeWidth={2.5}
                    dot={{ r: 4 }}
                    connectNulls
                  />
                  <Line
                    type="monotone"
                    dataKey="averageAttendance"
                    name="Asistencia (%)"
                    stroke="#3977b7"
                    strokeWidth={2}
                    dot={{ r: 3.5 }}
                    connectNulls
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted student-chart-empty">
              Aún no hay suficientes períodos con registros para mostrar tendencia anual.
            </p>
          )}
        </section>
      </div>

      <div className="student-charts-grid">
        <section className="panel student-chart-card" aria-labelledby="exec-comp-title">
          <div className="student-chart-header">
            <div>
              <h2 id="exec-comp-title">Logro promedio por competencia</h2>
              <p className="muted">
                Porcentaje alcanzado por el curso en cada competencia evaluada.
              </p>
            </div>
          </div>
          {report.competencyAverages.length > 0 ? (
            <div
              className="chart-box student-chart-box"
              role="img"
              aria-label="Logro promedio por competencia"
            >
              <ResponsiveContainer
                width="100%"
                height={Math.max(220, report.competencyAverages.length * 42)}
              >
                <BarChart
                  data={report.competencyAverages.map((item) => ({
                    name: shortCompetency(item.label),
                    promedio: item.averagePercentage ?? 0,
                  }))}
                  layout="vertical"
                  margin={{ top: 8, right: 20, left: 6, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" width={132} tick={{ fontSize: 11 }} />
                  <Tooltip
                    formatter={(value) => [`${formatNum(Number(value))} %`, 'Promedio curso']}
                  />
                  <ReferenceLine x={report.passingScore} stroke="#c9564b" strokeDasharray="3 3" />
                  <Bar
                    dataKey="promedio"
                    name="Promedio (%)"
                    fill="#17776d"
                    radius={[0, 5, 5, 0]}
                    barSize={18}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted student-chart-empty">
              Todavía no hay competencias vinculadas a las actividades de este corte.
            </p>
          )}
        </section>

        <section className="panel student-chart-card" aria-labelledby="exec-scatter-title">
          <div className="student-chart-header">
            <div>
              <h2 id="exec-scatter-title">Asistencia vs. Rendimiento (mapa de riesgo)</h2>
              <p className="muted">
                Cada punto representa a un estudiante; la zona inferior izquierda concentra los
                casos críticos.
              </p>
            </div>
          </div>
          {scatterData.total > 0 ? (
            <div
              className="chart-box student-chart-box"
              role="img"
              aria-label="Mapa de dispersión asistencia versus rendimiento"
            >
              <ResponsiveContainer width="100%" height={240}>
                <ScatterChart margin={{ top: 12, right: 16, left: -10, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    type="number"
                    dataKey="attendance"
                    name="Asistencia"
                    unit="%"
                    domain={[0, 100]}
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="grade"
                    name="Nota"
                    domain={[0, 100]}
                    tick={{ fontSize: 11 }}
                  />
                  <ZAxis range={[60, 60]} />
                  <ReferenceLine x={80} stroke="#c68b2c" strokeDasharray="3 3" />
                  <ReferenceLine y={report.passingScore} stroke="#c9564b" strokeDasharray="3 3" />
                  <Tooltip cursor={{ strokeDasharray: '3 3' }} content={ScatterStudentTooltip} />
                  <Legend />
                  {scatterData.onTrack.length > 0 && (
                    <Scatter name="En ruta" data={scatterData.onTrack} fill="#17776d" />
                  )}
                  {scatterData.attention.length > 0 && (
                    <Scatter name="Seguimiento" data={scatterData.attention} fill="#c68b2c" />
                  )}
                  {scatterData.priority.length > 0 && (
                    <Scatter name="Apoyo prioritario" data={scatterData.priority} fill="#c9564b" />
                  )}
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted student-chart-empty">
              Se necesitan notas y asistencia en el mismo corte para graficar la correlación.
            </p>
          )}
        </section>
      </div>

      {priorityStudents.length > 0 && (
        <section className="panel" aria-labelledby="exec-priority-title">
          <h2 id="exec-priority-title">
            Estudiantes en seguimiento y apoyo prioritario ({priorityStudents.length})
          </h2>
          <p className="muted">
            Listado focalizado para acompañamiento con Coordinación Pedagógica, Orientación y
            familias.
          </p>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>N.º</th>
                  <th>Estudiante</th>
                  <th>Nivel</th>
                  <th>Nota</th>
                  <th>Asistencia</th>
                  <th>Motivos principales</th>
                </tr>
              </thead>
              <tbody>
                {priorityStudents.map((row) => (
                  <tr key={row.student.id}>
                    <td>{String(row.student.number).padStart(2, '0')}</td>
                    <td>
                      {onOpenStudent && !readOnly ? (
                        <button
                          type="button"
                          className="text-button student-profile-link"
                          onClick={() => onOpenStudent(row.student.id)}
                        >
                          {row.student.name}
                        </button>
                      ) : (
                        row.student.name
                      )}
                    </td>
                    <td>
                      <span className={`risk-pill risk-${row.riskLevel}`}>
                        {RISK_LEVEL_META[row.riskLevel].shortLabel}
                      </span>
                    </td>
                    <td>
                      <strong>{row.selectedGradeLabel}</strong>
                    </td>
                    <td>
                      {row.attendancePercent === null
                        ? 'Sin clases'
                        : `${formatNum(row.attendancePercent)} %`}
                    </td>
                    <td>{row.riskReasons.join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel" aria-labelledby="exec-table-title">
        <h2 id="exec-table-title">Sábana consolidada final, {report.course.code}</h2>
        <p className="muted">
          Resumen por estudiante de los períodos {report.availablePeriods.join(', ')}, promedio
          anual, asistencia y estado de seguimiento.
        </p>
        <div
          className="table-wrap"
          tabIndex={0}
          role="region"
          aria-label="Sábana consolidada final"
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>N.º</th>
                <th>Estudiante</th>
                {report.availablePeriods.map((p) => (
                  <th key={p}>{p}</th>
                ))}
                <th>Prom. final</th>
                <th>Asistencia</th>
                <th>Aus. / Tard.</th>
                <th>Estado</th>
                <th>Acuerdos Dir.</th>
              </tr>
            </thead>
            <tbody>
              {report.students.map((row) => (
                <tr key={row.student.id} className={row.student.active ? '' : 'muted'}>
                  <td>{String(row.student.number).padStart(2, '0')}</td>
                  <td>
                    {onOpenStudent && !readOnly ? (
                      <button
                        type="button"
                        className="text-button student-profile-link"
                        onClick={() => onOpenStudent(row.student.id)}
                      >
                        {row.student.name}
                      </button>
                    ) : (
                      row.student.name
                    )}
                    {!row.student.active && <small className="muted"> (inactivo)</small>}
                  </td>
                  {report.availablePeriods.map((p) => (
                    <td key={p}>
                      {row.openPeriods.includes(p) ? (
                        <span className="pending-label">En curso</span>
                      ) : (
                        formatNum(row.periodGrades[p])
                      )}
                      {row.beforeRecovery[p] !== undefined && (
                        <small className="raised-note">
                          antes de recuperar, {formatNum(row.beforeRecovery[p])}
                        </small>
                      )}
                    </td>
                  ))}
                  <td>
                    <strong>{formatNum(row.finalAverage)}</strong>
                    {row.finalProvisional && row.finalAverage !== null && (
                      <small className="muted">provisional</small>
                    )}
                    {row.raisedFrom !== null && (
                      <small className="raised-note">
                        elevada por el docente; exacta {formatNum(row.raisedFrom)}
                      </small>
                    )}
                  </td>
                  <td>
                    {row.attendancePercent === null ? '—' : `${formatNum(row.attendancePercent)} %`}
                  </td>
                  <td>
                    {row.absences} / {row.tardies}
                  </td>
                  <td>
                    <span
                      className={`risk-pill risk-${row.riskLevel}${riskStatus(row) === 'Sin datos' ? ' is-empty' : ''}`}
                    >
                      {riskStatus(row) === 'Sin datos' ? null : row.riskLevel === 'en_ruta' ? (
                        <CheckCircle2 size={12} aria-hidden="true" />
                      ) : row.riskLevel === 'atencion' ? (
                        <Info size={12} aria-hidden="true" />
                      ) : (
                        <AlertTriangle size={12} aria-hidden="true" />
                      )}{' '}
                      {riskStatus(row)}
                    </span>
                  </td>
                  <td>{row.directionFollowups > 0 ? row.directionFollowups : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel profile-signatures" aria-label="Firmas institucionales">
        <div className="signature-line">
          <span />
          <strong>{teacherProfile?.fullName || 'Docente titular'}</strong>
          <small>Firma del docente</small>
        </div>
        <div className="signature-line">
          <span />
          <strong>Coordinación pedagógica</strong>
          <small>Revisión y acompañamiento</small>
        </div>
        <div className="signature-line">
          <span />
          <strong>Dirección del centro</strong>
          <small>Recibido y sello</small>
        </div>
      </section>
    </div>
  );
}
