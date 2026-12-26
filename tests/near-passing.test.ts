import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { buildClosingArchivePdf } from '../src/lib/closing-archive-pdf';
import { acceptHandover, createHandover, type Account } from '../src/lib/course-handover';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { buildGradebookWorkbook } from '../src/lib/gradebook-workbook';
import { defaultProfileForLevel, type EducationLevelKey } from '../src/lib/minerd';
import {
  buildAnnualRecoveryCsv,
  computeAnnualStudentRow,
  emptyRecoveryRecord,
  raisedFrom,
  RECOVERY_PERIODS,
  type FinalDecision,
  type StudentRecoveryRecord,
} from '../src/lib/recovery';
import { RegistroService } from '../src/lib/service';
import { buildCourseFinalPdf, buildStudentFamilyPdf } from '../src/lib/student-reports-pdf';
import { openWorkbook } from '../src/lib/workbook-reader';
import { pdfText } from './support/pdf-text';

/**
 * Notas finales a un paso del mínimo: el programa avisa y no cambia nada; el docente decide si eleva
 * la nota o la deja. La decisión vale para la nota exacta con la que se tomó.
 */
const year = (
  scores: (number | null)[],
  {
    level = 'secundaria_c2_academica',
    attendance = 95,
    active = true,
    ...recovery
  }: Partial<StudentRecoveryRecord> & {
    level?: EducationLevelKey;
    attendance?: number;
    active?: boolean;
  } = {},
) =>
  computeAnnualStudentRow({
    student: { id: 'e', number: 1, name: 'Estudiante', active },
    periodScores: { P1: scores[0]!, P2: scores[1]!, P3: scores[2]!, P4: scores[3]! },
    recovery: { ...emptyRecoveryRecord('e'), ...recovery },
    attendancePercent: attendance,
    profile: defaultProfileForLevel(level),
    educationLevel: level,
  });
const same = (score: number) => [score, score, score, score];
const decided = (
  choice: FinalDecision['choice'],
  exact: number,
  stage: FinalDecision['stage'],
) => ({
  decision: { choice, exact, stage, decidedAt: '2027-06-20T12:00:00.000Z' },
});

test('avisa hasta dos puntos por debajo del mínimo y nunca aprueba redondeando', () => {
  for (const [level, minimum] of [
    ['secundaria_c2_academica', 70],
    ['secundaria_c1', 70],
    ['primaria_c2', 65],
  ] as const)
    for (const [missing, asks] of [
      [2.01, false],
      [2, true],
      [1.5, true],
      [0.5, true],
      [0.01, true],
      [0, false],
    ] as const) {
      const score = Math.round((minimum - missing) * 100) / 100;
      const row = year(same(score), { level });
      const name = `${level} ${score}`;
      assert.equal(row.finalScore, score, name);
      assert.equal(row.status.startsWith('promovido'), missing === 0, name);
      assert.equal(row.nearPassing?.exact ?? null, asks ? score : null, name);
      assert.equal(row.nearPassing?.choice ?? null, null, name);
    }
});

test('pregunta en cada momento del año y dice qué pasa si la nota se queda así', () => {
  const at = (row: ReturnType<typeof year>) => [
    row.nearPassing?.stage,
    row.nearPassing?.exact,
    row.nearPassing?.ifKept,
    row.statusLabel,
  ];
  assert.deepEqual(at(year(same(69.5))), ['CF', 69.5, 'Pasa a Completivo', 'Pasa a Completivo']);
  assert.deepEqual(at(year(same(60), { completivoExam: 79 })), [
    'CC',
    69.5,
    'Pasa a Extraordinario',
    'Pasa a Extraordinario',
  ]);
  assert.deepEqual(at(year(same(60), { completivoExam: 40, extraordinarioExam: 73.57 })), [
    'CE',
    69.5,
    'Aplazado',
    'Aplazado',
  ]);
  assert.equal(
    year(same(64), { level: 'primaria_c2' }).nearPassing?.ifKept,
    'En recuperación / Aplazado',
  );
});

test('no pregunta cuando esa nota no es la que decide', () => {
  assert.equal(year([69.5, 69.5, 69.5, null]).nearPassing, null, 'el año no ha terminado');
  assert.equal(year(same(69.5), { attendance: 79.99 }).nearPassing, null, 'asistencia');
  assert.equal(year(same(69.5), { active: false }).nearPassing, null, 'retirado');
  assert.equal(year(same(69.5), { level: 'primaria_c1' }).nearPassing, null, 'nivel cualitativo');
});

