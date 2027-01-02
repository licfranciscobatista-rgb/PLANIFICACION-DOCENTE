'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { keepSeen, readSeen } from './offline-copy';
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** `OFFLINE`: no se llegó al servidor. `SESSION`: hay que iniciar sesión otra vez. */
    public code?: string,
  ) {
    super(message);
  }
}
const aborted = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';
/** Sin red, o con el servidor o la base de datos caídos: más vale lo último que se vio. */
const unreachable = (error: unknown) =>
  error instanceof ApiError && [0, 502, 503, 504].includes(error.status);
async function request<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if (aborted(error)) throw error;
    throw new ApiError(
      0,
      'No hay conexión con el servidor. Revisa el internet e inténtalo otra vez.',
      'OFFLINE',
    );
  }
  // Con la sesión vencida, el servidor lleva a la página de acceso en lugar de responder datos.
  if (response.redirected && new URL(response.url).pathname.startsWith('/auth/'))
    throw new ApiError(
      401,
      'Tu sesión terminó. Inicia sesión otra vez para seguir; el borrador se conserva en este equipo.',
      'SESSION',
    );
  let body: { data?: T; error?: string; code?: string };
  try {
    body = await response.json();
  } catch (error) {
    if (aborted(error)) throw error;
    throw new ApiError(
      response.ok ? 502 : response.status,
      'El servidor no respondió como se esperaba. Inténtalo otra vez en un momento.',
      'UNAVAILABLE',
    );
  }
  if (!response.ok)
    throw new ApiError(
      response.status,
      body.error || 'No se pudo completar la operación.',
      body.code,
    );
  return body.data as T;
}
type Params = Record<string, string | number>;
/** Dirección de una consulta. La misma consulta da siempre la misma, aunque cambie el orden. */
export const viewPath = (action: string, params: Params, year = currentYear()) =>
  withYear(
    '/api/registro?' +
      new URLSearchParams([
        ['action', action],
        ...Object.entries(params)
          .map(([key, value]) => [key, String(value)])
          .sort(([a], [b]) => a!.localeCompare(b!)),
      ]),
    year,
  );
export async function apiGet<T>(action: string, params: Params = {}, signal?: AbortSignal) {
  return request<T>(viewPath(action, params), { cache: 'no-store', signal });
}
/** Guardados enviados desde que se abrió la página. Lo leído antes de uno puede haber cambiado. */
let saves = 0;
export async function apiPost<T>(
  action: string,
  input: unknown,
  options: { year?: string | null; signal?: AbortSignal } = {},
) {
  try {
    return await request<T>(
      'year' in options
        ? withYear('/api/registro', options.year ?? null)
        : yearUrl('/api/registro'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, input }),
        signal: options.signal,
      },
    );
  } finally {
    saves++;
  }
}

/** Envía un archivo a una ruta propia y devuelve su respuesta, con los mismos avisos de error. */
export const uploadForm = <T>(path: string, form: FormData) =>
  request<T>(yearUrl(path), { method: 'POST', body: form });

/**
 * Conserva los objetos que no cambiaron. Así una actualización silenciosa no reinicia los formularios
 * que dependen de ellos ni borra lo que se está escribiendo.
 */
export function keepUnchanged<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (typeof previous !== 'object' || typeof next !== 'object' || !previous || !next) return next;
  if (Array.isArray(previous) !== Array.isArray(next)) return next;
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const keys = Object.keys(after);
  let same = keys.length === Object.keys(before).length;
  const merged = (Array.isArray(next) ? [] : {}) as Record<string, unknown>;
  for (const key of keys) {
    merged[key] = keepUnchanged(before[key], after[key]);
    if (!(key in before) || !Object.is(merged[key], before[key])) same = false;
  }
  return (same ? previous : merged) as T;
}

/** Lo último que se vio de cada consulta, para no dejar la pantalla vacía si se cae el internet. */
const lastSeen = new Map<string, { data: unknown; saves: number; at: number }>();
function remember(path: string, data: unknown, savesBefore = saves) {
  lastSeen.delete(path);
  lastSeen.set(path, { data, saves: savesBefore, at: Date.now() });
  if (lastSeen.size > 40) lastSeen.delete(lastSeen.keys().next().value!);
}
/** Lo necesario para dar clase se guarda además en este equipo, por si la página se cierra sin red. */
const TO_TEACH = new Set([
  'bootstrap',
  'attendance',
  'grades',
  'quick-grades',
  'period-sheet',
  'teacher-timetable',
  'home-schedule-overview',
]);
/**
 * Cuánto se espera en esas pantallas antes de mostrar lo último que se vio. Un servidor sin tráfico
 * puede tardar un minuto en despertar; cuando responde, la pantalla se pone al día sola.
 */
const PATIENCE = 4_000;
const REUSE_MS = 5 * 60_000;
/** Lo que se leyó hace poco sigue valiendo si después no se guardó nada desde esta página. */
function recent(path: string) {
  const seen = lastSeen.get(path);
  return seen && seen.saves === saves && Date.now() - seen.at < REUSE_MS ? seen : null;
}
/** Resultado de una consulta; `offline` si no lo respondió el servidor. */
interface Seen<T> {
  data: T;
  offline: boolean;
  at: number;
}
/** Lo último que se vio de una consulta o lo que se pueda armar con los datos que ya están. */
async function withoutServer<T>(path: string, alternative?: () => T): Promise<Seen<T> | null> {
  if (!lastSeen.has(path)) {
    const kept = await readSeen(path);
    if (kept) lastSeen.set(path, { ...kept, saves: -1 });
    else if (alternative) remember(path, alternative());
    else return null;
  }
  const seen = lastSeen.get(path)!;
  return { data: structuredClone(seen.data) as T, offline: true, at: seen.at };
}
/**
 * Consulta al servidor. Si no se llega a él, devuelve lo último que se vio o, si no se consultó, lo
 * que se pueda armar con los datos que ya están en la página.
 */
