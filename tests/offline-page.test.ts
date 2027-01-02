import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { currentSchoolDay } from '../src/components/use-school-day';
import { forgetSeen, readRemote } from '../src/lib/client';
import {
  changeSeen,
  forgetOfflineCopy,
  keepSeen,
  readSeen,
  startOfflineCopy,
} from '../src/lib/offline-copy';
import { ORIGIN, absolute, fakeCaches } from './support/almacen';

/** El trabajador que abre la página sin internet, con una red y un almacén de mentira. */
const CACHE = 'registro-copia:pagina';
const DAY = 24 * 60 * 60_000;

function worker(network: (path: string) => Promise<Response> | Response) {
  const clock = { now: Date.parse('2027-01-04T12:00:00Z') };
  const asked: string[] = [];
  const request = async (key: string | { url: string }) => {
    const { pathname } = new URL(absolute(key));
    asked.push(pathname);
    return network(pathname);
  };
  const { stores, caches } = fakeCaches(request);
  const handlers = new Map<string, (event: never) => void>();
  const sandbox = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (name: string, run: (event: never) => void) => handlers.set(name, run),
      skipWaiting: () => undefined,
      clients: { claim: async () => undefined },
    },
    caches,
    fetch: request,
    Date: { now: () => clock.now },
    setTimeout: (run: () => void) => setTimeout(run, 20),
    clearTimeout,
    URL,
    Headers,
    Response,
    Set,
    Promise,
  };
  vm.runInNewContext(readFileSync('public/sw.js', 'utf8'), sandbox);
  const settle = async (name: string, event: object) => {
    const waiting: Promise<unknown>[] = [];
    handlers.get(name)!({
      ...event,
      waitUntil: (promise: Promise<unknown>) => waiting.push(promise),
    } as never);
    await Promise.all(waiting);
  };
  return {
    clock,
    stores,
    asked,
    keep: (assets: string[], account = 'ana') =>
      settle('message', { data: { type: 'keep', account, assets } }),
    /** `undefined` si el trabajador deja pasar la solicitud sin tocarla. */
    visit: (path: string, init: { mode?: string; method?: string } = {}) => {
      let answer: Promise<Response> | undefined;
      handlers.get('fetch')!({
        request: { url: ORIGIN + path, method: 'GET', mode: 'navigate', ...init },
        respondWith: (value: Promise<Response>) => (answer = value),
      } as never);
      return answer;
    },
  };
}
const offline = () => {
  throw new TypeError('Failed to fetch');
};
/** La página del registro como la entrega el servidor. */
const registro = (body = '', init?: ResponseInit) =>
  new Response(`<div class="app-shell">${body}</div>`, init);
const text = async (response: Promise<Response> | Response | undefined) => (await response!).text();

test('sin conexión entrega la página guardada y sus archivos; con conexión, la del servidor', async () => {
  let down = false;
  const sw = worker((path) => {
    if (down) return offline();
    // La página nombra un archivo que el navegador todavía no había pedido.
    return path === '/'
      ? registro('<script src="/_next/static/c.js"></script>')
      : new Response(path);
  });
  await sw.keep(['/_next/static/a.js', `${ORIGIN}/_next/static/b.css`, 'https://otro.test/x.js']);
  assert.deepEqual([...sw.stores.get(CACHE)!.keys()].sort(), [
    `${ORIGIN}/`,
    `${ORIGIN}/_next/static/a.js`,
    `${ORIGIN}/_next/static/b.css`,
    `${ORIGIN}/_next/static/c.js`,
  ]);
  assert.match(await text(sw.visit('/')), /app-shell/);
  down = true;
  assert.match(await text(sw.visit('/?schoolYear=2027-2028')), /app-shell/);
  assert.equal(
    await text(sw.visit('/_next/static/a.js', { mode: 'no-cors' })),
    '/_next/static/a.js',
  );
  // Los datos, los guardados y las demás páginas no pasan por aquí.
  assert.equal(sw.visit('/api/registro?action=bootstrap', { mode: 'cors' }), undefined);
  assert.equal(sw.visit('/', { method: 'POST' }), undefined);
  assert.equal(sw.visit('/supervision'), undefined);
});