test('elevar llega justo al mínimo, conserva la exacta y se dice en la situación', () => {
  const raised = year(same(69.5), decided('raised', 69.5, 'CF'));
  assert.equal(raised.finalScore, 70);
  assert.equal(raised.finalLabel, '70');
  assert.equal(raised.annualAverage, 69.5);
  assert.equal(raised.status, 'promovido');
  assert.equal(raised.statusLabel, 'Promovido, elevada de 69.5 a 70');
  assert.equal(raisedFrom(raised), 69.5);

  const completivo = year(same(60), { completivoExam: 79, ...decided('raised', 69.5, 'CC') });
  assert.equal(completivo.status, 'promovido_completivo');
  assert.equal(completivo.completivoFinal, 69.5);
  assert.equal(completivo.statusLabel, 'Promovido (Completivo), elevada de 69.5 a 70');

  const kept = year(same(68.5), decided('kept', 68.5, 'CF'));
  assert.equal(kept.finalScore, 68.5);
  assert.equal(kept.status, 'en_recuperacion');
  assert.equal(kept.nearPassing?.choice, 'kept');
  assert.equal(raisedFrom(kept), null);
});

test('si la nota cambia después de decidir, se vuelve a preguntar', () => {
  const decision = decided('raised', 69.5, 'CF');
  assert.equal(year(same(69.4), decision).nearPassing?.choice, null);
  assert.equal(year(same(69.4), decision).finalScore, 69.4);
  // Una nota que ya aprueba o que quedó lejos no usa la decisión anterior.
  assert.equal(year(same(71), decision).finalScore, 71);
  assert.equal(year(same(60), decision).finalScore, 60);
  // Al poner el Completivo se cierra otra nota: la decisión del promedio ya no cuenta.
  assert.equal(year(same(69.5), { ...decision, completivoExam: 60 }).finalScore, 64.75);
  assert.equal(year(same(69.5), { ...decision, completivoExam: 69 }).nearPassing?.choice, null);
  assert.equal(year([69.5, 69.5, 69.5, null], decision).finalScore, 69.5);
  // La asistencia se evalúa aparte: no borra la nota que puso el docente.
  const absent = year(same(69.5), { ...decision, attendance: 70 });
  assert.deepEqual([absent.finalScore, absent.status], [70, 'reprobado_asistencia']);
});

let db: DBAdapter;
let service: RegistroService;
const today = { value: '2027-06-20' };
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => today.value });
});
after(() => db.close());

const RANGES = {
  P1: ['2026-10-01', '2026-12-18'],
  P2: ['2027-01-08', '2027-03-05'],
  P3: ['2027-03-08', '2027-04-30'],
  P4: ['2027-05-03', '2027-06-11'],
} as const;
/** Un curso con una evaluación de 100 puntos por período: la nota de cada período es exacta. */
async function classroom(owner: string, grades: Record<string, number[]>, code = 'BORDE') {
  const { plan } = await service.bootstrap(owner);
  for (const [period, [startDate, endDate]] of Object.entries(RANGES))
    await db.query(
      `INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config`,
      [
        owner,
        period,
        JSON.stringify({ ...plan, period, startDate, endDate, sequence: undefined }),
        period === plan.period,
      ],
    );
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
  const names = Object.keys(grades);
  await service.importRoster(
    owner,
    course.id,
    names.map((name, index) => ({ externalId: `${code}-${index + 1}`, number: index + 1, name })),
  );
  const { courses, specificCompetencies } = await service.bootstrap(owner);
  const students = courses.find((item) => item.id === course.id)!.students;
  const competency = specificCompetencies.find((item) => item.courseId === course.id)!;
  const activities: Record<string, string> = {};
  for (const [index, period] of RECOVERY_PERIODS.entries()) {
    const activity = await service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      period,
      category: 'exam',
      title: `Evaluación ${period}`,
      date: RANGES[period][0],
      maxPoints: 100,
      scoringMode: 'points',
      activeForGrading: true,
    });
    await service.assignSpecificCompetency(owner, {
      activityId: activity.id,
      specificCompetencyId: competency.id,
    });
    activities[period] = activity.id;
    await grade(
      owner,
      activity.id,
      students.map((student) => ({ studentId: student.id, score: grades[student.name]![index]! })),
    );
  }
  const id = (name: string) => students.find((student) => student.name === name)!.id;
  return { id: course.id, student: id, activities };
}
async function grade(
  owner: string,
  activityId: string,
  rows: { studentId: string; score: number }[],
) {
  const { rows: found } = await db.query<{ revision: number }>(
    'SELECT revision FROM activities WHERE id=$1',
    [activityId],
  );
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId,
    revision: Number(found[0]!.revision),
    rows,
  });
}
const finals = async (owner: string, courseId: string) =>
  Object.fromEntries(
    (await service.annualRecovery(owner, courseId)).rows.map((row) => [
      row.student.name,
      [row.finalScore, row.nearPassing?.choice ?? null],
    ]),
  );
