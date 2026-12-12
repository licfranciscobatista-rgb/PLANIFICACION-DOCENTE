import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { EVALUATION_PROFILE_PRESETS } from '../src/lib/evaluation-profile';
import { specificCompetencyGrades } from '../src/lib/profile-grade';
import type { StudentReport } from '../src/lib/model';

const root = path.resolve('.local'),
  directory = path.join(root, `specific-competencies-${randomUUID()}`);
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
  assert.ok(path.basename(resolved).startsWith('specific-competencies-'));
  await rm(resolved, { recursive: true, force: true });
});

type Grade = StudentReport['grades'][number];
const grade = (over: Partial<Grade>): Grade =>
  ({
    studentId: 's',
    number: 1,
    name: 'Estudiante',
    score: null,
    criterionLevels: null,
    comment: '',
    activityId: randomUUID(),
    title: 'Actividad',
    date: '2026-11-01',
    category: 'exam',
    maxPoints: 10,
    included: true,
    countedInPeriod: true,
    rubric: [],
    indicatorPoints: [],
    scoringMode: 'points',
    competency: 'logico_matematica',
    sequenceCode: '',
    evidence: '',
    instrument: '',
    purpose: '',
    ...over,
  }) as Grade;

test('cada CE suma sus actividades sobre 100 y cuenta lo pendiente y lo que no tiene CE', () => {
  const competencies = [
    { id: 'ce2', courseId: 'c', position: 2, code: 'CE2', label: 'Segunda' },
    { id: 'ce1', courseId: 'c', position: 1, code: 'CE1', label: 'Primera' },
  ];
  const result = specificCompetencyGrades(
    {
      grades: [
        grade({ specificCompetencyId: 'ce1', maxPoints: 60, score: 45 }),
        grade({ specificCompetencyId: 'ce1', maxPoints: 40, score: null }),
        grade({ specificCompetencyId: 'ce2', maxPoints: 100, score: 80 }),
        grade({ specificCompetencyId: null, maxPoints: 10, score: 10 }),
        grade({ specificCompetencyId: 'ce1', category: 'extra', maxPoints: 5, score: 5 }),
      ],
    },
    competencies,
  );
  assert.deepEqual(
    result.grades.map((item) => item.code),
    ['CE1', 'CE2'],
    'se ordenan por posición',
  );
  assert.equal(result.grades[0]!.score, 75, '45 de 60 calificados');
  assert.equal(result.grades[0]!.planned, 100);
  assert.equal(result.grades[0]!.pending, 1);
  assert.equal(result.grades[1]!.score, 80);
  assert.equal(result.unassigned, 1, 'los puntos extra no cuentan como actividad sin CE');
});

