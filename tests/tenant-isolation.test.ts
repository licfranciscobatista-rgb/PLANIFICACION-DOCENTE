import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { NextRequest } from 'next/server';
import type { DBAdapter } from '../src/lib/db';
import {
  ADMIN_ONLY,
  BY_CONTENT,
  dataset,
  declaredActions,
  dump,
  EXPECTED_CONFLICT,
  FOREIGN_MARK,
  mixtures,
  OWN_ACCOUNT_ONLY,
  posts,
  reads,
  type Dataset,
} from './support/api-matrix';

/**
 * Aislamiento entre cuentas en las rutas HTTP reales. La cuenta que envía es la de la demo; la otra
 * vive en la misma base. Cada acción se prueba primero con lo propio, para saber que la solicitud
 * es válida, y después con los ID de la otra cuenta.
 */
// Render ejecuta esta suite al publicar. Allí la demo está prohibida y APP_URL es el sitio real.
for (const name of ['DATABASE_URL', 'RENDER', 'RENDER_SERVICE_ID', 'APP_URL'])
  delete process.env[name];
const root = path.join(os.tmpdir(), `registro-aislamiento-${randomUUID()}`);
process.env.DEMO_MODE = 'true';
process.env.DEMO_DATABASE_ROOT = root;
process.env.DEMO_DATABASE_PATH = 'pruebas';
process.env.DEMO_SEED_ROSTER = 'false';
process.env.DEMO_TODAY = '2026-11-20';

let db: DBAdapter;
let mine: Dataset;
let other: Dataset;
let api: typeof import('../src/app/api/registro/route');

before(async () => {
  const { getDatabase } = await import('../src/lib/db');
  const { RegistroService } = await import('../src/lib/service');
  api = await import('../src/app/api/registro/route');
  db = await getDatabase();
  const service = new RegistroService(db, { today: () => '2026-11-20' });
  other = await dataset(db, service, 'otra-cuenta', FOREIGN_MARK);
  await service.bootstrap('otra-cuenta');
  mine = await dataset(db, service, 'local-demo', 'PROPIO');
});
after(async () => {
  await db.close();
  assert.ok(root.startsWith(os.tmpdir()));
  await rm(root, { recursive: true, force: true });
});

const url = 'http://127.0.0.1:3000/api/registro';
async function get(action: string, params: URLSearchParams) {
  const response = await api.GET(
    new NextRequest(`${url}?${new URLSearchParams([['action', action], ...params])}`),
  );
  return { status: response.status, body: Buffer.from(await response.arrayBuffer()).toString() };
}
async function post(action: string, input: unknown) {
  const response = await api.POST(
    new NextRequest(url, {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' },
      body: JSON.stringify({ action, input }),
    }),
  );
  return { status: response.status, body: await response.text() };
}

test('cada acción de la API tiene su prueba de aislamiento', async () => {
  const declared = await declaredActions();
  const covered = [
    ...Object.keys(posts(db, mine, mine)),
    ...OWN_ACCOUNT_ONLY,
    ...BY_CONTENT,
    ...ADMIN_ONLY,
  ];
  assert.deepEqual(
    declared.post.filter((action) => !covered.includes(action)),
    [],
    'acciones nuevas sin entrada en tests/support/api-matrix.ts',
  );
  assert.equal(new Set(declared.post).size, declared.post.length);
});

test('ninguna lectura entrega datos de otra cuenta', async () => {
  const leaks: string[] = [];
  const secrets = [FOREIGN_MARK, other.main.id, other.graded.id, other.acta.id];
  for (const action of (await declaredActions()).get) {
    const own = await get(action, reads(mine));
    if (own.status !== (ADMIN_ONLY.includes(action) ? 403 : 200))
      leaks.push(`${action}: la solicitud propia falla con ${own.status} ${own.body.slice(0, 90)}`);
    const foreign = await get(action, reads(other));
    if (foreign.status >= 500) leaks.push(`${action}: error ${foreign.status}`);
    if (/pdf|zip/.test(action) && foreign.status < 400) leaks.push(`${action}: entregó un archivo`);
    for (const secret of secrets)
      if (foreign.body.includes(secret)) leaks.push(`${action}: contiene «${secret}»`);
  }
  assert.deepEqual(leaks, []);
});