async function closing(owner: string, courseId: string, period: string) {
  const input = { courseId, period, freeClose: true };
  const review = await service.prepareClosing(owner, input, false);
  return {
    review,
    confirm: () =>
      service.generateClosingArchive(owner, { ...input, previewHash: review.previewHash }),
  };
}
const GRADES = {
  Ana: [69.5, 69.5, 69.5, 69.5],
  Luis: [60, 70, 72, 74],
  Eva: [67.9, 67.9, 67.9, 67.9],
  Leo: [80, 80, 80, 80],
};

test('el docente decide, y su decisión sigue a la nota', async () => {
  const owner = 'borde-decide';
  const course = await classroom(owner, GRADES);
  const pending = async () =>
    (await service.pendingFinalDecisions(owner)).map((item) => [item.name, item.exact]);
  // Mientras dura el año no se calcula nada: una sola consulta.
  today.value = '2027-06-11';
  let queries = 0;
  const counted = new RegistroService(
    {
      ...db,
      query: ((sql: string, params?: unknown[]) => {
        queries++;
        return db.query(sql, params);
      }) as DBAdapter['query'],
    },
    { today: () => today.value, readOnly: true },
  );
  assert.deepEqual(await counted.pendingFinalDecisions(owner), []);
  assert.equal(queries, 1);
  assert.equal((await service.annualRecovery(owner, course.id)).yearEnded, false);

  today.value = '2027-06-20';
  assert.deepEqual(await pending(), [
    ['Ana', 69.5],
    ['Luis', 69],
  ]);
  const [ana] = await service.pendingFinalDecisions(owner);
  assert.deepEqual(
    ana!.periods.map((item) => item.score),
    GRADES.Ana,
  );
  assert.equal(ana!.passingScore, 70);

  const input = { courseId: course.id, stage: 'CF' } as const;
  const raise = { ...input, studentId: course.student('Ana'), exact: 69.5, choice: 'raised' };
  const keep = { ...input, studentId: course.student('Luis'), exact: 69, choice: 'kept' };
  assert.equal((await service.decideFinalGrade(owner, raise)).choice, 'raised');
  assert.equal((await service.decideFinalGrade(owner, keep)).choice, 'kept');
  // Repetir el clic no añade otra entrada al historial.
  await service.decideFinalGrade(owner, raise);
  assert.deepEqual(await finals(owner, course.id), {
    Ana: [70, 'raised'],
    Luis: [69, 'kept'],
    Eva: [67.9, null],
    Leo: [80, null],
  });
  assert.deepEqual(await pending(), []);
  const history = (await service.audit(owner)).filter(
    (entry) => entry.operation === 'student.final-grade.decided',
  );
  assert.deepEqual(
    history
      .map((entry) => {
        const after = entry.after as {
          student: string;
          finalScore: number;
          decision: FinalDecision;
        };
        return [after.student, after.decision.exact, after.finalScore];
      })
      .sort(),
    [
      ['Ana', 69.5, 70],
      ['Luis', 69, 69],
    ],
  );

  // Guardar una observación no borra lo decidido.
  await service.saveRecoveries(owner, {
    courseId: course.id,
    rows: [{ ...emptyRecoveryRecord(course.student('Ana')), notes: 'Mejoró mucho' }],
  });
  assert.deepEqual((await finals(owner, course.id)).Ana, [70, 'raised']);

  // Si una nota cambia, la decisión anterior deja de valer y no se aplica sobre la nueva.
  await grade(owner, course.activities.P4!, [
    { studentId: course.student('Ana'), score: 68.5 },
    { studentId: course.student('Luis'), score: 75 },
  ]);
  assert.deepEqual(await finals(owner, course.id), {
    Ana: [69.25, null],
    Luis: [69.25, null],
    Eva: [67.9, null],
    Leo: [80, null],
  });
  await assert.rejects(
    service.decideFinalGrade(owner, raise),
    (error: Error & { code: string }) => {
      assert.equal(error.code, 'FINAL_GRADE_CHANGED');
      assert.match(error.message, /La nota final de Ana cambió.*69\.25, Pasa a Completivo/);
      return true;
    },
  );
  await service.decideFinalGrade(owner, { ...raise, exact: 69.25 });
  assert.deepEqual((await finals(owner, course.id)).Ana, [70, 'raised']);
  // Cambiar de opinión es elegir la otra opción.
  await service.decideFinalGrade(owner, { ...raise, exact: 69.25, choice: 'kept' });
  assert.deepEqual((await finals(owner, course.id)).Ana, [69.25, 'kept']);
});

