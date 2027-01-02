'use client';
import { yearUrl } from '@/lib/client';

import { useEffect, useState, type FormEvent } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  ClipboardCopy,
  Eye,
  FileCheck2,
  KeyRound,
  LoaderCircle,
  Mail,
  Printer,
  RefreshCw,
  ShieldCheck,
  UserRoundCheck,
  X,
} from 'lucide-react';
import type { CourseExecutiveReport, DocumentVerification } from '@/lib/model';
import DocumentVerifier from './document-verifier';
import ScreenBoundary from './screen-boundary';

const ExecutiveReportView = dynamic(
  () => import('./executive-report').then((mod) => ({ default: mod.ExecutiveReportView })),
  {
    loading: () => (
      <p className="loading-state" role="status">
        <LoaderCircle className="spin" size={18} />
        Cargando gráficos del reporte final…
      </p>
    ),
  },
);

type OutgoingAccess = { id: string; email: string; claimed: boolean; expiresAt: string };
type IncomingAccess = { id: string; label: string; expiresAt: string };
type AccessList = { outgoing: OutgoingAccess[]; incoming: IncomingAccess[] };
type SharedCourses = { courses: { id: string; code: string; name: string }[]; periods: string[] };
type SharedLedger = {
  columns: string[];
  rows: { number: number; name: string; values: (string | number | null)[] }[];
  months?: string[];
  month?: string;
};
type ReadView = 'grades' | 'attendance' | 'executive';

async function api<T>(
  query?: Record<string, string>,
  input?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const params = new URLSearchParams(query);
  const response = await fetch(yearUrl('/api/supervision' + (params.size ? '?' + params : '')), {
    method: input === undefined ? 'GET' : 'POST',
    headers: input === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: input === undefined ? undefined : JSON.stringify(input),
    cache: 'no-store',
    signal,
  });
  const body = (await response.json().catch(() => null)) as { data?: T; error?: string } | null;
  if (!response.ok)
    throw new Error(body?.error || 'No se pudo completar la solicitud. Inténtalo de nuevo.');
  if (!body || !('data' in body)) throw new Error('El servidor no devolvió una respuesta válida.');
  return body.data as T;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'No se pudo conectar. Inténtalo de nuevo.';
}

