'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CompetencyKey, StudentReport } from '@/lib/model';
import { studentRadarData } from '@/lib/student-profile';

const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 1 });
const formatNum = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : numberFormat.format(value);
export interface PeriodEvolutionPoint {
  period: string;
  score: number | null;
  attendance: number | null;
}

export default function StudentProfileCharts({
  report,
  periodPoints,
  selectedPeriods = [],
  availablePeriods = [],
  periodReports = {},
  onTogglePeriod = () => {},
  useProfileGrade,
  passingScore,
  mode,
}: {
  report: StudentReport;
  periodPoints: PeriodEvolutionPoint[];
  selectedPeriods?: string[];
  availablePeriods?: string[];
  periodReports?: Record<string, StudentReport>;
  onTogglePeriod?: (period: string) => void;
  useProfileGrade: boolean;
  passingScore: number;
  mode: 'docente' | 'padres' | 'direccion';
}) {
  const showBenchmark = mode !== 'padres' && Boolean(report.courseBenchmark);
  const radarPoints = studentRadarData(
    report,
    useProfileGrade,
    showBenchmark ? report.courseBenchmark : null,
  );
  const observedRadarPoints = radarPoints.filter((point) => point.hasStudentData);
  const canDrawRadar = observedRadarPoints.length >= 3;

  const benchCompMap = new Map(
    (report.courseBenchmark?.competencies ?? []).map((item) => [item.key, item.averagePercentage]),
  );
  const competencyBars = report.competencies
    .filter(
      (comp) => comp.graded > 0 && typeof (comp.observedPercentage ?? comp.percentage) === 'number',
    )
    .map((comp) => ({
      name: comp.label.replace(/^Competencia\s+/i, ''),
      estudiante: comp.observedPercentage ?? comp.percentage ?? 0,
      curso: showBenchmark ? (benchCompMap.get(comp.key) ?? null) : null,
    }));

  const benchCatMap = new Map(
    (report.courseBenchmark?.categories ?? []).map((item) => [item.key, item.averagePoints]),
  );
  const categoryBars = report.categories
    .filter((cat) => typeof cat.points === 'number' && cat.weight > 0)
    .map((cat) => ({
      name: cat.label,
      estudiante:
        cat.points !== null && cat.weight > 0
          ? Math.round((cat.points / cat.weight) * 1000) / 10
          : 0,
      curso:
        showBenchmark &&
        benchCatMap.get(cat.key) !== null &&
        benchCatMap.get(cat.key) !== undefined &&
        cat.weight > 0
          ? Math.round(((benchCatMap.get(cat.key) ?? 0) / cat.weight) * 1000) / 10
          : null,
    }));
  const barData = competencyBars.length > 0 ? competencyBars : categoryBars;
  const barTitle =
    competencyBars.length > 0
      ? `Dominio por competencia · ${report.plan.period}`
      : `Avance por categoría (%) · ${report.plan.period}`;

  const selectedTrend = useMemo(
    () => periodPoints.filter((point) => selectedPeriods.includes(point.period)),
    [periodPoints, selectedPeriods],
  );
  const [selectedCompetency, setSelectedCompetency] = useState<CompetencyKey | ''>(
    report.competencies[0]?.key ?? '',
  );
  useEffect(() => {
    if (!report.competencies.some((item) => item.key === selectedCompetency)) {
      setSelectedCompetency(report.competencies[0]?.key ?? '');
    }
  }, [report.competencies, selectedCompetency]);
  const competencyTrend = useMemo(() => {
    const current = report.competencies.find((item) => item.key === selectedCompetency);
    return selectedTrend.map((point) => {
      const periodReport =
        periodReports[point.period] ?? (point.period === report.plan.period ? report : undefined);
      const entry = periodReport?.competencies.find((item) => item.key === selectedCompetency);
      return {
        period: point.period,
        logro: entry && entry.graded > 0 ? (entry.observedPercentage ?? entry.percentage) : null,
        label: current?.label ?? entry?.label ?? selectedCompetency,
      };
    });
  }, [periodReports, report, selectedCompetency, selectedTrend]);
  const hasPeriodEvolution =
    selectedTrend.length > 1 &&
    selectedTrend.some((point) => point.score !== null || point.attendance !== null);
  const hasCompetencyTrend =
    selectedPeriods.length > 1 && competencyTrend.some((point) => point.logro !== null);

  return (
    <div className="student-charts-stack">
      <div className="student-charts-grid">
        <section className="panel student-chart-card" aria-labelledby="profile-radar-title">
          <div className="student-chart-header">
            <div>
              <h2 id="profile-radar-title">
                {mode === 'padres' ? 'Perfil integral de progreso' : 'Perfil del estudiante'}
              </h2>
              <p className="muted">
                {showBenchmark
                  ? 'Escala 0–100 comparada con el promedio anónimo del curso.'
                  : 'Equilibrio en escala de 0 a 100 durante el período.'}
              </p>
            </div>
          </div>
          {canDrawRadar ? (
            <div
              className="chart-box student-chart-box"
              role="img"
              aria-label="Gráfico radar del perfil del estudiante"
            >
              <ResponsiveContainer width="100%" height={270}>
                <RadarChart data={observedRadarPoints} outerRadius="72%">
                  <PolarGrid stroke="#d5dce5" />
                  <PolarAngleAxis dataKey="axis" tick={{ fontSize: 11 }} />
                  <PolarRadiusAxis angle={30} domain={[0, 100]} tick={{ fontSize: 10 }} />
                  <Tooltip formatter={(value) => [`${formatNum(Number(value))} %`]} />
                  <Legend />
                  <Radar
                    name={report.student.name.split(' ')[0] || 'Estudiante'}
                    dataKey="student"
                    stroke="#17776d"
                    fill="#17776d"
                    fillOpacity={0.28}
                    strokeWidth={2.5}
                  />
                  {showBenchmark && (
                    <Radar
                      name="Promedio del curso"
                      dataKey="course"
                      stroke="#b57614"
                      fill="#b57614"
                      fillOpacity={0.08}
                      strokeWidth={2}
                      strokeDasharray="4 4"
                    />
                  )}
                </RadarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted student-chart-empty">
              El perfil visual aparecerá cuando haya datos observados en al menos tres dimensiones.
            </p>
          )}
        </section>

        {availablePeriods.length > 1 && (
          <section
            className="panel student-chart-card student-period-compare"
            aria-labelledby="profile-evolution-title"
          >
            <div className="student-chart-header">
              <div>
                <h2 id="profile-evolution-title">Comparar períodos</h2>
                <p className="muted">
                  Elige dos o más períodos para ver cómo cambió la nota y la asistencia.
                </p>
              </div>
            </div>
            <div
              className="period-compare-options no-print"
              role="group"
              aria-label="Períodos para comparar"
            >
              {availablePeriods.map((period) => (
                <button
                  key={period}
                  type="button"
                  className={selectedPeriods.includes(period) ? 'active' : ''}
                  aria-pressed={selectedPeriods.includes(period)}
                  onClick={() => onTogglePeriod(period)}
                >
                  {period}
                </button>
              ))}
            </div>
            {selectedPeriods.length < 2 ? (
              <p className="muted student-chart-empty">
                Selecciona al menos dos períodos para mostrar la evolución.
              </p>
            ) : hasPeriodEvolution ? (
              <div
                className="chart-box student-chart-box"
                role="img"
                aria-label="Evolución de calificaciones y asistencia por período"
              >
                <ResponsiveContainer width="100%" height={270}>
                  <ComposedChart
                    data={selectedTrend}
                    margin={{ top: 12, right: 16, left: -8, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip
                      formatter={(value, name) => [
                        value === null || value === undefined
                          ? 'Pendiente'
                          : `${formatNum(Number(value))}${String(name).includes('Asistencia') ? ' %' : ' / 100'}`,
                        name,
                      ]}
                    />
                    <Legend />
                    <Bar
                      dataKey="score"
                      name="Nota del período"
                      fill="#17776d"
                      radius={[6, 6, 0, 0]}
                      barSize={32}
                    />
                    <Line
                      type="monotone"
                      dataKey="attendance"
                      name="Asistencia (%)"
                      stroke="#3977b7"
                      strokeWidth={2.5}
                      dot={{ r: 4 }}
                      connectNulls
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="muted student-chart-empty">
                Aún no hay calificaciones ni asistencias registradas en los períodos seleccionados.
              </p>
            )}
          </section>
        )}

        {selectedPeriods.length > 1 && report.competencies.length > 0 && (
          <section
            className="panel student-chart-card"
            aria-labelledby="profile-competency-trend-title"
          >
            <div className="student-chart-header">
              <div>
                <h2 id="profile-competency-trend-title">Desarrollo de competencias</h2>
                <p className="muted">
                  Compara el logro observado de una competencia en los períodos elegidos.
                </p>
              </div>
              <label className="field student-competency-picker">
                Competencia
                <select
                  value={selectedCompetency}
                  onChange={(event) => setSelectedCompetency(event.target.value as CompetencyKey)}
                >
                  {report.competencies.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {hasCompetencyTrend ? (
              <div
                className="chart-box student-chart-box"
                role="img"
                aria-label="Desarrollo de competencia por período"
              >
                <ResponsiveContainer width="100%" height={230}>
                  <LineChart
                    data={competencyTrend}
                    margin={{ top: 10, right: 16, left: -8, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip
                      formatter={(value) => [
                        value === null || value === undefined
                          ? 'Sin evidencia'
                          : `${formatNum(Number(value))} %`,
                        'Logro observado',
                      ]}
                    />
                    <Line
                      type="monotone"
                      dataKey="logro"
                      name="Logro observado (%)"
                      stroke="#17776d"
                      strokeWidth={2.5}
                      dot={{ r: 4 }}
                      connectNulls={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="muted student-chart-empty">
                No hay evidencias suficientes de esta competencia en los períodos seleccionados.
              </p>
            )}
          </section>
        )}
      </div>

      <div className="student-charts-grid">
        <section className="panel student-chart-card" aria-labelledby="profile-bars-title">
          <div className="student-chart-header">
            <div>
              <h2 id="profile-bars-title">{barTitle}</h2>
              <p className="muted">
                Porcentaje alcanzado frente al corte de aprobación ({passingScore} %)
                {showBenchmark ? ' y la media del curso.' : '.'}
              </p>
            </div>
          </div>
          {barData.length > 0 ? (
            <div
              className="chart-box student-chart-box"
              role="img"
              aria-label="Barras de desempeño por competencia o categoría"
            >
              <ResponsiveContainer width="100%" height={Math.max(220, barData.length * 42)}>
                <BarChart
                  data={barData}
                  layout="vertical"
                  margin={{ top: 8, right: 20, left: 6, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" width={132} tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(value) => [`${formatNum(Number(value))} %`]} />
                  <Legend />
                  <ReferenceLine x={passingScore} stroke="#c9564b" strokeDasharray="3 3" />
                  <Bar
                    dataKey="estudiante"
                    name="Estudiante (%)"
                    fill="#17776d"
                    radius={[0, 5, 5, 0]}
                    barSize={16}
                  />
                  {showBenchmark && (
                    <Bar
                      dataKey="curso"
                      name="Promedio curso (%)"
                      fill="#cbd5e1"
                      radius={[0, 5, 5, 0]}
                      barSize={12}
                    />
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted student-chart-empty">
              Todavía no hay competencias ni categorías evaluadas en este período.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
