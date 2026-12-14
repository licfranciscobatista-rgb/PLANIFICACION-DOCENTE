import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import {
  EVALUATION_PROFILE_PRESETS,
  type EvaluationProfileConfig,
} from '../src/lib/evaluation-profile';
import {
  combineEvidence,
  comparablePeriodScore,
  competencyGrades,
  pointsSumGrade,
  profileGrade,
  scaleLabel,
} from '../src/lib/profile-grade';
import type { StudentReport } from '../src/lib/model';

type Grade = StudentReport['grades'][number];
const grade = (over: Partial<Grade>): Grade => ({
  studentId: 's',
  number: 1,
  name: 'Estudiante',
  score: null,
  criterionLevels: null,
  comment: '',
  activityId: randomUUID(),
  title: 'Actividad',
  date: '2026-11-01',
  category: 'sequence',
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
});
const levels = [
  { label: 'Insuficiente', points: 0 },
  { label: 'Suficiente', points: 1 },
  { label: 'Bueno', points: 2 },
  { label: 'Excelente', points: 4 },
];
const config = (over: Partial<EvaluationProfileConfig>): EvaluationProfileConfig => ({
  ...structuredClone(EVALUATION_PROFILE_PRESETS.mixed),
  preset: 'custom',
  ...over,
});

test('la suma de puntos usa solo lo calificado y marca provisional lo pendiente', () => {
  const report = {
    grades: [
      grade({ score: 8 }),
      grade({ score: 15, maxPoints: 20 }),
      grade({ score: null }),
      grade({ score: 5, category: 'extra' }),
      grade({ score: 1, countedInPeriod: false }),
    ],
  };
  assert.deepEqual(pointsSumGrade(report), { score: 76.67, provisional: true });
  assert.deepEqual(pointsSumGrade({ grades: [] }), { score: null, provisional: false });
});

test('las evidencias de una competencia se combinan según el perfil', () => {
  const items = [
    { ratio: 0.5, weight: 10, date: '2026-11-01' },
    { ratio: 1, weight: 30, date: '2026-11-10' },
    { ratio: 0.7, weight: 10, date: '2026-11-20' },
  ];
  assert.equal(
    combineEvidence(items, 'average'),
    (5 + 30 + 7) / 50,
    'el promedio pesa el valor de cada actividad',
  );
  assert.equal(combineEvidence(items, 'latest'), 0.7);
  assert.equal(combineEvidence(items, 'highest'), 1);
  assert.ok(
    Math.abs(combineEvidence(items, 'decaying_average')! - (0.7 * 0.65 + (35 / 40) * 0.35)) < 1e-9,
  );
  assert.equal(combineEvidence([], 'average'), null);
});

test('una rúbrica aporta una evidencia por criterio a su competencia', () => {
  const rubric = [
    { id: 'c1', label: 'Resuelve', competency: 'logico_matematica' as const, levels },
    { id: 'c2', label: 'Comunica', competency: 'comunicativa' as const, levels },
  ];
  const result = competencyGrades(
    {
      grades: [
        grade({ scoringMode: 'rubric', rubric, criterionLevels: { c1: 3, c2: 1 }, score: 5 }),
        grade({ score: 5, competency: 'logico_matematica' }),
      ],
    },
    'average',
  );
  const math = result.find((item) => item.key === 'logico_matematica')!;
  const comm = result.find((item) => item.key === 'comunicativa')!;
  assert.equal(comm.score, 25);
  assert.equal(comm.evidence, 1);
  assert.equal(math.score, round((((4 / 4) * 4 + 5) / (4 + 10)) * 100));
  assert.equal(math.evidence, 2);
});
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

test('la escala expresa la nota con niveles y el mínimo para aprobar', () => {
  const levelsScale = { type: 'levels' as const, passingScore: 70 };
  assert.deepEqual(scaleLabel(levelsScale, 95), { label: 'Superior', passing: true });
  assert.deepEqual(scaleLabel(levelsScale, 82), { label: 'Alto', passing: true });
  assert.deepEqual(scaleLabel(levelsScale, 70), { label: 'Básico', passing: true });
  assert.deepEqual(scaleLabel(levelsScale, 69.99), { label: 'Bajo', passing: false });
  assert.deepEqual(scaleLabel({ type: 'number_100', passingScore: 65 }, 64.5), {
    label: '64.5',
    passing: false,
  });
  const primariaScale = { type: 'minerd_desempeno' as const, passingScore: 65 };
  assert.deepEqual(scaleLabel(primariaScale, 89), { label: 'Destacado', passing: true });
  assert.deepEqual(scaleLabel(primariaScale, 77), { label: 'Logrado', passing: true });
  assert.deepEqual(scaleLabel(primariaScale, 65), { label: 'En proceso', passing: true });
  assert.deepEqual(scaleLabel(primariaScale, 64.9), { label: 'Insuficiente', passing: false });
  assert.deepEqual(scaleLabel(levelsScale, null), { label: 'Pendiente', passing: null });
});

test('por categorías se respeta el total del plan; por competencia se promedian las competencias', () => {
  const report = {
    total: null,
    provisionalTotal: 42,
    grades: [
      grade({ score: 10, competency: 'logico_matematica' }),
      grade({ score: 5, competency: 'comunicativa' }),
    ],
  };
  const byCategory = profileGrade(EVALUATION_PROFILE_PRESETS.mixed, report);
  assert.equal(byCategory.score, 42);
  assert.equal(byCategory.provisional, true);
  const byCompetency = profileGrade(config({ periodGrade: 'by_competency' }), report);
  assert.equal(byCompetency.score, 75);
  assert.equal(byCompetency.competencies?.length, 2);
  assert.equal(byCompetency.provisional, false);
});

