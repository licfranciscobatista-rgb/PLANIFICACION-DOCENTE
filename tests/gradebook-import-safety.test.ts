import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import JSZip from 'jszip';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { applyGradebookWorkbookImport, reviewGradebookImport } from '../src/lib/gradebook-import';
import { buildGradebookWorkbook } from '../src/lib/gradebook-workbook';
import { RegistroService } from '../src/lib/service';
import { openWorkbook } from '../src/lib/workbook-reader';
import { randomCourse, seeded } from './support/random-course';
import { editMeta, editWorkbook } from './support/workbook-edit';

/**
 * Volver a subir un libro de Excel nunca debe cambiar algo que el docente no editó en él. El libro
 * puede llevar días descargado: mientras tanto se corrigen notas, y se crean, mueven o quitan
 * actividades.
 */
let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-12-18' });
});
after(() => db.close());

async function classroom(owner: string, code = 'LIBRO') {
  const { plan } = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code,
    name: 'Curso',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  await service.importRoster(owner, course.id, [
    { externalId: 'L-1', number: 1, name: 'Ana Uno' },
    { externalId: 'L-2', number: 2, name: 'Luis Dos' },
  ]);
  const { students } = (await service.bootstrap(owner)).courses.find(
    (item) => item.id === course.id,
  )!;
  const activity = async (title: string, date: string, scores: number[], active = true) => {
    const { id } = await service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      period: plan.period as 'P2',
      category: 'exam',
      title,
      date,
      maxPoints: 20,
      scoringMode: 'points',
      activeForGrading: active,
    });
    if (scores.length) await grade(owner, id, scores);
    return id;
  };
  return { owner, id: course.id, period: plan.period, students, activity };
}
async function grade(owner: string, activityId: string, scores: (number | null)[]) {
  const { activity, rows } = await service.grades(owner, activityId);
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId,
    revision: activity.revision,
    rows: rows.map((row, index) => ({ ...row, score: scores[index]! })),
  });
}
async function download(owner: string, courseId: string) {
  const boot = await service.bootstrap(owner);
  const { bytes } = await buildGradebookWorkbook({
    course: boot.courses.find((item) => item.id === courseId)!,
    teacherProfile: boot.teacherProfile,
    schoolYear: '2026-2027',
    annualSummary: await service.annualRecovery(owner, courseId),
    ...(await service.courseEvidence(owner, courseId)),
  });
  return bytes;
}
const upload = (owner: string, courseId: string, bytes: Uint8Array, more = {}) =>
  applyGradebookWorkbookImport({ service, ownerId: owner, courseId, bytes, ...more });
const review = (owner: string, courseId: string, bytes: Uint8Array) =>
  reviewGradebookImport({ service, ownerId: owner, courseId, bytes });
const scores = async (owner: string, activityId: string) =>
  (await service.grades(owner, activityId)).rows.map((row) => row.score);
/** Todas las notas y recuperaciones del docente, para comprobar que nada se movió. */
const register = async (owner: string) => [
  (
    await db.query(
      'SELECT activity_id,student_id,score,comment FROM grades WHERE owner_id=$1 ORDER BY 1,2',
      [owner],
    )
  ).rows,
  (
    await db.query(
      'SELECT student_id,rp1,rp2,rp3,rp4,completivo_exam,extraordinario_exam FROM student_recoveries WHERE owner_id=$1 ORDER BY 1',
      [owner],
    )
  ).rows,
];