export async function readRemote<T>(
  action: string,
  params: Params,
  signal?: AbortSignal,
  withoutConnection?: () => T,
): Promise<Seen<T>> {
  const path = viewPath(action, params);
  const savesBefore = saves;
  try {
    const data = await apiGet<T>(action, params, signal);
    remember(path, data, savesBefore);
    const { at } = lastSeen.get(path)!;
    // Lo leído antes de un guardado quizá no lo incluye: no reemplaza a la copia que sí lo tiene.
    if (TO_TEACH.has(action) && saves === savesBefore) keepSeen(path, data, at);
    return { data, offline: false, at };
  } catch (cause) {
    const seen = unreachable(cause) ? await withoutServer(path, withoutConnection) : null;
    if (!seen) throw cause;
    return seen;
  }
}

export function useRemote<T>(
  action: string,
  params: Params = {},
  enabled = true,
  /** Qué mostrar sin conexión si esa consulta no se había abierto antes. */
  withoutConnection?: () => T,
  /** Para consultas pesadas: al volver a la pantalla sin haber guardado nada, no se repite. */
  reuse = false,
) {
  const key = JSON.stringify(params);
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(enabled);
  const [offline, setOffline] = useState(false);
  /** Cuándo se leyeron los datos que están en pantalla. */
  const [seenAt, setSeenAt] = useState(0);
  const [version, setVersion] = useState(0);
  // Una respuesta que llega tarde pertenece a la consulta anterior: no se muestra en esta.
  const query = useRef('');
  query.current = enabled ? action + key : '';
  const alternative = useRef(withoutConnection);
  alternative.current = withoutConnection;
  const read = useCallback(
    (signal?: AbortSignal) => readRemote<T>(action, JSON.parse(key), signal, alternative.current),
    [action, key],
  );
  useEffect(() => {
    if (!enabled) {
      setData(undefined);
      setError('');
      setLoading(false);
      return;
    }
    const path = viewPath(action, JSON.parse(key));
    const known = reuse && !version ? recent(path) : null;
    if (known) {
      setData(structuredClone(known.data) as T);
      setSeenAt(known.at);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setData(undefined);
    setError('');
    setLoading(true);
    let answered = false;
    const show = (result: Seen<T>) => {
      if (controller.signal.aborted) return;
      setData((current) => keepUnchanged(current, result.data));
      setOffline(result.offline);
      setSeenAt(result.at);
      setLoading(false);
    };
    const waiting = window.setTimeout(async () => {
      const seen = TO_TEACH.has(action) && (await withoutServer(path, alternative.current));
      if (seen && !answered) show(seen);
    }, PATIENCE);
    read(controller.signal)
      .then((result) => {
        answered = true;
        show(result);
      })
      .catch((e) => {
        answered = true;
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : 'Error de conexión.');
        setOffline(unreachable(e));
        setLoading(false);
      })
      .finally(() => window.clearTimeout(waiting));
    return () => {
      window.clearTimeout(waiting);
      controller.abort();
    };
  }, [read, version, enabled, reuse, action, key]);
  // refresh fetches again but keeps the current data on screen, so open panels keep their state.
  const refresh = async () => {
    const asked = action + key;
    const result = await read();
    if (query.current !== asked) return;
    setData((current) => keepUnchanged(current, result.data));
    setOffline(result.offline);
    setSeenAt(result.at);
    setError('');
  };
  const reload = () => setVersion((v) => v + 1);
  // Lo que se abrió sin internet se pone al día solo cuando vuelve la conexión.
  const recover = useRef(reload);
  recover.current = data === undefined ? reload : () => void refresh().catch(() => undefined);
  useEffect(() => {
    if (!offline || !enabled) return;
    const online = () => recover.current();
    window.addEventListener('online', online);
    // Con señal pero sin internet, el navegador no avisa cuando vuelve: hay que volver a probar.
    const timer = window.setInterval(() => {
      if (navigator.onLine && document.visibilityState === 'visible') online();
    }, 30_000);
    return () => {
      window.removeEventListener('online', online);
      window.clearInterval(timer);
    };
  }, [offline, enabled]);
  return { data, error, loading, offline, seenAt, reload, refresh };
}

export const forgetSeen = () => lastSeen.clear();

export function downloadJson(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function formatDate(date: string) {
  return new Intl.DateTimeFormat('es-DO', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(date.slice(0, 10) + 'T12:00:00'));
}
export function errorText(e: unknown) {
  if (e instanceof DOMException && e.name === 'TimeoutError')
    return 'El servidor tardó demasiado en responder. El borrador sigue disponible.';
  return e instanceof Error ? e.message : 'No se pudo conectar. El borrador sigue disponible.';
}

// Keep the chosen school year local to this tab, including downloads and imports.
export const currentYear = () =>
  typeof window === 'undefined'
    ? null
    : new URLSearchParams(window.location.search).get('schoolYear');
function withYear(path: string, year: string | null) {
  if (!year) return path;
  return path + (path.includes('?') ? '&' : '?') + 'schoolYear=' + encodeURIComponent(year);
}
export function yearUrl(path: string) {
  return withYear(path, currentYear());
}
