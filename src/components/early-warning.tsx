'use client';

import { useState } from 'react';
import { CalendarClock, Handshake, TriangleAlert } from 'lucide-react';
import { useRemote } from '@/lib/client';
import type { EarlyWarning } from '@/lib/early-warning';
import { RISK_LEVEL_META } from '@/lib/student-profile';
import InterventionDialog, { type InterventionKind } from './intervention-dialog';

const VISIBLE = 4;

/**
 * Aviso de Inicio: quién necesita atención, por qué, y los dos pasos que suelen seguir. Lo que ya
 * tiene una citación o un acuerdo reciente queda al final de su grupo.
 */
export default function EarlyWarningPanel({
  today,
  onOpenStudent,
  onOpenRegister,
  onOpenObservations,
}: {
  today: string;
  onOpenStudent: (courseId: string, studentId: string) => void;
  onOpenRegister: (courseId: string) => void;
  onOpenObservations: () => void;
}) {
  const remote = useRemote<EarlyWarning[]>('early-warnings');
  const [expanded, setExpanded] = useState(false);
  const [dialog, setDialog] = useState<{ warning: EarlyWarning; kind: InterventionKind } | null>(
    null,
  );
  const warnings = remote.data ?? [];
  if (!warnings.length && !dialog) return null;
  const urgent = warnings.filter((item) => item.level === 'apoyo_prioritario').length;
  const others = warnings.length - urgent;
  const registers = new Map(
    warnings
      .filter((item) => item.signals.some((signal) => signal.kind === 'asistencia'))
      .map((item) => [item.courseId, item.courseCode]),
  );
  return (
    <section
      className={`panel attendance-risk-panel attendance-risk-${urgent ? 'critica' : 'seguimiento'}`}
      aria-labelledby="early-warning-title"
    >
      <div className="attendance-risk-heading">
        <TriangleAlert size={18} aria-hidden="true" />
        <div>
          <h2 id="early-warning-title">Necesitan atención</h2>
          <p>
            {[urgent ? `${urgent} con prioridad` : '', others ? `${others} por vigilar` : '']
              .filter(Boolean)
              .join(' y ')}
            , según la asistencia, las últimas evaluaciones y los acuerdos sin cerrar.
          </p>
        </div>
      </div>
      <ul className="warning-list">
        {(expanded ? warnings : warnings.slice(0, VISIBLE)).map((item) => (
          <li key={item.studentId}>
            <div className="warning-who">
              <button
                type="button"
                className="text-button"
                onClick={() => onOpenStudent(item.courseId, item.studentId)}
              >
                {item.name}
              </button>
              <span className="muted">{item.courseCode}</span>
              <span className={`risk-pill risk-${item.level}`}>
                {RISK_LEVEL_META[item.level].shortLabel}
              </span>
            </div>
            <ul>
              {item.signals.map((signal) => (
                <li key={signal.kind}>{signal.text}</li>
              ))}
            </ul>
            {item.intervention && (
              <p className="warning-progress">En marcha: {item.intervention.title}</p>
            )}
            <div className="warning-actions">
              <button
                type="button"
                className="button secondary compact"
                aria-label={`Citar a la familia de ${item.name}`}
                onClick={() => setDialog({ warning: item, kind: 'citacion' })}
              >
                <CalendarClock size={15} aria-hidden="true" /> Citar a la familia
              </button>
              <button
                type="button"
                className="button secondary compact"
                aria-label={`Registrar un acuerdo con la familia de ${item.name}`}
                onClick={() => setDialog({ warning: item, kind: 'acuerdo' })}
              >
                <Handshake size={15} aria-hidden="true" /> Registrar acuerdo
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="attendance-risk-actions">
        {warnings.length > VISIBLE && (
          <button
            type="button"
            className="button secondary"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Ver menos' : `Ver los ${warnings.length}`}
          </button>
        )}
        {[...registers].map(([courseId, code]) => (
          <button
            key={courseId}
            type="button"
            className="button secondary"
            onClick={() => onOpenRegister(courseId)}
          >
            Asistencia de {code}
          </button>
        ))}
        {warnings.some(
          (item) =>
            item.intervention || item.signals.some((signal) => signal.kind === 'seguimiento'),
        ) && (
          <button type="button" className="button secondary" onClick={onOpenObservations}>
            Ver acuerdos y citaciones
          </button>
        )}
      </div>
      {dialog && (
        <InterventionDialog
          kind={dialog.kind}
          warning={dialog.warning}
          today={today}
          close={() => setDialog(null)}
          onSaved={() => remote.refresh()}
        />
      )}
    </section>
  );
}
