'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { Copy, LoaderCircle, Mail, MessageCircle } from 'lucide-react';
import { apiPost, errorText } from '@/lib/client';
import type { EarlyWarning, WarningKind } from '@/lib/early-warning';
import type { InterventionReceipt } from '@/lib/interventions';
import type { FollowupVisibility } from '@/lib/model';
import { FOLLOWUP_VISIBILITY_LABELS } from '@/lib/student-profile';
import Modal from './modal';

export type InterventionKind = 'citacion' | 'acuerdo';

const AGREEMENTS: Record<WarningKind, string> = {
  asistencia: 'Asistirá todos los días y la familia avisará cualquier ausencia.',
  evaluaciones: 'Repasará los temas de las últimas evaluaciones y entregará lo pendiente.',
  seguimiento: 'Se retoma el acuerdo anterior y se revisa si se cumplió.',
};

/** El siguiente día de clases, para no proponer un sábado ni un domingo. */
function nextSchoolDay(from: string, days: number) {
  const date = new Date(`${from}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

const spoken = (options: Intl.DateTimeFormatOptions, date: string) =>
  new Intl.DateTimeFormat('es-DO', { ...options, timeZone: 'UTC' }).format(new Date(date));
const longDay = (date: string) =>
  spoken({ weekday: 'long', day: 'numeric', month: 'long' }, `${date}T12:00:00Z`).replace(',', '');
const hour = (time: string) =>
  spoken({ hour: 'numeric', minute: '2-digit' }, `2026-01-01T${time}:00Z`);

/** Ya viene escrito con los motivos de la alerta: basta revisarlo y guardar. */
export default function InterventionDialog({
  kind,
  warning,
  today,
  close,
  onSaved,
}: {
  kind: InterventionKind;
  warning: Pick<EarlyWarning, 'courseId' | 'courseCode' | 'studentId' | 'name' | 'signals'>;
  today: string;
  close: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const summons = kind === 'citacion';
  const [date, setDate] = useState(() => nextSchoolDay(today, summons ? 2 : 7));
  const [time, setTime] = useState('08:00');
  const [notes, setNotes] = useState(() =>
    warning.signals.map((signal) => (summons ? signal.text : AGREEMENTS[signal.kind])).join('\n'),
  );
  const [visibility, setVisibility] = useState<FollowupVisibility>('todos');
  const [ownMessage, setOwnMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<InterventionReceipt | null>(null);
  const [copied, setCopied] = useState(false);
  const message =
    ownMessage ??
    `Estimada familia de ${warning.name}:\n\nLe citamos a una reunión el ${date ? longDay(date) : '___'}` +
      ` a las ${time ? hour(time) : '___'} en el centro, para conversar sobre su proceso en ` +
      `${warning.courseCode} y acordar cómo apoyarle.\n\nPor favor confirme su asistencia.`;
  const input = useMemo(
    () => ({
      requestId: crypto.randomUUID(),
      courseId: warning.courseId,
      studentId: warning.studentId,
      kind,
      date,
      ...(summons ? { time, message } : {}),
      notes,
      visibility,
    }),
    [warning.courseId, warning.studentId, kind, date, summons, time, message, notes, visibility],
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const receipt = await apiPost<InterventionReceipt>('register-intervention', input);
      await onSaved();
      setSaved(receipt);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const title = summons
    ? `Citar a la familia de ${warning.name}`
    : `Acuerdo con la familia de ${warning.name}`;
  if (saved) {
    const text = saved.message && `${saved.message.subject}\n\n${saved.message.body}`;
    return (
      <Modal title={title} close={close}>
        <p role="status" className="notice success">
          Quedó en Observaciones: {saved.followup.title}
        </p>
        {text && <p>El mensaje está como borrador en Comunicación con familias. Envíalo ahora:</p>}
        {text && (
          <div className="family-share">
            <a
              className="button primary"
              href={`https://wa.me/?text=${encodeURIComponent(text)}`}
              target="_blank"
              rel="noreferrer"
            >
              <MessageCircle size={16} aria-hidden="true" /> Abrir en WhatsApp
            </a>
            <a
              className="button secondary"
              href={`mailto:?subject=${encodeURIComponent(saved.message!.subject)}&body=${encodeURIComponent(saved.message!.body)}`}
            >
              <Mail size={16} aria-hidden="true" /> Abrir en correo
            </a>
            <button
              type="button"
              className="button secondary"
              onClick={() =>
                navigator.clipboard.writeText(text).then(
                  () => setCopied(true),
                  () => setError('El navegador no permitió copiar.'),
                )
              }
            >
              <Copy size={16} aria-hidden="true" /> {copied ? 'Texto copiado' : 'Copiar texto'}
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </Modal>
    );
  }
  return (
    <Modal title={title} close={close} busy={busy}>
      <form className="handover-form" onSubmit={submit}>
        <div className="form-grid">
          <label>
            {summons ? 'Día de la reunión' : 'Se revisa el'}
            <input
              type="date"
              required
              min={today}
              value={date}
              disabled={busy}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          {summons && (
            <label>
              Hora
              <input
                type="time"
                required
                value={time}
                disabled={busy}
                onChange={(event) => setTime(event.target.value)}
              />
            </label>
          )}
          <label>
            Quién lo ve
            <select
              value={visibility}
              disabled={busy}
              onChange={(event) => setVisibility(event.target.value as FollowupVisibility)}
            >
              {Object.entries(FOLLOWUP_VISIBILITY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          {summons ? 'Motivo' : 'Lo acordado'}
          <textarea
            required
            rows={3}
            maxLength={4000}
            value={notes}
            disabled={busy}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
        {summons && (
          <label>
            Mensaje para la familia
            <textarea
              required
              rows={7}
              maxLength={6000}
              value={message}
              disabled={busy}
              onChange={(event) => setOwnMessage(event.target.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="notice warning">
            {error}
          </p>
        )}
        <button type="submit" className="button primary" disabled={busy}>
          {busy && <LoaderCircle size={16} className="spin" aria-hidden="true" />}
          {summons ? 'Guardar citación' : 'Guardar acuerdo'}
        </button>
      </form>
    </Modal>
  );
}