test('no se eleva a quien está lejos, a quien ya aprobó ni a estudiantes de otro docente', async () => {
  const owner = 'borde-limites';
  const course = await classroom(owner, GRADES);
  const base = { courseId: course.id, stage: 'CF', choice: 'raised' };
  for (const [name, exact] of [
    ['Eva', 67.9],
    ['Leo', 80],
  ] as const)
    await assert.rejects(
      service.decideFinalGrade(owner, { ...base, studentId: course.student(name), exact }),
      { code: 'FINAL_GRADE_CHANGED' },
      name,
    );
  await assert.rejects(
    service.decideFinalGrade(owner, {
      ...base,
      stage: 'CC',
      studentId: course.student('Ana'),
      exact: 69.5,
    }),
    { code: 'FINAL_GRADE_CHANGED' },
  );
  await assert.rejects(
    service.decideFinalGrade(owner, { ...base, studentId: randomUUID(), exact: 69.5 }),
    { status: 404 },
  );
  await assert.rejects(
    service.decideFinalGrade('otro-docente', {
      ...base,
      studentId: course.student('Ana'),
      exact: 69.5,
    }),
    { status: 404 },
  );
  await assert.rejects(
    service.decideFinalGrade(owner, {
      ...base,
      choice: 'automatic',
      studentId: course.student('Ana'),
      exact: 69.5,
    }),
    { status: 400 },
  );
  assert.deepEqual((await finals(owner, course.id)).Ana, [69.5, null]);
  assert.deepEqual(await service.pendingFinalDecisions('otro-docente'), []);
});

test('se decide con los períodos cerrados, pero no con el año cerrado ni el curso archivado', async () => {
  const owner = 'borde-candado';
  const course = await classroom(owner, GRADES);
  const ana = {
    courseId: course.id,
    studentId: course.student('Ana'),
    stage: 'CF',
    exact: 69.5,
    choice: 'raised',
  };
  for (const period of RECOVERY_PERIODS) {
    const { review, confirm } = await closing(owner, course.id, period);
    // Al cerrar un período también se avisa; ahí la nota se corrige en el propio período.
    assert.deepEqual(
      review.warnings.filter((text) => text.startsWith('Ana')),
      [`Ana terminó ${period} con 69.5 y el mínimo es 70.`],
    );
    assert.deepEqual(review.nearPassing, []);
    await confirm();
  }
  await service.decideFinalGrade(owner, ana);

  const { review, confirm } = await closing(owner, course.id, 'ANUAL');
  assert.deepEqual(
    review.nearPassing.map((item) => [item.name, item.choice]),
    [
      ['Ana', 'raised'],
      ['Luis', null],
    ],
  );
  assert.ok(!review.warnings.some((text) => /Ana|Luis/.test(text)));
  await confirm();
  await assert.rejects(service.decideFinalGrade(owner, { ...ana, choice: 'kept' }), {
    code: 'PERIOD_LOCKED',
  });
  const directly = (choice: string) =>
    db.query(
      `UPDATE student_recoveries SET final_decision=jsonb_set(final_decision,'{choice}',to_jsonb($3::text)) WHERE owner_id=$1 AND student_id=$2`,
      [owner, course.student('Ana'), choice],
    );
  await assert.rejects(directly('kept'), /PERIOD_LOCKED/);
  assert.deepEqual(await service.pendingFinalDecisions(owner), []);

  await service.reopenPeriod(owner, { courseId: course.id, period: 'ANUAL', reason: 'Revisar' });
  await service.decideFinalGrade(owner, { ...ana, choice: 'kept' });
  await service.archiveCourse(owner, { courseId: course.id, archived: true });
  await assert.rejects(service.decideFinalGrade(owner, ana), { code: 'COURSE_LOCKED' });
  await assert.rejects(directly('raised'), /COURSE_LOCKED/);
  assert.deepEqual(await service.pendingFinalDecisions(owner), []);
});

