'use client';

import { useState } from 'react';
import { apiPost, errorText, useRemote } from '@/lib/client';
import type { AccountList, AccountSummary } from '@/lib/model';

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
  const remote = useRemote<AccountList>('admin-accounts');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<AccountList | null>(null);
  const [searching, setSearching] = useState(false);
  const [until, setUntil] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const accounts = (found ?? remote.data)?.accounts ?? [];
  const counts = remote.data?.totals ?? { paid: 0, free: 0, expired: 0 };

  async function search(text: string) {
    setError('');
    if (!text.trim()) {
      setFound(null);
      return;
    }
    setSearching(true);
    try {
      setFound(await apiPost<AccountList>('find-accounts', { query: text }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSearching(false);
    }
  }

  async function save(item: AccountSummary, status: 'free' | 'paid') {
    setBusy(item.ownerId);
    setError('');
    setMessage('');
    try {
      const paidUntil = status === 'paid' ? until[item.ownerId] || inOneYear(today) : null;
      await apiPost<AccountList>('set-account-plan', {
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
      if (found) await search(query);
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
            completo y elige hasta cuándo dura. Por privacidad, solo se muestra una parte del
            correo.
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
      <form
        className="accounts-admin-search"
        onSubmit={(e) => {
          e.preventDefault();
          void search(query);
        }}
      >
        <label htmlFor="accounts-admin-query">
          Buscar cliente: escribe su correo completo o su nombre
        </label>
        <div>
          <input
            id="accounts-admin-query"
            type="search"
            autoComplete="off"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!e.target.value.trim()) setFound(null);
            }}
          />
          <button type="submit" className="button secondary" disabled={searching}>
            Buscar
          </button>
          {found && (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                setQuery('');
                setFound(null);
              }}
            >
              Ver todas
            </button>
          )}
        </div>
      </form>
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
                    {!item.started && <small>Aún no abre el registro</small>}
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
