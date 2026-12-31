import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import type { CompetencyKey } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';
import {
  dailyDimensionPercentages,
  pendingActivities,
  studentRiskAssessment,
} from '../src/lib/student-profile';
import { buildStudentFamilyPdf } from '../src/lib/student-reports-pdf';
import { pdfText } from './support/pdf-text';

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
