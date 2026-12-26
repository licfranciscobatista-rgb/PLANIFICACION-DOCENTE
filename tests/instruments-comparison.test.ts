import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase } from '../src/lib/db';
import { isActivityEvaluationReady } from '../src/lib/evaluation-readiness';
import { SCORING_METHODS, METHOD_LABELS, type EvaluationProfileConfig } from '../src/lib/evaluation-profile';
import { defaultProfileForLevel } from '../src/lib/minerd';
import { type Activity, type ScoringMethod, type RubricCriterion } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-18' });
});

after(async () => {
  await db?.close();
});

type Profile = 'MINERD' | 'Independiente';
async function createCourse(owner: string, code: string, profile: Profile, allMethods = true) {
  const school = profile === 'MINERD';
  const config: EvaluationProfileConfig = {
    ...defaultProfileForLevel('primaria_c2'),
    preset: 'custom',
    grading: { methods: [...SCORING_METHODS], defaultMethod: 'points' },
    ...(school ? {} : {
      periodGrade: 'points_sum',
      scale: { type: 'number_100', passingScore: 75 },
    }),
  };
  return service.createCourse(owner, {
    code,
    name: profile + ' ' + code,
    startDate: '2026-10-01',
    endDate: '2027-03-31',
    educationLevel: school ? 'primaria_c2' : null,
    gradeLevel: school ? '5.º' : '',
    section: code,
    evaluationProfile: allMethods ? config : undefined,
    recycledStudents: [{ name: 'Ana ' + code }, { name: 'Luis ' + code }],
  });
}

function draft(scoringMode: ScoringMethod) {
  return {
    requestId: randomUUID(),
    period: 'P2' as const,
    date: '2026-11-18',
    category: 'homework' as const,
    title: METHOD_LABELS[scoringMode],
    maxPoints: 10,
    scoringMode,
    instrument: scoringMode === 'points' ? 'Puntaje directo' : '',
    rubric: [],
  };
}

test('el período elegido para una actividad individual y compartida prevalece sobre el activo', async () => {
  const owner = randomUUID();
  const a = await createCourse(owner, 'A', 'MINERD');
  const b = await createCourse(owner, 'B', 'MINERD');
  const { plan } = await service.bootstrap(owner);
  await service.updatePlan(owner, {
    ...plan, period: 'P3', startDate: '2027-01-21', endDate: '2027-03-31',
  });
  await service.activatePlan(owner, 'P2');
  const selected = { ...draft('points'), period: 'P3' as const, date: '2027-02-07' };
  const single = await service.createActivity(owner, { ...selected, courseId: a.id });
  const copies = await service.createSharedActivity(owner, {
    courseIds: [a.id, b.id], activity: { ...selected, requestId: randomUUID() },
  });
  assert.equal(single.period, 'P3');
  assert.deepEqual(copies.map((copy) => copy.period), ['P3', 'P3']);
  assert.equal((await service.bootstrap(owner)).plan.period, 'P2');
});

test('un examen directo queda listo para calificar desde la creación individual y compartida', async () => {
  const owner = randomUUID();
  const a = await createCourse(owner, 'A', 'MINERD', false);
  const b = await createCourse(owner, 'B', 'MINERD', false);
  const exam = {
    ...draft('points'),
    category: 'exam' as const,
    instrument: 'Prueba escrita (calificación directa)',
  };
  const single = await service.createActivity(owner, { ...exam, courseId: a.id });
  const copies = await service.createSharedActivity(owner, {
    courseIds: [a.id, b.id], activity: { ...exam, requestId: randomUUID() },
  });
  assert.deepEqual([single, ...copies].map(isActivityEvaluationReady), [true, true, true]);
});

function criteria(mode: ScoringMethod, id: string): RubricCriterion[] {
  if (mode === 'points') return [];
  const levels = [
    { label: 'Falta', points: 0, description: 'Falta la evidencia' },
    { label: 'Parcial', points: 1, description: 'Muestra parte del trabajo' },
    { label: 'Logrado', points: 2, description: 'Presenta el trabajo completo' },
  ];
  return ['Procedimiento', 'Resultado'].map((label, i) => ({
    id: `activity:${id}:criterion:${i + 1}`,
    label,
    ...(mode === 'rubric' ? { indicatorId: 'ind-1' } : {}),
    weight: mode === 'checklist' ? 5 : 2.5,
    levels: mode === 'checklist' ? [levels[0], { ...levels[2], points: 1 }] : levels,
  }));
}

for (const mode of ['checklist', 'scale'] as const) {
  test(`la creación compartida admite ${mode} con los mismos criterios que la individual`, async () => {
    const owner = randomUUID();
    const a = await createCourse(owner, 'A', 'Independiente');
    const b = await createCourse(owner, 'B', 'Independiente');
    const data = { ...draft(mode), rubric: criteria(mode, randomUUID()) };
    const single = await service.createActivity(owner, { ...data, courseId: a.id });
    const copies = await service.createSharedActivity(owner, {
      courseIds: [a.id, b.id],
      activity: { ...data, requestId: randomUUID() },
    });
    assert.equal(single.rubric.length, 2);
    assert.deepEqual(copies.map((copy) => copy.rubric), [single.rubric, single.rubric]);
  });
}