test('un libro sin editar no cambia nada, aunque el registro haya seguido adelante', async () => {
  for (let seed = 500; seed < 508; seed++) {
    const owner = `libro-azar-${seed}`;
    const random = seeded(seed);
    const { course } = await randomCourse(db, service, owner, { seed, students: 6 });
    const bytes = await download(owner, course.id);
    const { activities } = await service.courseEvidence(owner, course.id);
    // Lo que pasa en el registro mientras el libro está en la computadora.
    for (const item of activities) {
      const luck = random.next();
      if (luck < 0.25 && item.scoringMode === 'points' && item.activeForGrading)
        await db.query(
          'UPDATE grades SET score=round(score/2,2) WHERE owner_id=$1 AND activity_id=$2',
          [owner, item.id],
        );
      else if (luck < 0.4)
        await db.query('UPDATE activities SET active_for_grading=false WHERE id=$1', [item.id]);
      else if (luck < 0.5)
        await db.query("UPDATE activities SET title='Otro título', activity_date=$2 WHERE id=$1", [
          item.id,
          item.date,
        ]);
      else if (luck < 0.6) {
        for (const table of ['grade_criterion_ratings', 'grades', 'activity_criteria'])
          await db.query(`DELETE FROM ${table} WHERE activity_id=$1`, [item.id]);
        await db.query('UPDATE quick_grade_columns SET activity_id=NULL WHERE activity_id=$1', [
          item.id,
        ]);
        await db.query('DELETE FROM activities WHERE id=$1', [item.id]);
      }
    }
    await db.query('UPDATE student_recoveries SET rp1=50,rp3=NULL WHERE owner_id=$1', [owner]);
    const before = await register(owner);
    const preview = await review(owner, course.id, bytes);
    assert.deepEqual(
      [preview.gradeChanges, preview.recoveryChanges, preview.issues, preview.canApply],
      [[], [], [], false],
      `semilla ${seed}`,
    );
    await upload(owner, course.id, bytes, { allowClearExistingScores: true });
    assert.deepEqual(await register(owner), before, `semilla ${seed}`);
  }
});

test('solo entra lo que el docente editó; lo que cambió en los dos lados se avisa', async () => {
  const c = await classroom('libro-editado');
  const [prueba, taller] = [
    await c.activity('Prueba', '2026-11-10', [10, 11]),
    await c.activity('Taller', '2026-11-12', [15, 16]),
  ];
  const bytes = await download(c.owner, c.id);
  // En el registro: Luis sube a 18 en la prueba y Ana a 19 en el taller.
  await grade(c.owner, prueba, [10, 18]);
  await grade(c.owner, taller, [19, 16]);
  const file = await editWorkbook(bytes, [
    { sheet: c.period, student: 'Ana Uno', column: /^Act\.1/, value: 12.5 },
    { sheet: c.period, student: 'Luis Dos', column: /^Act\.1/, value: 13 },
    { sheet: 'Sabana_Anual', student: 'Luis Dos', column: /^RP2$/, value: '74,5' },
  ]);
  const preview = await review(c.owner, c.id, file);
  assert.deepEqual(
    preview.gradeChanges.map((change) => [
      change.studentName,
      change.previousScore,
      change.nextScore,
    ]),
    [['Ana Uno', 10, 12.5]],
  );
  assert.deepEqual(
    preview.issues.map((issue) => [issue.code, issue.severity, issue.student]),
    [['CHANGED_SINCE_DOWNLOAD', 'warning', 'Luis Dos']],
  );
  assert.match(preview.issues[0]!.message, /pusiste 13, pero en el registro cambió de 11 a 18/);
  const done = await upload(c.owner, c.id, file, { previewHash: preview.previewHash });
  assert.deepEqual([done.appliedGradeCells, done.appliedRecoveryStudents], [1, 1]);
  assert.deepEqual(await scores(c.owner, prueba), [12.5, 18]);
  assert.deepEqual(await scores(c.owner, taller), [19, 16]);
  const { rows } = await service.annualRecovery(c.owner, c.id);
  assert.deepEqual(
    rows.map((row) => row.recovery.rp2),
    [null, 74.5],
  );
  // Subirlo otra vez no repite nada.
  assert.equal((await review(c.owner, c.id, file)).canApply, false);
});

