import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { startSchoolYear, yearOwner, schoolYears } from '../src/lib/school-years';
import { initializeDatabase, createTestDatabase } from '../src/lib/db';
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
  await service.saveTeacherTimetable(owner, {
    revision: 0,
    entries: [
      { id: 'm1', weekday: 1, startTime: '08:00', endTime: '08:40', courseId: c1.id, block: 1 },
      { id: 'm2', weekday: 2, startTime: '08:00', endTime: '08:40', courseId: c2.id, block: 1 },
    ],
  });
  const cut = { courseId: c1.id, period: boot.plan.period };
  const preview = await service.prepareClosing(owner, cut);
  await assert.rejects(
    () => service.generateClosingArchive(owner, { ...cut, previewHash: 'stale' }),
    /previa/,
  );
  const archive = await service.generateClosingArchive(owner, {
    ...cut,
    previewHash: preview.previewHash,
  });
  assert.ok(!archive.markdownContent.includes('| P4 |'));
  await assert.rejects(
    () => service.generateClosingArchive(owner, { ...cut, previewHash: preview.previewHash }),
    /cerrado/,
  );
  await assert.rejects(
    () => service.generateClosingArchive(owner, { ...cut, period: 'ANUAL' }),
    /pendientes/,
  );
  const update = () => db.query('UPDATE grades SET score=94 WHERE activity_id=$1', [act.id]);
  await assert.rejects(update, /PERIOD_LOCKED/);
  await assert.rejects(
    () =>
      db.query(
        "UPDATE evaluation_plans SET config=jsonb_set(config,'{startDate}',to_jsonb('2026-12-31'::text)) WHERE owner_id=$1 AND period=$2",
        [owner, cut.period],
      ),
    /PERIOD_LOCKED/,
  );
  await service.reopenPeriod(owner, { ...cut, reason: 'Corrección justificada' });
  await update();
  const rectified = { ...cut, reason: 'Corrección justificada' };
  const revision = await service.prepareClosing(owner, rectified);
  const v2 = await service.generateClosingArchive(owner, {
    ...rectified,
    previewHash: revision.previewHash,
  });
  assert.equal(v2.version, 2);
  assert.equal(v2.previousArchiveId, archive.id);
  await assert.rejects(
    () =>
      db.query('UPDATE course_closing_archives SET markdown_content=$1 WHERE id=$2', [
        'prueba',
        archive.id,
      ]),
    /ARCHIVE_IMMUTABLE/,
  );
  await assert.rejects(
    () => db.query('DELETE FROM course_closing_archives WHERE id=$1', [archive.id]),
    /ARCHIVE_IMMUTABLE/,
  );
  await assert.rejects(() => service.closingDocument('otro', archive.id), /encontró/);
  const duplicate = await service.closingDocument(owner, archive.id);
  assert.equal(duplicate.sha256, archive.sha256);
  await service.reopenPeriod(owner, { ...cut, reason: 'Comprobar archivo' });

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
    bootArchived.activities.some((a) => a.courseId === c1.id),
    false,
  );
  assert.equal('markdownContent' in bootArchived.closingArchives![0], false);
  assert.equal((await service.teacherTimetable(owner)).entries.length, 1);
  await assert.rejects(update, /COURSE_LOCKED/);
  const actualRevision = Number(
    (await db.query('SELECT revision FROM activities WHERE id=$1', [act.id])).rows[0].revision,
  );
  await assert.rejects(
    () =>
      service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: act.id,
        revision: actualRevision,
        rows: [{ studentId: student1.id, score: 81, comment: '' }],
      }),
    /COURSE_LOCKED/,
  );
  await service.saveTeacherTimetable(owner, await service.teacherTimetable(owner));
  assert.equal((await service.teacherTimetable(owner)).entries.length, 1);
  const exported = await service.exportData(owner);
  assert.equal(exported.closingArchives.length, 2);
  assert.equal(exported.courses.find((c) => c.id === c1.id)?.archived, true);
  const oldBackup = await service.generateClosingArchive(owner, {
    courseId: c1.id,
    period: 'RESPALDO',
  });
  await initializeDatabase(db);
  assert.equal((await service.closingDocument(owner, oldBackup.id)).sha256, oldBackup.sha256);
  const year = await startSchoolYear(db, owner, owner, '2027-2028');
  const url = 'https://test.invalid/?schoolYear=' + year;
  await assert.rejects(() => yearOwner(db, 'otro', url), /cuenta/);
  const next = await yearOwner(db, owner, url);
  assert.deepEqual(await schoolYears(db, owner), ['2026-2027', '2027-2028']);
  const nextBoot = await service.bootstrap(next);
  assert.equal(nextBoot.teacherProfile.schoolYear, year);
  assert.equal(nextBoot.plan.period, 'P1');
  assert.equal(nextBoot.courses.length, 0);
  assert.equal((await service.teacherTimetable(next)).entries.length, 0);
  await service.createCourse(next, {
    code: c1.code,
    name: c1.name,
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '4.º',
    section: 'B',
    subject: 'Matemática',
    startDate: '2027-08-01',
    endDate: '2028-06-30',
  });
  assert.equal((await service.bootstrap(next)).courses[0].schoolYear, year);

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
  assert.equal((await service.teacherTimetable(owner)).entries.length, 2);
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
  const remove = { courseId: c1.id, confirmCode: c1.code };
  await assert.rejects(() => service.deleteCourse(owner, remove), /Archiva/);
  await service.archiveCourse(owner, { courseId: c1.id, archived: true });
  const previous = process.env.COURSE_RETENTION_DAYS;
  delete process.env.COURSE_RETENTION_DAYS;
  await assert.rejects(() => service.deleteCourse(owner, remove), /indefinida/);
  process.env.COURSE_RETENTION_DAYS = '0';
  await assert.rejects(() => service.deleteCourse(owner, remove), /respaldo/);
  await assert.rejects(
    () => service.deleteCourse(owner, { ...remove, backupId: oldBackup.id }),
    /revisión/,
  );
  const backup = await service.generateClosingArchive(owner, {
    courseId: c1.id,
    period: 'RESPALDO',
  });
  assert.equal(
    (await service.generateClosingArchive(owner, { courseId: c1.id, period: 'RESPALDO' })).id,
    backup.id,
  );
  const confirm = { ...remove, backupId: backup.id };
  await db.exec('CREATE TABLE hold_test(id uuid REFERENCES courses(id))');
  await db.query('INSERT INTO hold_test VALUES ($1)', [c1.id]);
  await assert.rejects(() => service.deleteCourse(owner, confirm), /foreign key/i);
  assert.equal(
    Number(
      (await db.query('SELECT score FROM grades WHERE activity_id=$1', [act.id])).rows[0].score,
    ),
    94,
  );
  await db.exec('DROP TABLE hold_test');
  const deleted = await service.deleteCourse(owner, confirm);
  if (previous === undefined) delete process.env.COURSE_RETENTION_DAYS;
  else process.env.COURSE_RETENTION_DAYS = previous;
  const tt = await service.teacherTimetable(owner);
  assert.deepEqual(
    tt.entries.map((e) => e.courseId),
    [c2.id],
  );
  await service.saveTeacherTimetable(owner, tt);
  assert.equal((await service.bootstrap(next)).courses.length, 1);
  const empty = await service.createCourse(owner, {
    code: 'T',
    preloadCompetencies: false,
    name: 'Temporal',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  await assert.rejects(() => service.deleteCourse(owner, { courseId: empty.id }));
  await service.deleteCourse(owner, { courseId: empty.id, confirmCode: 'T' });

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

test('Las actas dañadas se bloquean en lectura y exportación sin alterar otros docentes', async () => {
  const id = randomUUID(),
    owner = 'invalid-doc';
  await service.bootstrap(owner);
  await db.query(
    "INSERT INTO course_closing_archives(id,owner_id,course_code,course_name,period,markdown_content,sha256) VALUES($1,$2,'X','Demo','P2','dañado','incorrecto')",
    [id, owner],
  );
  await assert.rejects(() => service.closingDocument(owner, id), /integridad/);
  await assert.rejects(() => service.exportData(owner), /integridad/);
  assert.ok((await service.listClosingArchives('lifecycle-teacher')).length > 0);
});
test('Migrar dos veces conserva identidades, matrícula y acta original de la versión anterior', async () => {
  const legacy = new PGlite();
  try {
    const sql = await readFile('src/lib/schema.sql', 'utf8');
    const before = sql.split('-- Legacy workspaces')[0];
    assert.ok(before.length < sql.length);
    await legacy.exec('BEGIN;' + before + ';COMMIT;');
    const id = randomUUID(),
      student = randomUUID(),
      archive = randomUUID(),
      body = 'Informe original · P1';
    await legacy.exec("INSERT INTO workspaces(owner_id) VALUES('original')");
    await legacy.query(
      "INSERT INTO courses(id,owner_id,code,name) VALUES($1,'original','X','Curso')",
      [id],
    );
    await legacy.query(
      "INSERT INTO students(id,owner_id,course_id,external_id,number,name) VALUES($1,'original',$2,'test',1,'Prueba')",
      [student, id],
    );
    await legacy.query(
      "INSERT INTO course_closing_archives(id,owner_id,course_id,course_code,course_name,period,markdown_content,sha256) VALUES($1,'original',$2,'X','Curso','P1',$3,$4)",
      [archive, id, body, createHash('sha256').update(body).digest('hex')],
    );
    for (let i = 0; i < 2; i++) await legacy.exec('BEGIN;' + sql + ';COMMIT;');
    assert.deepEqual(
      (
        await legacy.query(
          'SELECT a.id,a.markdown_content,a.archive_type,c.school_year,c.id AS course,s.id AS student FROM course_closing_archives a JOIN courses c ON a.course_id=c.id JOIN students s ON s.course_id=c.id',
        )
      ).rows,
      [
        {
          id: archive,
          markdown_content: body,
          archive_type: 'legacy',
          school_year: '2026-2027',
          course: id,
          student,
        },
      ],
    );
  } finally {
    await legacy.close();
  }
});

test('Cierre libre sin clases/actividades, candado solo lectura, inactividad 20 días y reciclaje de estudiantes', async () => {
  const owner = 'advanced-teacher';
  const boot = await service.bootstrap(owner);

  const cOld = await service.createCourse(owner, {
    code: '5B-OLD',
    name: '5.º B · Matemática',
    educationLevel: 'primaria_c2',
    gradeLevel: '5.º',
    section: 'B',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });

  await service.importRoster(owner, cOld.id, [
    { externalId: 'r-1', number: 1, name: 'Estudiante Se Queda' },
    { externalId: 'r-2', number: 2, name: 'Estudiante Se Fue' },
  ]);

  // Simular que pasaron 25 días sin clases ni asistencia en cOld
  await db.query("UPDATE courses SET created_at = '2026-10-20T12:00:00Z' WHERE id = $1", [
    cOld.id,
  ]);
  const bootInactive = await service.bootstrap(owner);
  const oldState = bootInactive.courses.find((c) => c.id === cOld.id);
  assert.ok(oldState, 'El curso activo debe aparecer');
  assert.equal(oldState.isInactive, true);
  assert.ok((oldState.inactiveDays ?? 0) >= 20);

  // Cierre libre sin actividades ni clases ni notas completas, archivando en solo lectura
  const preview = await service.prepareClosing(
    owner,
    { courseId: cOld.id, period: 'ANUAL', freeClose: true, archiveAfterClose: true },
    false,
  );
  const closedDoc = await service.generateClosingArchive(owner, {
    courseId: cOld.id,
    period: 'ANUAL',
    previewHash: preview.previewHash,
    freeClose: true,
    archiveAfterClose: true,
  });
  assert.equal(closedDoc.courseId, cOld.id);

  // Candado real de solo lectura en el servidor mientras está archivado
  await assert.rejects(
    () =>
      service.createActivity(owner, {
        requestId: randomUUID(),
        courseId: cOld.id,
        period: boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4',
        category: 'exam',
        title: 'Bloqueada',
        date: boot.plan.startDate,
        maxPoints: 100,
        scoringMode: 'points',
        activeForGrading: true,
      }),
    /solo lectura/i,
  );

  // Reciclar curso viejo tomando solo al estudiante que se queda + uno nuevo
  const recyclable = await service.listRecyclableCourses(owner);
  const foundOld = recyclable.find((c) => c.id === cOld.id);
  assert.ok(foundOld && foundOld.archived === true);

  const cNew = await service.createCourse(owner, {
    code: '6B-NEW',
    name: '6.º B · Matemática',
    educationLevel: 'primaria_c2',
    gradeLevel: '6.º',
    section: 'B',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
    recycledStudents: [
      { name: 'Estudiante Se Queda' },
      { name: 'Estudiante Nuevo' },
    ],
  });

  assert.equal(cNew.students.length, 2);
  assert.equal(cNew.students[0]?.name, 'Estudiante Se Queda');
  assert.equal(cNew.students[1]?.name, 'Estudiante Nuevo');
});
