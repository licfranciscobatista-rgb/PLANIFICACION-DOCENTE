import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { isAdminIdentity } from '../src/lib/auth';
import { readLimitedFormData } from '../src/lib/limited-form';
import { AppError } from '../src/lib/model';
import { openWorkbookArchive } from '../src/lib/workbook-archive';

const env = { ADMIN_USER_IDS: 'admin-id-1, admin-id-2', ADMIN_EMAILS: 'Jefe@Escuela.do' };

test('el administrador se reconoce por el ID de su cuenta', () => {
  const identity = { id: 'admin-id-2', email: '', emailVerified: false };
  assert.equal(isAdminIdentity(identity, env, false), true);
  assert.equal(isAdminIdentity({ ...identity, id: 'otra-cuenta' }, env, false), false);
});

test('un correo de administrador sin verificar no da permisos de administrador', () => {
  const impostor = { id: 'cuenta-nueva', email: 'jefe@escuela.do', emailVerified: false };
  assert.equal(isAdminIdentity(impostor, env, false), false);
  assert.equal(isAdminIdentity({ ...impostor, emailVerified: true }, env, false), true);
});

test('la vista de demostración nunca tiene administrador', () => {
  assert.equal(
    isAdminIdentity({ id: 'admin-id-1', email: '', emailVerified: false }, env, true),
    false,
  );
});

test('un libro que crece demasiado al descomprimirse se rechaza sin agotar la memoria', async () => {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook/>');
  zip.file('xl/worksheets/sheet1.xml', 'A'.repeat(2 * 1024 * 1024));
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  assert.ok(bytes.byteLength < 100_000, 'el archivo comprimido es pequeño');
  const archive = await openWorkbookArchive(bytes, {
    maxEntries: 100,
    maxEntryBytes: 1024 * 1024,
    maxTotalBytes: 4 * 1024 * 1024,
  });
  assert.equal(await archive.text('xl/workbook.xml'), '<workbook/>');
  assert.equal(await archive.text('no/existe.xml'), null);
  await assert.rejects(archive.text('xl/worksheets/sheet1.xml'), /demasiado grande/);
});

test('el límite total se suma entre todas las partes del libro', async () => {
  const zip = new JSZip();
  for (let i = 0; i < 3; i++) zip.file(`parte${i}.xml`, 'B'.repeat(600 * 1024));
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const archive = await openWorkbookArchive(bytes, {
    maxEntries: 100,
    maxEntryBytes: 1024 * 1024,
    maxTotalBytes: 1024 * 1024,
  });
  await archive.text('parte0.xml');
  await assert.rejects(archive.text('parte1.xml'), /demasiado grande/);
});

async function upload(size: number, declareLength: boolean) {
  const form = new FormData();
  form.set('mode', 'preview');
  form.set('file', new File([new Uint8Array(size)], 'libro.xlsx'));
  const encoded = new Response(form);
  const body = new Uint8Array(await encoded.arrayBuffer());
  return new Request('http://127.0.0.1/api', {
    method: 'POST',
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(body);
        controller.close();
      },
    }),
    // @ts-expect-error: Node exige duplex para cuerpos en flujo.
    duplex: 'half',
    headers: {
      'content-type': encoded.headers.get('content-type')!,
      ...(declareLength ? { 'content-length': String(body.byteLength) } : {}),
    },
  });
}

test('una subida dentro del límite conserva el archivo y los campos', async () => {
  const form = await readLimitedFormData(await upload(1000, true), 1024 * 1024, 'grande');
  assert.equal(form.get('mode'), 'preview');
  assert.equal((form.get('file') as File).size, 1000);
});

test('una subida que supera el límite se corta, declare o no su tamaño', async () => {
  const max = 64 * 1024;
  const size = max + 2 * 1024 * 1024;
  for (const declared of [true, false]) {
    await assert.rejects(
      readLimitedFormData(await upload(size, declared), max, 'El libro supera el límite.'),
      (error: unknown) => error instanceof AppError && error.status === 413,
    );
  }
});
