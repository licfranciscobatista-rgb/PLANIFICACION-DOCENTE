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
    (e: Error & { status?: number }) =>
      e.status === 402 && /hasta 10 estudiantes/.test(e.message),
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