test('el acta, los PDF, el Excel y el reporte a Dirección muestran la decisión', async () => {
  const owner = 'borde-documentos';
  const course = await classroom(owner, { ...GRADES, Sol: [68.75, 68.75, 68.75, 68.75] });
  const plain = await closing(owner, course.id, 'ANUAL');
  assert.doesNotMatch(plain.review.document.markdownContent, /elevada/i);

  const decide = (name: string, exact: number, choice: string) =>
    service.decideFinalGrade(owner, {
      courseId: course.id,
      studentId: course.student(name),
      stage: 'CF',
      exact,
      choice,
    });
  await decide('Ana', 69.5, 'raised');
  await decide('Sol', 68.75, 'kept');
  // El acta que se había revisado antes de decidir ya no es la que se emite.
  await assert.rejects(plain.confirm(), { status: 409 });

  const annualSummary = await service.annualRecovery(owner, course.id);
  const boot = await service.bootstrap(owner);
  const source = { teacherProfile: boot.teacherProfile, course: boot.courses[0]! };
  const live = await pdfText((await buildClosingArchivePdf({ ...source, annualSummary })).bytes);
  const { confirm } = await closing(owner, course.id, 'ANUAL');
  const archive = await confirm();
  assert.match(
    archive.markdownContent,
    /## Notas elevadas por decisión del docente\n\n- 1 · Ana: terminó el año con 69\.5 y su nota final quedó en 70\. Decidido el .+\n/,
  );
  // Dejar una nota como está no cambia nada, así que el acta no lo comenta.
  assert.doesNotMatch(archive.markdownContent, /Sol: terminó/);
  const issued = await pdfText((await buildClosingArchivePdf({ ...source, archive })).bytes);
  for (const text of [live, issued]) {
    assert.match(text, /^70\*$/m);
    assert.match(text, /^Promovido\*, exacta 69\.5$/m);
    assert.match(text, /^\* Nota final elevada al mínimo aprobatorio por decisión del docente/m);
    assert.match(text, /^68\.75$/m);
  }

  const { bytes } = await buildGradebookWorkbook({
    ...source,
    schoolYear: '2026-2027',
    annualSummary,
    attendance: await service.courseAttendance(owner, course.id),
  });
  const { sheets } = await openWorkbook(bytes);
  const table = [...(await sheets.find((sheet) => sheet.name === 'Carga')!.read())!.values()];
  const names = [...table[0]!];
  const cell = (row: number, name: string) =>
    table[row]!.get(names.find(([, value]) => value === name)![0]);
  const upload = (row: number) =>
    ['Estudiante', 'P1', 'CF', 'CF exacta', 'Situación', 'Revisar'].map((name) => cell(row, name));
  assert.deepEqual(upload(1), [
    'Ana',
    '69',
    '70',
    '69.5',
    'Promovido, elevada de 69.5 a 70',
    'Elevada a 70 por decisión del docente; la exacta es 69.5',
  ]);
  assert.deepEqual(upload(2).slice(2), [
    '69',
    '69',
    'Pasa a Completivo',
    'Terminó con 69: falta decidir si se eleva a 70',
  ]);
  assert.match(
    buildAnnualRecoveryCsv(annualSummary),
    /,69\.5,,,,,70,,"Promovido, elevada de 69\.5 a 70",/,
  );

  const executive = await service.courseExecutiveReport(owner, course.id, 'ANUAL');
  const [ana, luis] = executive.students;
  assert.deepEqual(
    [ana!.finalAverage, ana!.raisedFrom, ana!.selectedGradeLabel],
    [70, 69.5, '70 / 100'],
  );
  assert.ok(ana!.riskReasons.includes('Nota elevada de 69.5 a 70 por decisión del docente.'));
  assert.deepEqual([luis!.finalAverage, luis!.raisedFrom], [69, null]);
  assert.equal(executive.summary.passingCount, 2);
  const printed = await pdfText(
    await buildCourseFinalPdf({ executive, teacherProfile: boot.teacherProfile }),
  );
  assert.match(printed, /^70\*$/m);
  assert.match(printed, /Notas exactas: N\.º 1, 69\.5\./);
});