test('el informe y el libro calculan la nota por competencias específicas del curso', async () => {
  const owner = 'specific-competencies-teacher';
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '4C',
    name: 'Ciencias',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const other = await service.createCourse(owner, {
    code: '4D',
    name: 'Inglés',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const [first, second] = await service.importRoster(owner, course.id, [
    { externalId: '1', number: 1, name: 'Estudiante Uno' },
    { externalId: '2', number: 2, name: 'Estudiante Dos' },
  ]);
  await assert.rejects(
    service.saveSpecificCompetencies(owner, {
      courseId: course.id,
      items: [
        { code: 'CE1', label: 'Uno' },
        { code: 'ce1', label: 'Repetida' },
      ],
    }),
    /mismo código/,
  );
  const saved = await service.saveSpecificCompetencies(owner, {
    courseId: course.id,
    items: [
      { code: 'CE1', label: 'Comprende ideas científicas' },
      { code: 'CE2', label: 'Aplica procedimientos' },
    ],
  });
  const [otherCe] = await service.saveSpecificCompetencies(owner, {
    courseId: other.id,
    items: [{ code: 'CE1', label: 'Comunica en inglés' }],
  });
  assert.deepEqual(
    saved.map((item) => [item.code, item.position]),
    [
      ['CE1', 1],
      ['CE2', 2],
    ],
  );
  assert.equal((await service.bootstrap(owner)).specificCompetencies.length, 3);
  const [ce1, ce2] = saved;
  const make = async (title: string, max: number) =>
    service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      period,
      category: 'exam',
      title,
      date: plan.startDate,
      maxPoints: max,
      scoringMode: 'points',
      instrument: 'Puntaje directo',
      activeForGrading: true,
    });
  const a = await make('Práctica de laboratorio', 60),
    b = await make('Prueba escrita', 40),
    c = await make('Proyecto', 100),
    d = await make('Actividad sin CE', 10);
  await assert.rejects(
    service.assignSpecificCompetency(owner, {
      activityId: a.id,
      specificCompetencyId: otherCe!.id,
    }),
    /no pertenece al curso/,
  );
  for (const [activity, ce] of [
    [a, ce1],
    [b, ce1],
    [c, ce2],
  ] as const)
    await service.assignSpecificCompetency(owner, {
      activityId: activity.id,
      specificCompetencyId: ce!.id,
    });
  const save = async (activity: typeof a, rows: { studentId: string; score: number }[]) => {
    const view = await service.grades(owner, activity.id);
    await service.saveGrades(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: view.activity.revision,
      rows,
    });
  };
  await save(a, [
    { studentId: first!.id, score: 50 },
    { studentId: second!.id, score: 45 },
  ]);
  await save(b, [{ studentId: first!.id, score: 30 }]);
  await save(c, [{ studentId: first!.id, score: 80 }]);
  await service.saveEvaluationProfile(owner, {
    version: 0,
    config: {
      ...structuredClone(EVALUATION_PROFILE_PRESETS.mixed),
      preset: 'custom',
      periodGrade: 'specific_competencies',
    },
  });
  const one = (await service.report(owner, course.id, first!.id, period)).profileGrade!;
  assert.equal(one.method, 'specific_competencies');
  assert.deepEqual(
    one.specificCompetencies?.map((item) => [item.code, item.score, item.planned]),
    [
      ['CE1', 80, 100],
      ['CE2', 80, 100],
    ],
  );
  assert.equal(one.score, 80);
  assert.equal(one.provisional, false);
  assert.equal(one.unassignedActivities, 1);
  const two = (await service.report(owner, course.id, second!.id, period)).profileGrade!;
  assert.deepEqual(
    two.specificCompetencies?.map((item) => [item.score, item.pending]),
    [
      [75, 1],
      [null, 1],
    ],
  );
  assert.equal(two.score, 75, 'la nota del período promedia solo las CE con notas');
  assert.equal(two.provisional, true);
  const ledger = await service.teacherLedger(owner, period, course.id);
  assert.equal(
    ledger.rows.find((row) => row.student.id === first!.id)!.profileGrade?.specificCompetencies
      ?.length,
    2,
    'el libro trae el detalle por CE',
  );
  await assert.rejects(
    service.saveSpecificCompetencies(owner, {
      courseId: course.id,
      items: [{ id: ce2!.id, code: 'CE2', label: 'Aplica procedimientos' }],
    }),
    /CE1 tiene 2 actividades asignadas/,
  );
  await service.assignSpecificCompetency(owner, {
    activityId: a.id,
    specificCompetencyId: ce2!.id,
  });
  await service.assignSpecificCompetency(owner, { activityId: b.id, specificCompetencyId: null });
  const renamed = await service.saveSpecificCompetencies(owner, {
    courseId: course.id,
    items: [{ id: ce2!.id, code: 'CE1', label: 'Aplica procedimientos' }],
  });
  assert.deepEqual(
    renamed.map((item) => [item.id, item.code, item.position]),
    [[ce2!.id, 'CE1', 1]],
    'se puede quitar una CE sin actividades y renumerar la otra',
  );
  assert.equal(
    (await service.report(owner, course.id, first!.id, period)).profileGrade
      ?.specificCompetencies?.[0]?.score,
    round(((50 + 80) / 160) * 100),
  );
  const preview = await service.evaluationProfilePreview(owner, {
    config: EVALUATION_PROFILE_PRESETS.mixed,
  });
  assert.equal(preview.students, 2, 'la vista previa compara las CE con otro perfil');
  const audit = (
    await db.query(
      "SELECT operation FROM audit_entries WHERE owner_id=$1 AND operation LIKE '%specific-competenc%'",
      [owner],
    )
  ).rows.map((row) => String(row.operation));
  assert.ok(
    audit.includes('specific-competencies.saved') &&
      audit.includes('activity.specific-competency.assigned'),
    'los cambios quedan en el historial',
  );
});
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
