'use client';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { ApiError, apiGet, apiPost, currentYear, forgetSeen, viewPath } from './client';
import { changeSeen, forgetOfflineCopy } from './offline-copy';
import {
  Outbox,
  SendError,
  differences,
  storageKeys,
  withOwnChanges,
  type CaptureAction,
  type CaptureInput,
  type CaptureView,
  type Difference,
  type OutboxState,
  type OwnChange,
  type PendingSave,
  type QueuedReceipt,
} from './outbox';

/** Une la cola de guardados (`outbox.ts`) con la red, las pestañas y las pantallas. */

const SEND_TIMEOUT = 25_000;
const RELOAD = 'registro:recargar';
const CONFLICTS = ['REVISION_CONFLICT', 'ASSESSMENT_REVISION_CONFLICT', 'ATTENDANCE_REQUIRED'];
const NOTHING: OutboxState = { items: [], sending: false, waitingFor: null };

let outbox: Outbox | null = null;
/** Envía ya lo pendiente; termina cuando se envió o cuando hay que esperar la conexión. */
let sendNow: () => Promise<void> = async () => undefined;
const outboxChanged = new Set<() => void>();
/**
 * Guardados que el servidor aceptó en esta visita. Una consulta que salió antes que ellos, o lo
 * último que se vio antes de perder el internet, todavía no los incluye.
 */
const confirmed: (OwnChange & { target: string })[] = [];

/** Errores en los que repetir más tarde lo mismo puede funcionar. */
function worthRetrying(error: unknown) {
  if (error instanceof DOMException) return error.name === 'TimeoutError';
  return (
    error instanceof ApiError &&
    ([0, 401, 408, 429].includes(error.status) || error.status >= 500 || error.code === 'BUSY')
  );
}
type Entry = Pick<PendingSave, 'action' | 'input' | 'target' | 'label' | 'year'>;
/** La consulta que muestra la clase o actividad que modifica un guardado. */
function viewOf({
  action,
  input,
}: Pick<Entry, 'action' | 'input'>): [string, Record<string, string | number>] {
  const course = { courseId: String(input.courseId) };
  const period = String(input.period);
  switch (action) {
    case 'grades':
      return ['grades', { activityId: String(input.activityId) }];
    case 'quick-grade-cells':
      return ['quick-grades', { ...course, period }];
    case 'period-sheet-cells':
      return ['period-sheet', { ...course, period }];
    default:
      return ['attendance', { ...course, date: String(input.date), block: Number(input.block) }];
  }
}
async function post(entry: Entry) {
  const receipt = await apiPost<QueuedReceipt>(entry.action, entry.input, {
    year: entry.year,
    signal: AbortSignal.timeout(SEND_TIMEOUT),
  });
  // Solo cuenta como guardado lo que el servidor confirmó con este mismo identificador.
  if (receipt?.requestId !== entry.input.requestId)
    throw new ApiError(502, 'El servidor no confirmó el guardado.');
  const change = { ...entry, confirmed: true, revision: receipt.revision };
  confirmed.push(change);
  if (confirmed.length > 400) confirmed.shift();
  // Si la página se cierra y se abre sin internet, también debe verse lo que se acaba de guardar.
  changeSeen(viewPath(...viewOf(entry), entry.year), (view) =>
    withOwnChanges(view as CaptureView, [change]),
  );
  return receipt;
}
/** Lo que este equipo guardó de una clase o actividad, enviado o no, en orden. */
export const ownChanges = (target: string): OwnChange[] => [
  ...confirmed.filter((item) => item.target === target),
  ...(outbox?.pendingFor(target) ?? []),
];
/** La revisión más reciente: la que se consultó o la que dejó después un guardado de este equipo. */
export const latestRevision = (target: string, seen: number, batchId?: string) =>
  Math.max(
    seen,
    ...confirmed
      .filter((item) => item.target === target && item.input.batchId === batchId)
      .map((item) => item.revision ?? 0),
  );
async function send(item: PendingSave) {
  try {
    await post(item);
  } catch (error) {
    const failed = error instanceof ApiError ? error : null;
    throw new SendError(failed?.message ?? 'No hay conexión con el servidor.', {
      // Un error interno que se repite no se arregla esperando y detendría lo que viene detrás.
      retry: worthRetrying(error) && !(failed?.status === 500 && item.attempts > 3),
      login: failed?.status === 401,
      conflict: CONFLICTS.includes(failed?.code ?? ''),
    });
  }
}

/** Abre la cola de esta cuenta y la envía cuando hay conexión. Devuelve cómo detenerla. */
export function startOutbox(account: string) {
  confirmed.length = 0;
  const prefix = `registro-pendiente:${account}:`;
  const current = new Outbox({ storage: localStorage, prefix, send });
  let timer: number | undefined;
  let failures = 0;
  let running: Promise<void> | null = null;
  let askedAgain = false;
  const attempt = async () => {
    window.clearTimeout(timer);
    // Sin red no se intenta: al volver la conexión, el navegador avisa con el evento `online`.
    if (!navigator.onLine) return;
    // Si hay varias pestañas abiertas, envía una sola.
    await (navigator.locks
      ? navigator.locks.request(prefix, { ifAvailable: true }, (lock) =>
          lock ? current.flush() : undefined,
        )
      : current.flush());
    if (outbox !== current) return;
    current.refresh();
    const left = current.snapshot().items.some((item) => !item.problem);
    failures = left ? failures + 1 : 0;
    if (left) timer = window.setTimeout(attempt, Math.min(60_000, 5_000 * 2 ** (failures - 1)));
  };
  const wake = () => {
    failures = 0;
    // La conexión pudo volver mientras fallaba el intento anterior: al terminar, prueba otra vez.
    if (running) askedAgain = true;
    running ??= (async () => {
      try {
        do {
          askedAgain = false;
          await attempt();
        } while (askedAgain);
      } finally {
        running = null;
      }
    })();
    return running;
  };
  const visible = () => {
    if (document.visibilityState === 'visible') void wake();
  };
  const changed = (event: StorageEvent) => {
    if (!event.key || event.key.startsWith(prefix)) current.refresh();
  };
  outbox = current;
  sendNow = wake;
  for (const listener of outboxChanged) listener();
  window.addEventListener('online', wake);
  window.addEventListener('storage', changed);
  document.addEventListener('visibilitychange', visible);
  void wake();
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('online', wake);
    window.removeEventListener('storage', changed);
    document.removeEventListener('visibilitychange', visible);
    if (outbox !== current) return;
    outbox = null;
    sendNow = async () => undefined;
  };
}

