'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  ChartColumn,
  ClipboardCheck,
  TrendingUp,
  UsersRound,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiGet, errorText } from '@/lib/client';
import { activityDateLabel } from '@/lib/activity-labels';
import type { Activity, Course, CourseExecutiveReport, CourseRegisterSummary } from '@/lib/model';
import { RISK_LEVEL_META } from '@/lib/student-profile';
import { plural, pluralWord } from '@/lib/plural';

const PERIODS = ['P1', 'P2', 'P3', 'P4'] as const;
/** Colores de las marcas de asistencia, los mismos de la paleta de la app. */
const ATTENDANCE_COLORS = {
  present: '#12765f',
  late: '#f0a03c',
  excused: '#3f6fa6',
  absent: '#c93c3c',
};
const SERIES_COLORS = ['#148a72', '#3f6fa6', '#c2562a', '#7a5cd6', '#9b2c45', '#5c7279'];
const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const fmt = (value: number | null | undefined, suffix = '') =>
  value === null || value === undefined || Number.isNaN(value)
    ? '—'
    : `${numberFormat.format(value)}${suffix}`;

function weightedAverage(items: { value: number | null; weight: number }[]) {
  const valid = items.filter((item) => item.value !== null && item.weight > 0);
  const total = valid.reduce((sum, item) => sum + item.weight, 0);
  if (!total) return null;
  return valid.reduce((sum, item) => sum + (item.value as number) * item.weight, 0) / total;
}

const MONTH_LABELS = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];

