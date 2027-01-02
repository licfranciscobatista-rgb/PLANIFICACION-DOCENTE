import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import type { CompetencyKey } from '../src/lib/model';
import { profileChangesGrade } from '../src/lib/profile-grade';
import { emptyRecoveryRecord, type StudentRecoveryRecord } from '../src/lib/recovery';
import { RegistroService } from '../src/lib/service';
import {
  dailyDimensionPercentages,
  numericPeriodScore,
  pendingActivities,
  studentRiskAssessment,
} from '../src/lib/student-profile';
import { buildStudentFamilyPdf } from '../src/lib/student-reports-pdf';
import { pdfText } from './support/pdf-text';
import { randomCourse } from './support/random-course';
import { yearCourse } from './support/year-course';

/** Lo que lee la familia: solo lo que de verdad se evaluó, y como quedó después de recuperar. */
let db: DBAdapter;
let service: RegistroService;
const today = { value: '2026-12-30' };
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => today.value });
});
after(() => db.close());

const DAYS = ['2026-12-14', '2026-12-16', '2026-12-21'];
const EXAMS: [CompetencyKey, number][] = [
  ['comunicativa', 95],
  ['logico_matematica', 92],
  ['cientifica_tecnologica', 98],
  ['etica_ciudadana', 90],
];
/** Ana asiste a todo; Luis falta el segundo día. Cuatro exámenes y ninguna valoración diaria. */
async function classroom(owner: string) {
  const { plan } = await service.bootstrap(owner);
  const { id } = await service.createCourse(owner, {
    code: '2B-S',
    name: '2.º B',
    educationLevel: 'secundaria_c1',
    gradeLevel: '2.º',
    section: 'B',
    subject: 'Ciencias Sociales',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const [ana, luis] = await service.importRoster(owner, id, [
    { externalId: 'E-1', number: 1, name: 'Ana' },
    { externalId: 'E-2', number: 2, name: 'Luis' },
  ]);
  for (const date of DAYS)
    await service.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: id,
      date,
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: [
        { studentId: ana!.id, status: 'P' },
        { studentId: luis!.id, status: date === DAYS[1] ? 'A' : 'P' },
      ],
    });
  const own = (await service.bootstrap(owner)).specificCompetencies;
  const activity = async (title: string, competency: CompetencyKey, index: number) => {
    const made = await service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: id,
      category: 'exam',
      title,
      date: DAYS[1],
      maxPoints: 100,
      competency,
      scoringMode: 'points',
      activeForGrading: true,
    });
    await service.assignSpecificCompetency(owner, {
      activityId: made.id,
      specificCompetencyId: own[index % own.length]!.id,
    });
    return made.id;
  };
  const grade = async (activityId: string, scores: Record<string, number>) => {
    const { activity: current } = await service.grades(owner, activityId);
    await service.saveGrades(owner, {
      requestId: randomUUID(),
      activityId,
      revision: current.revision,
      rows: Object.entries(scores).map(([studentId, score]) => ({ studentId, score })),
    });
  };
  for (const [index, [key, score]] of EXAMS.entries())
    await grade(await activity(`Examen ${index + 1}`, key, index), {
      [ana!.id]: score,
      [luis!.id]: 80,
    });
  const rate = async (date: string, scores: Record<string, number>) => {
    const { session } = await service.attendance(owner, id, date, 1);
    await service.saveDailyAssessment(owner, {
      requestId: randomUUID(),
      courseId: id,
      date,
      block: 1,
      revision: session.revision,
      assessmentRevision: session.assessmentRevision ?? 0,
      rows: Object.entries(scores).map(([studentId, score]) => ({
        studentId,
        participation: score,
        behavior: score,
        discipline: score,
      })),
    });
  };
  const report = (studentId: string) => service.report(owner, id, studentId, plan.period);
  const booklet = async (studentId: string) => {
    const family = await service.familyReports(owner, id, { studentId, period: plan.period });
    return pdfText(await buildStudentFamilyPdf({ ...family, ...family.reports[0]! }));
  };
  const percentages = async (studentId: string) =>
    Object.fromEntries(
      (await report(studentId)).competencies.map((item) => [item.key, item.percentage]),
    );
  return {
    id,
    plan,
    ana: ana!.id,
    luis: luis!.id,
    activity,
    grade,
    rate,
    report,
    booklet,
    percentages,
  };
}
const risk = (report: Awaited<ReturnType<RegistroService['report']>>) =>
  studentRiskAssessment(report, { passingScore: 70, useProfileGrade: true });

