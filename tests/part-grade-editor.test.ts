import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import {
  createQuickGradeBatch,
  getQuickGradeSheet,
  resolveQuickGradeColumn,
  saveQuickGradeScores,
  saveQuickGradeStudentScores,
} from '../src/lib/quick-grades';
import {
  activityDraft,
  assignableActivities,
  changedCells,
  missingScores,
  parseScore,
  partEditorColumns,
  partTotal,
  scoreError,
  undoCells,
  type PartSheet,
} from '../src/lib/part-grade-editor';

test('lee notas con coma o punto y rechaza texto que no es número', () => {
  assert.equal(parseScore(''), null);
  assert.equal(parseScore('  '), null);
  assert.equal(parseScore('4'), 4);
  assert.equal(parseScore('2.5'), 2.5);
  assert.equal(parseScore('2,5'), 2.5);
  assert.equal(parseScore('.5'), 0.5);
  for (const bad of ['-1', 'abc', '2..5', '1e3', '3 4'])
    assert.equal(parseScore(bad), 'invalid', bad);
  assert.equal(scoreError('6', 5), 'Esta columna admite hasta 5 puntos.');
  assert.match(scoreError('x', 5) ?? '', /Escribe un número/);
  assert.equal(scoreError('5', 5), null);
  assert.equal(scoreError('', 5), null);
});

test('el total de la parte queda pendiente si falta una nota y nunca pasa de 25', () => {
  assert.deepEqual(partTotal([2, 3, null]), { sum: null, counted: null, overCap: false });
  assert.deepEqual(partTotal([]), { sum: null, counted: null, overCap: false });
  assert.deepEqual(partTotal([2, 3, 6, 5]), { sum: 16, counted: 16, overCap: false });
  assert.deepEqual(partTotal([2.5, 2.5, 23, 5]), { sum: 33, counted: 25, overCap: true });
  assert.deepEqual(partTotal([1, 1.4, 4, 1]), { sum: 7.4, counted: 7.4, overCap: false });
});

const sheet: PartSheet = {
  students: [{ id: 's1', number: 1, name: 'Uno' }],
  batches: [
    {
      id: 'b2',
      title: 'Segunda',
      createdAt: '2026-12-14 10:00:00',
      columns: [
        { id: 'c3', label: 'Examen', maxPoints: 23, activityId: null, partNumber: 2 },
        { id: 'c4', label: 'Tarea', maxPoints: 5, activityId: 'act', partNumber: 2 },
        {
          id: 'c5',
          label: 'Libreta',
          maxPoints: 5,
          activityId: 'act2',
          activityTitle: 'Revisión de libreta',
          activityEditable: true,
          partNumber: 2,
        },
      ],
      scores: { s1: { c3: 12, c4: 4, c5: 5 } },
    },
    {
      id: 'b1',
      title: 'Primera',
      createdAt: '2026-12-13 10:00:00',
      columns: [
        { id: 'c1', label: 'Participación', maxPoints: 2.5, activityId: null, partNumber: 2 },
        { id: 'c2', label: 'Libreta', maxPoints: 5, activityId: null, partNumber: 1 },
      ],
      scores: { s1: { c1: 2 } },
    },
  ],
};

test('las columnas de una parte salen en orden estable y marcan las que ya son actividad', () => {
  const columns = partEditorColumns(sheet, 2, 's1');
  assert.deepEqual(
    columns.map((column) => [column.label, column.value, column.locked]),
    [
      ['Participación', 2, false],
      ['Examen', 12, false],
      ['Tarea', 4, true],
      ['Libreta', 5, false],
    ],
  );
  assert.equal(columns[3]!.activityTitle, 'Revisión de libreta');
  assert.deepEqual(
    partEditorColumns(sheet, 1, 's1').map((column) => column.value),
    [null],
  );
  assert.deepEqual(partEditorColumns(sheet, 3, 's1'), []);
});

test('solo se envían las casillas que cambiaron, y deshacer invierte cada una', () => {
  const columns = partEditorColumns(sheet, 2, 's1');
  assert.deepEqual(changedCells(columns, { c1: '2', c3: '12', c4: '0' }), []);
  const cells = changedCells(columns, { c1: '2,5', c3: '', c4: '0' });
  assert.deepEqual(cells, [
    { columnId: 'c1', before: 2, score: 2.5 },
    { columnId: 'c3', before: 12, score: null },
  ]);
  assert.deepEqual(undoCells(cells), [
    { columnId: 'c1', before: 2.5, score: 2 },
    { columnId: 'c3', before: null, score: 12 },
  ]);
});