test('cada columna va a su actividad, aunque otra se quite, se mueva o quede para después', async () => {
  const c = await classroom('libro-columnas');
  await c.activity('Borrador', '2026-11-09', [], false);
  const [uno, dos, tres] = [
    await c.activity('Práctica', '2026-11-10', [10, 11]),
    await c.activity('Práctica', '2026-11-11', [15, 16]),
    await c.activity('Práctica final', '2026-11-12', [19, 20]),
  ];
  const bytes = await download(c.owner, c.id);
  // Con títulos repetidos y una actividad guardada para después, nada se corre de lugar.
  const second = await editWorkbook(bytes, [
    { sheet: c.period, student: 'Ana Uno', column: /^Act\.2/, value: 17 },
  ]);
  await upload(c.owner, c.id, second);
  assert.deepEqual(
    [await scores(c.owner, uno), await scores(c.owner, dos), await scores(c.owner, tres)],
    [
      [10, 11],
      [17, 16],
      [19, 20],
    ],
  );

  // Se quita la primera del curso: su columna ya no tiene a dónde ir y las demás siguen en su sitio.
  await db.query('UPDATE activities SET active_for_grading=false WHERE id=$1', [uno]);
  const file = await editWorkbook(bytes, [
    { sheet: c.period, student: 'Ana Uno', column: /^Act\.1/, value: 5 },
    { sheet: c.period, student: 'Luis Dos', column: /^Act\.1/, value: 6 },
    { sheet: c.period, student: 'Ana Uno', column: /^Act\.3/, value: 18 },
  ]);
  const preview = await review(c.owner, c.id, file);
  assert.deepEqual(
    preview.issues.map((issue) => [issue.code, issue.severity]),
    [['ACTIVITY_NOT_FOUND', 'warning']],
  );
  assert.match(preview.issues[0]!.message, /Las 2 notas que editaste en Excel no se importan/);
  await upload(c.owner, c.id, file);
  assert.deepEqual(await scores(c.owner, dos), [17, 16]);
  assert.deepEqual(await scores(c.owner, tres), [18, 20]);
  const { rows } = await db.query<{ score: string }>(
    'SELECT score FROM grades WHERE activity_id=$1 ORDER BY score',
    [uno],
  );
  assert.deepEqual(
    rows.map((row) => Number(row.score)),
    [10, 11],
  );
});

test('un curso con libreta todos los días cabe en Excel, y los decimales no parecen cambios', async () => {
  const c = await classroom('libro-largo');
  const prueba = await c.activity('Prueba', '2026-11-10', [12.345, 11]);
  await db.query(
    `INSERT INTO activities(id,owner_id,course_id,period,category,title,activity_date,block,max_points,scoring_mode,active_for_grading,evaluation_configured)
     SELECT gen_random_uuid(),$1,$2::uuid,$3,category,'Revisión del día '||n||' con un título tan largo como los de verdad','2026-11-01'::date+(n%70),1+n/70,20,'points',true,true
     FROM generate_series(1,160) n, unnest(ARRAY['notebook','homework']) category`,
    [c.owner, c.id, c.period],
  );
  const bytes = await download(c.owner, c.id);
  for (const sheet of (await openWorkbook(bytes)).sheets)
    for (const cells of (await sheet.read())!.values())
      for (const text of cells.values())
        assert.ok(text.length <= 32_767, `${sheet.name}: una celda con ${text.length} caracteres`);
  const preview = await review(c.owner, c.id, bytes);
  assert.deepEqual([preview.gradeChanges, preview.issues], [[], []]);
  assert.deepEqual(await scores(c.owner, prueba), [12.345, 11]);
});