test('lo que nadie evaluó no aparece como cero ni como algo que reforzar', async () => {
  const owner = 'familia-sin-evaluar';
  const course = await classroom(owner);
  assert.deepEqual(await course.percentages(course.ana), {
    ...Object.fromEntries(EXAMS),
    desarrollo_personal: null,
  });
  const ana = await course.report(course.ana);
  assert.deepEqual(dailyDimensionPercentages(ana), {
    participation: null,
    behavior: null,
    discipline: null,
  });
  assert.equal(risk(ana).level, 'en_ruta');
  assert.deepEqual(risk(ana).focusAreas, []);
  // Faltar un día no es una valoración: sin ninguna, la participación queda sin datos.
  const luis = await course.report(course.luis);
  assert.equal(dailyDimensionPercentages(luis).participation, null);
  assert.ok(!risk(luis).focusAreas.some((item) => /participación|\(0 %\)/.test(item)));

  const text = await course.booklet(course.ana);
  assert.match(text, /^95%$/m);
  assert.match(text, /^92%$/m);
  assert.doesNotMatch(text, /^0%$/m);
  assert.doesNotMatch(text, /Desarrollo personal|Reforzar|Fomentar/);

  const { competencyAverages } = await service.courseExecutiveReport(
    owner,
    course.id,
    course.plan.period,
  );
  assert.deepEqual(
    Object.fromEntries(competencyAverages.map((item) => [item.key, item.averagePercentage])),
    Object.fromEntries(EXAMS.map(([key, score]) => [key, (score + 80) / 2])),
  );
});

test('una sola clase valorada cuenta por lo que vale, con los dos repartos del plan', async () => {
  const owner = 'familia-una-valoracion';
  const course = await classroom(owner);
  await course.rate(DAYS[0]!, { [course.ana]: 10, [course.luis]: 8 });
  const check = async (label: string) => {
    assert.equal((await course.percentages(course.ana)).desarrollo_personal, 100, label);
    const ana = dailyDimensionPercentages(await course.report(course.ana));
    assert.deepEqual([ana.participation, ana.behavior], [100, 100], label);
    // La regla del registro sigue: con participación valorada, el día que faltó vale cero.
    const luis = dailyDimensionPercentages(await course.report(course.luis));
    assert.deepEqual([luis.participation, luis.behavior], [40, 80], label);
  };
  await check('sin reparto interno');
  await service.updatePlan(owner, {
    ...course.plan,
    categories: course.plan.categories.map((item) =>
      item.key === 'participation'
        ? { ...item, dailyWeights: { participation: 50, behavior: 30, discipline: 20 } }
        : item,
    ),
  });
  await check('con reparto interno');
  assert.doesNotMatch(await course.booklet(course.ana), /Reforzar|Fomentar/);
});

test('una actividad sin calificar a nadie es tarea del docente, no un pendiente del estudiante', async () => {
  const course = await classroom('familia-pendientes');
  const extra = [];
  for (let index = 0; index < 4; index++)
    extra.push(await course.activity(`Tarea ${index + 1}`, 'comunicativa', 0));
  const before = await course.report(course.ana);
  assert.deepEqual(pendingActivities(before.grades), []);
  assert.equal(risk(before).level, 'en_ruta');
  assert.equal((await course.percentages(course.ana)).comunicativa, 95);
  assert.doesNotMatch(await course.booklet(course.ana), /Completar actividades|En seguimiento/);

  // En cuanto hay notas de los demás, lo que le falta sí es suyo.
  for (const id of extra.slice(0, 3)) await course.grade(id, { [course.luis]: 75 });
  const later = await course.report(course.ana);
  assert.deepEqual(
    pendingActivities(later.grades).map((item) => item.title),
    ['Tarea 1', 'Tarea 2', 'Tarea 3'],
  );
  assert.equal(risk(later).level, 'atencion');
  assert.match(await course.booklet(course.ana), /Completar actividades pendientes: Tarea 1/);
});

