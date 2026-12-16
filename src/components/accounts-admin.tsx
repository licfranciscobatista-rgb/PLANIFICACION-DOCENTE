'use client';

import { useMemo, useState } from 'react';
import { apiPost, errorText, useRemote } from '@/lib/client';
import type { AccountSummary } from '@/lib/model';

const STATUS_LABEL: Record<AccountSummary['status'], string> = {
  paid: 'Pagada',
  free: 'Gratuita',
  expired: 'Vencida',
};

function inOneYear(today: string) {
  const date = new Date(today + 'T12:00:00Z');
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  return date.toISOString().slice(0, 10);
}

/** Cuentas del registro: el administrador activa o retira el plan completo. */
export default function AccountsAdmin({
  today,
  onChange,
}: {
  today: string;
  onChange?: () => void;
}) {
  const remote = useRemote<AccountSummary[]>('admin-accounts');
  const [query, setQuery] = useState('');
  const [until, setUntil] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const accounts = useMemo(() => {
    const text = query.trim().toLowerCase();
    const list = remote.data ?? [];
    return text
      ? list.filter((item) => (item.email + ' ' + item.name).toLowerCase().includes(text))
      : list;
  }, [remote.data, query]);

  const counts = useMemo(() => {
    const list = remote.data ?? [];
    return {
      paid: list.filter((item) => item.status === 'paid').length,
      free: list.filter((item) => item.status === 'free').length,
      expired: list.filter((item) => item.status === 'expired').length,
    };
  }, [remote.data]);

  async function save(item: AccountSummary, status: 'free' | 'paid') {
    setBusy(item.ownerId);
    setError('');
    setMessage('');
    try {
      const paidUntil = status === 'paid' ? until[item.ownerId] || inOneYear(today) : null;
      await apiPost<AccountSummary[]>('set-account-plan', {
        ownerId: item.ownerId,
        status,
        paidUntil,
      });
      const who = item.email || item.name || 'La cuenta';
      setMessage(
        status === 'paid'
          ? `${who} tiene el plan completo hasta ${paidUntil}.`
          : `${who} volvió a la cuenta gratuita.`,
      );
      remote.refresh();
      onChange?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="panel accounts-admin">
      <header className="accounts-admin-head">
        <div>
          <h2>Cuentas y pagos</h2>
          <p>
            La cuenta gratuita permite hasta 10 estudiantes. Al recibir un pago, activa el plan
            completo y elige hasta cuándo dura.
          </p>
        </div>
        <dl className="accounts-admin-counts">
          <div>
            <dt>Pagadas</dt>
            <dd>{counts.paid}</dd>
          </div>
          <div>
            <dt>Gratuitas</dt>
            <dd>{counts.free}</dd>
          </div>
          <div>
            <dt>Vencidas</dt>
            <dd>{counts.expired}</dd>
          </div>
        </dl>
      </header>
      <label className="accounts-admin-search">
        Buscar por correo o nombre
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {message && (
        <p className="screen-notice" role="status">
          {message}
        </p>
      )}
      {(error || remote.error) && (
        <p className="screen-error" role="alert">
          {error || remote.error}
        </p>
      )}
      {remote.loading && !remote.data ? (
        <p>Cargando cuentas…</p>
      ) : (
        <div className="table-wrap">
          <table className="accounts-admin-table">
            <thead>
              <tr>
                <th>Cuenta</th>
                <th>Creada</th>
                <th>Estudiantes</th>
                <th>Plan</th>
                <th>Pagada hasta</th>
                <th>Acción</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((item) => (
                <tr key={item.ownerId}>
                  <td>
                    <strong>{item.email || 'Sin correo todavía'}</strong>
                    {item.name && <small>{item.name}</small>}
                  </td>
                  <td>{item.createdAt}</td>
                  <td>
                    {item.students}
                    {item.studentLimit !== null && ` de ${item.studentLimit}`}
                  </td>
                  <td>
                    <span className={'account-status ' + item.status}>
                      {STATUS_LABEL[item.status]}
                    </span>
                  </td>
                  <td>
                    <input
                      type="date"
                      aria-label={'Pagada hasta, ' + (item.email || item.name || 'cuenta')}
                      value={until[item.ownerId] ?? item.paidUntil ?? inOneYear(today)}
                      onChange={(e) =>
                        setUntil((current) => ({ ...current, [item.ownerId]: e.target.value }))
                      }
                    />
                  </td>
                  <td className="accounts-admin-actions">
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy === item.ownerId}
                      onClick={() => save(item, 'paid')}
                    >
                      {item.status === 'paid' ? 'Actualizar fecha' : 'Activar plan completo'}
                    </button>
                    {item.status !== 'free' && (
                      <button
                        type="button"
                        className="button secondary"
                        disabled={busy === item.ownerId}
                        onClick={() => save(item, 'free')}
                      >
                        Pasar a gratuita
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!accounts.length && (
                <tr>
                  <td colSpan={6}>No hay cuentas que coincidan.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