test('un libro ambiguo se rechaza completo y explica por qué', async () => {
  const c = await classroom('libro-ambiguo');
  const prueba = await c.activity('Prueba', '2026-11-10', [10, 11]);
  await c.activity('Taller', '2026-11-12', [15, 16]);
  const bytes = await download(c.owner, c.id);
  const change = { sheet: c.period, student: 'Ana Uno', column: /^Act\.1/, value: 12 };
  const cases: [string, Uint8Array][] = [
    [
      'STUDENT_IDENTITY_CONFLICT',
      await editWorkbook(bytes, [
        change,
        { sheet: c.period, student: 'Luis Dos', column: /^Matrícula$/, value: 'L-1' },
      ]),
    ],
    [
      'DUPLICATE_COLUMN',
      await editWorkbook(bytes, [
        change,
        { sheet: c.period, column: /^Act\.2/, value: 'Act.1: Prueba (20p)' },
      ]),
    ],
    [
      'WORKBOOK_WITHOUT_BASE',
      await editMeta(await editWorkbook(bytes, [change]), (xml) =>
        xml.replaceAll('columns:', 'otra:'),
      ),
    ],
    [
      'WORKBOOK_WITHOUT_BASE',
      await editMeta(
        await editWorkbook(bytes, [change]),
        () => '<worksheet xmlns=""><sheetData/></worksheet>',
      ),
    ],
  ];
  for (const [code, file] of cases) {
    assert.equal((await review(c.owner, c.id, file)).canApply, false, code);
    await assert.rejects(upload(c.owner, c.id, file), { status: 422, code });
  }
  // El mismo código existe en otro año escolar o en otra cuenta: manda el identificador del curso.
  const other = await classroom('libro-otro-curso');
  await other.activity('Prueba', '2026-11-10', [1, 2]);
  await assert.rejects(upload(other.owner, other.id, await editWorkbook(bytes, [change])), {
    code: 'COURSE_MISMATCH',
  });
  assert.deepEqual(await scores(c.owner, prueba), [10, 11]);
});

test('se guardan todos los cambios o ninguno, y solo los que se revisaron', async (context) => {
  const c = await classroom('libro-todo-o-nada');
  const ids = [
    await c.activity('Prueba', '2026-11-10', [10, 11]),
    await c.activity('Taller', '2026-11-12', [15, 16]),
  ];
  const file = await editWorkbook(await download(c.owner, c.id), [
    { sheet: c.period, student: 'Ana Uno', column: /^Act\.1/, value: 1 },
    { sheet: c.period, student: 'Ana Uno', column: /^Act\.2/, value: 2 },
  ]);
  const { previewHash } = await review(c.owner, c.id, file);
  const save = RegistroService.prototype.saveGrades;
  let calls = 0;
  const failing = context.mock.method(
    RegistroService.prototype,
    'saveGrades',
    function (this: RegistroService, ...args: Parameters<RegistroService['saveGrades']>) {
      if (++calls === 2) throw new Error('se cortó a la mitad');
      return save.apply(this, args);
    },
  );
  await assert.rejects(upload(c.owner, c.id, file, { previewHash }), /se cortó a la mitad/);
  failing.mock.restore();
  assert.equal(calls, 2);
  assert.deepEqual(
    [await scores(c.owner, ids[0]!), await scores(c.owner, ids[1]!)],
    [
      [10, 11],
      [15, 16],
    ],
  );

  // Entre la revisión y la confirmación alguien cambió una de esas notas.
  await grade(c.owner, ids[0]!, [9, 11]);
  await assert.rejects(upload(c.owner, c.id, file, { previewHash }), {
    status: 409,
    code: 'IMPORT_PREVIEW_STALE',
  });
  assert.deepEqual(await scores(c.owner, ids[1]!), [15, 16]);
  const again = await review(c.owner, c.id, file);
  await upload(c.owner, c.id, file, { previewHash: again.previewHash });
  assert.deepEqual(
    [await scores(c.owner, ids[0]!), await scores(c.owner, ids[1]!)],
    [
      [9, 11],
      [2, 16],
    ],
  );
});

test('un libro que se infla al abrirlo se rechaza sin leerlo completo', async () => {
  const c = await classroom('libro-inflado');
  await c.activity('Prueba', '2026-11-10', [10, 11]);
  const zip = await JSZip.loadAsync(await download(c.owner, c.id));
  zip.file('xl/sharedStrings.xml', Buffer.alloc(42 * 1024 * 1024, ' '));
  const file = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  assert.ok(file.byteLength < 200_000);
  await assert.rejects(review(c.owner, c.id, file), {
    status: 400,
    message: /demasiado grande al descomprimirlo/,
  });
});