test('una nota que solo redondeando llegaría al mínimo no va como aprobada para digitar', async () => {
  const owner = 'borde-entero';
  const course = await classroom(owner, { Ana: [69.5, 69.5, 69.5, 69.5], Leo: [70, 70, 70, 70] });
  const read = async () => {
    const { bytes } = await buildGradebookWorkbook({
      course: (await service.bootstrap(owner)).courses[0]!,
      teacherProfile: await service.teacherProfile(owner),
      schoolYear: '2026-2027',
      annualSummary: await service.annualRecovery(owner, course.id),
      attendance: await service.courseAttendance(owner, course.id),
    });
    const { sheets } = await openWorkbook(bytes);
    const table = [...(await sheets.find((sheet) => sheet.name === 'Carga')!.read())!.values()];
    const names = [...table[0]!];
    return ['CF', 'Revisar'].map((name) =>
      table[1]!.get(names.find(([, value]) => value === name)![0]),
    );
  };
  assert.deepEqual(await read(), ['69', 'Terminó con 69.5: falta decidir si se eleva a 70']);
  await service.decideFinalGrade(owner, {
    courseId: course.id,
    studentId: course.student('Ana'),
    stage: 'CF',
    exact: 69.5,
    choice: 'kept',
  });
  assert.deepEqual(await read(), ['69', 'La exacta es 69.5: sin elevarla no va como 70']);
});

test('ningún informe impreso muestra 70 para una nota de 69.96', async () => {
  const owner = 'borde-impreso';
  const course = await classroom(owner, { Ana: [69.96, 69.96, 69.96, 69.96] });
  const teacherProfile = await service.teacherProfile(owner);
  const executive = await service.courseExecutiveReport(owner, course.id, 'ANUAL');
  const direction = await pdfText(await buildCourseFinalPdf({ executive, teacherProfile }));
  const family = await service.familyReports(owner, course.id, { period: 'P4' });
  const [{ report, periodEvolution, followups }] = family.reports as [
    (typeof family.reports)[number],
  ];
  const booklet = await pdfText(
    await buildStudentFamilyPdf({
      report,
      periodEvolution,
      followups,
      teacherProfile,
      useProfileGrade: family.useProfileGrade,
      passingScore: family.passingScore,
    }),
  );
  for (const text of [direction, booklet]) {
    assert.match(text, /69\.96/);
    // El único 70 es el mínimo aprobatorio.
    assert.doesNotMatch(
      text.replaceAll(/(Mínimo|mínimo|<|Menor a)[^\n]*70[^\n]*/g, ''),
      /\b70\b(?!-79)/,
    );
  }
});

test('la decisión va en el respaldo y pasa con el curso a otro docente', async () => {
  const from: Account = { id: 'borde-entrega', name: 'Uno', email: 'uno@escuela.do' };
  const to: Account = { id: 'borde-recibe', name: 'Dos', email: 'dos@escuela.do' };
  const course = await classroom(from.id, GRADES, 'PASA');
  await service.decideFinalGrade(from.id, {
    courseId: course.id,
    studentId: course.student('Ana'),
    stage: 'CF',
    exact: 69.5,
    choice: 'raised',
  });
  const [saved] = (await service.exportData(from.id)).studentRecoveries;
  assert.equal((saved!.final_decision as FinalDecision).choice, 'raised');
  await service.bootstrap(to.id);
  const { code } = await createHandover(db, service, from.id, from, {
    courseId: course.id,
    email: to.email,
    reason: 'Reasignación',
  });
  await acceptHandover(db, service, to, { code });
  assert.deepEqual(await finals(to.id, course.id), {
    Ana: [70, 'raised'],
    Luis: [69, null],
    Eva: [67.9, null],
    Leo: [80, null],
  });
});