function configure(copies: Activity[]) {
  const [first, ...others] = copies;
  const { scoringMode } = first;
  const indicator = {
    id: 'ind-1', code: 'I1', label: 'Explica el procedimiento',
    competency: 'comunicativa',
  };
  return {
    requestId: randomUUID(),
    activityId: first.id,
    revision: first.revision,
    scoringMode,
    instrument: METHOD_LABELS[scoringMode],
    manualIndicators: scoringMode === 'rubric' ? [indicator] : [],
    indicatorPoints: scoringMode === 'rubric' ? [{ indicatorId: indicator.id, points: 10 }] : [],
    rubric: criteria(scoringMode, first.sharedId ?? first.id),
    applyToActivityIds: others.map((item) => item.id),
  };
}

// Misma secuencia del formulario. Primero se crea la actividad y luego se aplica
// la matriz a las copias. En Primaria se asigna C1 en cada sección por separado.
for (const profile of ['MINERD', 'Independiente'] as const) {
  for (const mode of SCORING_METHODS) {
    test(`${profile} con los cuatro métodos habilitados · ${mode} individual y compartido`, async () => {
      const owner = randomUUID();
      const a = await createCourse(owner, 'A', profile);
      const b = await createCourse(owner, 'B', profile);
      const competencies = (await service.bootstrap(owner)).specificCompetencies;
      const single = await service.createActivity(owner, { ...draft(mode), courseId: a.id });
      const shared = await service.createSharedActivity(owner, {
        activity: draft(mode), courseIds: [a.id, b.id],
      });
      assert.equal(shared.length, 2);
      assert.ok(shared[0].sharedId && shared[0].sharedId === shared[1].sharedId);
      assert.equal(new Set([single, ...shared].map(item => item.id)).size, 3);
      const saved = [];
      for (const group of [[single], shared]) {
        const ready = mode === 'points' ? group : await service.configureActivityEvaluation(owner, configure(group));
        assert.equal(ready.length, group.length);
        for (const activity of ready) {
          assert.ok(isActivityEvaluationReady(activity));
          assert.equal(activity.scoringMode, mode);
          assert.equal(activity.rubric.length, mode === 'points' ? 0 : 2);
          const course = activity.courseId === a.id ? a : b;
          assert.equal(activity.courseId, course.id);
          if (profile === 'MINERD') {
            const target = competencies.find(item => item.courseId === course.id && item.code === 'C1');
            assert.ok(target);
            await service.assignSpecificCompetency(owner, {
              activityId: activity.id, specificCompetencyId: target.id,
            });
          } else {
            assert.equal(activity.specificCompetencyId, null);
          }
          const before = await service.grades(owner, activity.id);
          assert.deepEqual(before.rows.map(row => row.studentId), course.students.map(item => item.id));
          assert.deepEqual(before.rows.map(row => row.score), [null, null]);
          const expected = course === a ? [10, 5] : [5, 10];
          const topLevel = mode === 'checklist' ? 1 : 2;
          const rows = before.rows.map((row, index) => ({
            studentId: row.studentId,
            score: mode === 'points' ? expected[index] : null,
            criterionLevels: mode === 'points' ? null : {
              [activity.rubric[0].id]: topLevel,
              [activity.rubric[1].id]: expected[index] === 10 ? topLevel : 0,
            },
          }));
          const receipt = await service.saveGrades(owner, {
            activityId: activity.id, requestId: randomUUID(), revision: before.activity.revision, rows,
          });
          assert.equal(receipt.savedRows, 2);
          saved.push({ activity, rows, expected });
        }
      }
      for (const { activity, rows, expected } of saved) {
        const actual = await service.grades(owner, activity.id);
        assert.deepEqual(actual.rows.map(row => row.score), expected);
        assert.deepEqual(actual.rows.map(row => row.criterionLevels), rows.map(row => row.criterionLevels));
        assert.equal(actual.activity.gradingStarted, true);
        await assert.rejects(
          service.configureActivityEvaluation(owner, configure([actual.activity])),
          { code: 'ACTIVITY_GRADING_STARTED' },
        );
      }
      for (const course of [a, b]) {
        const expectedIds: string[] = saved
          .filter(item => item.activity.courseId === course.id)
          .map(item => item.activity.id);
        for (const [index, student] of course.students.entries()) {
          const report = await service.report(owner, course.id, student.id, 'P2');
          assert.deepEqual(report.grades.map(g => g.activityId).sort(), [...expectedIds].sort());
          assert.equal(report.profileGrade?.score, (course === a ? [100, 50] : [50, 100])[index]);
          assert.equal(report.profileGrade?.method, profile === 'MINERD' ? 'specific_competencies' : 'points_sum');
        }
      }
    });
  }
}

test('Primaria 2.º ciclo sin personalizar solo habilita puntos y rúbrica y protege todas las copias', async () => {
  const owner = randomUUID();
  const a = await createCourse(owner, 'A', 'MINERD', false);
  const b = await createCourse(owner, 'B', 'MINERD');
  assert.deepEqual(a.evaluationProfile?.grading.methods, ['points', 'rubric']);
  for (const mode of ['checklist', 'scale'] as const) {
    await assert.rejects(service.createActivity(owner, { ...draft(mode), courseId: a.id }), {
      code: 'METHOD_NOT_ALLOWED',
    });
    await assert.rejects(service.createSharedActivity(owner, { activity: draft(mode), courseIds: [b.id, a.id] }), {
      code: 'METHOD_NOT_ALLOWED',
    });
  }
  assert.equal((await service.bootstrap(owner)).activities.length, 0);
});
