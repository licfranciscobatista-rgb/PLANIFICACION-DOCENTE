'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { shortCompetency, type CompetencyKey, type StudentReport } from '@/lib/model';
import { plural } from '@/lib/plural';
import { LEVEL_NAMES, levelCode } from '@/lib/profile-grade';

const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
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
  passingScore,
  mode,
  words = false,
}: {
  report: StudentReport;
  periodPoints: PeriodEvolutionPoint[];
  selectedPeriods?: string[];
  availablePeriods?: string[];
  periodReports?: Record<string, StudentReport>;
  onTogglePeriod?: (period: string) => void;
  passingScore: number;
  mode: 'docente' | 'padres' | 'direccion';
  /** Un nivel sin nota numérica: se muestra Logrado, En proceso o Iniciado, sin cifras ni mínimo. */
  words?: boolean;
}) {
  const showBenchmark = mode !== 'padres' && Boolean(report.courseBenchmark);
  const level = (value: number) => LEVEL_NAMES[levelCode(value)];
  const benchCompMap = new Map(
    (report.courseBenchmark?.competencies ?? []).map((item) => [item.key, item.averagePercentage]),
  );
  const competencyBars = report.competencies
    .filter((comp) => comp.percentage !== null)
    .map((comp) => ({
      name: shortCompetency(comp.label),
      estudiante: comp.percentage ?? 0,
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
  const barData = competencyBars.length > 0 || words ? competencyBars : categoryBars;
  const barTitle =
    competencyBars.length > 0 || words
      ? `Dominio por competencia, ${report.plan.period}`
      : `Avance por categoría (%), ${report.plan.period}`;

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
        logro: entry?.percentage ?? null,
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
      <div
        className={`student-charts-grid student-profile-overview-grid${availablePeriods.length > 1 ? '' : ' student-profile-overview-single'}`}
      >
        <section
          className="panel student-chart-card student-domain-card"
          aria-labelledby="profile-bars-title"
        >
          <div className="student-chart-header">
            <div>
              <p className="eyebrow">SEGUIMIENTO, {report.plan.period}</p>
              <h2 id="profile-bars-title">{barTitle}</h2>
              <p className="muted">
                {words
                  ? 'Nivel observado en lo que ya se evaluó de cada competencia.'
                  : 'Nivel observado por criterio, en escala de 0 a 100.'}
              </p>
            </div>
            {barData.length > 0 && (
              <span className="student-domain-count">
                {plural(barData.length, competencyBars.length > 0 ? 'competencia' : 'categoría')}
              </span>
            )}
          </div>
          {barData.length > 0 ? (
            <div className="student-domain-list" aria-label={barTitle}>
              {barData.map((item) => {
                const value = Math.max(0, Math.min(100, item.estudiante));
                const benchmark = item.curso;
                return (
                  <div className="student-domain-row" key={item.name}>
                    <div className="student-domain-row-heading">
                      <strong>{item.name}</strong>
                      <span>{words ? level(value) : `${formatNum(item.estudiante)}%`}</span>
                    </div>
                    <div
                      className="student-domain-track"
                      role="meter"
                      aria-label={`${item.name}: logro del estudiante`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(value)}
                      aria-valuetext={
                        words ? level(value) : `${formatNum(item.estudiante)} por ciento`
                      }
                    >
                      <span style={{ width: `${value}%` }} />
                      {!words && (
                        <i
                          className="student-domain-threshold"
                          style={{ left: `${Math.max(0, Math.min(100, passingScore))}%` }}
                          aria-hidden="true"
                        />
                      )}
                      {showBenchmark && benchmark !== null && (
                        <i
                          className="student-domain-benchmark"
                          style={{ left: `${Math.max(0, Math.min(100, benchmark))}%` }}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    {showBenchmark && benchmark !== null && (
                      <small>Promedio del curso: {formatNum(benchmark)}%</small>
                    )}
                  </div>
                );
              })}
              <div className="student-domain-legend" aria-label="Referencias de las barras">
                <span>
                  <i className="student-domain-legend-achieved" /> Logro observado
                </span>
                {!words && (
                  <span>
                    <i className="student-domain-legend-threshold" /> Corte de aprobación,{' '}
                    {passingScore}%
                  </span>
                )}
                {showBenchmark && (
                  <span>
                    <i className="student-domain-legend-benchmark" /> Promedio del curso
                  </span>
                )}
              </div>
            </div>
          ) : (
            <p className="student-profile-empty-progress">
              <strong>Aún no hay evidencias en este período.</strong>
              Las barras aparecerán cuando se registren calificaciones por competencia o categoría.
            </p>
          )}
        </section>

        {availablePeriods.length > 1 && (
          <section
            className={`panel student-chart-card student-period-compare${hasPeriodEvolution ? '' : ' no-print'}`}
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
            ) : hasPeriodEvolution && words ? (
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Períodos elegidos">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Período</th>
                      <th scope="col">Valoración</th>
                      <th scope="col">Asistencia</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedTrend.map((point) => (
                      <tr key={point.period}>
                        <th scope="row">{point.period}</th>
                        <td>{point.score === null ? 'Pendiente' : level(point.score)}</td>
                        <td>
                          {point.attendance === null
                            ? 'Sin clases'
                            : `${formatNum(point.attendance)} %`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
            className="panel student-chart-card student-competency-period-card"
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
                    <YAxis
                      domain={[0, 100]}
                      tick={{ fontSize: 11 }}
                      {...(words
                        ? { ticks: [0, 50, 80], tickFormatter: (value) => levelCode(Number(value)) }
                        : {})}
                    />
                    <Tooltip
                      formatter={(value) => [
                        value === null || value === undefined
                          ? 'Sin evidencia'
                          : words
                            ? level(Number(value))
                            : `${formatNum(Number(value))} %`,
                        'Logro observado',
                      ]}
                    />
                    <Line
                      type="monotone"
                      dataKey="logro"
                      name={words ? 'Logro observado' : 'Logro observado (%)'}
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
    </div>
  );
}