/**
 * Guarda asistencia, valoración o notas. Si no se llega al servidor, el guardado queda en la cola de
 * este equipo y se devuelve un comprobante con `queued`.
 */
export async function saveCapture(
  action: CaptureAction,
  input: CaptureInput,
  about: { target: string; label: string },
): Promise<QueuedReceipt> {
  const entry: Entry = { action, input, ...about, year: currentYear() };
  if (outbox && (!navigator.onLine || outbox.pendingFor(about.target).length)) {
    const receipt = outbox.add(entry, false);
    void sendNow();
    return receipt;
  }
  try {
    return await post(entry);
  } catch (error) {
    if (!outbox || !worthRetrying(error)) throw error;
    let receipt: QueuedReceipt;
    try {
      receipt = outbox.add(entry, true);
    } catch {
      // Sin espacio en el navegador: se informa el error original y el borrador sigue en pantalla.
      throw error;
    }
    window.setTimeout(() => void sendNow(), 5_000);
    return receipt;
  }
}

/** Lo que tiene ahora el servidor de la clase o actividad que modifica un pendiente. */
async function serverView(item: PendingSave) {
  // Las consultas usan el año de la pestaña; lo pendiente de otro año se resuelve en ese año.
  if (item.year !== currentYear())
    throw new Error('Abre el año escolar de este guardado para compararlo.');
  return apiGet<CaptureView>(...viewOf(item));
}
export async function compareWithServer(target: string): Promise<Difference[]> {
  const items = outbox?.pendingFor(target) ?? [];
  return items.length ? differences(await serverView(items[0]!), items) : [];
}

/** Decide qué hacer con lo que el servidor no aceptó de una clase o actividad. */
export async function resolvePending(target: string, choice: 'mine' | 'server' | 'retry') {
  const [first] = outbox?.pendingFor(target) ?? [];
  if (!outbox || !first) return;
  if (choice === 'server') outbox.discard(target);
  else if (choice === 'retry') outbox.retry(target);
  else {
    outbox.rebase(target, await serverView(first), () => crypto.randomUUID());
  }
  await sendNow();
  window.dispatchEvent(new CustomEvent(RELOAD, { detail: target }));
}
export const sendPending = () => void sendNow();

/**
 * Datos del servidor con lo que guardó este equipo. Se calcula al cargarlos y no en cada envío: la
 * pantalla abierta ya muestra lo que escribió el docente.
 */
export function useWithPending<T>(
  remote: { data?: T; reload: () => void },
  target: string,
  merge: (data: T, items: readonly OwnChange[]) => T,
) {
  const latest = useRef({ merge, reload: remote.reload });
  latest.current = { merge, reload: remote.reload };
  useEffect(() => {
    const reload = (event: Event) => {
      if ((event as CustomEvent<string>).detail === target) latest.current.reload();
    };
    window.addEventListener(RELOAD, reload);
    return () => window.removeEventListener(RELOAD, reload);
  }, [target]);
  const { data } = remote;
  return useMemo(() => data && latest.current.merge(data, ownChanges(target)), [data, target]);
}

export function useOutbox(): OutboxState {
  return useSyncExternalStore(
    (listener) => {
      let stop = outbox?.subscribe(listener);
      const restart = () => {
        stop?.();
        stop = outbox?.subscribe(listener);
        listener();
      };
      outboxChanged.add(restart);
      return () => {
        stop?.();
        outboxChanged.delete(restart);
      };
    },
    () => outbox?.snapshot() ?? NOTHING,
    () => NOTHING,
  );
}
export function useOnline() {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener('online', listener);
      window.addEventListener('offline', listener);
      return () => {
        window.removeEventListener('online', listener);
        window.removeEventListener('offline', listener);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

/**
 * Prepara el cierre de sesión: intenta enviar lo pendiente y devuelve cuántos guardados se perderían.
 * Al salir no debe quedar nada de los estudiantes en un equipo que usan otras personas.
 */
export async function pendingBeforeSignOut() {
  if (outbox?.snapshot().items.length)
    await Promise.race([sendNow(), new Promise((resolve) => setTimeout(resolve, 8_000))]);
  return outbox?.snapshot().items.length ?? 0;
}
export async function forgetLocalWork() {
  outbox?.clear();
  confirmed.length = 0;
  forgetSeen();
  try {
    for (const key of storageKeys(localStorage))
      if (
        /^(attendance|attendance-mode|daily-assessment|grades|notas-sueltas|period-sheet-notes):/.test(
          key,
        )
      )
        localStorage.removeItem(key);
  } catch {
    /* sin almacenamiento */
  }
  await forgetOfflineCopy().catch(() => undefined);
}