test('la copia es de una cuenta, no envejece y suelta lo de la versión anterior', async () => {
  let version = 1;
  const sw = worker(() => registro(`v${version}`));
  await sw.keep(['/_next/static/1.js']);
  const before = sw.asked.length;
  await sw.keep(['/_next/static/1.js']);
  assert.equal(sw.asked.length, before, 'sin cambios no se vuelve a pedir nada');
  await sw.keep(['/_next/static/1.js'], 'luis');
  assert.equal(sw.stores.get(CACHE)!.get(`${ORIGIN}/`)!.headers.get('X-Cuenta'), 'luis');

  version = 2;
  await sw.keep(['/_next/static/2.js'], 'luis');
  assert.deepEqual([...sw.stores.get(CACHE)!.keys()].sort(), [
    `${ORIGIN}/`,
    `${ORIGIN}/_next/static/2.js`,
  ]);
  assert.match(await text(sw.visit('/')), /v2/);
});

test('no cambia una copia que sirve por otra a medias ni por un aviso de error', async () => {
  let answer: (path: string) => Response = () => registro('buena');
  const sw = worker((path) => answer(path));
  await sw.keep(['/_next/static/1.js']);
  const kept = () => text(sw.stores.get(CACHE)!.get(`${ORIGIN}/`)!.clone());
  // El servidor no pudo comprobar la cuenta y respondió un aviso con estado 200.
  answer = () => new Response('<h1>Acceso al registro</h1>');
  await sw.keep(['/_next/static/2.js']);
  assert.match(await kept(), /buena/);
  // Falta un archivo de la versión nueva.
  answer = (path) => (path === '/' ? registro('a medias') : new Response('', { status: 404 }));
  await assert.rejects(sw.keep(['/_next/static/2.js']));
  assert.match(await kept(), /buena/);
  assert.ok(sw.stores.get(CACHE)!.has(`${ORIGIN}/_next/static/1.js`));
});

test('con el servidor caído o una señal muy débil abre la copia; una muy vieja, no', async () => {
  let answer: () => Promise<Response> | Response = () => registro();
  const sw = worker(() => answer());
  await sw.keep([]);
  answer = () => new Response('Bad gateway', { status: 502 });
  assert.match(await text(sw.visit('/')), /app-shell/);
  answer = () => new Promise<Response>(() => undefined);
  assert.match(await text(sw.visit('/')), /app-shell/);
  sw.clock.now += 8 * DAY;
  answer = offline;
  await assert.rejects(sw.visit('/')!, /Failed to fetch/);
});

test('cuando la sesión termina no queda la copia de nadie', async () => {
  let ended = false;
  const sw = worker(() =>
    ended
      ? (Object.defineProperties(new Response(null), {
          type: { value: 'opaqueredirect' },
          ok: { value: false },
        }) as Response)
      : registro(),
  );
  await sw.keep([]);
  sw.stores.set('registro-copia:datos:ana', new Map());
  sw.stores.set('de-otro-programa', new Map());
  ended = true;
  assert.equal((await sw.visit('/')!).type, 'opaqueredirect');
  assert.deepEqual([...sw.stores.keys()], ['de-otro-programa']);
  // Ni se guarda la página de acceso como si fuera el registro.
  await sw.keep([]);
  assert.equal(sw.stores.get(CACHE)?.size ?? 0, 0);
});

