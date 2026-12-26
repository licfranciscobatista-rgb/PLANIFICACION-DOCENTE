import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import JSZip from 'jszip';
import {
  archiveMarkdownPath,
  buildAccountBackupBundle,
  verifyBackupBundle,
} from '../src/lib/account-backup-bundle';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `backup-bundle-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-12-20' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  await rm(resolved, { recursive: true, force: true });
});

test('empaqueta JSON anual, actas .md, sábanas CSV y MANIFEST.sha256 y supera verificación dry-run completa', async () => {
  const owner = 'backup-teacher';
  const boot = await service.bootstrap(owner);

  const course = await service.createCourse(owner, {
    code: '5C-BIO',
    name: '5.º C · Biología',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'C',
    subject: 'Ciencias de la Naturaleza',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });

  const [student] = await service.importRoster(owner, course.id, [
    { externalId: 'BIO-01', number: 1, name: 'Valeria Santos' },
  ]);

  await service.saveAttendance(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    date: '2026-11-12',
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: [{ studentId: student!.id, status: 'P', behavior: 9, discipline: 9, participation: 10 }],
  });

  const activePeriod = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const act = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period: activePeriod,
    category: 'exam',
    title: 'Laboratorio Celular',
    date: boot.plan.startDate,
    maxPoints: 100,
    scoringMode: 'points',
    activeForGrading: true,
  });
  const gv = await service.grades(owner, act.id);
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: act.id,
    revision: gv.activity.revision,
    rows: [{ studentId: student!.id, score: 94 }],
  });

  // Emitir acta .md oficial
  const preview = await service.prepareClosing(
    owner,
    { courseId: course.id, period: 'ANUAL', freeClose: true, archiveAfterClose: true },
    false,
  );
  const closedDoc = await service.generateClosingArchive(owner, {
    courseId: course.id,
    period: 'ANUAL',
    previewHash: preview.previewHash,
    freeClose: true,
    archiveAfterClose: true,
  });

  const exported = await service.exportData(owner);
  const annual = await service.annualRecovery(owner, course.id);

  const bundle = await buildAccountBackupBundle({
    exportedWorkspace: exported as Record<string, unknown>,
    annualSummaries: [annual],
    now: new Date('2026-12-20T16:00:00Z'),
  });

  assert.equal(bundle.fileName, 'respaldo-integral-2026-2027.zip');
  assert.equal(bundle.manifestSha256.length, 64);

  const verified = await verifyBackupBundle(bundle.bytes);
  assert.equal(verified.valid, true);
  assert.equal(verified.restorable, true);
  assert.equal(verified.issues.length, 0);
  assert.equal(verified.schoolYear, '2026-2027');
  assert.equal(verified.entityCounts.courses, 1);
  assert.equal(verified.entityCounts.students, 1);
  assert.equal(verified.entityCounts.activities, 1);
  assert.equal(verified.entityCounts.grades, 1);
  assert.equal(verified.entityCounts.closingArchives, 1);

  // Comprobar que el archivo .md del acta y el CSV están físicamente dentro del ZIP
  const zip = await JSZip.loadAsync(bundle.bytes);
  assert.ok(zip.file(archiveMarkdownPath(closedDoc)));
  assert.ok(zip.file('sabanas/5C-BIO-sabana-anual.csv'));
  assert.ok(zip.file('MANIFEST.sha256'));
});

test('verifyBackupBundle (dry-run) detecta alteración de bytes (HASH_MISMATCH), archivos inyectados (UNLISTED_FILE) y corrupción referencial (FK_ORPHAN_GRADE)', async () => {
  const owner = 'backup-tamper';
  const boot = await service.bootstrap(owner);
  const c = await service.createCourse(owner, {
    code: '1A-TAM',
    name: '1.º A · Prueba',
    educationLevel: 'secundaria_c1',
    gradeLevel: '1.º',
    section: 'A',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  await service.importRoster(owner, c.id, [{ externalId: 'T-1', number: 1, name: 'Luis' }]);

  const exported = await service.exportData(owner);
  const cleanBundle = await buildAccountBackupBundle({
    exportedWorkspace: exported as Record<string, unknown>,
  });

  // Caso 1: Alterar un archivo e inyectar un archivo extra sin actualizar MANIFEST.sha256
  const tamperedZip = await JSZip.loadAsync(cleanBundle.bytes);
  tamperedZip.file('bundle-metadata.json', '{"bundleFormat":"alterado"}');
  tamperedZip.file('intruso.txt', 'no autorizado');
  const tamperedBytes = await tamperedZip.generateAsync({ type: 'uint8array' });

  const rep1 = await verifyBackupBundle(tamperedBytes);
  assert.equal(rep1.valid, false);
  assert.equal(rep1.restorable, false);
  assert.ok(
    rep1.issues.some((i) => i.code === 'HASH_MISMATCH' && i.path === 'bundle-metadata.json'),
  );
  assert.ok(rep1.issues.some((i) => i.code === 'UNLISTED_FILE' && i.path === 'intruso.txt'));

  // Caso 2: Corrupción referencial (nota apuntando a estudiante y actividad inexistentes) con MANIFEST válido
  const brokenExport = structuredClone(exported) as Record<string, unknown>;
  (brokenExport.grades as unknown[]) = [
    {
      course_id: c.id,
      activity_id: '00000000-0000-4000-8000-999999999999',
      student_id: '00000000-0000-4000-8000-888888888888',
    },
  ];
  const brokenBundle = await buildAccountBackupBundle({
    exportedWorkspace: brokenExport,
  });

  const rep2 = await verifyBackupBundle(brokenBundle.bytes);
  assert.equal(rep2.valid, false);
  assert.equal(rep2.restorable, false);
  assert.ok(rep2.issues.some((i) => i.code === 'FK_ORPHAN_GRADE'));
});

test('un paquete que se infla al abrirlo se rechaza sin agotar la memoria', async () => {
  const bomb = new JSZip();
  bomb.file('MANIFEST.sha256', `${'0'.repeat(64)}  relleno.bin\n`);
  bomb.file('relleno.bin', Buffer.alloc(150 * 1024 * 1024));
  const bytes = await bomb.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  assert.ok(bytes.byteLength < 1024 * 1024, 'pesa menos de 1 MB comprimido');
  const report = await verifyBackupBundle(bytes);
  assert.equal(report.valid, false);
  assert.deepEqual(
    report.issues.map((issue) => issue.code),
    ['INVALID_ZIP'],
  );
});
