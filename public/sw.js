/*
 * Abre el registro sin internet. Guarda la página de la cuenta y los archivos que usa, y los entrega
 * solo cuando no se llega al servidor. No toca los datos ni los guardados: de eso se ocupan
 * src/lib/offline-copy.ts y src/lib/outbox.ts.
 *
 * Para retirarlo, publica este archivo con una sola línea:
 *   self.addEventListener('activate', () => self.registration.unregister());
 */
const PREFIX = 'registro-copia:';
const CACHE = PREFIX + 'pagina';
const PAGE = '/';
const SAVED_AT = 'X-Guardado';
const ACCOUNT = 'X-Cuenta';
const DAY = 24 * 60 * 60 * 1000;
/** Pasado este tiempo sin conexión, la copia deja de abrir. */
const MAX_AGE = 7 * DAY;
/** Con una señal muy débil o el servidor dormido, cuánto se espera antes de abrir la copia. */
const PATIENCE = 5000;

const isAsset = (url) =>
  url.origin === self.location.origin && url.pathname.startsWith('/_next/static/');
const age = (response) => Date.now() - Number(response.headers.get(SAVED_AT));
/** Las direcciones completas de los archivos propios que hay en una lista. */
const assetUrls = (list) =>
  list
    .map((item) => new URL(item, self.location.origin))
    .filter(isAsset)
    .map(String);

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  const { type, account, assets } = event.data ?? {};
  if (type === 'keep') event.waitUntil(keep(String(account), assetUrls(assets ?? [])));
});

/** Guarda la página con los archivos que usó. Lo de versiones anteriores ya no hace falta. */
async function keep(account, used) {
  const cache = await caches.open(CACHE);
  const stored = new Set((await cache.keys()).map((request) => request.url));
  const saved = await cache.match(PAGE);
  if (
    saved?.headers.get(ACCOUNT) === account &&
    age(saved) < DAY / 4 &&
    used.every((url) => stored.has(url))
  )
    return;
  const response = await fetch(PAGE, { redirect: 'manual', cache: 'no-store' });
  const html = response.ok ? await response.text() : '';
  // La página de acceso o un aviso de error no sirven para trabajar: queda la copia anterior.
  if (!html.includes('class="app-shell"')) return;
  const named = html.match(/\/_next\/static\/[\w./~-]+\.(?:js|css|woff2)/g) ?? [];
  const wanted = new Set([...used, ...assetUrls(named)]);
  // Si falta un solo archivo la página no abriría: entonces no se guarda nada de ella.
  await Promise.all([...wanted].filter((url) => !stored.has(url)).map((url) => cache.add(url)));
  const headers = { [SAVED_AT]: String(Date.now()), [ACCOUNT]: account };
  for (const name of ['Content-Type', 'Content-Security-Policy', 'Referrer-Policy'])
    headers[name] = response.headers.get(name) ?? '';
  await cache.put(PAGE, new Response(html, { headers }));
  for (const url of stored) if (isAsset(new URL(url)) && !wanted.has(url)) await cache.delete(url);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (isAsset(url)) event.respondWith(asset(request));
  else if (
    request.mode === 'navigate' &&
    url.origin === self.location.origin &&
    url.pathname === PAGE
  )
    event.respondWith(open(request));
});

/** Estos archivos llevan su contenido en el nombre: una copia nunca queda vieja. */
async function asset(request) {
  return (await caches.match(request.url, { cacheName: CACHE })) ?? fetch(request);
}

async function open(request) {
  const online = fetch(request);
  const saved = await caches.match(PAGE, { cacheName: CACHE });
  if (!saved || age(saved) > MAX_AGE) return online;
  let timer;
  const waited = new Promise((resolve) => (timer = setTimeout(() => resolve(null), PATIENCE)));
  try {
    const response = await Promise.race([online, waited]);
    if (response?.type === 'opaqueredirect') {
      // La sesión terminó: en un equipo compartido no debe quedar abierta la copia de nadie.
      for (const name of await caches.keys())
        if (name.startsWith(PREFIX)) await caches.delete(name);
      return response;
    }
    return response && response.status < 500 ? response : saved;
  } catch {
    return saved;
  } finally {
    clearTimeout(timer);
    online.catch(() => undefined);
  }
}
