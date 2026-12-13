import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import {
  EVALUATION_PROFILE_PRESETS,
  allowedMethod,
  classifyPreset,
  describeEvaluationProfile,
  type EvaluationProfileConfig,
} from '../src/lib/evaluation-profile';

const root = path.resolve('.local'),
  directory = path.join(root, `evaluation-profile-${randomUUID()}`);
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
  assert.ok(path.basename(resolved).startsWith('evaluation-profile-'));
  await rm(resolved, { recursive: true, force: true });
});

const simple = (): EvaluationProfileConfig => structuredClone(EVALUATION_PROFILE_PRESETS.simple);
const mixed = (): EvaluationProfileConfig => structuredClone(EVALUATION_PROFILE_PRESETS.mixed);

test('el perfil reconoce los perfiles predefinidos y marca como personalizado lo demás', () => {
  assert.equal(classifyPreset({ ...mixed(), preset: 'custom' }).preset, 'mixed');
  assert.equal(
    classifyPreset({ ...mixed(), quickCapture: { matrix: false, categoryNotes: true } }).preset,
    'custom',
  );
  assert.equal(allowedMethod(simple(), 'rubric'), 'points');
  assert.equal(allowedMethod(mixed(), 'rubric'), 'rubric');
  assert.match(describeEvaluationProfile(simple()), /solo con puntaje directo/);
});

test('sin perfil guardado se aplica Mixto, que es como funcionaba el registro', async () => {
  const owner = 'profile-default';
  const boot = await service.bootstrap(owner);
  assert.equal(boot.evaluationProfile.version, 0);
  assert.equal(boot.evaluationProfile.config.preset, 'mixed');
  assert.deepEqual(boot.evaluationProfile.config.grading.methods, [
    'points',
    'rubric',
    'checklist',
    'scale',
  ]);
});

test('el perfil Mixto anterior habilita cotejo y escala al actualizarse', async () => {
  const owner = 'profile-legacy-mixed';
  await service.bootstrap(owner);
  const legacy = {
    ...mixed(),
    grading: { methods: ['points', 'rubric'], defaultMethod: 'points' as const },
  };
  await db.query(
    'INSERT INTO evaluation_profiles(id,owner_id,school_year,version,config) VALUES($1,$2,$3,1,$4::jsonb)',
    [randomUUID(), owner, '2026-2027', JSON.stringify(legacy)],
  );
  const profile = await service.evaluationProfile(owner);
  assert.deepEqual(profile.config.grading.methods, ['points', 'rubric', 'checklist', 'scale']);
});

test('guardar el perfil crea versiones y rechaza una versión desactualizada', async () => {
  const owner = 'profile-versions';
  await service.bootstrap(owner);
  const first = await service.saveEvaluationProfile(owner, { version: 0, config: simple() });
  assert.equal(first.version, 1);
  assert.equal(first.config.preset, 'simple');
  await assert.rejects(
    service.saveEvaluationProfile(owner, { version: 0, config: mixed() }),
    /cambió en otra sesión/,
  );
  const second = await service.saveEvaluationProfile(owner, {
    version: 1,
    config: { ...mixed(), preset: 'custom' },
  });
  assert.equal(second.version, 2);
  assert.equal(
    second.config.preset,
    'mixed',
    'un perfil igual a uno predefinido se guarda con su nombre',
  );
  assert.equal((await service.bootstrap(owner)).evaluationProfile.version, 2);
  const audit = (
    await db.query(
      "SELECT 1 FROM audit_entries WHERE owner_id=$1 AND operation='evaluation-profile.saved'",
      [owner],
    )
  ).rows;
  assert.equal(audit.length, 2, 'cada cambio de perfil queda auditado');
  await assert.rejects(
    service.saveEvaluationProfile(owner, {
      version: 2,
      config: { ...mixed(), grading: { methods: ['points'], defaultMethod: 'rubric' } },
    }),
    /método marcado por defecto/,
  );
});

test('el perfil Sencillo no deja crear actividades por competencias ni cambiar una actividad a competencias', async () => {
  const owner = 'profile-simple';
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '9S',
    name: 'Sencillo',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  await service.saveEvaluationProfile(owner, { version: 0, config: simple() });
  await assert.rejects(
    service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      period,
      category: 'sequence',
      title: 'Con rúbrica',
      date: plan.startDate,
      maxPoints: 10,
      scoringMode: 'rubric',
    }),
    /no usa la calificación por competencias/,
  );
  const points = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period,
    category: 'sequence',
    title: 'Con puntos',
    date: plan.startDate,
    maxPoints: 10,
    scoringMode: 'points',
  });
  await assert.rejects(
    service.configureActivityEvaluation(owner, {
      requestId: randomUUID(),
      activityId: points.id,
      revision: points.revision,
      scoringMode: 'rubric',
      instrument: 'Rúbrica',
      indicatorPoints: [],
      rubric: [],
    }),
    /no usa la calificación por competencias/,
  );
  const [configured] = await service.configureActivityEvaluation(owner, {
    requestId: randomUUID(),
    activityId: points.id,
    revision: points.revision,
    scoringMode: 'points',
    instrument: 'Lista de cotejo',
    indicatorPoints: [],
    rubric: [],
  });
  assert.equal(configured!.evaluationConfigured, true);
});

test('una actividad creada antes de cambiar el perfil conserva su método', async () => {
  const owner = 'profile-legacy';
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '9L',
    name: 'Anterior',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const rubricActivity = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period,
    category: 'sequence',
    title: 'Rúbrica anterior',
    date: plan.startDate,
    maxPoints: 10,
    scoringMode: 'rubric',
  });
  await service.saveEvaluationProfile(owner, { version: 0, config: simple() });
  const boot = await service.bootstrap(owner);
  assert.equal(
    boot.activities.find((item) => item.id === rubricActivity.id)?.scoringMode,
    'rubric',
    'cambiar el perfil no reescribe actividades existentes',
  );
});

test('sin captura directa en el perfil, el servidor la rechaza', async () => {
  const owner = 'profile-quick';
  await service.bootstrap(owner);
  await service.requireQuickCapture(owner, 'matrix');
  await service.saveEvaluationProfile(owner, {
    version: 0,
    config: { ...mixed(), quickCapture: { matrix: false, categoryNotes: true } },
  });
  await assert.rejects(service.requireQuickCapture(owner, 'matrix'), /no usa la captura directa/);
  await service.requireQuickCapture(owner, 'categoryNotes');
});
