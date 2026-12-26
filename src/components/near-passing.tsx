'use client';

import { useState } from 'react';
import { Check, HandHeart } from 'lucide-react';
import { ApiError, apiPost, errorText } from '@/lib/client';
import { FINAL_STAGE_LABELS, type NearPassingStudent } from '@/lib/recovery';

type Choice = NonNullable<NearPassingStudent['choice']>;
const fmt = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const outcome = (status: string) =>
  status.startsWith('Pasa') ? `p${status.slice(1)}` : `su situación será «${status}»`;

/**
 * Notas finales a un paso del mínimo. El programa solo avisa: muestra los datos, no recomienda nada
 * y las dos opciones pesan igual. Decide el docente, que conoce a cada estudiante.
 */
export default function NearPassingPanel({
  students,
  blocked = '',
  showCourse = false,
  visible = Infinity,
  onDecided,
  onOpenStudent,
}: {
  students: NearPassingStudent[];
  /** Por qué no se puede decidir ahora mismo. */
  blocked?: string;
  showCourse?: boolean;
  /** Cuántos se ven antes de «Ver todos». */
  visible?: number;
  /** `changed` avisa que la nota ya no era la que estaba en pantalla. */
  onDecided: (changed: boolean) => void | Promise<void>;
  onOpenStudent?: (courseId: string, studentId: string) => void;
}) {
  const [saved, setSaved] = useState<Record<string, NearPassingStudent>>({});
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [expanded, setExpanded] = useState(false);
  if (!students.length && !error) return null;
  // Lo recién decidido se ve sin esperar a que se vuelva a calcular el curso.
  const current = students.map((item) => {
    const mine = saved[item.studentId];
    const newer = mine && (item.decidedAt ?? '') < (mine.decidedAt ?? '');
    return newer && mine.stage === item.stage && mine.exact === item.exact ? mine : item;
  });
  const undecided = current.filter((item) => !item.choice).length;

  async function decide(item: NearPassingStudent, choice: Choice) {
    if (saving || item.choice === choice) return;
    setSaving(item.studentId);
    setError('');
    setMessage('');
    let changed = false;
    try {
      const { courseId, studentId, stage, exact } = item;
      const result = await apiPost<NearPassingStudent>('decide-final-grade', {
        courseId,
        studentId,
        stage,
        exact,
        choice,
      });
      setSaved((all) => ({ ...all, [studentId]: result }));
      setMessage(
        choice === 'raised'
          ? `${item.name} queda con ${fmt.format(item.passingScore)}. El registro conserva su nota exacta.`
          : `${item.name} queda con ${fmt.format(item.exact)}.`,
      );
    } catch (cause) {
      changed = cause instanceof ApiError && cause.code === 'FINAL_GRADE_CHANGED';
      setError(errorText(cause));
    }
    // Hasta que la pantalla se ponga al día no se envía otra decisión.
    await Promise.resolve(onDecided(changed)).catch(() => undefined);
    setSaving('');
  }

  return (
    <section className="panel near-passing" aria-labelledby="near-passing-title">
      <div className="near-passing-heading">
        <HandHeart size={18} aria-hidden="true" />
        <div>
          <h2 id="near-passing-title">A un paso de aprobar</h2>
          <p>
            El programa solo avisa: no cambia ninguna nota. Tú conoces a cada estudiante y decides
            si la elevas o la dejas como está.{' '}
            {undecided > 0 && (
              <strong>
                {undecided === 1 ? 'Falta 1 decisión.' : `Faltan ${undecided} decisiones.`}
              </strong>
            )}
          </p>
        </div>
      </div>
      {blocked && <p className="near-passing-note">{blocked}</p>}
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      <p className="sr-only" role="status">
        {message}
      </p>
      <ul className="warning-list">
        {(expanded ? current : current.slice(0, visible)).map((item) => (
          <li key={`${item.courseId}:${item.studentId}`}>
            <div className="warning-who">
              {onOpenStudent ? (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => onOpenStudent(item.courseId, item.studentId)}
                >
                  {item.name}
                </button>
              ) : (
                <strong>{item.name}</strong>
              )}
              {showCourse && <span className="muted">{item.courseCode}</span>}
            </div>
            <div className="near-passing-facts">
              <p>
                {item.stage === 'CF' && !item.yearEnded
                  ? 'Lleva en el año'
                  : `Terminó ${FINAL_STAGE_LABELS[item.stage]} con`}{' '}
                <strong>{fmt.format(item.exact)}</strong>. El mínimo es{' '}
                {fmt.format(item.passingScore)}.
              </p>
              <p className="muted">
                {item.periods
                  .map(
                    ({ period, score }) => `${period} ${score === null ? '—' : fmt.format(score)}`,
                  )
                  .join(' · ')}
                {item.attendancePercent !== null &&
                  ` · Asistencia ${fmt.format(item.attendancePercent)} %`}
              </p>
              <p className="muted">
                {item.choice === 'raised'
                  ? `Quedó en ${fmt.format(item.passingScore)} por tu decisión; el acta dirá que la exacta era ${fmt.format(item.exact)}.`
                  : `Si queda en ${fmt.format(item.exact)}, ${outcome(item.ifKept)}.`}
              </p>
            </div>
            <div
              className="near-passing-choice"
              role="group"
              aria-label={`Decisión sobre la nota de ${item.name}`}
            >
              {(['raised', 'kept'] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="button secondary compact"
                  aria-pressed={item.choice === choice}
                  aria-busy={saving === item.studentId || undefined}
                  disabled={Boolean(blocked)}
                  onClick={() => void decide(item, choice)}
                >
                  {item.choice === choice && <Check size={15} aria-hidden="true" />}
                  {choice === 'raised'
                    ? `Elevar a ${fmt.format(item.passingScore)}`
                    : `Dejar en ${fmt.format(item.exact)}`}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {current.length > visible && (
        <div className="attendance-risk-actions">
          <button
            type="button"
            className="button secondary"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Ver menos' : `Ver los ${current.length}`}
          </button>
        </div>
      )}
      {current.some((item) => !item.yearEnded) && (
        <p className="near-passing-note">
          P4 todavía no termina. Si la nota cambia después, tendrás que decidir otra vez.
        </p>
      )}
    </section>
  );
}