const root = path.resolve('.local'),
  directory = path.join(root, `part-grade-editor-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
const owner = 'part-grade-editor-teacher';
before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-11-20' });
});
after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('part-grade-editor-'));
  await rm(resolved, { recursive: true, force: true });
});

test('corregir una parte desde el libro guarda solo a ese estudiante y protege contra cambios ajenos', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '6L',
    name: 'Libro corregible',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const students = await service.importRoster(owner, course.id, [
    { externalId: 'one', number: 1, name: 'Corrige' },
    { externalId: 'two', number: 2, name: 'Intacto' },
  ]);
  const created = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    title: 'Primera parte',
    partNumber: 1,
    columns: [
      { label: 'Participación', maxPoints: 5 },
      { label: 'Examen', maxPoints: 12 },
      { label: 'Libreta', maxPoints: 5 },
    ],
  });
  const batch = created.batches[0]!;
  const id = Object.fromEntries(batch.columns.map((column) => [column.label, column.id]));
  await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: batch.revision,
    rows: [
      {
        studentId: students[0]!.id,
        scores: { [id['Participación']!]: 2, [id['Examen']!]: 6, [id['Libreta']!]: 5 },
      },
      {
        studentId: students[1]!.id,
        scores: { [id['Participación']!]: 3, [id['Examen']!]: 9, [id['Libreta']!]: 4 },
      },
    ],
  });
  const partsOf = async (studentId: string) =>
    (await service.teacherLedger(owner, period, course.id)).rows
      .find((row) => row.student.id === studentId)!
      .parts?.map((part) => part.points);
  assert.deepEqual(await partsOf(students[0]!.id), [13, null, null, null]);

  const base = { courseId: course.id, period, studentId: students[0]!.id };
  const result = await saveQuickGradeStudentScores(db, owner, {
    ...base,
    cells: [
      { columnId: id['Examen']!, before: 6, score: 10.5 },
      { columnId: id['Libreta']!, before: 5, score: 5 },
    ],
  });
  assert.equal(result.saved, 1, 'solo cuenta la casilla que cambió');
  assert.deepEqual(await partsOf(students[0]!.id), [17.5, null, null, null]);
  assert.deepEqual(await partsOf(students[1]!.id), [16, null, null, null], 'el otro no cambia');
  const after = await getQuickGradeSheet(db, owner, course.id, period);
  assert.equal(after.batches[0]!.revision, batch.revision + 2, 'la matriz ve que hubo un cambio');
  const audit = (
    await db.query(
      "SELECT before_data,after_data FROM audit_entries WHERE owner_id=$1 AND operation='quick-grade.student-saved'",
      [owner],
    )
  ).rows;
  assert.equal(audit.length, 1);

  await assert.rejects(
    saveQuickGradeStudentScores(db, owner, {
      ...base,
      cells: [{ columnId: id['Examen']!, before: 6, score: 7 }],
    }),
    /cambió en otra sesión/,
    'si el valor visto ya no es el guardado, no se pisa',
  );
  await assert.rejects(
    saveQuickGradeStudentScores(db, owner, {
      ...base,
      cells: [{ columnId: id['Participación']!, before: 2, score: 6 }],
    }),
    /admite hasta 5 puntos/,
  );
  await assert.rejects(
    saveQuickGradeStudentScores(db, owner, {
      ...base,
      cells: [
        { columnId: id['Examen']!, before: 10.5, score: 1 },
        { columnId: id['Examen']!, before: 10.5, score: 2 },
      ],
    }),
    /aparece dos veces/,
  );
  await assert.rejects(
    saveQuickGradeStudentScores(db, owner, {
      ...base,
      studentId: randomUUID(),
      cells: [{ columnId: id['Examen']!, before: null, score: 1 }],
    }),
    /no está activo/,
  );

  const other = await service.createCourse(owner, {
    code: '6M',
    name: 'Otro curso',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  await assert.rejects(
    saveQuickGradeStudentScores(db, owner, {
      ...base,
      courseId: other.id,
      cells: [{ columnId: id['Examen']!, before: 10.5, score: 1 }],
    }),
    /no está activo/,
    'un estudiante de otro curso no se corrige por esta vía',
  );

  const emptied = await saveQuickGradeStudentScores(db, owner, {
    ...base,
    cells: [{ columnId: id['Libreta']!, before: 5, score: null }],
  });
  assert.equal(emptied.saved, 1);
  assert.deepEqual(
    await partsOf(students[0]!.id),
    [null, null, null, null],
    'vaciar una casilla deja la parte pendiente',
  );

  const current = await getQuickGradeSheet(db, owner, course.id, period);
  const linked = await resolveQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: current.batches[0]!.revision,
    columnId: id['Participación']!,
    title: 'Participación de la primera parte',
    category: 'participation',
    date: plan.startDate,
  });
  assert.ok(linked.activityId);
  const activityId = linked.activityId;
  const activityRevision = async () =>
    Number(
      (
        await db.query('SELECT revision FROM activities WHERE owner_id=$1 AND id=$2', [
          owner,
          activityId,
        ])
      ).rows[0]!.revision,
    );
  const activityGrade = async (studentId: string) =>
    Number(
      (
        await db.query(
          'SELECT score FROM grades WHERE owner_id=$1 AND activity_id=$2 AND student_id=$3',
          [owner, activityId, studentId],
        )
      ).rows[0]!.score,
    );
  const linkedSheet = await getQuickGradeSheet(db, owner, course.id, period);
  const linkedColumn = linkedSheet.batches[0]!.columns.find(
    (column) => column.id === id['Participación'],
  )!;
  assert.equal(linkedColumn.activityTitle, 'Participación de la primera parte');
  assert.equal(linkedColumn.activityEditable, true);
  assert.deepEqual(
    linkedSheet.activities
      .filter((item) => item.id === activityId)
      .map((item) => [item.graded, item.linked]),
    [[2, true]],
    'la actividad ya tiene notas y una columna: no se ofrece para otra',
  );

  const revisionBefore = await activityRevision();
  const corrected = await saveQuickGradeStudentScores(db, owner, {
    ...base,
    cells: [
      { columnId: id['Participación']!, before: 2, score: 3 },
      { columnId: id['Libreta']!, before: null, score: 5 },
    ],
  });
  assert.equal(corrected.saved, 2);
  assert.equal(await activityGrade(students[0]!.id), 3, 'la corrección llega a la actividad');
  assert.equal(await activityGrade(students[1]!.id), 3, 'el otro estudiante no cambia');
  assert.equal(await activityRevision(), revisionBefore + 1, 'la actividad abierta se recarga');
  assert.deepEqual(await partsOf(students[0]!.id), [18.5, null, null, null]);

  // Corregida desde Calificar actividades, el libro y la parte muestran la nota de la actividad.
  await db.query(
    'UPDATE grades SET score=4 WHERE owner_id=$1 AND activity_id=$2 AND student_id=$3',
    [owner, activityId, students[0]!.id],
  );
  const fromActivity = await getQuickGradeSheet(db, owner, course.id, period);
  assert.equal(fromActivity.batches[0]!.scores[students[0]!.id]![id['Participación']!], 4);
  assert.deepEqual(await partsOf(students[0]!.id), [19.5, null, null, null]);
  await assert.rejects(
    saveQuickGradeStudentScores(db, owner, {
      ...base,
      cells: [{ columnId: id['Participación']!, before: 3, score: 5 }],
    }),
    /cambió en otra sesión/,
    'el libro compara con la nota vigente de la actividad',
  );

  await db.query("UPDATE activities SET scoring_mode='rubric' WHERE owner_id=$1 AND id=$2", [
    owner,
    activityId,
  ]);
  await assert.rejects(
    saveQuickGradeStudentScores(db, owner, {
      ...base,
      cells: [{ columnId: id['Participación']!, before: 4, score: 5 }],
    }),
    /rúbrica/,
    'una actividad con rúbrica se corrige desde ella',
  );
});

test('la columna sin planificar propone su actividad y solo ofrece actividades compatibles', () => {
  const draft = activityDraft(
    { label: 'Libreta', category: null },
    2,
    'P2',
    ['exam', 'participation', 'notebook'],
    { start: '2026-11-01', end: '2026-12-10' },
    '2026-12-14',
  );
  assert.deepEqual(draft, {
    title: 'Libreta · 2.ª parte P2',
    category: 'notebook',
    date: '2026-12-10',
  });
  assert.equal(
    activityDraft({ label: 'Prueba', category: 'exam' }, 1, 'P1', ['exam'], undefined, '2026-12-14')
      .date,
    '2026-12-14',
  );
  assert.deepEqual(
    assignableActivities(
      [
        { id: 'a', title: 'Igual', category: 'exam', maxPoints: 12, graded: 0, linked: false },
        { id: 'b', title: 'Otro máximo', category: 'exam', maxPoints: 10, graded: 0 },
        { id: 'c', title: 'Con notas', category: 'exam', maxPoints: 12, graded: 3 },
        { id: 'd', title: 'Ya unida', category: 'exam', maxPoints: 12, linked: true },
      ],
      12,
    ).map((item) => item.id),
    ['a'],
  );
  assert.equal(missingScores(sheet, 'c3'), 0);
  assert.equal(missingScores(sheet, 'c2'), 1, 'Libreta de la primera captura no tiene nota');
});