test('ninguna escritura alcanza a otra cuenta ni enlaza datos ajenos', async (context) => {
  const problems: string[] = [];
  const [theirs, ours] = [await dump(db, other.owner), await dump(db, mine.owner)];
  // Un rechazo de la propia base revelaría que el ID existe: debe negarlo la aplicación.
  const failed = context.mock.method(console, 'error', () => undefined);
  const attack = async (action: string, label: string, input: unknown) => {
    const { status, body } = await post(action, input);
    if (failed.mock.callCount()) problems.push(`${action} (${label}): lo detuvo un error interno`);
    failed.mock.resetCalls();
    if (status < 400 || status >= 500)
      problems.push(`${action} (${label}): respondió ${status} ${body.slice(0, 140)}`);
    if (body.includes(FOREIGN_MARK)) problems.push(`${action} (${label}): revela datos ajenos`);
  };
  for (const [action, input] of Object.entries(posts(db, other, mine)))
    await attack(action, 'todo ajeno', await input());
  for (const [action, label, input] of mixtures(db, mine, other))
    await attack(action, label, await input());
  assert.deepEqual(problems, []);
  assert.deepEqual(await dump(db, other.owner), theirs, 'la otra cuenta cambió');
  assert.deepEqual(await dump(db, mine.owner), ours, 'un rechazo dejó cambios en la propia cuenta');
});

test('las descargas en Excel, PDF y .zip solo entregan lo propio', async () => {
  const { GET: workbook } = await import('../src/app/api/registro/gradebook-workbook/route');
  const { GET: pdf } = await import('../src/app/api/registro/closing-pdf/route');
  const { GET: backup, POST: check } = await import('../src/app/api/registro/backup-bundle/route');
  const ask = (path: string) => new NextRequest(`${url}/${path}`);
  const files = (d: Dataset) =>
    [
      ['libro', () => workbook(ask(`gradebook-workbook?courseId=${d.main.id}`))],
      ['sábana', () => pdf(ask(`closing-pdf?courseId=${d.main.id}`))],
      ['acta', () => pdf(ask(`closing-pdf?archiveId=${d.acta.id}`))],
    ] as const;
  for (const [name, request] of files(mine)) assert.equal((await request()).status, 200, name);
  for (const [name, request] of files(other)) {
    const response = await request();
    assert.equal(response.status, 404, name);
    assert.ok(!(await response.text()).includes(FOREIGN_MARK), name);
  }

  const zip = Buffer.from(await (await backup(ask('backup-bundle'))).arrayBuffer());
  const { openWorkbookArchive } = await import('../src/lib/workbook-archive');
  const archive = await openWorkbookArchive(zip);
  for (const file of archive.names)
    assert.ok(!(await archive.text(file))!.includes(FOREIGN_MARK), file);

  const verify = (content: Buffer, origin = 'http://127.0.0.1:3000') => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(content)], 'respaldo.zip'));
    return check(
      new NextRequest(`${url}/backup-bundle`, {
        method: 'POST',
        headers: { origin, host: '127.0.0.1:3000' },
        body: form,
      }),
    );
  };
  assert.equal((await verify(zip, 'https://sitio-ajeno.do')).status, 403);
  const { data: good } = await (await verify(zip)).json();
  assert.deepEqual(good.issues, []);
  assert.equal(good.valid, true);
  const { data: bad } = await (await verify(Buffer.from('no es un zip'))).json();
  assert.equal(bad.valid, false);

  // Aislamiento de gradebook-import y backup-restore
  const { POST: importWorkbook } = await import('../src/app/api/registro/gradebook-import/route');
  const { POST: restoreBundle } = await import('../src/app/api/registro/backup-restore/route');
  const xlsxOwn = Buffer.from(
    await (await workbook(ask(`gradebook-workbook?courseId=${mine.main.id}`))).arrayBuffer(),
  );
  const foreignImportForm = new FormData();
  foreignImportForm.set('file', new File([new Uint8Array(xlsxOwn)], 'libro.xlsx'));
  foreignImportForm.set('courseId', other.main.id);
  foreignImportForm.set('mode', 'preview');
  const foreignImportRes = await importWorkbook(
    new NextRequest(`${url}/gradebook-import`, {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' },
      body: foreignImportForm,
    }),
  );
  assert.equal(
    foreignImportRes.status,
    404,
    'gradebook-import no debe revelar ni tocar curso ajeno',
  );

  const badOriginRestoreForm = new FormData();
  badOriginRestoreForm.set('file', new File([new Uint8Array(zip)], 'respaldo.zip'));
  badOriginRestoreForm.set('mode', 'sql-dry-run');
  const badOriginRestoreRes = await restoreBundle(
    new NextRequest(`${url}/backup-restore`, {
      method: 'POST',
      headers: { origin: 'https://sitio-ajeno.do', host: '127.0.0.1:3000' },
      body: badOriginRestoreForm,
    }),
  );
  assert.equal(badOriginRestoreRes.status, 403);
});