/** El informe para la familia de un estudiante, tal como lo descarga el docente. */
async function booklet(owner: string, courseId: string, studentId: string, period: string) {
  const family = await service.familyReports(owner, courseId, { studentId, period });
  return pdfText(await buildStudentFamilyPdf({ ...family, ...family.reports[0]! }));
}
const recover = (
  owner: string,
  courseId: string,
  studentId: string,
  values: Partial<StudentRecoveryRecord>,
) =>
  service.saveRecoveries(owner, {
    courseId,
    rows: [{ ...emptyRecoveryRecord(studentId), ...values }],
  });

test('el informe dice cómo quedó el período después de recuperar', async () => {
  const owner = 'familia-recupera';
  today.value = '2027-03-10';
  const course = await yearCourse(db, service, owner, {
    grades: { Ana: [90, 88, 85, null], Luis: [60, 63, 80, null], Eva: [40, 75, 75, null] },
  });
  const luis = course.student('Luis');
  assert.match(await booklet(owner, course.id, luis, 'P2'), /Requiere apoyo conjunto/);

  await recover(owner, course.id, luis, { rp2: 50 });
  await recover(owner, course.id, course.student('Eva'), { rp1: 10 });
  await recover(owner, course.id, course.student('Ana'), { rp1: 80 });

  const report = await service.report(owner, course.id, luis, 'P2');
  assert.deepEqual(report.recovery, { rp: 50, score: 81.5, label: '81.5' });
  assert.equal(numericPeriodScore(report, true), 63, 'la nota original se conserva');
  const text = await booklet(owner, course.id, luis, 'P2');
  assert.match(text, /^81\.5$/m);
  assert.match(text, /81\.5 \/ 100; antes de recuperar, 63/);
  assert.match(text, /Recuperó el período: pasó de 63 a 81\.5/);
  assert.match(text, /^81\.5\*$/m);
  assert.match(text, /\* Con recuperación/);
  assert.doesNotMatch(text, /Requiere apoyo|Alcanzar el mínimo/);

  // Recuperar sin llegar al mínimo sigue pidiendo apoyo, con la nota que quedó.
  const eva = await booklet(owner, course.id, course.student('Eva'), 'P1');
  assert.match(eva, /Requiere apoyo conjunto/);
  assert.match(eva, /46 \/ 100; antes de recuperar, 40/);
  assert.doesNotMatch(eva, /Recuperó el período/);

  // Una RP sobre una nota ya aprobada no la cambia ni se menciona.
  assert.equal(
    (await service.report(owner, course.id, course.student('Ana'), 'P1')).recovery,
    undefined,
  );
  assert.doesNotMatch(await booklet(owner, course.id, course.student('Ana'), 'P1'), /recuper/i);

  // El reporte a Dirección dice lo mismo, en el corte del período y en el del año.
  for (const period of ['P2', 'ANUAL']) {
    const { students, periodTrends } = await service.courseExecutiveReport(
      owner,
      course.id,
      period,
    );
    const row = students.find((item) => item.student.id === luis)!;
    assert.deepEqual([row.periodGrades.P2, row.beforeRecovery], [81.5, { P2: 63 }], period);
    assert.equal(periodTrends.find((item) => item.period === 'P2')!.averageGrade, 81.5);
    if (period === 'P2') assert.deepEqual([row.selectedGrade, row.riskLevel], [81.5, 'en_ruta']);
  }
});

test('un nombre largo sale completo: en el informe no aparece en ningún otro sitio', async () => {
  const owner = 'familia-nombre';
  today.value = '2026-11-20';
  const course = await yearCourse(db, service, owner, { grades: { Ana: [80, null, null, null] } });
  const name = 'María de los Ángeles Altagracia Encarnación de la Rosa Santana';
  await db.query('UPDATE students SET name=$2 WHERE id=$1', [course.student('Ana'), name]);
  const text = await booklet(owner, course.id, course.student('Ana'), 'P1');
  assert.match(text.replace(/\s+/g, ' '), new RegExp(`Estudiante: ${name}`));
});

