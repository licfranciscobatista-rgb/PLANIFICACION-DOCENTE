'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  CalendarClock,
  Check,
  ClipboardCopy,
  TrendingDown,
} from 'lucide-react';
import {
  computeReteachingAnalytics,
  type ClassroomAnalyticsInput,
  type ClassroomAnalyticsReport,
  type ReteachingPriority,
} from '@/lib/classroom-analytics';
import { plural } from '@/lib/plural';

function priorityBadgeLabel(priority: ReteachingPriority): string {
  if (priority === 'urgente') return 'Prioridad urgente';
  if (priority === 'moderada') return 'Refuerzo moderado';
  return 'Logro estable';
}

export interface ReteachingInsightsProps {
  report?: ClassroomAnalyticsReport;
  input?: ClassroomAnalyticsInput;
}

/**
 * Panel desacoplado de Analítica Pedagógica de Reenseñanza e Incidencias con Hora Escolar.
 * Puede recibir un `report` precalculado o un `input` en memoria (0 consultas extra a Neon).
 */
export default function ReteachingInsightsPanel({ report, input }: ReteachingInsightsProps) {
  const [copied, setCopied] = useState(false);

  const analytics = useMemo(() => {
    if (report) return report;
    if (input) return computeReteachingAnalytics(input);
    return null;
  }, [report, input]);

  if (!analytics) {
    return (
      <section className="panel">
        <div className="empty-state compact">
          Selecciona un curso con calificaciones o asistencia para ver sugerencias de reenseñanza.
        </div>
      </section>
    );
  }

  const urgentCompetencies = analytics.competencyGaps.filter((c) => c.priority !== 'estable');
  const urgentIndicators = analytics.indicatorGaps.filter((i) => i.priority !== 'estable');
  const { attendanceCorrelation } = analytics;

  async function copyIncidentSummary() {
    try {
      await navigator.clipboard.writeText(analytics!.incidentMarkdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="panel" aria-label={`Diagnóstico de reenseñanza ${analytics.courseCode}`}>
      <div className="panel-head">
        <div>
          <p className="eyebrow">Diagnóstico de {analytics.period}</p>
          <h2>
            <BookOpenCheck size={18} /> Qué conviene volver a enseñar en {analytics.courseCode}
          </h2>
          <p className="muted">
            Calculado el {analytics.emittedTimestamp} con las notas guardadas.
          </p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            className="button secondary compact"
            onClick={() => void copyIncidentSummary()}
          >
            {copied ? <Check size={14} /> : <ClipboardCopy size={14} />}
            {copied ? 'Informe copiado (.md)' : 'Copiar diagnóstico (.md)'}
          </button>
        </div>
      </div>

      <div className="metrics compact">
        <div className="metric">
          <span>Competencias a reforzar</span>
          <strong>{urgentCompetencies.length}</strong>
          <small>de {analytics.competencyGaps.length} evaluadas</small>
        </div>
        <div className="metric">
          <span>Indicadores críticos</span>
          <strong>{urgentIndicators.length}</strong>
          <small>con alumnos bajo {analytics.passingScore} pts</small>
        </div>
        <div className="metric">
          <span>Faltan y van mal</span>
          <strong>{attendanceCorrelation.dualRiskStudents.length}</strong>
          <small>&lt;80 % asistencia y &lt;{analytics.passingScore} nota</small>
        </div>
        <div className="metric">
          <span>Clase con más ausencias</span>
          <strong>
            {attendanceCorrelation.hotspot
              ? `${attendanceCorrelation.hotspot.weekdayLabel} · B${attendanceCorrelation.hotspot.block}`
              : 'Ninguna'}
          </strong>
          <small>
            {attendanceCorrelation.hotspot
              ? `${attendanceCorrelation.hotspot.absenceRatePercent}% de inasistencia`
              : 'Ninguna clase destaca'}
          </small>
        </div>
      </div>

      <div style={{ marginTop: 16 }}>
        <h3>Competencias, de más a menos estudiantes bajo {analytics.passingScore}</h3>
        {analytics.competencyGaps.length > 0 ? (
          <div className="courses-overview-grid" style={{ marginTop: 10 }}>
            {analytics.competencyGaps.map((comp) => (
              <article key={comp.key} className="course-overview-card">
                <div className="course-overview-head">
                  <span className="course-code-badge">{comp.code}</span>
                  <span className="pill-badge">{priorityBadgeLabel(comp.priority)}</span>
                </div>
                <h4>{comp.label}</h4>
                <p className="muted-copy">
                  <strong>{comp.belowPassingPercent}%</strong> bajo el mínimo (
                  {comp.belowPassingCount} de {comp.evaluatedStudents}) · Promedio:{' '}
                  <strong>{comp.averageScore ?? '—'}</strong>
                </p>
                <p className="muted-copy">{comp.recommendation}</p>
              </article>
            ))}
          </div>
        ) : (
          <p className="muted-copy">Aún no hay actividades calificadas por competencia.</p>
        )}
      </div>

      {analytics.indicatorGaps.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <h3>
            <TrendingDown size={16} /> Indicadores y evidencias prioritarias para recuperación
          </h3>
          <div
            className="table-wrap"
            role="region"
            tabIndex={0}
            aria-label="Indicadores y evidencias prioritarias"
            style={{ marginTop: 8 }}
          >
            <table>
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Indicador / Evidencia</th>
                  <th>Bajo mínimo</th>
                  <th>Promedio</th>
                  <th>Acción sugerida</th>
                </tr>
              </thead>
              <tbody>
                {analytics.indicatorGaps.slice(0, 8).map((ind) => (
                  <tr key={ind.indicatorKey}>
                    <td>
                      <strong>{ind.code}</strong>
                    </td>
                    <td>{ind.label}</td>
                    <td>
                      {ind.belowPassingPercent}% ({ind.belowPassingCount}/{ind.evaluatedStudents})
                    </td>
                    <td>{ind.averagePercent !== null ? `${ind.averagePercent}%` : '—'}</td>
                    <td>{ind.suggestedAction}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(attendanceCorrelation.scoreGapPoints !== null ||
        attendanceCorrelation.dualRiskStudents.length > 0) && (
        <div style={{ marginTop: 18 }}>
          <h3>
            <AlertTriangle size={16} /> Impacto de inasistencia en las calificaciones
          </h3>
          {attendanceCorrelation.scoreGapPoints !== null && (
            <p className="muted-copy">
              Promedio con asistencia &ge;80 %:{' '}
              <strong>{attendanceCorrelation.avgScoreGoodAttendance}</strong> · Promedio con
              asistencia &lt;80 %: <strong>{attendanceCorrelation.avgScoreLowAttendance}</strong>{' '}
              (brecha de <strong>{attendanceCorrelation.scoreGapPoints} pts</strong>).
            </p>
          )}
          {attendanceCorrelation.dualRiskStudents.length > 0 && (
            <ul style={{ marginTop: 8 }}>
              {attendanceCorrelation.dualRiskStudents.map((st) => (
                <li key={st.studentId}>
                  <strong>
                    #{st.number} {st.name}
                  </strong>{' '}
                  — Nota: {st.averageScore} · Asistencia: {st.attendancePercent}%
                  {st.unresolvedIncidents > 0
                    ? ` · ${plural(st.unresolvedIncidents, 'seguimiento abierto', 'seguimientos abiertos')}`
                    : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div style={{ marginTop: 18 }}>
        <h3>
          <CalendarClock size={16} /> Bitácora de incidencias con bloque lectivo (
          {analytics.incidents.length})
        </h3>
        {analytics.incidents.length > 0 ? (
          <ul style={{ marginTop: 8 }}>
            {analytics.incidents.slice(0, 10).map((inc) => (
              <li key={inc.id}>
                <code>{inc.date}</code> · <strong>{inc.blockTimeRange}</strong> · {inc.studentName}:{' '}
                {inc.summary} ({inc.resolved ? 'Resuelta' : 'Pendiente'})
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted-copy">No se registran incidencias abiertas en este período.</p>
        )}
      </div>
    </section>
  );
}
