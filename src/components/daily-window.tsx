'use client';

import { useEffect, useState } from 'react';
import { CalendarRange } from 'lucide-react';
import { apiPost, errorText, useRemote } from '@/lib/client';

/**
 * Rango de fechas en que cuentan la participación y la conducta diarias de un período.
 * Vacío significa que cuentan todas las clases del período.
 */
export default function DailyWindowControl({
  courseId,
  period,
  onSaved,
}: {
  courseId: string;
  period: string;
  onSaved: () => void;
}) {
  const remote = useRemote<{ from: string | null; to: string | null }>('daily-window', {
    courseId,
    period,
  });
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setFrom(remote.data?.from ?? '');
    setTo(remote.data?.to ?? '');
  }, [remote.data]);
  useEffect(() => {
    setMessage('');
    setError('');
  }, [courseId, period]);
  const dirty = from !== (remote.data?.from ?? '') || to !== (remote.data?.to ?? '');

  async function save(nextFrom: string, nextTo: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiPost('save-daily-window', {
        courseId,
        period,
        from: nextFrom || null,
        to: nextTo || null,
      });
      await remote.refresh();
      setMessage(
        nextFrom || nextTo
          ? 'Rango guardado. La nota del período ya lo toma en cuenta.'
          : 'Sin rango: cuentan todas las clases del período.',
      );
      onSaved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="daily-window">
      <CalendarRange size={18} aria-hidden="true" />
      <strong>Participación y conducta de {period}</strong>
      <span className="muted">cuentan las clases</span>
      <label>
        desde
        <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
      </label>
      <label>
        hasta
        <input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
      </label>
      <button
        type="button"
        className="button primary"
        disabled={busy || !dirty}
        onClick={() => save(from, to)}
      >
        Guardar rango
      </button>
      {(remote.data?.from || remote.data?.to) && (
        <button type="button" className="button secondary" disabled={busy} onClick={() => save('', '')}>
          Todo el período
        </button>
      )}
      {message && <small role="status">{message}</small>}
      {error && (
        <small role="alert" className="daily-window-error">
          {error}
        </small>
      )}
    </div>
  );
}
