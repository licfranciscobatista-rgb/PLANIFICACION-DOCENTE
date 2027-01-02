'use client';

import { useEffect, useRef, useState } from 'react';
import { CloudAlert, CloudCheck, CloudOff, CloudUpload, LoaderCircle } from 'lucide-react';
import {
  compareWithServer,
  resolvePending,
  sendPending,
  useOnline,
  useOutbox,
} from '@/lib/capture-queue';
import { errorText } from '@/lib/client';
import { canReopen } from '@/lib/offline-copy';
import type { Difference, PendingSave } from '@/lib/outbox';
import { formatMoment } from '@/lib/school-clock';
import Modal from './modal';

const saves = (count: number) => (count === 1 ? '1 guardado' : `${count} guardados`);
/** Los guardados de una misma clase o actividad se deciden juntos. */
function byTarget(items: readonly PendingSave[]) {
  const groups = new Map<string, PendingSave[]>();
  for (const item of items) groups.set(item.target, [...(groups.get(item.target) ?? []), item]);
  return [...groups];
}

/**
 * Estado de los guardados de este equipo. No aparece cuando todo está al día: solo si falta
 * conexión, si hay algo por enviar o durante unos segundos después de enviarlo.
 */
export default function SyncStatus({ onSent }: { onSent: () => void }) {
  const { items, sending, waitingFor } = useOutbox();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [justSent, setJustSent] = useState(false);
  const sent = useRef(onSent);
  sent.current = onSent;
  const before = useRef(0);
  const problems = byTarget(items.filter((item) => item.problem)).length;
  const waiting = items.filter((item) => !item.problem).length;

  useEffect(() => {
    const finished = before.current > 0 && !items.length;
    before.current = items.length;
    if (!finished) return;
    sent.current();
    setJustSent(true);
    const timer = window.setTimeout(() => setJustSent(false), 6_000);
    return () => window.clearTimeout(timer);
  }, [items.length]);
  const [reopens, setReopens] = useState(true);
  useEffect(() => {
    if (!online) void canReopen().then(setReopens, () => setReopens(false));
  }, [online]);
  // Sin internet y sin copia en este equipo, una página cerrada no vuelve a abrir.
  const leaving = !online && !reopens && items.length > 0;
  useEffect(() => {
    if (!leaving) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [leaving]);

  if (online && !items.length && !justSent && !open) return null;
  const state = problems
    ? { kind: 'problem', icon: CloudAlert, text: `${saves(problems)} por revisar` }
    : waiting && waitingFor === 'login'
      ? { kind: 'problem', icon: CloudAlert, text: 'Inicia sesión para guardar' }
      : waiting && sending
        ? { kind: 'waiting', icon: CloudUpload, text: `Enviando ${saves(waiting)}…` }
        : waiting
          ? {
              kind: 'waiting',
              icon: CloudOff,
              text: `${saves(waiting)} pendiente${waiting === 1 ? '' : 's'} de sincronizar`,
            }
          : online
            ? { kind: 'done', icon: CloudCheck, text: 'Todo quedó guardado' }
            : { kind: 'waiting', icon: CloudOff, text: 'Sin conexión' };
  return (
    <>
      <div role="status">
        <button
          type="button"
          className={`sync-pill is-${state.kind}`}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
        >
          <state.icon size={16} aria-hidden="true" />
          {state.text}
        </button>
      </div>
      {open && (
        <PendingDialog
          items={items}
          online={online}
          reopens={reopens}
          needsLogin={waitingFor === 'login' && waiting > 0}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function PendingDialog({
  items,
  online,
  reopens,
  needsLogin,
  close,
}: {
  items: readonly PendingSave[];
  online: boolean;
  /** La página cerrada vuelve a abrir en este equipo aunque no haya internet. */
  reopens: boolean;
  needsLogin: boolean;
  close: () => void;
}) {
  const waiting = items.some((item) => !item.problem);
  return (
    <Modal title="Guardados de este equipo" close={close}>
      <p>
        {needsLogin
          ? 'Tu sesión terminó. Inicia sesión otra vez con la misma cuenta y lo pendiente se enviará solo.'
          : !online
            ? `No hay internet. Puedes seguir pasando lista y calificando: todo queda en este equipo y se envía solo cuando vuelva la conexión. ${reopens ? 'Si cierras la página, ábrela otra vez en este equipo para que se envíe.' : 'No cierres esta página hasta entonces.'}`
            : waiting
              ? 'Se enviarán solos. También puedes intentarlo ahora.'
              : items.length
                ? 'El servidor no aceptó estos guardados. Decide qué hacer con cada uno.'
                : 'No queda nada pendiente: todo está en el servidor.'}
      </p>
      {items.length > 0 && (
        <ul className="sync-list">
          {byTarget(items).map(([target, group]) => (
            <PendingGroup key={target} target={target} items={group} online={online} />
          ))}
        </ul>
      )}
      {needsLogin ? (
        <a className="button primary" href="/auth/sign-in">
          Iniciar sesión
        </a>
      ) : (
        waiting &&
        online && (
          <button type="button" className="button primary" onClick={sendPending}>
            Enviar ahora
          </button>
        )
      )}
    </Modal>
  );
}

function PendingGroup({
  target,
  items,
  online,
}: {
  target: string;
  items: PendingSave[];
  online: boolean;
}) {
  const problem = items.find((item) => item.problem)?.problem;
  const conflict = Boolean(problem?.conflict);
  const [changes, setChanges] = useState<Difference[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const last = items.at(-1)!;
  const labels = [...new Set(items.map((item) => item.label))].join(' · ');
  useEffect(() => {
    if (!conflict || !online) return;
    let current = true;
    setError('');
    compareWithServer(target)
      .then((found) => current && setChanges(found))
      .catch((cause) => current && setError(errorText(cause)));
    return () => {
      current = false;
    };
  }, [conflict, online, target, last.id]);
  async function decide(choice: 'mine' | 'server' | 'retry') {
    setBusy(true);
    setError('');
    try {
      await resolvePending(target, choice);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li>
      <strong>{labels}</strong>
      <small>Guardado en este equipo el {formatMoment(last.savedAt)}</small>
      {problem && !conflict && <p className="sync-problem">{problem.message}</p>}
      {conflict && (
        <p className="sync-problem">
          {changes && !changes.length
            ? 'Se cambió desde otro equipo, pero quedó igual que aquí.'
            : 'Se cambió desde otro equipo o pestaña después de abrirla aquí.'}
        </p>
      )}
      {conflict && changes === null && !error && online && (
        <small>
          <LoaderCircle className="spin" size={13} aria-hidden="true" /> Comparando las dos
          versiones…
        </small>
      )}
      {changes && changes.length > 0 && <Differences changes={changes} />}
      {error && (
        <p role="alert" className="sync-problem">
          {error}
        </p>
      )}
      {problem && (
        <div className="cycle-actions">
          {conflict && changes?.length === 0 ? (
            <button
              type="button"
              className="button primary compact"
              disabled={busy}
              onClick={() => void decide('server')}
            >
              Listo, quitar de pendientes
            </button>
          ) : (
            <>
              <button
                type="button"
                className="button primary compact"
                disabled={busy || !online || (conflict && !changes)}
                onClick={() => void decide(conflict ? 'mine' : 'retry')}
              >
                {conflict ? 'Guardar lo mío' : 'Intentar otra vez'}
              </button>
              <button
                type="button"
                className="button secondary compact"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`¿Descartar lo que escribiste en este equipo?\n\n${labels}`))
                    void decide('server');
                }}
              >
                {conflict ? 'Dejar lo del servidor' : 'Descartar'}
              </button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

const VISIBLE_CHANGES = 5;
function Differences({ changes }: { changes: Difference[] }) {
  return (
    <div className="table-wrap sync-changes">
      <table>
        <thead>
          <tr>
            <th scope="col">Qué cambia</th>
            <th scope="col">Lo mío</th>
            <th scope="col">En el servidor</th>
          </tr>
        </thead>
        <tbody>
          {changes.slice(0, VISIBLE_CHANGES).map((change) => (
            <tr key={change.name + change.field}>
              <th scope="row">
                {change.name || 'La clase'} <small>{change.field}</small>
              </th>
              <td>{change.mine}</td>
              <td>{change.server}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {changes.length > VISIBLE_CHANGES && (
        <p>
          y {changes.length - VISIBLE_CHANGES}{' '}
          {changes.length - VISIBLE_CHANGES === 1 ? 'cambio' : 'cambios'} más
        </p>
      )}
    </div>
  );
}
