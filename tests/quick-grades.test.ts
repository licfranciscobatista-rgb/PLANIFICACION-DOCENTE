import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import {
  addQuickGradeColumn,
  createQuickGradeBatch,
  editQuickGradeColumn,
  getQuickGradeSheet,
  resolveQuickGradeColumn,
  saveQuickGradeScores,
} from '../src/lib/quick-grades';
import { linkQuickGradeParts } from '../src/lib/course-period-parts';
import { quickGradeHeaderChanged } from '../src/lib/quick-grade-headers';

const root = path.resolve('.local'),
  directory = path.join(root, `quick-grade-matrix-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
let owner = 'quick-grade-matrix-teacher';
before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-11-20' });
});
after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('quick-grade-matrix-'));
  await rm(resolved, { recursive: true, force: true });
});

test('detecta un cambio de categoría aunque el renglón conserve nombre, máximo y parte', () => {
  const current = { label: 'Examen', maxPoints: 15, partNumber: 2, category: 'exam' };
  assert.equal(quickGradeHeaderChanged(current, { ...current, category: 'homework' }), true);
  assert.equal(quickGradeHeaderChanged(current, current), false);
});

test('la matriz rápida guarda notas por estudiante sin afectar el libro hasta clasificar la columna', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '6Q',
    name: 'Prueba rápida',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const students = await service.importRoster(owner, course.id, [
    { externalId: 'one', number: 1, name: 'Ana Prueba' },
    { externalId: 'two', number: 2, name: 'Luis Prueba' },
  ]);
  const created = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    title: 'Segunda parte',
    columns: [
      { label: 'Examen', maxPoints: 15 },
      { label: 'Libreta', maxPoints: 5 },
      { label: 'Tarea', maxPoints: 2 },
    ],
  });
  let sheet = await getQuickGradeSheet(db, owner, course.id, period);
  const batch = sheet.batches[0]!;
  const exam = batch.columns.find((item) => item.label === 'Examen')!;
  assert.equal(sheet.students.length, 2);
  assert.equal(sheet.batches.length, 1);
  assert.equal(sheet.batches[0]!.title, 'Segunda parte');
  await assert.rejects(
    saveQuickGradeScores(db, owner, {
      batchId: batch.id,
      revision: batch.revision,
      rows: [
        { studentId: students[0]!.id, scores: { [exam.id]: 16 } },
        { studentId: students[1]!.id, scores: { [exam.id]: 0 } },
      ],
    }),
    /máximo/,
  );
  const saved = await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: batch.revision,
    rows: [
      { studentId: students[0]!.id, scores: { [exam.id]: 12 } },
      { studentId: students[1]!.id, scores: { [exam.id]: 0 } },
    ],
  });
  sheet = await getQuickGradeSheet(db, owner, course.id, period);
  assert.equal(sheet.batches[0]!.revision, saved.revision);
  assert.equal(sheet.batches[0]!.scores[students[0]!.id]?.[exam.id], 12);
  assert.equal(
    (await db.query('SELECT count(*)::int AS count FROM grades WHERE owner_id=$1', [owner]))
      .rows[0]!.count,
    0,
    'las notas aún sin clasificar se conservan aparte y no cambian el cálculo oficial',
  );
  const linked = await resolveQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: saved.revision,
    columnId: exam.id,
    title: 'Examen de cierre',
    category: 'exam',
    date: plan.startDate,
  });
  assert.equal(linked.savedRows, 2);
  assert.equal(linked.title, 'Examen de cierre');
  const grades = await service.grades(owner, linked.activityId);
  assert.equal(grades.activity.title, 'Examen de cierre');
  assert.equal(grades.activity.maxPoints, 15);
  assert.equal(grades.rows.find((row) => row.studentId === students[0]!.id)?.score, 12);
  assert.equal(grades.rows.find((row) => row.studentId === students[1]!.id)?.score, 0);
  const report = await service.report(owner, course.id, students[0]!.id, period);
  const item = report.grades.find((row) => row.activityId === linked.activityId)!;
  assert.ok(item);
  assert.equal(item.quickCapture, true);
  assert.equal(item.countedInPeriod, true);
  assert.equal(item.score, 12);
  const after = await getQuickGradeSheet(db, owner, course.id, period);
  assert.equal(
    after.batches[0]!.columns.find((column) => column.id === exam.id)!.activityId,
    linked.activityId,
  );
  const notebook = after.batches[0]!.columns.find((item) => item.label === 'Libreta')!,
    task = after.batches[0]!.columns.find((item) => item.label === 'Tarea')!;
  const savedPending = await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: after.batches[0]!.revision,
    rows: [
      { studentId: students[0]!.id, scores: { [notebook.id]: 4, [task.id]: 2 } },
      { studentId: students[1]!.id, scores: { [notebook.id]: 3, [task.id]: 1 } },
    ],
  });
  assert.equal(savedPending.savedRows, 2);
  const preserved = await getQuickGradeSheet(db, owner, course.id, period);
  assert.equal(
    preserved.batches[0]!.scores[students[0]!.id]?.[exam.id],
    12,
    'guardar otras columnas no altera la que ya fue integrada',
  );
  const notebookLinked = await resolveQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: savedPending.revision,
    columnId: notebook.id,
    title: 'Revisión de libreta',
    category: 'notebook',
    date: plan.startDate,
  });
  const notebookReport = await service.report(owner, course.id, students[0]!.id, period);
  assert.equal(
    notebookReport.grades.find((row) => row.activityId === notebookLinked.activityId)?.included,
    true,
  );
  assert.equal(
    notebookReport.categories.find((row) => row.key === 'notebook')?.points,
    4,
    'la nota directa de libreta entra a la categoría seleccionada',
  );
  await assert.rejects(
    resolveQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: savedPending.revision,
      columnId: exam.id,
      title: 'Duplicado',
      category: 'exam',
      date: plan.startDate,
    }),
    /cambió/,
  );
  assert.notEqual(created.batches[0]?.id, undefined);
});

test('la matriz rápida valida pertenencia de curso, período y actividad antes de transferir notas', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '6R',
    name: 'Curso aislado',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const students = await service.importRoster(owner, course.id, [
    { externalId: 'one', number: 1, name: 'Ana' },
  ]);
  const other = await service.createCourse(owner, {
    code: '6S',
    name: 'Otro curso',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const outsiders = await service.importRoster(owner, other.id, [
    { externalId: 'one', number: 1, name: 'Alicia' },
  ]);
  const sheet = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    columns: [{ label: 'Columna 1', maxPoints: 10 }],
  });
  const batch = sheet.batches[0]!;
  const column = batch.columns[0]!;
  const otherActivity = await service.createActivity(owner, {
    courseId: other.id,
    period,
    category: 'exam',
    title: 'Actividad ajena',
    date: plan.startDate,
    maxPoints: 10,
    requestId: randomUUID(),
  });
  await assert.rejects(
    saveQuickGradeScores(db, owner, {
      batchId: batch.id,
      revision: batch.revision,
      rows: [{ studentId: outsiders[0]!.id, scores: { [column.id]: 5 } }],
    }),
    /ajenos/,
  );
  await assert.rejects(
    resolveQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: batch.revision,
      columnId: column.id,
      activityId: otherActivity.id,
    }),
    /no pertenece/,
  );
  assert.equal(students.length, 1);
});

test('dos partes de 25 llegan solo al libro del curso vinculado y conservan los vacíos pendientes', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '6T',
    name: 'Partes oficiales',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const other = await service.createCourse(owner, {
    code: '6U',
    name: 'Sin partes',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const students = await service.importRoster(owner, course.id, [
    { externalId: 'one', number: 1, name: 'Nota parcial' },
    { externalId: 'two', number: 2, name: 'Pendiente segunda' },
  ]);
  await service.importRoster(owner, other.id, [
    { externalId: 'one', number: 1, name: 'Otro curso' },
  ]);
  const created = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    title: 'Primeras dos partes',
    columns: [
      { label: 'Primera parte P2', maxPoints: 25 },
      { label: 'Segunda parte P2', maxPoints: 25 },
    ],
  });
  const batch = created.batches[0]!,
    first = batch.columns[0]!,
    second = batch.columns[1]!;
  const saved = await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: batch.revision,
    rows: [
      { studentId: students[0]!.id, scores: { [first.id]: 25, [second.id]: 8.3 } },
      { studentId: students[1]!.id, scores: { [first.id]: 10, [second.id]: null } },
    ],
  });
  await linkQuickGradeParts(db, owner, { batchId: batch.id, revision: saved.revision });
  const ledger = await service.teacherLedger(owner, period, course.id);
  const one = ledger.rows.find((row) => row.student.id === students[0]!.id)!;
  const two = ledger.rows.find((row) => row.student.id === students[1]!.id)!;
  assert.deepEqual(
    one.parts?.map((part) => part.points),
    [25, 8.3, null, null],
  );
  assert.equal(one.weightedTotal, 33.3);
  assert.equal(one.finalized, false);
  assert.deepEqual(
    two.parts?.map((part) => part.points),
    [10, null, null, null],
  );
  assert.equal(two.weightedTotal, 10);
  assert.equal((await service.teacherLedger(owner, period, other.id)).rows[0]!.parts, undefined);
  assert.equal(
    (
      await db.query(
        'SELECT count(*)::int AS count FROM grades WHERE owner_id=$1 AND course_id=$2',
        [owner, course.id],
      )
    ).rows[0]!.count,
    0,
    'vincular partes no crea actividades duplicadas',
  );
  await assert.rejects(
    linkQuickGradeParts(db, owner, { batchId: batch.id, revision: saved.revision }),
    /ya está vinculada/,
  );
  const integrated = await resolveQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: saved.revision,
    columnId: first.id,
    title: 'Primera parte evaluada',
    category: 'exam',
    date: plan.startDate,
  });
  assert.equal(
    integrated.savedRows,
    2,
    'una parte puede conservar su subtotal y además registrar qué actividad fue',
  );
  assert.equal(
    (await service.teacherLedger(owner, period, course.id)).rows.find(
      (row) => row.student.id === students[0]!.id,
    )!.weightedTotal,
    33.3,
    'la actividad vinculada no duplica los puntos de las partes',
  );
  const later = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    title: 'Últimas dos partes',
    columns: [
      { label: 'Tercera parte', maxPoints: 25 },
      { label: 'Cuarta parte', maxPoints: 25 },
    ],
  });
  const laterBatch = later.batches[0]!;
  await linkQuickGradeParts(db, owner, { batchId: laterBatch.id, revision: laterBatch.revision });
  const completedPlan = (await service.teacherLedger(owner, period, course.id)).rows.find(
    (row) => row.student.id === students[0]!.id,
  )!;
  assert.deepEqual(
    completedPlan.parts?.map((part) => part.points),
    [25, 8.3, null, null],
  );
  await assert.rejects(
    linkQuickGradeParts(db, owner, { batchId: laterBatch.id, revision: laterBatch.revision }),
    /ya está vinculada/,
  );
});

test('varios renglones de evaluación se suman dentro de una parte y el libro limita el aporte a 25', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '6V',
    name: 'Matriz por conceptos',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const students = await service.importRoster(owner, course.id, [
    { externalId: 'one', number: 1, name: 'Llega al tope' },
    { externalId: 'two', number: 2, name: 'Suma menor' },
  ]);
  const created = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    title: 'Primera parte · conceptos',
    columns: [
      { label: 'Participación', maxPoints: 5, partNumber: 1 },
      { label: 'Disciplina', maxPoints: 5, partNumber: 1 },
      { label: 'Examen', maxPoints: 15, partNumber: 1 },
      { label: 'Libreta', maxPoints: 10, partNumber: 1 },
      { label: 'Puntos extra', maxPoints: 5, partNumber: 2 },
    ],
  });
  const batch = created.batches[0]!;
  const columns = Object.fromEntries(batch.columns.map((column) => [column.label, column]));
  const saved = await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: batch.revision,
    rows: [
      {
        studentId: students[0]!.id,
        scores: {
          [columns['Participación']!.id]: 5,
          [columns['Disciplina']!.id]: 5,
          [columns['Examen']!.id]: 15,
          [columns['Libreta']!.id]: 10,
          [columns['Puntos extra']!.id]: 2,
        },
      },
      {
        studentId: students[1]!.id,
        scores: {
          [columns['Participación']!.id]: 2,
          [columns['Disciplina']!.id]: 3,
          [columns['Examen']!.id]: 12,
          [columns['Libreta']!.id]: 8,
          [columns['Puntos extra']!.id]: 3,
        },
      },
    ],
  });
  const ledger = await service.teacherLedger(owner, period, course.id);
  const first = ledger.rows.find((row) => row.student.id === students[0]!.id)!;
  const second = ledger.rows.find((row) => row.student.id === students[1]!.id)!;
  assert.deepEqual(
    first.parts?.map((part) => part.points),
    [25, 2, null, null],
  );
  assert.equal(
    first.parts?.[0]?.rawPoints,
    35,
    'se conserva la suma bruta al aplicar el tope oficial',
  );
  assert.deepEqual(
    second.parts?.map((part) => part.points),
    [25, 3, null, null],
  );
  assert.equal(first.weightedTotal, 27);
  assert.equal(second.weightedTotal, 28);
  await assert.rejects(
    editQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: saved.revision,
      columnId: columns['Examen']!.id,
      label: 'Examen',
      maxPoints: 15,
      partNumber: 2,
    }),
    /quedan fijos/,
  );
  const sheet = await getQuickGradeSheet(db, owner, course.id, period);
  assert.equal(
    sheet.batches[0]!.columns.find((column) => column.id === columns['Examen']!.id)!.partNumber,
    1,
  );
});

test('la captura se configura por curso y parte; con notas guardadas solo se renombran renglones o se añaden nuevos', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const courseA = await service.createCourse(owner, {
    code: '7A',
    name: 'Curso A',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const courseB = await service.createCourse(owner, {
    code: '7B',
    name: 'Curso B',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const studentsA = await service.importRoster(owner, courseA.id, [
    { externalId: 'a1', number: 1, name: 'Ana A' },
    { externalId: 'a2', number: 2, name: 'Luis A' },
  ]);
  const [studentB] = await service.importRoster(owner, courseB.id, [
    { externalId: 'b1', number: 1, name: 'Rosa B' },
  ]);
  const created = await createQuickGradeBatch(db, owner, {
    courseId: courseA.id,
    period,
    title: `${period} · Segunda parte`,
    partNumber: 2,
    columns: [
      { label: 'Examen de la unidad', category: 'exam', maxPoints: 15 },
      { label: 'Revisión de libreta', category: 'notebook', maxPoints: 10 },
    ],
  });
  const batch = created.batches[0]!;
  assert.equal(
    batch.columns.every((column) => column.partNumber === 2),
    true,
  );
  assert.deepEqual(
    batch.columns.map((column) => column.category),
    ['exam', 'notebook'],
  );
  const firstColumn = batch.columns[0]!;
  const edited = await editQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: batch.revision,
    columnId: firstColumn.id,
    label: firstColumn.label,
    title: firstColumn.label,
    category: 'homework',
    maxPoints: firstColumn.maxPoints,
    partNumber: 2,
  });
  const reloaded = await getQuickGradeSheet(db, owner, courseA.id, period);
  assert.equal(
    reloaded.batches[0]!.columns.find((column) => column.id === firstColumn.id)!.category,
    'homework',
    'la categoría editada queda guardada en la base',
  );
  assert.deepEqual(
    (await getQuickGradeSheet(db, owner, courseB.id, period)).batches,
    [],
    'el curso B no recibe la configuración ni las notas del curso A',
  );
  const exam = batch.columns[0]!;
  const saved = await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: edited.revision,
    rows: [
      {
        studentId: studentsA[0]!.id,
        scores: { [batch.columns[0]!.id]: 12, [batch.columns[1]!.id]: 8 },
      },
      {
        studentId: studentsA[1]!.id,
        scores: { [batch.columns[0]!.id]: 10, [batch.columns[1]!.id]: 9 },
      },
    ],
  });
  await assert.rejects(
    editQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: saved.revision,
      columnId: exam.id,
      label: exam.label,
      category: 'exam',
      maxPoints: 15,
      partNumber: 2,
    }),
    /quedan fijos/,
    'la categoría de un renglón con notas no cambia',
  );
  await assert.rejects(
    editQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: saved.revision,
      columnId: exam.id,
      label: exam.label,
      category: 'homework',
      maxPoints: 20,
      partNumber: 2,
    }),
    /quedan fijos/,
    'el máximo de un renglón con notas no cambia',
  );
  await assert.rejects(
    editQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: saved.revision,
      columnId: exam.id,
      label: exam.label,
      category: 'homework',
      maxPoints: 15,
      partNumber: 3,
    }),
    /misma parte|quedan fijos/,
    'la parte de un renglón con notas no cambia',
  );
  const renamed = await editQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: saved.revision,
    columnId: exam.id,
    label: 'Examen de la unidad 3',
    category: 'homework',
    maxPoints: 15,
    partNumber: 2,
  });
  const added = await addQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: renamed.revision,
    label: 'Exposición',
    category: 'participation',
    maxPoints: 5,
    partNumber: 2,
  });
  await assert.rejects(
    addQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: added.revision,
      label: 'Otra parte',
      category: 'exam',
      maxPoints: 5,
      partNumber: 3,
    }),
    /misma parte/,
  );
  const afterChanges = (await getQuickGradeSheet(db, owner, courseA.id, period)).batches[0]!;
  assert.equal(
    afterChanges.columns.find((column) => column.id === exam.id)!.label,
    'Examen de la unidad 3',
    'el nombre se corrige aunque haya notas',
  );
  assert.equal(afterChanges.columns.length, 3, 'se puede añadir un renglón después de calificar');
  assert.equal(
    afterChanges.scores[studentsA[0]!.id]?.[exam.id],
    12,
    'las notas guardadas se conservan',
  );
  const ledger = await service.teacherLedger(owner, period, courseA.id);
  const partTwo = ledger.rows.find((row) => row.student.id === studentsA[0]!.id)!.parts?.[1];
  assert.equal(partTwo?.points, null, 'el renglón nuevo sin notas deja la parte pendiente');
  assert.equal(partTwo?.rawPoints, 20, 'las notas ya guardadas siguen sumando');
  const filled = await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: (await getQuickGradeSheet(db, owner, courseA.id, period)).batches[0]!.revision,
    rows: [
      {
        studentId: studentsA[0]!.id,
        scores: { [exam.id]: 12, [batch.columns[1]!.id]: 8, [afterChanges.columns[2]!.id]: 4 },
      },
      {
        studentId: studentsA[1]!.id,
        scores: { [exam.id]: 10, [batch.columns[1]!.id]: 9, [afterChanges.columns[2]!.id]: 5 },
      },
    ],
  });
  assert.ok(filled);
  assert.equal(
    (await service.teacherLedger(owner, period, courseA.id)).rows.find(
      (row) => row.student.id === studentsA[0]!.id,
    )!.parts?.[1]?.points,
    24,
    'al calificar el renglón nuevo la parte se completa',
  );
  assert.equal(
    (await service.teacherLedger(owner, period, courseB.id)).rows.find(
      (row) => row.student.id === studentB!.id,
    )!.parts,
    undefined,
    'el libro oficial de B sigue sin ser afectado',
  );
});
