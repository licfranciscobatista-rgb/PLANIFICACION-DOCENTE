'use client';

/**
 * Copia de este equipo para volver a abrir el registro sin internet: la página, que guarda
 * `public/sw.js`, y lo último que se consultó para dar clase. Es propia de cada cuenta, dura una
 * semana y se borra al cerrar sesión o cuando la sesión vence.
 */
const PREFIX = 'registro-copia:';
const PAGE = `${PREFIX}pagina`;
const DATA = `${PREFIX}datos:`;
const SEEN_AT = 'X-Visto';
const MAX_AGE = 7 * 24 * 60 * 60_000;
const MAX_ENTRIES = 80;

interface Seen {
  data: unknown;
  /** Cuándo lo respondió el servidor. */
  at: number;
}

/** Solo existe en https o en este mismo equipo. */
const storage = () => (typeof caches === 'undefined' ? null : caches);
const worker = () =>
  process.env.NODE_ENV === 'production' && typeof navigator !== 'undefined'
    ? (navigator.serviceWorker ?? null)
    : null;
/** La copia de la cuenta abierta. */
let current: string | null = null;
/** Se escribe de uno en uno: cada cambio parte de lo que dejó el anterior. */
let writing: Promise<unknown> = Promise.resolve();

export async function startOfflineCopy(account: string) {
  current = DATA + account;
  // En un equipo compartido no queda guardado lo que consultó otra persona.
  for (const name of (await storage()?.keys()) ?? [])
    if (name.startsWith(DATA) && name !== current) await caches.delete(name);
  await worker()?.register('/sw.js');
}

/** Pide guardar la página abierta, cuando ya cargó con sus datos. */
export async function keepPage(account: string) {
  const { active } = (await worker()?.ready) ?? {};
  const linked = [
    ...document.querySelectorAll<HTMLScriptElement>('script[src]'),
    ...document.querySelectorAll<HTMLLinkElement>('link[href]'),
  ].map((element) => ('src' in element ? element.src : element.href));
  const loaded = performance.getEntriesByType('resource').map((entry) => entry.name);
  // Es el trabajador de este mismo sitio, no otra ventana.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  active?.postMessage({ type: 'keep', account, assets: [...new Set([...linked, ...loaded])] });
}

/** Si la página, una vez cerrada, vuelve a abrir en este equipo sin conexión. */
export async function canReopen() {
  const saved = worker()?.controller && (await storage()?.match('/', { cacheName: PAGE }));
  return Boolean(saved);
}

async function stored(path: string): Promise<Seen | null> {
  const saved = current && (await storage()?.match(path, { cacheName: current }));
  if (!saved) return null;
  const at = Number(saved.headers.get(SEEN_AT));
  return Date.now() - at < MAX_AGE ? { data: await saved.json(), at } : null;
}
function write(path: string, next: () => Promise<Seen | null>) {
  const step = async () => {
    const seen = await next();
    const cache = seen && current && (await storage()?.open(current));
    if (!cache) return;
    await cache.delete(path);
    await cache.put(
      path,
      new Response(JSON.stringify(seen.data), { headers: { [SEEN_AT]: String(seen.at) } }),
    );
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES)))
      await cache.delete(key);
  };
  // Sin espacio o sin permiso para guardar, el registro funciona igual.
  writing = writing.then(step).catch(() => undefined);
}

/** Guarda lo que respondió el servidor. */
export const keepSeen = (path: string, data: unknown, at: number) =>
  write(path, async () => ({ data, at }));
/** Pone al día lo guardado con un cambio hecho en este equipo. */
export const changeSeen = (path: string, change: (data: unknown) => unknown) =>
  write(path, async () => {
    const seen = await stored(path);
    return seen && { ...seen, data: change(seen.data) };
  });
export const readSeen = (path: string) =>
  writing.then(() => stored(path)).catch((): Seen | null => null);

export async function forgetOfflineCopy() {
  current = null;
  await writing;
  for (const name of (await storage()?.keys()) ?? [])
    if (name.startsWith(PREFIX)) await caches.delete(name);
}