test('la nota recuperada de la ficha es la misma de la sábana anual', async () => {
  const owner = 'familia-sabana';
  today.value = '2026-11-20';
  await randomCourse(db, service, owner, { seed: 7, students: 12 });
  const [course] = (await service.bootstrap(owner)).courses;
  const { plans } = await service.bootstrap(owner);
  await service.saveRecoveries(owner, {
    courseId: course!.id,
    rows: course!.students.map((student, index) => ({
      ...emptyRecoveryRecord(student.id),
      rp1: (index * 17) % 101,
      rp2: index % 3 ? (index * 29) % 101 : null,
    })),
  });
  const annual = await service.annualRecovery(owner, course!.id);
  const useProfileGrade = profileChangesGrade(course!.evaluationProfile!);
  let compared = 0;
  for (const row of annual.rows)
    for (const cell of row.periods) {
      if (!plans.some((plan) => plan.period === cell.period)) continue;
      const report = await service.report(owner, course!.id, row.student.id, cell.period);
      const name = `${row.student.name} ${cell.period}`;
      const before = numericPeriodScore(report, useProfileGrade);
      if (report.recovery) {
        assert.equal(report.recovery.rp, cell.recovery, name);
        assert.ok(report.recovery.score > before!, `${name}: recuperar nunca baja la nota`);
      }
      assert.equal(before, cell.original, name);
      assert.equal(report.recovery?.score ?? before, cell.effective, name);
      compared += Number(Boolean(report.recovery));
    }
  assert.ok(compared > 3, `${compared} períodos recuperados`);
});

test('con el año terminado encabeza la situación final, no lo que faltó en un período', async () => {
  const owner = 'familia-final';
  today.value = '2027-06-20';
  const course = await yearCourse(db, service, owner, {
    grades: {
      Ana: [90, 90, 90, 90],
      Luis: [60, 60, 60, 60],
      Eva: [60, 60, 60, 60],
      Rosa: [69.5, 69.5, 69.5, 69.5],
      Juan: [50, 50, 50, 50],
    },
  });
  await recover(owner, course.id, course.student('Luis'), { rp1: 90, rp2: 90, rp3: 90, rp4: 90 });
  await recover(owner, course.id, course.student('Eva'), { completivoExam: 85 });
  const read = (name: string, period = 'P4') =>
    booklet(owner, course.id, course.student(name), period);

  assert.match(await read('Ana'), /Estado general: Promovido\nNota final del año: 90\./);
  const luis = await read('Luis');
  assert.match(luis, /Estado general: Promovido\nNota final del año: 96\./);
  assert.match(luis, /96 \/ 100; antes de recuperar, 60/);
  const eva = await read('Eva');
  assert.match(eva, /Estado general: Promovido \(Completivo\)\nNota final del año: 72\.5\./);
  // El informe de otro período, pedido con el año terminado, tampoco reclama lo ya superado.
  for (const text of [luis, eva, await read('Eva', 'P1')])
    assert.doesNotMatch(text, /Requiere apoyo|Alcanzar el mínimo/);

  const juan = await read('Juan');
  assert.match(juan, /Estado general: Pasa a Completivo\nNota final del año: 50\./);
  assert.match(juan, /Preparar el examen Completivo/);

  // A un paso del mínimo decide el docente: hasta entonces la familia no lee una situación final.
  const rosa = await read('Rosa');
  assert.doesNotMatch(rosa, /Completivo|Promovid|elevad|Nota final/);
  const decision = { courseId: course.id, studentId: course.student('Rosa'), stage: 'CF' };
  await service.decideFinalGrade(owner, { ...decision, exact: 69.5, choice: 'raised' });
  assert.match(
    await read('Rosa'),
    /Estado general: Promovido, elevada de 69\.5 a 70\nNota final del año: 70\./,
  );
  await service.decideFinalGrade(owner, { ...decision, exact: 69.5, choice: 'kept' });
  assert.match(
    await read('Rosa'),
    /Estado general: Pasa a Completivo\nNota final del año: 69\.5\./,
  );

  // Con el año en curso no hay situación final, aunque P4 ya tenga notas.
  today.value = '2027-06-11';
  assert.doesNotMatch(await read('Ana'), /Promovido|Nota final/);
  const all = await service.familyReports(owner, course.id, { period: 'P4' });
  assert.ok(all.reports.every((item) => item.outcome === null));
});