test('lo último consultado se guarda por cuenta, se pone al día y se olvida al salir', async (t) => {
  const { stores, caches } = fakeCaches();
  Object.assign(globalThis, { caches });
  t.after(() => Reflect.deleteProperty(globalThis, 'caches'));
  const at = Date.now();
  stores.set('de-otro-programa', new Map());

  await startOfflineCopy('ana');
  keepSeen('/api/registro?action=grades', { revision: 1 }, at);
  const add = (data: unknown) => ({ revision: (data as { revision: number }).revision + 1 });
  // Dos guardados seguidos: el segundo parte de lo que dejó el primero.
  changeSeen('/api/registro?action=grades', add);
  changeSeen('/api/registro?action=grades', add);
  assert.deepEqual(await readSeen('/api/registro?action=grades'), { data: { revision: 3 }, at });
  // Lo que no se había consultado no se inventa.
  changeSeen('/api/registro?action=attendance', add);
  assert.equal(await readSeen('/api/registro?action=attendance'), null);
  // Lo muy viejo ya no sirve para dar clase.
  keepSeen('/vieja', {}, at - 8 * DAY);
  assert.equal(await readSeen('/vieja'), null);

  // Con mucho guardado, sale lo que hace más tiempo que no se consulta.
  for (let index = 0; index < 90; index++) keepSeen(`/clase/${index}`, index, at);
  assert.equal(await readSeen('/clase/9'), null);
  assert.equal((await readSeen('/clase/89'))?.data, 89);
  assert.equal(stores.get('registro-copia:datos:ana')!.size, 80);

  await startOfflineCopy('luis');
  assert.equal(await readSeen('/clase/89'), null);
  assert.equal(stores.has('registro-copia:datos:ana'), false);
  keepSeen('/clase/1', 1, at);
  stores.set(CACHE, new Map());
  await forgetOfflineCopy();
  assert.deepEqual([...stores.keys()], ['de-otro-programa']);
  // Una respuesta que llega después de salir no vuelve a dejar nada.
  keepSeen('/clase/2', 2, at);
  assert.equal(await readSeen('/clase/2'), null);
  assert.deepEqual([...stores.keys()], ['de-otro-programa']);
});

test('sin red, o con el servidor caído, muestra la copia; un fallo del programa no se esconde', async (t) => {
  const { caches } = fakeCaches();
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
    Reflect.deleteProperty(globalThis, 'caches');
  });
  Object.assign(globalThis, { caches });
  const answer = (value: () => Response) => {
    globalThis.fetch = async () => value();
  };
  await startOfflineCopy('ana');
  answer(() => Response.json({ data: { courses: ['6A'] } }));
  const params = { courseId: 'c1', date: '2027-01-04' };
  const online = await readRemote('bootstrap', params);
  assert.equal(online.offline, false);

  const closed: [string, () => Response][] = [
    ['sin red', offline],
    ['servidor caído', () => new Response('<h1>Bad gateway</h1>', { status: 502 })],
    [
      'base de datos caída',
      () => Response.json({ error: 'La base no respondió' }, { status: 503 }),
    ],
  ];
  for (const [name, value] of closed) {
    forgetSeen(); // La página se cerró: en memoria no queda nada.
    answer(value);
    // El orden de los datos de la consulta no importa.
    const seen = await readRemote('bootstrap', { date: '2027-01-04', courseId: 'c1' });
    assert.deepEqual(seen, { data: { courses: ['6A'] }, offline: true, at: online.at }, name);
  }
  forgetSeen();
  answer(() => Response.json({ error: 'Fallo interno' }, { status: 500 }));
  await assert.rejects(readRemote('bootstrap', params), /Fallo interno/);
  await forgetOfflineCopy();
});

test('la fecha de hoy avanza con los días que pasaron desde que se leyó', () => {
  const day = (seen: string, now: string, today = '2027-01-04') =>
    currentSchoolDay(today, Date.parse(seen), Date.parse(now));
  assert.equal(day('2027-01-04T13:00:00Z', '2027-01-04T22:00:00Z'), '2027-01-04');
  // Cambia a medianoche de Santo Domingo, no de Londres.
  assert.equal(day('2027-01-04T13:00:00Z', '2027-01-05T03:59:00Z'), '2027-01-04');
  assert.equal(day('2027-01-04T13:00:00Z', '2027-01-05T04:01:00Z'), '2027-01-05');
  assert.equal(day('2027-01-29T13:00:00Z', '2027-02-01T13:00:00Z', '2027-01-29'), '2027-02-01');
  // Con una fecha fija de demostración también avanza, y un reloj atrasado no la retrocede.
  assert.equal(day('2027-01-04T13:00:00Z', '2027-01-06T13:00:00Z', '2026-11-18'), '2026-11-20');
  assert.equal(day('2027-01-04T13:00:00Z', '2027-01-02T13:00:00Z'), '2027-01-04');
});
