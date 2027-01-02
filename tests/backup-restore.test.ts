import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import JSZip from 'jszip';
import { buildAccountBackupBundle } from '../src/lib/account-backup-bundle';
import { requireSameOrigin as assertBackupSameOrigin } from '../src/lib/api-response';
import { restoreAccountBackupBundle } from '../src/lib/backup-restore';
import { readLimitedFormData as readBackupBoundedForm } from '../src/lib/limited-form';
import { createTestDatabase } from '../src/lib/db';
import { defaultProfileForLevel } from '../src/lib/minerd';
import {
  createQuickGradeBatch,
  getQuickGradeSheet,
  saveQuickGradeScores,
} from '../src/lib/quick-grades';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `backup-restore-${randomUUID()}`);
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

test('Round-trip transaccional completo: sql-dry-run con SAVEPOINT (0 filas), remapeo íntegro de grafo UUID en la misma BD, preservación de cursos cerrados, rúbricas, quick-grades, actas v1->v2 y rechazo sobre registro no vacío', async () => {
  const sourceOwner = 'restore-source-teacher';
  const boot = await service.bootstrap(sourceOwner);

  const prof = await service.teacherProfile(sourceOwner);
  await service.saveTeacherProfile(sourceOwner, {
    revision: prof.revision,
    profile: {
      fullName: 'Dra. Carmen Estrella',
      schoolName: 'Liceo Experimental Restauración',
      subject: 'Química',
      educationLevel: 'secundaria_c2_academica',
      regional: '15',
      district: '03',
      schoolCode: 'LER-1503',
      shift: 'jornada_extendida',
    },
  });

  const customProfile = defaultProfileForLevel('secundaria_c2_academica');
  customProfile.preset = 'custom';
  customProfile.grading = {
    methods: ['points', 'rubric', 'checklist', 'scale'],
    defaultMethod: 'points',
  };

  // Curso 1 (quedará cerrado y archivado con cadena de actas v1 -> v2)
  const cClosed = await service.createCourse(sourceOwner, {
    code: '5A-QUI',
    name: '5.º A · Química',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Química',
    shift: 'jornada_extendida',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
    evaluationProfile: customProfile,
  });

  // Curso 2 (quedará activo con rúbrica de catálogo + matriz rápida + seguimiento + recuperación)
  const cActive = await service.createCourse(sourceOwner, {
    code: '6B-QUI',
    name: '6.º B · Química Orgánica',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '6.º',
    section: 'B',
    subject: 'Química',
    shift: 'jornada_extendida',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
    evaluationProfile: customProfile,
  });

  const [stClosed] = await service.importRoster(sourceOwner, cClosed.id, [
    { externalId: 'Q5-01', number: 1, name: 'Laura Cerrada' },
  ]);
  const [stAct1, stAct2] = await service.importRoster(sourceOwner, cActive.id, [
    { externalId: 'Q6-01', number: 1, name: 'Marco Activo' },
    { externalId: 'Q6-02', number: 2, name: 'Nadia Recuperación' },
  ]);

  const activePeriod = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const bootMid = await service.bootstrap(sourceOwner);
  const compClosed = bootMid.specificCompetencies.find((c) => c.courseId === cClosed.id)!;
  const compActive = bootMid.specificCompetencies.find((c) => c.courseId === cActive.id)!;

  // Actividad en cClosed + notas + asistencia + acta v1 -> reapertura -> acta v2 + archivo
  const actClosed = await service.createActivity(sourceOwner, {
    requestId: randomUUID(),
    courseId: cClosed.id,
    period: activePeriod,
    category: 'exam',
    title: 'Parcial Estequiometría',
    date: boot.plan.startDate,
    maxPoints: 100,
    scoringMode: 'points',
    activeForGrading: true,
  });
  await service.assignSpecificCompetency(sourceOwner, {
    activityId: actClosed.id,
    specificCompetencyId: compClosed.id,
  });
  const gvClosed = await service.grades(sourceOwner, actClosed.id);
  await service.saveGrades(sourceOwner, {
    requestId: randomUUID(),
    activityId: actClosed.id,
    revision: gvClosed.activity.revision,
    rows: [{ studentId: stClosed!.id, score: 89, comment: 'Sólido' }],
  });
  await service.saveAttendance(sourceOwner, {
    requestId: randomUUID(),
    courseId: cClosed.id,
    date: '2026-11-05',
    block: 1,
    revision: 0,
    lessonType: 'practica',
    rows: [
      { studentId: stClosed!.id, status: 'P', behavior: 10, discipline: 10, participation: 10 },
    ],
  });

  const prevV1 = await service.prepareClosing(
    sourceOwner,
    { courseId: cClosed.id, period: 'ANUAL', freeClose: true, archiveAfterClose: false },
    false,
  );
  await service.generateClosingArchive(sourceOwner, {
    courseId: cClosed.id,
    period: 'ANUAL',
    previewHash: prevV1.previewHash,
    freeClose: true,
    archiveAfterClose: false,
  });
  await service.reopenPeriod(sourceOwner, {
    courseId: cClosed.id,
    period: 'ANUAL',
    reason: 'Ajuste de acta final con observación',
  });
  const prevV2 = await service.prepareClosing(
    sourceOwner,
    {
      courseId: cClosed.id,
      period: 'ANUAL',
      reason: 'Emisión v2 definitiva',
      freeClose: true,
      archiveAfterClose: true,
    },
    false,
  );
  await service.generateClosingArchive(sourceOwner, {
    courseId: cClosed.id,
    period: 'ANUAL',
    reason: 'Emisión v2 definitiva',
    previewHash: prevV2.previewHash,
    freeClose: true,
    archiveAfterClose: true,
  });

  // Criterio de catálogo (4 niveles) + Rúbrica + Captura rápida + Recuperación + Seguimiento + Horario en cActive
  const catalogCrit = await service.saveEvaluationCriterion(sourceOwner, {
    label: 'Precisión en laboratorio químico',
    levels: [
      { label: 'Insuficiente', points: 5, description: 'Requiere guía constante' },
      { label: 'Suficiente', points: 10, description: 'Identifica reactivos con apoyo' },
      { label: 'Bueno', points: 15, description: 'Mide volúmenes con leve margen' },
      { label: 'Excelente', points: 20, description: 'Autónomo y exacto' },
    ],
  });

  const actRubric = await service.createActivity(sourceOwner, {
    requestId: randomUUID(),
    courseId: cActive.id,
    period: activePeriod,
    category: 'sequence',
    title: 'Rúbrica Titulación',
    date: '2026-11-10',
    maxPoints: 20,
    scoringMode: 'rubric',
    activeForGrading: true,
    rubric: [
      {
        id: catalogCrit.id,
        label: catalogCrit.label,
        levels: catalogCrit.levels,
      },
    ],
  });
  await service.assignSpecificCompetency(sourceOwner, {
    activityId: actRubric.id,
    specificCompetencyId: compActive.id,
  });
  const gvRubric = await service.grades(sourceOwner, actRubric.id);
  await service.saveGrades(sourceOwner, {
    requestId: randomUUID(),
    activityId: actRubric.id,
    revision: gvRubric.activity.revision,
    rows: [
      { studentId: stAct1!.id, score: null, criterionLevels: { [catalogCrit.id]: 3 } },
      { studentId: stAct2!.id, score: null, criterionLevels: { [catalogCrit.id]: 0 } },
    ],
  });

  await createQuickGradeBatch(db, sourceOwner, {
    courseId: cActive.id,
    period: activePeriod,
    title: 'Quizzes Orgánica',
    columns: [{ label: 'Quiz Enlaces', maxPoints: 10, category: 'exam' }],
  });
  const qSheet = await getQuickGradeSheet(db, sourceOwner, cActive.id, activePeriod);
  const qBatch = qSheet.batches[0]!;
  await saveQuickGradeScores(db, sourceOwner, {
    batchId: qBatch.id,
    revision: qBatch.revision,
    rows: [
      { studentId: stAct1!.id, scores: { [qBatch.columns[0]!.id]: 9 } },
      { studentId: stAct2!.id, scores: { [qBatch.columns[0]!.id]: 5 } },
    ],
  });

  await service.saveRecoveries(sourceOwner, {
    courseId: cActive.id,
    rows: [
      {
        studentId: stAct2!.id,
        rp1: null,
        rp2: 75,
        rp3: null,
        rp4: null,
        completivoExam: null,
        extraordinarioExam: null,
        notes: 'Niveló en tutoría',
      },
    ],
  });

  await service.saveStudentFollowup(sourceOwner, {
    courseId: cActive.id,
    studentId: stAct2!.id,
    period: activePeriod,
    entryDate: '2026-11-18',
    kind: 'plan_refuerzo',
    visibility: 'padres',
    title: 'Refuerzo enlaces covalentes',
    notes: 'Asistió a práctica guiada',
    resolved: true,
  });

  const tt = await service.teacherTimetable(sourceOwner);
  await service.saveTeacherTimetable(sourceOwner, {
    revision: tt.revision,
    blockTimes: [{ block: 1, startTime: '08:00', endTime: '08:45' }],
    entries: [
      {
        id: randomUUID(),
        weekday: 2,
        block: 1,
        startTime: '08:00',
        endTime: '08:45',
        courseId: cActive.id,
      },
    ],
  });

  // Empaquetar respaldo .zip del docente origen
  const exported = await service.exportData(sourceOwner);
  const sumClosed = await service.annualRecovery(sourceOwner, cClosed.id);
  const sumActive = await service.annualRecovery(sourceOwner, cActive.id);
  const bundle = await buildAccountBackupBundle({
    exportedWorkspace: exported as Record<string, unknown>,
    annualSummaries: [sumClosed, sumActive],
  });

  // 1. Prueba sql-dry-run en cuenta destino vacía: ejecuta 100% SQL y revierte con SAVEPOINT (0 cursos persistidos)
  const targetAccount = 'restore-target-teacher';
  const dryRes = await restoreAccountBackupBundle(db, bundle.bytes, {
    accountOwnerId: targetAccount,
    targetWorkspaceOwnerId: targetAccount,
    mode: 'sql-dry-run',
  });
  assert.equal(dryRes.committed, false);
  assert.equal(dryRes.inserted.courses, 2);
  assert.equal(dryRes.inserted.students, 3);
  assert.equal(dryRes.inserted.closingArchives, 2);

  const countAfterDry = Number(
    (
      await db.query<{ n: number }>('SELECT count(*)::int AS n FROM courses WHERE owner_id=$1', [
        targetAccount,
      ])
    ).rows[0]?.n ?? 0,
  );
  const wsAfterDry = Number(
    (
      await db.query<{ n: number }>('SELECT count(*)::int AS n FROM workspaces WHERE owner_id=$1', [
        targetAccount,
      ])
    ).rows[0]?.n ?? 0,
  );
  assert.equal(
    countAfterDry,
    0,
    'sql-dry-run no debe persistir ninguna fila en courses tras el SAVEPOINT',
  );
  assert.equal(
    wsAfterDry,
    0,
    'sql-dry-run no debe persistir ninguna fila en workspaces tras el SAVEPOINT',
  );

  // 2. Restauración real en la MISMA instancia de PostgreSQL (obliga a remapear todos los UUIDs sin romper FKs!)
  const realRes = await restoreAccountBackupBundle(db, bundle.bytes, {
    accountOwnerId: targetAccount,
    targetWorkspaceOwnerId: targetAccount,
    mode: 'restore-into-empty',
  });
  assert.equal(realRes.committed, true);
  assert.ok(
    realRes.remappedUuidCount >= 10,
    'Todos los UUIDs ocupados por sourceOwner debieron remapearse',
  );

  // 3. Verificar paridad funcional exacta en la cuenta restaurada
  const restoredBoot = await service.bootstrap(targetAccount);
  assert.equal(restoredBoot.teacherProfile.fullName, 'Dra. Carmen Estrella');
  assert.equal(restoredBoot.courses.length, 1);
  assert.equal(restoredBoot.courses[0]?.code, '6B-QUI');
  assert.equal((restoredBoot.archivedCourses ?? []).length, 1);
  assert.equal(restoredBoot.archivedCourses?.[0]?.code, '5A-QUI');

  const restoredActiveCourse = restoredBoot.courses[0]!;
  const restoredClosedCourse = restoredBoot.archivedCourses![0]!;
  assert.notEqual(
    restoredActiveCourse.id,
    cActive.id,
    'El curso restaurado tiene nuevo UUID sin chocar con el original',
  );

  // Horario remapeado al nuevo courseId
  const restoredTt = await service.teacherTimetable(targetAccount);
  assert.equal(restoredTt.entries.length, 1);
  assert.equal(restoredTt.entries[0]?.courseId, restoredActiveCourse.id);

  // Notas por rúbrica, quick-grades, recuperación y seguimiento intactos
  const restoredAct = restoredBoot.activities.find((a) => a.courseId === restoredActiveCourse.id)!;
  const restoredGrades = await service.grades(targetAccount, restoredAct.id);
  assert.equal(restoredGrades.rows[0]?.score, 20);
  assert.equal(restoredGrades.rows[1]?.score, 5);

  const restoredQSheet = await getQuickGradeSheet(
    db,
    targetAccount,
    restoredActiveCourse.id,
    activePeriod,
  );
  assert.equal(restoredQSheet.batches.length, 1);

  const restoredRec = await service.annualRecovery(targetAccount, restoredActiveCourse.id);
  assert.equal(restoredRec.rows[1]?.recovery.rp2, 75);

  const restoredFollowups = await service.studentFollowups(
    targetAccount,
    restoredActiveCourse.id,
    restoredActiveCourse.students[1]!.id,
  );
  assert.equal(restoredFollowups.length, 1);
  assert.equal(restoredFollowups[0]?.title, 'Refuerzo enlaces covalentes');

  // Las 2 actas .md restauradas pasan verificación criptográfica de integridad en closingDocument() y mantienen cadena v1 -> v2
  const restoredArchives = await service.listClosingArchives(targetAccount);
  assert.equal(restoredArchives.length, 2);
  const archV1 = await service.closingDocument(
    targetAccount,
    restoredArchives.find((a) => a.version === 1)!.id,
  );
  const archV2 = await service.closingDocument(
    targetAccount,
    restoredArchives.find((a) => a.version === 2)!.id,
  );
  assert.equal(archV2.previousArchiveId, archV1.id);
  assert.equal(archV2.courseId, restoredClosedCourse.id);

  // El curso archivado restaurado conserva su candado real COURSE_LOCKED
  await assert.rejects(
    () =>
      service.createActivity(targetAccount, {
        requestId: randomUUID(),
        courseId: restoredClosedCourse.id,
        period: activePeriod,
        category: 'exam',
        title: 'Intento escritura',
        date: boot.plan.startDate,
        maxPoints: 100,
        scoringMode: 'points',
        activeForGrading: true,
      }),
    /COURSE_LOCKED/,
  );

  // 4. Intentar restaurar encima de un registro que ya tiene cursos es rechazado (WORKSPACE_NOT_EMPTY) sin borrar nada
  await assert.rejects(
    () =>
      restoreAccountBackupBundle(db, bundle.bytes, {
        accountOwnerId: targetAccount,
        targetWorkspaceOwnerId: targetAccount,
        mode: 'restore-into-empty',
      }),
    (err: unknown) => (err as { code?: string }).code === 'WORKSPACE_NOT_EMPTY',
  );

  // 5. Una copia en otro año escolar de la misma cuenta. No puede ocupar el lugar de un año por venir:
  // «Iniciar otro año» ya no podría abrirlo vacío.
  await assert.rejects(
    () =>
      restoreAccountBackupBundle(db, bundle.bytes, {
        accountOwnerId: targetAccount,
        targetWorkspaceOwnerId: targetAccount,
        targetSchoolYear: '2027-2028',
        mode: 'restore-as-new-workspace',
      }),
    (err: unknown) => (err as { code?: string }).code === 'FUTURE_SCHOOL_YEAR',
  );
  const asNewYear = await restoreAccountBackupBundle(db, bundle.bytes, {
    accountOwnerId: targetAccount,
    targetWorkspaceOwnerId: targetAccount,
    targetSchoolYear: '2021-2022',
    mode: 'restore-as-new-workspace',
  });
  assert.equal(asNewYear.committed, true);
  assert.equal(asNewYear.schoolYear, '2021-2022');
  const boot2021 = await service.bootstrap(asNewYear.targetOwnerId);
  assert.equal(boot2021.courses.length, 1);
  assert.equal((boot2021.archivedCourses ?? []).length, 1);

  // 6. Tortura A: paquete .zip adulterado se bloquea con INVALID_BACKUP_BUNDLE antes de tocar SQL
  const tamperedZip = await JSZip.loadAsync(bundle.bytes);
  tamperedZip.file('sabanas/adulterado.csv', 'inyeccion');
  const tamperedBytes = await tamperedZip.generateAsync({ type: 'uint8array' });
  const neverTouchedOwner = 'never-touched-teacher';
  await assert.rejects(
    () =>
      restoreAccountBackupBundle(db, tamperedBytes, {
        accountOwnerId: neverTouchedOwner,
        targetWorkspaceOwnerId: neverTouchedOwner,
        mode: 'restore-into-empty',
      }),
    (err: unknown) => (err as { code?: string }).code === 'INVALID_BACKUP_BUNDLE',
  );
  const wsNeverTouched = Number(
    (
      await db.query<{ n: number }>('SELECT count(*)::int AS n FROM workspaces WHERE owner_id=$1', [
        neverTouchedOwner,
      ])
    ).rows[0]?.n ?? 0,
  );
  assert.equal(wsNeverTouched, 0, 'Un paquete inválido no debe crear siquiera el workspace');

  // 7. Tortura B: fallo a mitad de transacción por CHECK constraint de PostgreSQL (rollback atómico total = 0 filas huérfanas)
  const poisonZip = await JSZip.loadAsync(bundle.bytes);
  const rawExportObj = JSON.parse(
    await poisonZip.file('backup/workspace-export.json')!.async('string'),
  ) as { sessions: Record<string, unknown>[] };
  // `lesson_type` acepta cualquier string en Zod del verificador, pero PostgreSQL tiene CHECK(lesson_type IN (...))
  rawExportObj.sessions[0]!.lesson_type = 'tipo_invalido_dispara_check_sql';
  const poisonedJson = JSON.stringify(rawExportObj, null, 2);
  poisonZip.file('backup/workspace-export.json', poisonedJson);

  // Recalcular MANIFEST.sha256 para que pase verifyBackupBundle y falle exactamente a mitad de los INSERTs
  const manifestLines: string[] = [];
  for (const entry of Object.values(poisonZip.files)) {
    if (entry.dir || entry.name === 'MANIFEST.sha256') continue;
    const entryBytes = await entry.async('uint8array');
    const digest = createHash('sha256').update(entryBytes).digest('hex');
    manifestLines.push(`${digest}  ${entry.name}`);
  }
  manifestLines.sort();
  poisonZip.file('MANIFEST.sha256', manifestLines.join('\n') + '\n');
  const poisonBytes = await poisonZip.generateAsync({ type: 'uint8array' });

  const rollbackOwner = 'atomic-rollback-teacher';
  await assert.rejects(() =>
    restoreAccountBackupBundle(db, poisonBytes, {
      accountOwnerId: rollbackOwner,
      targetWorkspaceOwnerId: rollbackOwner,
      mode: 'restore-into-empty',
    }),
  );

  for (const table of ['workspaces', 'courses', 'students', 'class_sessions']) {
    const remaining = Number(
      (
        await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE owner_id=$1`, [
          rollbackOwner,
        ])
      ).rows[0]?.n ?? 0,
    );
    assert.equal(remaining, 0, `Rollback atómico falló: quedaron filas huérfanas en ${table}`);
  }

  // 8. Tortura C: rechazo de año escolar duplicado (SCHOOL_YEAR_EXISTS) y triple restauración multi-año sin colisión UUID
  await assert.rejects(
    () =>
      restoreAccountBackupBundle(db, bundle.bytes, {
        accountOwnerId: targetAccount,
        targetWorkspaceOwnerId: targetAccount,
        targetSchoolYear: '2021-2022',
        mode: 'restore-as-new-workspace',
      }),
    (err: unknown) => (err as { code?: string }).code === 'SCHOOL_YEAR_EXISTS',
  );

  const as2022 = await restoreAccountBackupBundle(db, bundle.bytes, {
    accountOwnerId: targetAccount,
    targetWorkspaceOwnerId: targetAccount,
    targetSchoolYear: '2022-2023',
    mode: 'restore-as-new-workspace',
  });
  assert.equal(as2022.committed, true);
  assert.notEqual(as2022.targetOwnerId, asNewYear.targetOwnerId);
});

test('Seguridad HTTP de backup-restore: validación Origin detrás de proxy inverso TLS (Render x-forwarded-proto/host), rechazo CSRF 403 y corte por streaming > límite (413) sin desbordar RAM', async () => {
  // 1. Detrás de proxy inverso sin APP_URL: request.url interno http://0.0.0.0:10000 pero cabeceras x-forwarded-*
  const behindProxyReq = new Request('http://0.0.0.0:10000/api/registro/backup-restore', {
    method: 'POST',
    headers: {
      origin: 'https://registro-docente-ie76.onrender.com',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'registro-docente-ie76.onrender.com',
    },
  });
  assert.doesNotThrow(() => assertBackupSameOrigin(behindProxyReq));

  // 2. Ataque CSRF desde otro dominio o sin cabecera Origin -> 403
  const crossSiteReq = new Request('http://0.0.0.0:10000/api/registro/backup-restore', {
    method: 'POST',
    headers: {
      origin: 'https://atacante.example.com',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'registro-docente-ie76.onrender.com',
    },
  });
  assert.throws(
    () => assertBackupSameOrigin(crossSiteReq),
    (err: unknown) => (err as { status?: number }).status === 403,
  );

  // 3. Stream multipart que miente en Content-Length (sin declararlo) y supera el límite -> aborta lectura con 413
  let chunksPulled = 0;
  const giantStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksPulled += 1;
      if (chunksPulled > 10) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(512 * 1024)); // 512 KB por chunk
    },
  });
  const oversizedReq = new Request(
    'https://registro-docente-ie76.onrender.com/api/registro/backup-restore',
    {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=---x' },
      body: giantStream,
      // @ts-expect-error Node fetch requiere duplex: 'half' para streams en Request
      duplex: 'half',
    },
  );
  await assert.rejects(
    () => readBackupBoundedForm(oversizedReq, 200 * 1024, 'Demasiado grande'),
    (err: unknown) => (err as { status?: number }).status === 413,
  );
  assert.ok(
    chunksPulled <= 4,
    'El lector debe abortar el stream inmediatamente al cruzar el límite',
  );
});

test('Compatibilidad extendida de backup-restore: restaura family_messages, teaching_resources, curriculum_sequences y daily_assessment_windows con remapeo UUID completo', async () => {
  const baseOwner = 'ext-source-owner';
  const boot = await service.bootstrap(baseOwner);
  const course = await service.createCourse(baseOwner, {
    code: '2B-BIO',
    name: '2.º B · Biología',
    educationLevel: 'secundaria_c1',
    gradeLevel: '2.º',
    section: 'B',
    subject: 'Ciencias de la Naturaleza',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [st] = await service.importRoster(baseOwner, course.id, [
    { externalId: 'B-01', number: 1, name: 'Valeria Gómez' },
  ]);

  const exported = (await service.exportData(baseOwner)) as Record<string, unknown>;
  // Inyectar tablas extendidas del esquema completo para garantizar compatibilidad hacia adelante
  const msgId = randomUUID();
  const resId = randomUUID();
  exported.curriculumSequences = [{ config: { units: ['Célula y tejidos'] }, revision: 2 }];
  exported.dailyAssessmentWindows = [
    {
      course_id: course.id,
      period: boot.plan.period,
      date_from: '2026-10-05',
      date_to: '2026-12-15',
    },
  ];
  exported.studentRecoveries = [
    {
      course_id: course.id,
      student_id: st!.id,
      rp1: null,
      rp2: null,
      rp3: null,
      rp4: null,
      completivo_exam: null,
      extraordinario_exam: null,
      notes: 'Decisión docente borde',
      final_decision: {
        choice: 'raised',
        stage: 'ordinario',
        exact: 69.6,
        decidedAt: '2026-12-19T15:00:00Z',
      },
    },
  ];
  exported.familyMessages = [
    {
      id: msgId,
      course_id: course.id,
      student_id: st!.id,
      category: 'felicitacion',
      subject: 'Excelente práctica de microscopía',
      body: 'Felicitaciones por su desempeño.',
      status: 'enviado',
      channel: 'whatsapp',
      sent_at: '2026-11-20T14:00:00Z',
    },
  ];
  exported.teachingResources = [
    {
      id: resId,
      course_id: course.id,
      title: 'Atlas celular interactivo',
      url: 'https://minerd.gob.do/atlas-celular',
      kind: 'enlace',
      folder: 'Biología',
      tags: ['laboratorio', 'celula'],
      notes: 'Usar en bloque 2',
      favorite: true,
    },
  ];

  const summary = await service.annualRecovery(baseOwner, course.id);
  const bundle = await buildAccountBackupBundle({
    exportedWorkspace: exported,
    annualSummaries: [summary],
  });

  const destOwner = 'ext-dest-owner';
  const res = await restoreAccountBackupBundle(db, bundle.bytes, {
    accountOwnerId: destOwner,
    targetWorkspaceOwnerId: destOwner,
    mode: 'restore-into-empty',
    alwaysRemapUuids: true,
  });
  assert.equal(res.committed, true);

  const restoredCourseId = (
    await db.query<{ id: string }>('SELECT id FROM courses WHERE owner_id=$1', [destOwner])
  ).rows[0]!.id;
  assert.notEqual(restoredCourseId, course.id);

  const fmRows = (
    await db.query<{ course_id: string; subject: string }>(
      'SELECT course_id, subject FROM family_messages WHERE owner_id=$1',
      [destOwner],
    )
  ).rows;
  assert.equal(fmRows.length, 1);
  assert.equal(fmRows[0]?.course_id, restoredCourseId);
  assert.equal(fmRows[0]?.subject, 'Excelente práctica de microscopía');

  const trRows = (
    await db.query<{ course_id: string; title: string; favorite: boolean }>(
      'SELECT course_id, title, favorite FROM teaching_resources WHERE owner_id=$1',
      [destOwner],
    )
  ).rows;
  assert.equal(trRows.length, 1);
  assert.equal(trRows[0]?.course_id, restoredCourseId);
  assert.equal(trRows[0]?.favorite, true);

  const dawRows = (
    await db.query<{ course_id: string }>(
      'SELECT course_id FROM daily_assessment_windows WHERE owner_id=$1',
      [destOwner],
    )
  ).rows;
  assert.equal(dawRows.length, 1);
  assert.equal(dawRows[0]?.course_id, restoredCourseId);

  const recDecisionRows = (
    await db.query<{ final_decision: { choice: string; exact: number } | null }>(
      'SELECT final_decision FROM student_recoveries WHERE owner_id=$1 AND course_id=$2',
      [destOwner, restoredCourseId],
    )
  ).rows;
  assert.equal(recDecisionRows.length, 1);
  assert.equal(recDecisionRows[0]?.final_decision?.choice, 'raised');
  assert.equal(recDecisionRows[0]?.final_decision?.exact, 69.6);
});
