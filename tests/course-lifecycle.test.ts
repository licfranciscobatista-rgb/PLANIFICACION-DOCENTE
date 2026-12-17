import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `lifecycle-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-11-20' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('lifecycle-'));
  await rm(resolved, { recursive: true, force: true });
});

test('Propuesta 3: genera acta .md inmutable con SHA-256, archiva/restaura cursos y elimina atómicamente conservando actas', async () => {
  const owner = 'lifecycle-teacher';
  const boot = await service.bootstrap(owner);

  const c1 = await service.createCourse(owner, {
    code: '4B-MAT',
    name: '4.º B · Matemática',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '4.º',
    section: 'B',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });

  const c2 = await service.createCourse(owner, {
    code: '5A-FIS',
    name: '5.º A · Física',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Física',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });

  const [student1] = await service.importRoster(owner, c1.id, [
    { externalId: 'lc-1', number: 1, name: 'Ana Cierre' },
  ]);
  await service.importRoster(owner, c2.id, [
    { externalId: 'lc-2', number: 1, name: 'Luis Activo' },
  ]);

  const afterRoster = await service.bootstrap(owner);
  const comp1 = afterRoster.specificCompetencies.find((c) => c.courseId === c1.id);
  assert.ok(comp1, 'Debe existir una competencia específica para el curso 1');

  const activePeriod = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const act = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: c1.id,
    period: activePeriod,
    category: 'exam',
    title: 'Práctica de cierre',
    date: boot.plan.startDate,
    maxPoints: 100,
    scoringMode: 'points',
    activeForGrading: true,
  });

  if (comp1) {
    await service.assignSpecificCompetency(owner, {
      activityId: act.id,
      specificCompetencyId: comp1.id,
    });
  }

  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: act.id,
    revision: act.revision,
    rows: [{ studentId: student1.id, score: 88, comment: 'Buen desempeño' }],
  });

  await service.saveRecoveries(owner, {
    courseId: c1.id,
    rows: [
      {
        studentId: student1.id,
        rp1: 80,
        rp2: null,
        rp3: null,
        rp4: null,
        completivoExam: null,
        extraordinarioExam: null,
        notes: 'Cierre de período',
      },
    ],
  });

  // 1. Generar acta final .md inmutable con SHA-256
  const archive = await service.generateClosingArchive(owner, {
    courseId: c1.id,
    period: boot.plan.period,
  });
  assert.equal(archive.courseId, c1.id);
  assert.equal(archive.courseCode, '4B-MAT');
  assert.equal(archive.studentCount, 1);
  assert.match(archive.markdownContent, /4B-MAT/);
  assert.match(archive.markdownContent, /Ana Cierre/);
  const expectedHash = createHash('sha256').update(archive.markdownContent, 'utf8').digest('hex');
  assert.equal(archive.sha256, expectedHash);

  // 2. Archivar y restaurar curso
  const archivedRes = await service.archiveCourse(owner, { courseId: c1.id, archived: true });
  assert.equal(archivedRes.archived, true);

  const bootArchived = await service.bootstrap(owner);
  assert.equal(
    bootArchived.courses.some((c) => c.id === c1.id),
    false,
    'El curso archivado no debe aparecer en cursos activos',
  );
  assert.equal(
    (bootArchived.archivedCourses ?? []).some((c) => c.id === c1.id),
    true,
    'El curso archivado debe aparecer en archivedCourses',
  );
  assert.equal(
    (bootArchived.closingArchives ?? []).some((a) => a.id === archive.id),
    true,
    'El acta .md debe listarse en closingArchives',
  );

  await service.archiveCourse(owner, { courseId: c1.id, archived: false });
  const bootRestored = await service.bootstrap(owner);
  assert.equal(
    bootRestored.courses.some((c) => c.id === c1.id),
    true,
    'El curso restaurado debe volver a cursos activos',
  );

  // 3. Eliminación atómica: rechaza confirmCode incorrecto
  await assert.rejects(
    () => service.deleteCourse(owner, { courseId: c1.id, confirmCode: 'OTRO' }),
    /código|confirm/i,
  );

  // Eliminación con confirmCode exacto
  const deleted = await service.deleteCourse(owner, { courseId: c1.id, confirmCode: '4B-MAT' });
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.code, '4B-MAT');

  // Verificar que el curso 1 desapareció, el curso 2 sigue intacto y el acta .md se conserva
  const bootAfterDelete = await service.bootstrap(owner);
  assert.equal(
    bootAfterDelete.courses.some((c) => c.id === c1.id),
    false,
  );
  assert.equal(
    (bootAfterDelete.archivedCourses ?? []).some((c) => c.id === c1.id),
    false,
  );
  assert.equal(
    bootAfterDelete.courses.some((c) => c.id === c2.id),
    true,
    'El curso 2 no debe verse afectado',
  );
  assert.equal(
    (bootAfterDelete.closingArchives ?? []).some((a) => a.id === archive.id),
    true,
    'El acta .md inmutable debe conservarse tras eliminar el curso',
  );

  const orphanStudents = await db.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM students WHERE course_id = $1',
    [c1.id],
  );
  assert.equal(Number(orphanStudents.rows[0]?.count ?? 0), 0);
});