const root = path.resolve('.local'),
  directory = path.join(root, `profile-grade-${randomUUID()}`);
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
  assert.ok(path.basename(resolved).startsWith('profile-grade-'));
  await rm(resolved, { recursive: true, force: true });
});

test('el informe calcula la nota según el perfil y la vista previa no guarda nada', async () => {
  const owner = 'profile-grade-teacher';
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '9G',
    name: 'Cálculo',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const [student] = await service.importRoster(owner, course.id, [
    { externalId: 'one', number: 1, name: 'Estudiante Uno' },
  ]);
  for (const [title, max, score] of [
    ['Examen corto', 10, 8],
    ['Práctica', 20, 10],
  ] as [string, number, number][]) {
    const activity = await service.createActivity(owner, {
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
    await service.saveGrades(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: activity.revision,
      rows: [{ studentId: student!.id, score }],
    });
  }
  const mixedReport = await service.report(owner, course.id, student!.id, period);
  assert.equal(mixedReport.profileGrade?.method, 'weighted_categories');
  assert.equal(
    mixedReport.profileGrade?.score,
    mixedReport.total ?? mixedReport.provisionalTotal,
    'en Mixto la nota es la de siempre',
  );
  const preview = await service.evaluationProfilePreview(owner, {
    config: EVALUATION_PROFILE_PRESETS.simple,
  });
  assert.equal(preview.students, 1);
  assert.equal(
    (await service.bootstrap(owner)).evaluationProfile.version,
    0,
    'la vista previa no guarda el perfil',
  );
  await service.saveEvaluationProfile(owner, {
    version: 0,
    config: {
      ...structuredClone(EVALUATION_PROFILE_PRESETS.simple),
      scale: { type: 'levels', passingScore: 70 },
    },
  });
  const simpleReport = await service.report(owner, course.id, student!.id, period);
  assert.equal(simpleReport.profileGrade?.method, 'points_sum');
  assert.equal(simpleReport.profileGrade?.score, 60);
  assert.equal(simpleReport.profileGrade?.label, 'Bajo');
  assert.equal(simpleReport.profileGrade?.passing, false);
  const ledger = await service.teacherLedger(owner, period, course.id);
  assert.equal(
    ledger.rows[0]?.profileGrade?.score,
    60,
    'el libro muestra la misma nota del perfil',
  );
  const lpiSaved = await service.saveEvaluationProfile(owner, {
    version: 1,
    config: {
      ...structuredClone(EVALUATION_PROFILE_PRESETS.simple),
      preset: 'custom',
      scale: { type: 'minerd_lpi', passingScore: 70 },
    },
  });
  assert.equal(lpiSaved.config.scale.type, 'minerd_lpi');
  const lpiReport = await service.report(owner, course.id, student!.id, period);
  assert.equal(lpiReport.profileGrade?.label, 'P · En proceso');
  assert.deepEqual(scaleLabel({ type: 'minerd_lpi', passingScore: 70 }, 85), {
    label: 'L · Logrado',
    passing: true,
  });
  assert.deepEqual(scaleLabel({ type: 'minerd_lpi', passingScore: 70 }, 40), {
    label: 'I · Iniciado',
    passing: false,
  });
  assert.deepEqual(scaleLabel({ type: 'minerd_desempeno', passingScore: 70 }, 92), {
    label: 'Destacado',
    passing: true,
  });
  assert.deepEqual(scaleLabel({ type: 'minerd_desempeno', passingScore: 70 }, 84), {
    label: 'Logrado',
    passing: true,
  });
  assert.deepEqual(scaleLabel({ type: 'minerd_desempeno', passingScore: 70 }, 74), {
    label: 'En proceso',
    passing: true,
  });
  assert.deepEqual(scaleLabel({ type: 'minerd_desempeno', passingScore: 70 }, 65), {
    label: 'Insuficiente',
    passing: false,
  });
  assert.deepEqual(scaleLabel({ type: 'letters_abc', passingScore: 70 }, 91), {
    label: 'A',
    passing: true,
  });
  assert.deepEqual(scaleLabel({ type: 'letters_abc', passingScore: 70 }, 60), {
    label: 'D',
    passing: false,
  });
});

test('una suma parcial del período no se compara con el mínimo; un promedio de competencias sí', () => {
  // Categorías o puntos: mientras faltan notas, el total solo va sumando.
  assert.equal(comparablePeriodScore({ weightedTotal: 24, finalized: false }), null);
  assert.equal(comparablePeriodScore({ weightedTotal: 62, finalized: true }), 62);
  assert.equal(
    comparablePeriodScore({
      weightedTotal: 24,
      finalized: false,
      profileGrade: { method: 'weighted_categories', score: 24, provisional: true },
    }),
    null,
  );
  assert.equal(
    comparablePeriodScore({
      weightedTotal: 24,
      finalized: false,
      profileGrade: { method: 'points_sum', score: 88, provisional: false },
    }),
    88,
  );
  // Competencias: el promedio de lo ya evaluado se puede comparar aunque falten evidencias.
  assert.equal(
    comparablePeriodScore({
      weightedTotal: 24,
      finalized: false,
      profileGrade: { method: 'specific_competencies', score: 64, provisional: true },
    }),
    64,
  );
});