test('las acciones de administrador se niegan a un docente', async () => {
  assert.equal((await get('admin-accounts', new URLSearchParams())).status, 403);
  assert.equal((await post('find-accounts', { query: '' })).status, 403);
  assert.equal(
    (await post('set-account-plan', { ownerId: 'local-demo', status: 'paid', paidUntil: null }))
      .status,
    403,
  );
});

test('un año escolar que no es de la cuenta no abre ningún registro', async () => {
  await db.query(
    "INSERT INTO workspaces(owner_id,teacher_owner,school_year) VALUES('school:2030-2031:x',$1,'2030-2031')",
    [other.owner],
  );
  for (const year of ['2030-2031', "2026-2027' OR '1'='1", other.owner])
    assert.equal((await get('bootstrap', new URLSearchParams({ schoolYear: year }))).status, 404);
});

test('una solicitud sin origen o de otro sitio no guarda nada', async () => {
  const before = await dump(db, mine.owner);
  for (const origin of [undefined, 'https://sitio-ajeno.do', 'null']) {
    const response = await api.POST(
      new NextRequest(url, {
        method: 'POST',
        headers: { host: '127.0.0.1:3000', ...(origin ? { origin } : {}) },
        body: JSON.stringify({
          action: 'archive-course',
          input: { courseId: mine.main.id, archived: true },
        }),
      }),
    );
    assert.equal(response.status, 403);
  }
  assert.deepEqual(await dump(db, mine.owner), before);
});

test('las mismas solicitudes funcionan con los datos propios', async () => {
  // Va al final porque cambia el registro. Sin ella, un rechazo podría deberse a un dato mal formado.
  const failures: string[] = [];
  for (const [action, input] of Object.entries(posts(db, mine, mine))) {
    const { status, body } = await post(action, await input());
    const conflict = EXPECTED_CONFLICT[action];
    if (conflict ? status !== 409 || !body.includes(conflict) : status !== 200)
      failures.push(`${action}: ${status} ${body.slice(0, 200)}`);
  }
  assert.deepEqual(failures, []);
});

test('un curso archivado rechaza en la API toda acción que lo toque', async () => {
  // El curso ya no está archivado por ninguna prueba anterior; se archiva aquí el principal.
  const archived = await post('archive-course', { courseId: mine.main.id, archived: true });
  assert.equal(archived.status, 200);
  await post('archive-course', { courseId: mine.spare.id, archived: true });
  const before = await dump(db, mine.owner);
  // Estas no escriben en el curso: consultan, copian de él o lo restauran.
  const allowed = ['course', 'preview-closing', 'criterion', 'archive-criterion', 'reopen-period'];
  const lifecycle = [
    'archive-course',
    'generate-closing-archive',
    'delete-course',
    'cancel-handover',
  ];
  const open: string[] = [];
  for (const [action, input] of Object.entries(posts(db, mine, mine))) {
    if (allowed.includes(action) || lifecycle.includes(action)) continue;
    const { status, body } = await post(action, await input());
    if (status < 400 || status >= 500) open.push(`${action}: ${status} ${body.slice(0, 120)}`);
  }
  assert.deepEqual(open, []);
  assert.deepEqual(await dump(db, mine.owner), before);
});

test('la comprobación de origen funciona detrás del proxy, con APP_URL o sin ella', async () => {
  const { requireSameOrigin } = await import('../src/lib/api-response');
  const accepts = (headers: Record<string, string>) => {
    try {
      requireSameOrigin(
        new Request('http://interno:10000/api/registro', { method: 'POST', headers }),
      );
      return true;
    } catch {
      return false;
    }
  };
  const proxy = { 'x-forwarded-host': 'registro.onrender.com', 'x-forwarded-proto': 'https' };
  const previous = process.env.APP_URL;
  try {
    delete process.env.APP_URL;
    assert.equal(accepts({ ...proxy, origin: 'https://registro.onrender.com' }), true);
    assert.equal(accepts({ ...proxy, origin: 'http://registro.onrender.com' }), false);
    assert.equal(accepts({ ...proxy, origin: 'https://sitio-ajeno.do' }), false);
    assert.equal(accepts({ host: '127.0.0.1:3210', origin: 'http://127.0.0.1:3210' }), true);
    assert.equal(accepts({ host: '127.0.0.1:3210' }), false);
    process.env.APP_URL = 'https://registro.escuela.do/';
    assert.equal(accepts({ host: 'interno:10000', origin: 'https://registro.escuela.do' }), true);
    assert.equal(accepts({ host: 'interno:10000', origin: 'https://escuela.do' }), false);
  } finally {
    if (previous === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previous;
  }
});