export default function StatisticsPanel({
  courses,
  activities,
  activePeriod,
  today,
  onOpenStudent,
}: {
  courses: Course[];
  activities: Activity[];
  activePeriod: string;
  today: string;
  onOpenStudent: (courseId: string, studentId: string) => void;
}) {
  const [period, setPeriod] = useState<string>(
    PERIODS.includes(activePeriod as (typeof PERIODS)[number]) ? activePeriod : 'P1',
  );
  const [courseId, setCourseId] = useState('all');
  const [reports, setReports] = useState<CourseExecutiveReport[]>([]);
  const [registers, setRegisters] = useState<CourseRegisterSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const courseKey = courses.map((course) => course.id).join(',');
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      Promise.all(
        courses.map((course) =>
          apiGet<CourseExecutiveReport>('course-executive-report', { courseId: course.id, period }),
        ),
      ),
      Promise.all(
        courses.map((course) =>
          apiGet<CourseRegisterSummary>('register-summary', { courseId: course.id }),
        ),
      ),
    ])
      .then(([nextReports, nextRegisters]) => {
        if (cancelled) return;
        setReports(nextReports);
        setRegisters(nextRegisters);
      })
      .catch((cause) => !cancelled && setError(errorText(cause)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // courseKey resume la lista de cursos; volver a pedir solo si cambia o cambia el período.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseKey, period]);

  const selected = useMemo(
    () => (courseId === 'all' ? reports : reports.filter((item) => item.course.id === courseId)),
    [reports, courseId],
  );
  const selectedRegisters = useMemo(
    () =>
      courseId === 'all' ? registers : registers.filter((item) => item.course.id === courseId),
    [registers, courseId],
  );
  const passingScore = selected[0]?.passingScore ?? reports[0]?.passingScore ?? 70;

  const kpis = useMemo(() => {
    const average = weightedAverage(
      selected.map((report) => ({
        value: report.summary.averageGrade,
        weight: report.summary.activeStudents,
      })),
    );
    const attendance = weightedAverage(
      selected.map((report) => ({
        value: report.summary.averageAttendance,
        weight: report.summary.activeStudents,
      })),
    );
    const passing = selected.reduce((sum, report) => sum + report.summary.passingCount, 0);
    const failing = selected.reduce((sum, report) => sum + report.summary.failingCount, 0);
    const pending = selected.reduce((sum, report) => sum + report.summary.pendingCount, 0);
    const active = selected.reduce((sum, report) => sum + report.summary.activeStudents, 0);
    const atRisk = selected.reduce((sum, report) => sum + report.summary.atRiskCount, 0);
    const attention = selected.reduce((sum, report) => sum + report.summary.attentionCount, 0);
    const graded = selected.reduce(
      (sum, report) =>
        sum + report.students.reduce((inner, row) => inner + row.gradedActivities, 0),
      0,
    );
    const expected = selected.reduce(
      (sum, report) => sum + report.students.reduce((inner, row) => inner + row.totalActivities, 0),
      0,
    );
    return {
      average,
      attendance,
      passingRate: passing + failing ? (passing / (passing + failing)) * 100 : null,
      passing,
      failing,
      pending,
      active,
      atRisk,
      attention,
      gradedRate: expected ? (graded / expected) * 100 : null,
    };
  }, [selected]);

  const byCourse = useMemo(
    () =>
      reports.map((report) => ({
        name: report.course.code,
        promedio: report.summary.averageGrade,
        aprobacion: report.summary.passingRate,
        asistencia: report.summary.averageAttendance,
      })),
    [reports],
  );

  const trends = useMemo(
    () =>
      PERIODS.map((key) => {
        const row: Record<string, string | number | null> = { period: key };
        for (const report of selected) {
          row[report.course.code] =
            report.periodTrends.find((trend) => trend.period === key)?.averageGrade ?? null;
        }
        return row;
      }),
    [selected],
  );

  const distribution = useMemo(() => {
    const buckets = new Map<string, { label: string; count: number; color: string }>();
    for (const report of selected)
      for (const bucket of report.gradeDistribution) {
        const current = buckets.get(bucket.bucket);
        if (current) current.count += bucket.count;
        else buckets.set(bucket.bucket, { ...bucket });
      }
    return [...buckets.values()].filter((bucket) => bucket.count > 0);
  }, [selected]);

  const attendanceMix = useMemo(() => {
    const totals = { present: 0, late: 0, excused: 0, absent: 0 };
    for (const register of selectedRegisters)
      for (const session of register.sessions) {
        totals.present += session.present;
        totals.late += session.late;
        totals.excused += session.excused;
        totals.absent += session.absent;
      }
    const all = totals.present + totals.late + totals.excused + totals.absent;
    return {
      all,
      rows: [
        { key: 'present', label: 'Presentes', value: totals.present },
        { key: 'late', label: 'Tardanzas', value: totals.late },
        { key: 'excused', label: 'Excusas', value: totals.excused },
        { key: 'absent', label: 'Ausencias', value: totals.absent },
      ].filter((row) => row.value > 0),
    };
  }, [selectedRegisters]);

  const monthly = useMemo(() => {
    const months = new Map<string, { attended: number; marked: number }>();
    for (const register of selectedRegisters)
      for (const session of register.sessions) {
        if (!session.marked) continue;
        const key = session.date.slice(0, 7);
        const current = months.get(key) ?? { attended: 0, marked: 0 };
        current.attended += session.present + session.late;
        current.marked += session.marked;
        months.set(key, current);
      }
    return [...months.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({
        name: `${MONTH_LABELS[Number(key.slice(5, 7)) - 1]} ${key.slice(2, 4)}`,
        asistencia: value.marked ? Math.round((value.attended / value.marked) * 1000) / 10 : null,
      }));
  }, [selectedRegisters]);

  const competencies = useMemo(() => {
    const map = new Map<
      string,
      { label: string; items: { value: number | null; weight: number }[] }
    >();
    for (const report of selected)
      for (const item of report.competencyAverages) {
        const entry = map.get(item.key) ?? { label: item.label, items: [] };
        entry.items.push({ value: item.averagePercentage, weight: item.evaluatedStudents });
        map.set(item.key, entry);
      }
    return [...map.values()]
      .map((entry) => ({ label: entry.label, value: weightedAverage(entry.items) }))
      .filter((entry) => entry.value !== null);
  }, [selected]);

  const alerts = useMemo(
    () =>
      selected
        .flatMap((report) =>
          report.students
            .filter((row) => row.student.active && row.riskLevel !== 'en_ruta')
            .map((row) => ({ ...row, course: report.course })),
        )
        .sort((a, b) =>
          a.riskLevel === b.riskLevel
            ? (a.selectedGrade ?? 101) - (b.selectedGrade ?? 101)
            : a.riskLevel === 'apoyo_prioritario'
              ? -1
              : 1,
        )
        .slice(0, 8),
    [selected],
  );

  const progress = useMemo(() => {
    const periodIndex = PERIODS.indexOf(period as (typeof PERIODS)[number]);
    return selected
      .flatMap((report) =>
        report.students
          .filter((row) => row.student.active)
          .map((row) => {
            // Lo acumulado en un período en curso no es una nota: no sirve para medir un avance.
            const values = PERIODS.slice(0, periodIndex + 1)
              .filter((key) => !row.openPeriods.includes(key))
              .map((key) => row.periodGrades[key])
              .filter((value): value is number => value !== null && value !== undefined);
            if (values.length < 2) return null;
            const last = values[values.length - 1]!;
            const previous = values[values.length - 2]!;
            return { row, course: report.course, last, delta: last - previous };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null && item.delta > 0),
      )
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 5);
  }, [selected, period]);

  const upcoming = useMemo(
    () =>
      activities
        .filter(
          (activity) =>
            activity.date >= today && (courseId === 'all' || activity.courseId === courseId),
        )
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 5),
    [activities, today, courseId],
  );
  const courseCode = (id: string) => courses.find((course) => course.id === id)?.code ?? '';

  return (
    <div className="stats-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Estadísticas</h1>
          <p className="muted">
            Rendimiento y asistencia de tus cursos, comparados entre sí y entre períodos.
          </p>
        </div>
        <div className="screen-filters">
          <label>
            Período
            <select value={period} onChange={(event) => setPeriod(event.target.value)}>
              {PERIODS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label>
            Curso
            <select value={courseId} onChange={(event) => setCourseId(event.target.value)}>
              <option value="all">Todos los cursos</option>
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.code}, {course.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && (
        <p className="screen-error" role="alert">
          {error}
        </p>
      )}
      {loading && !reports.length ? (
        <p className="muted">Cargando estadísticas…</p>
      ) : (
        <>
          <section className="screen-kpis" aria-label="Resumen">
            <article className="screen-kpi">
              <span className="screen-kpi-icon" aria-hidden="true">
                <ChartColumn size={18} />
              </span>
              <span>Promedio general</span>
              <strong>{fmt(kpis.average)}</strong>
              <small>Mínimo para aprobar: {passingScore}</small>
            </article>
            <article className="screen-kpi">
              <span className="screen-kpi-icon" aria-hidden="true">
                <ClipboardCheck size={18} />
              </span>
              <span>Aprobación</span>
              <strong>{fmt(kpis.passingRate, '%')}</strong>
              <small>
                {kpis.passing} {pluralWord(kpis.passing, 'aprueba', 'aprueban')}, {kpis.failing}{' '}
                bajo mínimo, {plural(kpis.pending, 'pendiente')}
              </small>
            </article>
            <article className="screen-kpi">
              <span className="screen-kpi-icon" aria-hidden="true">
                <UsersRound size={18} />
              </span>
              <span>Asistencia promedio</span>
              <strong>{fmt(kpis.attendance, '%')}</strong>
              <small>{plural(kpis.active, 'estudiante activo', 'estudiantes activos')}</small>
            </article>
            <article className="screen-kpi">
              <span className="screen-kpi-icon screen-kpi-icon-warn" aria-hidden="true">
                <AlertTriangle size={18} />
              </span>
              <span>Necesitan apoyo</span>
              <strong>{kpis.atRisk}</strong>
              <small>{kpis.attention} más en seguimiento</small>
            </article>
          </section>

          <div className="stats-grid">
            {courseId === 'all' && reports.length > 1 && (
              <section className="panel stats-card stats-card-wide" aria-labelledby="stats-course">
                <h2 id="stats-course">Rendimiento por curso</h2>
                <p className="muted">
                  Promedio, aprobación y asistencia de cada curso en {period}.
                </p>
                <ResponsiveContainer width="100%" height={250}>
                  <BarChart data={byCourse} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="name" tickLine={false} />
                    <YAxis domain={[0, 100]} tickLine={false} />
                    <Tooltip formatter={(value) => fmt(Number(value))} />
                    <Legend />
                    <Bar dataKey="promedio" name="Promedio" fill="#148a72" radius={[6, 6, 0, 0]} />
                    <Bar
                      dataKey="aprobacion"
                      name="Aprobación %"
                      fill="#3f6fa6"
                      radius={[6, 6, 0, 0]}
                    />
                    <Bar
                      dataKey="asistencia"
                      name="Asistencia %"
                      fill="#f0a03c"
                      radius={[6, 6, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </section>
            )}

            <section className="panel stats-card stats-card-wide" aria-labelledby="stats-trend">
              <h2 id="stats-trend">Comparativa entre períodos</h2>
              <p className="muted">Promedio de cada curso de P1 a P4. La línea marca el mínimo.</p>
              <ResponsiveContainer width="100%" height={250}>
                <LineChart data={trends} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="period" tickLine={false} />
                  <YAxis domain={[0, 100]} tickLine={false} />
                  <Tooltip formatter={(value) => fmt(Number(value))} />
                  <Legend />
                  <ReferenceLine y={passingScore} stroke="#c93c3c" strokeDasharray="4 4" />
                  {selected.map((report, index) => (
                    <Line
                      key={report.course.id}
                      type="monotone"
                      dataKey={report.course.code}
                      stroke={SERIES_COLORS[index % SERIES_COLORS.length]}
                      strokeWidth={2.5}
                      connectNulls
                      dot={{ r: 4 }}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </section>

            <section className="panel stats-card" aria-labelledby="stats-dist">
              <h2 id="stats-dist">Distribución de calificaciones</h2>
              {distribution.length ? (
                <div className="stats-donut">
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart>
                      <Pie
                        data={distribution}
                        dataKey="count"
                        nameKey="label"
                        innerRadius={52}
                        outerRadius={82}
                        paddingAngle={2}
                      >
                        {distribution.map((bucket) => (
                          <Cell key={bucket.label} fill={bucket.color} />
                        ))}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                  <ul className="stats-legend">
                    {distribution.map((bucket) => (
                      <li key={bucket.label}>
                        <span style={{ background: bucket.color }} aria-hidden="true" />
                        {bucket.label}
                        <strong>{bucket.count}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="muted">Todavía no hay notas de {period} para repartir.</p>
              )}
            </section>

            <section className="panel stats-card" aria-labelledby="stats-attendance">
              <h2 id="stats-attendance">Asistencia por tipo</h2>
              {attendanceMix.all ? (
                <div className="stats-donut">
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart>
                      <Pie
                        data={attendanceMix.rows}
                        dataKey="value"
                        nameKey="label"
                        innerRadius={52}
                        outerRadius={82}
                        paddingAngle={2}
                      >
                        {attendanceMix.rows.map((row) => (
                          <Cell
                            key={row.key}
                            fill={ATTENDANCE_COLORS[row.key as keyof typeof ATTENDANCE_COLORS]}
                          />
                        ))}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                  <ul className="stats-legend">
                    {attendanceMix.rows.map((row) => (
                      <li key={row.key}>
                        <span
                          style={{
                            background:
                              ATTENDANCE_COLORS[row.key as keyof typeof ATTENDANCE_COLORS],
                          }}
                          aria-hidden="true"
                        />
                        {row.label}
                        <strong>{fmt((row.value / attendanceMix.all) * 100, '%')}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="muted">Aún no hay asistencia registrada.</p>
              )}
            </section>

            <section className="panel stats-card" aria-labelledby="stats-month">
              <h2 id="stats-month">Asistencia por mes</h2>
              {monthly.length ? (
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={monthly} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="name" tickLine={false} />
                    <YAxis domain={[0, 100]} tickLine={false} />
                    <Tooltip formatter={(value) => fmt(Number(value), '%')} />
                    <Bar
                      dataKey="asistencia"
                      name="Asistencia"
                      fill="#12765f"
                      radius={[6, 6, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <p className="muted">Aún no hay sesiones con asistencia marcada.</p>
              )}
            </section>

            <section className="panel stats-card" aria-labelledby="stats-comp">
              <h2 id="stats-comp">Logro por competencia</h2>
              {competencies.length ? (
                <ul className="stats-bars">
                  {competencies.map((item) => (
                    <li key={item.label}>
                      <div>
                        <span>{item.label}</span>
                        <strong>{fmt(item.value, '%')}</strong>
                      </div>
                      <span className="stats-bar-track" aria-hidden="true">
                        <span style={{ width: `${Math.min(100, item.value ?? 0)}%` }} />
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Sin competencias evaluadas en {period}.</p>
              )}
            </section>

            <section className="panel stats-card" aria-labelledby="stats-alerts">
              <h2 id="stats-alerts">Alertas de rendimiento</h2>
              {alerts.length ? (
                <ul className="stats-list">
                  {alerts.map((row) => (
                    <li key={row.course.id + row.student.id}>
                      <button
                        type="button"
                        className="stats-list-button"
                        onClick={() => onOpenStudent(row.course.id, row.student.id)}
                      >
                        <span>
                          <strong>{row.student.name}</strong>
                          <small>
                            {row.course.code}, nota {fmt(row.selectedGrade)}, asistencia{' '}
                            {fmt(row.attendancePercent, '%')}
                          </small>
                        </span>
                        <span
                          className={
                            'screen-chip ' +
                            (row.riskLevel === 'apoyo_prioritario'
                              ? 'screen-chip-danger'
                              : 'screen-chip-warn')
                          }
                        >
                          {RISK_LEVEL_META[row.riskLevel].shortLabel}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Ningún estudiante necesita apoyo en {period}.</p>
              )}
            </section>

            <section className="panel stats-card" aria-labelledby="stats-progress">
              <h2 id="stats-progress">
                <TrendingUp size={17} aria-hidden="true" /> Mayor progreso
              </h2>
              {progress.length ? (
                <ul className="stats-list">
                  {progress.map((item) => (
                    <li key={item.course.id + item.row.student.id}>
                      <button
                        type="button"
                        className="stats-list-button"
                        onClick={() => onOpenStudent(item.course.id, item.row.student.id)}
                      >
                        <span>
                          <strong>{item.row.student.name}</strong>
                          <small>
                            {item.course.code}, ahora {fmt(item.last)}
                          </small>
                        </span>
                        <span className="screen-chip screen-chip-success">+{fmt(item.delta)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Se necesita la nota de dos períodos para comparar.</p>
              )}
            </section>

            <section className="panel stats-card" aria-labelledby="stats-next">
              <h2 id="stats-next">
                <CalendarClock size={17} aria-hidden="true" /> Próximas evaluaciones
              </h2>
              {upcoming.length ? (
                <ul className="stats-list">
                  {upcoming.map((activity) => (
                    <li key={activity.id} className="stats-list-row">
                      <span>
                        <strong>{activity.title}</strong>
                        <small>
                          {courseCode(activity.courseId)}, {activityDateLabel(activity.date)}
                        </small>
                      </span>
                      <span className="screen-chip">{activity.period}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No hay actividades con fecha próxima.</p>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
