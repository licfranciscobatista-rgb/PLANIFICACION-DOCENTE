import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `account-plans-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-12-20', enforcePlans: true });
});
after(async () => {
  await db?.close();
  assert.ok(directory.startsWith(root + path.sep));
  assert.ok(path.basename(directory).startsWith('account-plans-'));
  await rm(directory, { recursive: true, force: true });
});

const rows = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    externalId: `e-${from + i}`,
    number: from + i,
    name: `Estudiante ${from + i}`,
  }));

async function newCourse(owner: string, code = '5A') {
  return service.createCourse(owner, {
    code,
    name: 'Prueba',
    startDate: '2026-12-01',
    endDate: '2026-12-30',
  });
}

test('la cuenta gratuita admite hasta 10 estudiantes y rechaza el 11 sin guardar nada', async () => {
  const owner = `free-${randomUUID()}`;
  await service.touchAccount(owner, 'gratis@example.test', 'Docente gratis');
  const course = await newCourse(owner);
  await service.importRoster(owner, course.id, rows(1, 10));
  const plan = await service.accountPlan(owner);
  assert.equal(plan.status, 'free');
  assert.equal(plan.students, 10);
  assert.equal(plan.studentLimit, 10);
  await assert.rejects(
    service.importRoster(owner, course.id, rows(11, 11)),
    (e: Error & { status?: number }) => e.status === 402 && /hasta 10 estudiantes/.test(e.message),
  );
  assert.equal((await service.accountPlan(owner)).students, 10);
  // Volver a importar a los mismos 10 (corregir nombres) sigue permitido.
  await service.importRoster(owner, course.id, rows(1, 10));
  // Copiar la lista a otro curso también cuenta.
  await assert.rejects(
    service.createCourse(owner, {
      code: '5B',
      name: 'Copia',
      startDate: '2026-12-01',
      endDate: '2026-12-30',
      copyRosterFromCourseId: course.id,
    }),
    (e: Error & { status?: number }) => e.status === 402,
  );
});

test('el administrador activa el plan completo y la cuenta deja de tener límite hasta que vence', async () => {
  const owner = `paid-${randomUUID()}`;
  await service.touchAccount(owner, 'pago@example.test', 'Docente pago');
  const course = await newCourse(owner);
  await service.importRoster(owner, course.id, rows(1, 10));
  const accounts = await service.setAccountPlan({
    ownerId: owner,
    status: 'paid',
    paidUntil: '2027-12-20',
  });
  const listed = accounts.accounts.find((item) => item.ownerId === owner)!;
  // El correo sale recortado; el completo no llega a la pantalla.
  assert.equal(listed.email, 'p***@example.test');
  assert.ok(!JSON.stringify(accounts).includes('pago@example.test'));
  // Con el correo completo se encuentra exacto; con una parte no se adivina.
  const found = await service.listAccounts('PAGO@example.test');
  assert.deepEqual(
    found.accounts.map((item) => item.ownerId),
    [owner],
  );
  assert.equal((await service.listAccounts('pag@example.test')).accounts.length, 0);
  assert.ok(found.totals.paid >= 1);
  assert.equal(listed.status, 'paid');
  assert.equal(listed.studentLimit, null);
  await service.importRoster(owner, course.id, rows(11, 25));
  assert.equal((await service.accountPlan(owner)).students, 25);

  // Si el pago vence, conserva sus 25 estudiantes pero no puede agregar más.
  await service.setAccountPlan({ ownerId: owner, status: 'paid', paidUntil: '2026-12-01' });
  const expired = await service.accountPlan(owner);
  assert.equal(expired.status, 'expired');
  assert.equal(expired.students, 25);
  await assert.rejects(
    service.importRoster(owner, course.id, rows(26, 26)),
    (e: Error & { status?: number }) => e.status === 402,
  );
  await service.importRoster(owner, course.id, rows(1, 25));

  await assert.rejects(
    service.setAccountPlan({ ownerId: 'no-existe', status: 'paid', paidUntil: null }),
    (e: Error & { status?: number }) => e.status === 404,
  );
});

test('sin límites cuando el servidor no aplica planes (demo y pruebas)', async () => {
  const open = new RegistroService(db, { today: () => '2026-12-20' });
  const owner = `open-${randomUUID()}`;
  const course = await open.createCourse(owner, {
    code: '5A',
    name: 'Prueba',
    startDate: '2026-12-01',
    endDate: '2026-12-30',
  });
  await open.importRoster(owner, course.id, rows(1, 15));
  const plan = await open.accountPlan(owner);
  assert.equal(plan.status, 'paid');
  assert.equal(plan.students, 15);
});

test('la lista incluye a quien se registró en la web aunque nunca haya abierto el registro', async () => {
  await db.query('CREATE SCHEMA IF NOT EXISTS neon_auth');
  await db.query(
    'CREATE TABLE IF NOT EXISTS neon_auth."user" (id text PRIMARY KEY, email text NOT NULL, name text, "createdAt" timestamptz NOT NULL)',
  );
  const before = `antes-${randomUUID()}`,
    after = `despues-${randomUUID()}`,
    opened = `abrio-${randomUUID()}`;
  await db.query(
    'INSERT INTO neon_auth."user"(id,email,name,"createdAt") VALUES($1,$2,$3,$4),($5,$6,$7,$8),($9,$10,$11,$12)',
    [
      before,
      'veterana@example.test',
      'Docente veterana',
      '2026-12-01T10:00:00Z',
      after,
      'nueva@example.test',
      'Docente nueva',
      '2026-12-17T10:00:00Z',
      opened,
      'abrio@example.test',
      'Docente que abrió',
      '2026-12-18T10:00:00Z',
    ],
  );
  // Un servicio nuevo detecta la tabla de usuarios del inicio de sesión.
  const fresh = new RegistroService(db, { today: () => '2026-12-20', enforcePlans: true });
  await fresh.touchAccount(opened, '', '');
  const list = await fresh.listAccounts();
  const byId = new Map(list.accounts.map((item) => [item.ownerId, item]));
  assert.equal(byId.get(before)?.email, 've***@example.test');
  assert.equal(byId.get(before)?.started, false);
  assert.equal(byId.get(before)?.status, 'paid', 'registrada antes de los planes');
  assert.equal(byId.get(after)?.status, 'free');
  assert.equal(byId.get(after)?.createdAt, '2026-12-17');
  // El correo sale del inicio de sesión aunque la sesión no lo haya enviado.
  assert.equal(byId.get(opened)?.email, 'a***@example.test');
  assert.equal(byId.get(opened)?.started, true);
  assert.ok(!JSON.stringify(list).includes('nueva@example.test'));
  assert.deepEqual(
    (await fresh.listAccounts('NUEVA@example.test')).accounts.map((item) => item.ownerId),
    [after],
  );

  // Activar a quien nunca abrió el registro le prepara su espacio y su plan.
  await fresh.setAccountPlan({ ownerId: after, status: 'paid', paidUntil: '2027-12-20' });
  const plan = await fresh.accountPlan(after);
  assert.equal(plan.status, 'paid');
  assert.ok((await fresh.bootstrap(after)).plan, 'su registro abre con un plan de evaluación');

  // Al abrir el registro por primera vez, la veterana conserva el acceso completo.
  await fresh.touchAccount(before, 'veterana@example.test', 'Docente veterana');
  assert.equal((await fresh.accountPlan(before)).status, 'paid');
});
