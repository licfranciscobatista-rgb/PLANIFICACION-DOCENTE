import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { buildClosingArchivePdf } from '../src/lib/closing-archive-pdf';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `closing-pdf-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-12-18' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  await rm(resolved, { recursive: true, force: true });
});

test('pagina automáticamente un curso grande de 55 estudiantes en 3 páginas PDF con SHA-256 verificado y caracteres especiales seguros', async () => {
  const owner = 'closing-pdf-teacher';
  const boot = await service.bootstrap(owner);
  const tp = await service.teacherProfile(owner);
  await service.saveTeacherProfile(owner, {
    revision: tp.revision,
    profile: {
      fullName: 'Lic. José Ángel Núñez — Coordinador',
      schoolName: 'Liceo Científico «Dr. Miguel Canela Lázaro»',
      subject: 'Física',
      educationLevel: 'secundaria_c2_academica',
      regional: '07',
      district: '05',
      schoolCode: 'LIC-0705',
      shift: 'jornada_extendida',
    },
  });

  const course = await service.createCourse(owner, {
    code: '6B-55',
    name: '6.º B · Física Avanzada',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '6.º',
    section: 'B',
    subject: 'Física',
    shift: 'jornada_extendida',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });

  // 55 estudiantes con nombres largos, tildes y símbolos Unicode para probar paginación (21 por pág -> 3 páginas) y sanitización WinAnsi
  const rosterRows = Array.from({ length: 55 }, (_, i) => ({
    externalId: `MAT-55-${String(i + 1).padStart(3, '0')}`,
    number: i + 1,
    name:
      i === 0
        ? 'María José Peña-Almonte de la Concepción → Estudiante con Nombre Muy Largo para Prueba de Recorte'
        : `Estudiante Ñandú Académico #${i + 1}`,
  }));
  const imported = await service.importRoster(owner, course.id, rosterRows);
  assert.equal(imported.length, 55);

  // Emitir acta de cierre libre ANUAL
  const preview = await service.prepareClosing(
    owner,
    { courseId: course.id, period: 'ANUAL', freeClose: true, archiveAfterClose: true },
    false,
  );
  const archive = await service.generateClosingArchive(owner, {
    courseId: course.id,
    period: 'ANUAL',
    previewHash: preview.previewHash,
    freeClose: true,
    archiveAfterClose: true,
  });
  const fullArchive = await service.closingDocument(owner, archive.id);
  const teacherProfile = await service.teacherProfile(owner);

  const built = await buildClosingArchivePdf({
    archive: fullArchive,
    teacherProfile,
    schoolYear: '2026-2027',
    now: new Date('2026-12-18T15:00:00Z'),
  });

  assert.equal(built.pageCount, 3, '55 estudiantes a 21 por página deben paginarse en 3 hojas');
  assert.equal(built.integrityVerified, true);
  assert.equal(built.computedSha256, fullArchive.sha256);
  assert.ok(built.bytes.byteLength > 4000);

  // Verificar con pdf-lib que el PDF generado abre limpiamente, tiene 3 páginas Carta Horizontal (792x612) y metadatos
  const loadedPdf = await PDFDocument.load(built.bytes);
  assert.equal(loadedPdf.getPageCount(), 3);
  const firstPage = loadedPdf.getPage(0);
  assert.deepEqual(firstPage.getSize(), { width: 792, height: 612 });
  assert.match(loadedPdf.getTitle() ?? '', /6B-55/);
});

test('detecta si un acta en memoria fue alterada (integrityVerified = false) y también genera sábana en vivo sin acta previa', async () => {
  const owner = 'closing-pdf-live';
  const boot = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: '3A-LIVE',
    name: '3.º A · Lengua Española',
    educationLevel: 'secundaria_c1',
    gradeLevel: '3.º',
    section: 'A',
    subject: 'Lengua Española',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  await service.importRoster(owner, course.id, [
    { externalId: 'L-1', number: 1, name: 'Ana En Vivo' },
  ]);

  const teacherProfile = await service.teacherProfile(owner);
  const annualSummary = await service.annualRecovery(owner, course.id);

  const livePdf = await buildClosingArchivePdf({
    annualSummary,
    course,
    teacherProfile,
    schoolYear: '2026-2027',
  });
  assert.equal(livePdf.pageCount, 1);
  assert.equal(livePdf.integrityVerified, true);

  // Acta con contenido alterado respecto a su sha256 original
  const preview = await service.prepareClosing(
    owner,
    { courseId: course.id, period: 'P2', freeClose: true },
    false,
  );
  const tampered = {
    ...preview.document,
    markdownContent: preview.document.markdownContent + '\nAlteración no autorizada',
  };
  const tamperedPdf = await buildClosingArchivePdf({
    archive: tampered,
    teacherProfile,
  });
  assert.equal(tamperedPdf.integrityVerified, false);
});