test('un nivel sin nota numérica se informa a la familia solo con palabras', async () => {
  const owner = 'familia-palabras';
  today.value = '2027-05-10';
  const course = await yearCourse(db, service, owner, {
    level: 'primaria_c1',
    gradeLevel: '2.º',
    subject: 'Lengua Española',
    grades: { Ana: [90, 90, 92, 95], Luis: [60, 45, 60, 85], Eva: [40, 40, 40, 40] },
  });
  // En estos niveles la recuperación se marca con una letra: P vale 65 e I, 35.
  await recover(owner, course.id, course.student('Luis'), { rp1: 65 });
  const numeric = /\d+(\.\d+)? ?\/ ?100|[Mm]ínimo|\b(40|45|60|84|85|90|92|95)(%| %|\b)/;
  const read = (name: string, period: string) =>
    booklet(owner, course.id, course.student(name), period);

  const ana = await read('Ana', 'P3');
  assert.match(ana, /^Valoración P3$/m);
  assert.match(ana, /^L · Logrado$/m);
  assert.match(ana, /Logró los aprendizajes esperados del período/);
  assert.match(ana, /L: Logrado · P: En proceso · I: Iniciado|I: Iniciado · P: En proceso/);
  const luis = await read('Luis', 'P1');
  assert.match(luis, /Antes de recuperar, P · En proceso/);
  assert.match(luis, /pasó de «P · En proceso» a «L · Logrado»/);
  // Si recuperó sin cambiar de nivel, no se repite el mismo como si fuera otro.
  await recover(owner, course.id, course.student('Luis'), { rp1: 65, rp3: 35 });
  const same = await read('Luis', 'P3');
  assert.match(same, /^Valoración P3\nP · En proceso\nCon recuperación$/m);
  assert.doesNotMatch(same, /pasó de|Antes de recuperar/);
  const eva = await read('Eva', 'P2');
  assert.match(eva, /Estado general: Requiere apoyo conjunto/);
  for (const [name, text] of Object.entries({ ana, luis, eva }))
    assert.doesNotMatch(text.replace(/Emitido:.*|Período P\d.*|Curso .*/g, ''), numeric, name);

  today.value = '2027-06-20';
  const promoted = await read('Eva', 'P4');
  assert.match(
    promoted,
    /Estado general: Promovido\nNivel final del año: I · Iniciado\. Necesita acompañamiento\./,
  );
  assert.match(await read('Ana', 'P4'), /Nivel final del año: L · Logrado\.$/m);
});

test('un promedio bajo de lo evaluado no se informa como «en ruta», aunque falten evaluaciones', async () => {
  const owner = 'familia-en-curso';
  today.value = '2026-11-20';
  const course = await yearCourse(db, service, owner, {
    grades: { Ana: [90, null, null, null], Luis: [50, null, null, null] },
  });
  // Queda una competencia sin terminar de planificar: el período sigue abierto.
  await db.query(
    "UPDATE activities SET max_points=90 WHERE owner_id=$1 AND period='P1' AND id=(SELECT id FROM activities WHERE owner_id=$1 AND period='P1' ORDER BY title LIMIT 1)",
    [owner],
  );
  const status = async (name: string) => {
    const report = await service.report(owner, course.id, course.student(name), 'P1');
    assert.equal(report.profileGrade!.provisional, true);
    return studentRiskAssessment(report, { passingScore: 70, useProfileGrade: true });
  };
  assert.equal((await status('Ana')).level, 'en_ruta');
  const luis = await status('Luis');
  assert.equal(luis.level, 'atencion');
  assert.match(luis.reasons.join(' '), /Lo evaluado hasta ahora promedia 5\d(\.\d+)? \/ 100/);
  // Un período abierto todavía no reprueba a nadie.
  assert.doesNotMatch(luis.reasons.join(' '), /por debajo del mínimo/);
});