function expires(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Vigencia no disponible';
  return new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function monthLabel(value: string) {
  if (!/^\d{4}-\d{2}$/.test(value)) return value;
  const [year, month] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('es-DO', { month: 'long', year: 'numeric' }).format(
    new Date(year, month - 1, 1),
  );
}

function Loading({ children }: { children: string }) {
  return (
    <p className="loading-state" role="status">
      <LoaderCircle className="spin" size={18} />
      {children}
    </p>
  );
}

export default function Supervision({ email }: { email: string }) {
  const [data, setData] = useState<AccessList>();
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [claimCode, setClaimCode] = useState('');
  const [issued, setIssued] = useState<{ email: string; code: string } | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [claimBusy, setClaimBusy] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [claimError, setClaimError] = useState('');
  const [claimMessage, setClaimMessage] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [revokeId, setRevokeId] = useState('');
  const [revoking, setRevoking] = useState('');
  const [revokeError, setRevokeError] = useState('');
  const [revokeMessage, setRevokeMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError('');
    api<AccessList>(undefined, undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setSelected((current) =>
          result.incoming.some((access) => access.id === current)
            ? current
            : result.incoming[0]?.id || '',
        );
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setData(undefined);
          setListError(errorMessage(error));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [refresh]);

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inviteBusy) return;
    setInviteError('');
    setIssued(null);
    setCopyMessage('');
    setInviteBusy(true);
    const recipient = inviteEmail.trim();
    try {
      const result = await api<{ code: string }>(undefined, { action: 'invite', email: recipient });
      setIssued({ email: recipient, code: result.code });
      setInviteEmail('');
      setRefresh((current) => current + 1);
    } catch (error) {
      setInviteError(errorMessage(error));
    } finally {
      setInviteBusy(false);
    }
  }

  async function claim(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (claimBusy) return;
    setClaimBusy(true);
    setClaimError('');
    setClaimMessage('');
    try {
      await api(undefined, { action: 'claim', code: claimCode.trim() });
      setClaimCode('');
      setClaimMessage(
        'Acceso vinculado a tu cuenta. Selecciona el registro compartido para consultarlo.',
      );
      setRefresh((current) => current + 1);
    } catch (error) {
      setClaimError(errorMessage(error));
    } finally {
      setClaimBusy(false);
    }
  }

  async function revoke(id: string) {
    if (revoking) return;
    setRevoking(id);
    setRevokeError('');
    setRevokeMessage('');
    try {
      await api(undefined, { action: 'revoke', id });
      setRevokeId('');
      if (issued?.email === data?.outgoing.find((access) => access.id === id)?.email)
        setIssued(null);
      setRevokeMessage('Se revocó el permiso de consulta.');
      setRefresh((current) => current + 1);
    } catch (error) {
      setRevokeError(errorMessage(error));
    } finally {
      setRevoking('');
    }
  }

  async function copyCode() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      setCopyMessage('Código copiado.');
    } catch {
      setCopyMessage('No se pudo copiar automáticamente. Selecciona el código y cópialo.');
    }
  }

  const incoming = data?.incoming.find((access) => access.id === selected);
  return (
    <div className="supervision-page">
      <div className="toolbar" style={{ justifyContent: 'space-between', marginBottom: 24 }}>
        <Link href="/" className="text-button">
          <ArrowLeft size={16} /> Volver a mi registro
        </Link>
        {email && (
          <span className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
            {email}
          </span>
        )}
      </div>
      <header className="section-heading">
        <div>
          <p className="eyebrow">Coordinación y acompañamiento</p>
          <h1>Supervisión del registro</h1>
          <p className="muted">
            Comparte la consulta de tu registro o accede al que otro docente te haya autorizado.
          </p>
        </div>
        <button
          type="button"
          className="button secondary"
          disabled={loading}
          onClick={() => setRefresh((current) => current + 1)}
        >
          <RefreshCw size={16} className={loading ? 'spin' : ''} /> Actualizar accesos
        </button>
      </header>
      <div className="notice">
        <Eye size={19} />
        <span>
          <strong>Permiso de solo lectura.</strong> La supervisión permite consultar asistencia y
          calificaciones. Cambiar los filtros de esta página no modifica los registros del docente.
        </span>
      </div>

      <section className="panel account-password-card" aria-labelledby="claim-access-title">
        <div className="account-panel-heading">
          <div>
            <p className="eyebrow">Recibir acceso</p>
            <h2 id="claim-access-title">Canjear un código</h2>
            <p className="muted">
              Usa la cuenta del correo al que se dirigió la invitación. Puedes hacerlo aunque aún no
              tengas cursos propios.
            </p>
          </div>
          <KeyRound size={22} aria-hidden="true" />
        </div>
        <form className="account-password-form" onSubmit={claim}>
          <label>
            Código de invitación
            <input
              type="text"
              value={claimCode}
              onChange={(event) => setClaimCode(event.target.value)}
              maxLength={300}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              disabled={claimBusy}
            />
          </label>
          <div className="account-form-footer">
            <p>El código se canjea con tu sesión actual.</p>
            <button
              className="button primary"
              type="submit"
              disabled={claimBusy || !claimCode.trim()}
            >
              {claimBusy ? (
                <LoaderCircle size={16} className="spin" />
              ) : (
                <UserRoundCheck size={16} />
              )}{' '}
              {claimBusy ? 'Vinculando…' : 'Canjear código'}
            </button>
          </div>
          {claimError && (
            <div className="notice warning" role="alert">
              {claimError}
            </div>
          )}
          {claimMessage && (
            <div className="notice success" role="status">
              <Check size={16} />
              <span>{claimMessage}</span>
            </div>
          )}
        </form>
      </section>

      <section style={{ margin: '28px 0' }} aria-labelledby="received-access-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Registros compartidos conmigo</p>
            <h2 id="received-access-title">Consultar registros</h2>
          </div>
          <span className="pill">
            <Eye size={14} /> Solo lectura
          </span>
        </div>
        {loading ? (
          <Loading>Cargando accesos…</Loading>
        ) : listError ? (
          <div className="notice warning" role="alert">
            <span>{listError}</span>
            <button
              className="text-button"
              type="button"
              onClick={() => setRefresh((current) => current + 1)}
            >
              Reintentar
            </button>
          </div>
        ) : data?.incoming.length ? (
          <>
            <div className="panel account-password-card" style={{ marginBottom: 16 }}>
              <label>
                Registro autorizado
                <select value={selected} onChange={(event) => setSelected(event.target.value)}>
                  {data.incoming.map((access) => (
                    <option value={access.id} key={access.id}>
                      {access.label}
                    </option>
                  ))}
                </select>
              </label>
              {incoming && (
                <p className="muted" style={{ marginTop: 8, fontSize: 11 }}>
                  Vigente hasta {expires(incoming.expiresAt)}. El docente puede revocar este
                  permiso.
                </p>
              )}
            </div>
            {incoming && <SharedRecord key={incoming.id} access={incoming} />}
          </>
        ) : (
          <div className="panel empty-state">
            <Eye size={28} />
            <h3>Aún no tienes registros compartidos</h3>
            <p>
              Canjea el código de un docente para consultar sus cursos, asistencia y calificaciones.
            </p>
          </div>
        )}
      </section>

      <section className="panel account-password-card" aria-labelledby="verify-document-title">
        <div className="account-panel-heading">
          <div>
            <p className="eyebrow">Actas de cierre</p>
            <h2 id="verify-document-title">Verificar un acta recibida</h2>
            <p className="muted">
              Comprueba si el archivo .md que te entregó un docente es igual al que emitió el
              sistema.
            </p>
          </div>
          <FileCheck2 size={22} aria-hidden="true" />
        </div>
        <DocumentVerifier
          verify={(content) => api<DocumentVerification>(undefined, { action: 'verify', content })}
        />
      </section>

      <section className="panel account-password-card" aria-labelledby="invite-access-title">
        <div className="account-panel-heading">
          <div>
            <p className="eyebrow">Compartir mi registro</p>
            <h2 id="invite-access-title">Autorizar a una persona</h2>
            <p className="muted">Indica el correo de la cuenta que podrá consultar tu registro.</p>
          </div>
          <Mail size={22} aria-hidden="true" />
        </div>
        <form className="account-password-form" onSubmit={invite}>
          <label>
            Correo de la persona supervisora
            <input
              type="email"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              maxLength={254}
              autoComplete="email"
              required
              disabled={inviteBusy}
            />
          </label>
          <div className="account-form-footer">
            <p>
              <ShieldCheck size={16} /> Tú conservas el control del acceso.
            </p>
            <button
              className="button primary"
              type="submit"
              disabled={inviteBusy || !inviteEmail.trim()}
            >
              {inviteBusy && <LoaderCircle size={16} className="spin" />}
              {inviteBusy ? 'Generando…' : 'Generar invitación'}
            </button>
          </div>
          {inviteError && (
            <div className="notice warning" role="alert">
              {inviteError}
            </div>
          )}
        </form>
        {issued && (
          <div className="notice success" style={{ display: 'block', marginTop: 18 }} role="status">
            <p>
              <strong>Invitación para {issued.email}</strong>
            </p>
            <p>
              Comparte este código con esa persona. Deberá iniciar sesión con ese correo y canjearlo
              en Supervisión.
            </p>
            <label style={{ marginTop: 12 }}>
              Código generado
              <input
                readOnly
                value={issued.code}
                autoComplete="off"
                aria-label="Código generado para compartir"
                className="mono"
                onFocus={(event) => event.target.select()}
              />
            </label>
            <div className="toolbar" style={{ marginTop: 10 }}>
              <button type="button" className="button secondary" onClick={copyCode}>
                <ClipboardCopy size={15} /> Copiar código
              </button>
              <span>{copyMessage}</span>
            </div>
            <p style={{ marginTop: 10 }}>
              El código se muestra aquí al generarlo. La vigencia del permiso aparece en la lista
              siguiente.
            </p>
          </div>
        )}
        <div style={{ marginTop: 24 }}>
          <h3 style={{ marginBottom: 12 }}>Permisos que he dado</h3>
          {revokeError && (
            <div className="notice warning" role="alert">
              {revokeError}
            </div>
          )}
          {revokeMessage && (
            <div className="notice success" role="status">
              {revokeMessage}
            </div>
          )}
          {loading ? (
            <Loading>Cargando permisos…</Loading>
          ) : listError ? (
            <p className="muted">
              No se pudo cargar la lista. Actualiza los accesos para revisarla.
            </p>
          ) : data?.outgoing.length ? (
            <div className="table-wrap">
              <table className="data-table">
                <caption className="sr-only">Personas autorizadas a consultar mi registro</caption>
                <thead>
                  <tr>
                    <th scope="col">Correo</th>
                    <th scope="col">Estado</th>
                    <th scope="col">Vigencia</th>
                    <th scope="col">Permiso</th>
                  </tr>
                </thead>
                <tbody>
                  {data.outgoing.map((access) => (
                    <tr key={access.id}>
                      <td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                        {access.email}
                      </td>
                      <td>
                        <span className="pill">{access.claimed ? 'Vinculado' : 'Sin canjear'}</span>
                      </td>
                      <td>Hasta {expires(access.expiresAt)}</td>
                      <td>
                        {revokeId === access.id ? (
                          <div className="toolbar">
                            <span style={{ fontSize: 11 }}>¿Revocar la consulta?</span>
                            <button
                              type="button"
                              className="button secondary"
                              disabled={Boolean(revoking)}
                              onClick={() => void revoke(access.id)}
                            >
                              {revoking === access.id ? 'Revocando…' : 'Sí, revocar'}
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(revoking)}
                              onClick={() => setRevokeId('')}
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="text-button"
                            disabled={Boolean(revoking)}
                            aria-label={'Revocar acceso de ' + access.email}
                            onClick={() => {
                              setRevokeId(access.id);
                              setRevokeError('');
                            }}
                          >
                            <X size={14} /> Revocar
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No has autorizado a ninguna persona.</p>
          )}
        </div>
      </section>
    </div>
  );
}

function SharedRecord({ access }: { access: IncomingAccess }) {
  const [meta, setMeta] = useState<SharedCourses>();
  const [courseId, setCourseId] = useState('');
  const [period, setPeriod] = useState('');
  const [view, setView] = useState<ReadView>('grades');
  const [month, setMonth] = useState('');
  const [knownMonths, setKnownMonths] = useState<string[]>([]);
  const [ledger, setLedger] = useState<SharedLedger>();
  const [executive, setExecutive] = useState<CourseExecutiveReport>();
  const [metaLoading, setMetaLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [metaError, setMetaError] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setMeta(undefined);
    setLedger(undefined);
    setExecutive(undefined);
    setMetaError('');
    setMetaLoading(true);
    api<SharedCourses>({ id: access.id }, undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setMeta(result);
        setCourseId(result.courses[0]?.id || '');
        setPeriod(result.periods[0] || '');
        setMonth('');
        setKnownMonths([]);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setMetaError(errorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetaLoading(false);
      });
    return () => controller.abort();
  }, [access.id, reload]);

  useEffect(() => {
    if (metaLoading || !meta || !courseId || !period) return;
    const controller = new AbortController();
    setLedger(undefined);
    setExecutive(undefined);
    setError('');
    setLoading(true);
    const query: Record<string, string> = { id: access.id, courseId, view };
    if (view === 'grades') query.period = period === 'ANUAL' ? meta.periods[0] || 'P2' : period;
    else if (view === 'executive') query.period = period;
    else if (month) query.month = month;

    if (view === 'executive') {
      api<CourseExecutiveReport>(query, undefined, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setExecutive(result);
        })
        .catch((reason) => {
          if (!controller.signal.aborted) setError(errorMessage(reason));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    } else {
      api<SharedLedger>(query, undefined, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          setLedger(result);
          if (view === 'attendance' && result.months) setKnownMonths(result.months);
        })
        .catch((reason) => {
          if (!controller.signal.aborted) setError(errorMessage(reason));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }
    return () => controller.abort();
  }, [access.id, meta, metaLoading, courseId, period, view, month]);

  function changeCourse(value: string) {
    setLedger(undefined);
    setExecutive(undefined);
    setCourseId(value);
    setMonth('');
    setKnownMonths([]);
  }
  function changePeriod(value: string) {
    setLedger(undefined);
    setExecutive(undefined);
    setPeriod(value);
  }

  if (metaLoading) return <Loading>Cargando cursos autorizados…</Loading>;
  if (metaError)
    return (
      <div className="notice warning" role="alert">
        <span>{metaError}</span>
        <button
          className="text-button"
          type="button"
          onClick={() => setReload((value) => value + 1)}
        >
          Reintentar
        </button>
      </div>
    );
  if (!meta?.courses.length || !meta.periods.length)
    return (
      <div className="panel empty-state">
        <h3>Sin registros disponibles</h3>
        <p>Este registro todavía no tiene cursos o períodos que puedas consultar.</p>
      </div>
    );

  const activeCourse = meta.courses.find((course) => course.id === courseId);
  const months = [...new Set(knownMonths)].sort();
  const context =
    view === 'grades'
      ? period === 'ANUAL'
        ? meta.periods[0] || ''
        : period
      : view === 'executive'
        ? period === 'ANUAL'
          ? 'Consolidado anual (P1–P4)'
          : period
        : ledger?.month
          ? monthLabel(ledger.month)
          : '';
  return (
    <section className="panel" aria-labelledby="shared-record-title">
      <div className="table-toolbar" style={{ flexWrap: 'wrap' }}>
        <div>
          <h3 id="shared-record-title">{access.label}</h3>
          <p className="muted" style={{ marginTop: 5, fontSize: 11 }}>
            Consulta autorizada, hasta {expires(access.expiresAt)}
          </p>
        </div>
        <div className="toolbar">
          <label>
            Curso
            <select value={courseId} onChange={(event) => changeCourse(event.target.value)}>
              {meta.courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.code}, {course.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Consultar
            <select
              value={view}
              onChange={(event) => {
                setLedger(undefined);
                setExecutive(undefined);
                const nextView = event.target.value as ReadView;
                if (nextView === 'grades' && period === 'ANUAL') {
                  setPeriod(meta.periods[0] || 'P2');
                }
                setView(nextView);
              }}
            >
              <option value="grades">Calificaciones</option>
              <option value="attendance">Asistencia</option>
              <option value="executive">Reporte final con gráficos</option>
            </select>
          </label>
          {(view === 'grades' || view === 'executive') && (
            <label>
              Período
              <select value={period} onChange={(event) => changePeriod(event.target.value)}>
                {view === 'executive' && <option value="ANUAL">Consolidado anual (P1–P4)</option>}
                {meta.periods.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          )}
          {view === 'executive' && executive && (
            <button
              type="button"
              className="button secondary no-print"
              onClick={() => window.print()}
            >
              <Printer size={15} /> Imprimir
            </button>
          )}
          {view === 'attendance' && months.length > 0 && (
            <label>
              Mes
              <select
                value={month}
                onChange={(event) => {
                  setLedger(undefined);
                  setMonth(event.target.value);
                }}
              >
                <option value="">Más reciente con clases</option>
                {months.map((value) => (
                  <option key={value} value={value}>
                    {monthLabel(value)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      <p className="muted" style={{ padding: '12px 24px', fontSize: 12 }}>
        Curso {activeCourse?.code}
        {context ? ', ' + context : ''}
      </p>
      {loading ? (
        <Loading>
          {view === 'grades'
            ? 'Cargando calificaciones…'
            : view === 'executive'
              ? 'Cargando reporte final…'
              : 'Cargando asistencia…'}
        </Loading>
      ) : error ? (
        <div className="notice warning" role="alert" style={{ margin: 16 }}>
          <span>{error}</span>
          <button
            className="text-button"
            type="button"
            onClick={() => setReload((value) => value + 1)}
          >
            Reintentar
          </button>
        </div>
      ) : view === 'executive' && executive ? (
        <div style={{ padding: '0 16px 20px' }}>
          <ScreenBoundary>
            <ExecutiveReportView report={executive} readOnly />
          </ScreenBoundary>
        </div>
      ) : ledger ? (
        <div
          className="table-wrap"
          tabIndex={0}
          role="region"
          aria-label={
            'Tabla de ' +
            (view === 'grades' ? 'calificaciones' : 'asistencia') +
            ' de ' +
            activeCourse?.code
          }
        >
          <table className="data-table">
            <caption className="sr-only">
              {view === 'grades' ? 'Calificaciones' : 'Asistencia'} de {activeCourse?.code}
              {context ? ', ' + context : ''}
            </caption>
            <thead>
              <tr>
                <th scope="col">N.º</th>
                <th scope="col">Estudiante</th>
                {ledger.columns.map((column, index) => (
                  <th scope="col" key={index}>
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ledger.rows.length ? (
                ledger.rows.map((row, index) => (
                  <tr key={row.number + ':' + index}>
                    <td>{row.number}</td>
                    <th
                      scope="row"
                      style={{ fontWeight: 500, background: 'transparent', color: 'inherit' }}
                    >
                      {row.name}
                    </th>
                    {ledger.columns.map((_, column) => (
                      <td key={column}>
                        {row.values[column] ?? <span className="pending-label">Pendiente</span>}
                      </td>
                    ))}
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={ledger.columns.length + 2}>
                    <p style={{ padding: 16, textAlign: 'center' }}>
                      No hay registros para los filtros seleccionados.
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
