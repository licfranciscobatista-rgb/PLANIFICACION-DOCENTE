import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { documentChanges, verifyDocument } from '../src/lib/document-verifier';
import { startSchoolYear } from '../src/lib/school-years';
import { RegistroService } from '../src/lib/service';
import { claimSupervision, inviteSupervisor } from '../src/lib/supervision';

let db: DBAdapter;
let service: RegistroService;
let courseId = '';
let acta: Awaited<ReturnType<RegistroService['generateClosingArchive']>>;
const teacher = 'docente-actas';
const close = async (reason = '') => {
  const cut = { courseId, period: 'P2', freeClose: true, reason };
  const { previewHash } = await service.prepareClosing(teacher, cut, false);
  return service.generateClosingArchive(teacher, { ...cut, previewHash });
};
const check = (content: string, account = teacher) => verifyDocument(db, account, content);

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-20' });
  const boot = await service.bootstrap(teacher);
  await service.bootstrap('direccion');
  const course = await service.createCourse(teacher, {
    code: '5A',
    name: '5.º A · Matemática',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  courseId = course.id;
  await service.importRoster(
    teacher,
    courseId,
    ['Ana Núñez', 'Luis Peña', 'Eva Díaz'].map((name, index) => ({
      externalId: `M-${index + 1}`,
      number: index + 1,
      name,
    })),
  );
  acta = await close();
});
after(() => db.close());

test('reconoce el acta tal como se descargó', async () => {
  const result = await check(acta.markdownContent);
  assert.equal(result.status, 'authentic');
  assert.equal(result.reformatted, false);
  assert.equal(result.document!.id, acta.id);
  assert.equal(result.document!.signed, false);
  assert.equal(result.supersededBy, null);
});

test('un programa que cambia los saltos de línea o la codificación no la invalida', async () => {
  const text = acta.markdownContent;
  for (const [label, copy] of Object.entries({
    'Bloc de notas': '\uFEFF' + text.replace(/\n/g, '\r\n'),
    'línea final': text + '\n',
    'tildes de Mac': text.normalize('NFD'),
  })) {
    const result = await check(copy);
    assert.equal(result.status, 'authentic', label);
    assert.equal(result.reformatted, true, label);
  }
});

test('señala exactamente lo que se cambió', async () => {
  const altered = acta.markdownContent.replace(
    '| 1 | M-1 | Ana Núñez | P2 Pendiente',
    '| 1 | M-1 | Ana Núñez | P2 95',
  );
  assert.notEqual(altered, acta.markdownContent);
  const result = await check(altered);
  assert.equal(result.status, 'altered');
  assert.equal(result.changeCount, 1);
  assert.match(result.changes[0]!.original!, /Ana Núñez \| P2 Pendiente/);
  assert.match(result.changes[0]!.received!, /Ana Núñez \| P2 95/);

  // Quitar a un estudiante no marca como distintas todas las filas siguientes.
  const removed = await check(
    acta.markdownContent
      .split('\n')
      .filter((line) => !line.includes('Luis Peña'))
      .join('\n'),
  );
  assert.equal(removed.status, 'altered');
  assert.deepEqual(
    removed.changes.map((change) => [/Luis Peña/.test(change.original ?? ''), change.received]),
    [[true, null]],
  );
});

test('quien no tiene acceso comprueba una copia auténtica, pero no averigua nada de una alterada', async () => {
  assert.equal((await check(acta.markdownContent, 'direccion')).status, 'authentic');
  const altered = acta.markdownContent.replace('Ana Núñez', 'Ana Nuñez');
  const invented = altered.replace(acta.id, '00000000-0000-4000-8000-000000000000');
  assert.deepEqual(await check(altered, 'direccion'), await check(invented, 'direccion'));
  assert.equal((await check(altered, 'direccion')).status, 'unknown');

  // Con el permiso del docente, Dirección sí ve qué cambió.
  const { code } = await inviteSupervisor(
    db,
    { id: teacher, name: 'Docente', email: 'docente@escuela.do' },
    'direccion@escuela.do',
  );
  await claimSupervision(db, { id: 'direccion', email: 'direccion@escuela.do' }, code);
  const allowed = await check(altered, 'direccion');
  assert.equal(allowed.status, 'altered');
  assert.equal(allowed.changeCount, 1);
  await db.query('UPDATE supervision_access SET revoked_at=now() WHERE owner_id=$1', [teacher]);
  assert.equal((await check(altered, 'direccion')).status, 'unknown');
});

test('avisa si el cierre se rectificó después, también desde otro año escolar', async () => {
  await service.reopenPeriod(teacher, { courseId, period: 'P2', reason: 'Corregir una nota' });
  const second = await close('Corregir una nota');
  const old = await check(acta.markdownContent);
  assert.equal(old.status, 'authentic');
  assert.equal(old.supersededBy!.version, 2);
  assert.equal((await check(second.markdownContent)).supersededBy, null);

  const next = await startSchoolYear(db, teacher, teacher, '2027-2028');
  assert.equal(next, '2027-2028');
  assert.equal((await check(second.markdownContent)).status, 'authentic');
});

test('distingue un original dañado de una firma que no se puede comprobar', async () => {
  const key = process.env.COURSE_ARCHIVE_SIGNING_KEY;
  try {
    process.env.COURSE_ARCHIVE_SIGNING_KEY = 'clave-de-prueba';
    await service.reopenPeriod(teacher, { courseId, period: 'P2', reason: 'Firmar con clave' });
    const signed = await close('Firmar con clave');
    assert.equal((await check(signed.markdownContent)).document!.signed, true);
    delete process.env.COURSE_ARCHIVE_SIGNING_KEY;
    assert.equal((await check(signed.markdownContent)).status, 'unverifiable');
    process.env.COURSE_ARCHIVE_SIGNING_KEY = 'otra-clave';
    assert.equal((await check(signed.markdownContent)).status, 'damaged');
  } finally {
    if (key === undefined) delete process.env.COURSE_ARCHIVE_SIGNING_KEY;
    else process.env.COURSE_ARCHIVE_SIGNING_KEY = key;
  }
});

test('rechaza lo que no es un documento', async () => {
  for (const content of ['', '   ', null, 5])
    await assert.rejects(verifyDocument(db, teacher, content), /\.md/);
  await assert.rejects(check('x'.repeat(400_001)), /demasiado grande/);
  assert.equal((await check('# Otra cosa')).status, 'unknown');
  assert.equal((await check("- Identificador: ' OR 1=1 --")).status, 'unknown');
});

test('la comparación de líneas cubre altas, bajas y cambios', () => {
  assert.deepEqual(documentChanges('a\nb\nc', 'a\nb\nc'), []);
  assert.deepEqual(documentChanges('a\nb\nc', 'a\nX\nc'), [
    { line: 2, original: 'b', received: 'X' },
  ]);
  assert.deepEqual(documentChanges('a\nc', 'a\nb\nc'), [
    { line: 2, original: null, received: 'b' },
  ]);
  assert.deepEqual(documentChanges('a\nb\nc\nd', 'a\nc\nd'), [
    { line: 2, original: 'b', received: null },
  ]);
});
