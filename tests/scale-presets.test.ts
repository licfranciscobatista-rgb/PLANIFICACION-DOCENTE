import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import type { Activity } from '../src/lib/model';
import { SCALE_PRESETS, presetLevels, scaleLevelScore, usesPreset } from '../src/lib/scale-presets';

const root = path.resolve('.local');
const directory = path.join(root, `scale-presets-${randomUUID()}`);
const owner = 'scale-presets-teacher';
let service: RegistroService;
let db: Awaited<ReturnType<typeof createTestDatabase>>;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { demo: true, today: () => '2026-11-15' });
});
after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('scale-presets-'));
  await rm(resolved, { recursive: true, force: true });
});

const desempeno = SCALE_PRESETS.find((preset) => preset.key === 'desempeno')!;

test('las escalas listas cumplen las reglas del editor: 2 a 6 niveles que crecen', () => {
  for (const preset of SCALE_PRESETS) {
    assert.ok(preset.levels.length >= 2 && preset.levels.length <= 6, preset.label);
    assert.ok(
      preset.levels.every((level) => level.label.trim()),
      preset.label,
    );
    assert.ok(
      preset.levels.every(
        (level, index) => index === 0 || level.points > preset.levels[index - 1]!.points,
      ),
      `${preset.label}: los puntos deben crecer`,
    );
  }
  assert.deepEqual(
    desempeno.levels.map((level) => [level.label, level.points]),
    [
      ['Sin evidencia', 0],
      ['Preformal', 1],
      ['Receptivo', 2],
      ['Resolutivo', 3],
      ['Autónomo', 4],
      ['Estratégico', 5],
    ],
  );
});

test('cada nivel se convierte al máximo de la actividad', () => {
  const levels = desempeno.levels;
  assert.deepEqual(
    levels.map((level) => scaleLevelScore(level.points, levels, 5)),
    [0, 1, 2, 3, 4, 5],
    'con 5 puntos, el nivel vale lo mismo que en la hoja de los maestros',
  );
  assert.deepEqual(
    levels.map((level) => scaleLevelScore(level.points, levels, 10)),
    [0, 2, 4, 6, 8, 10],
  );
  assert.equal(scaleLevelScore(2, levels, 3), 1.2);
  const copy = presetLevels(desempeno);
  assert.ok(usesPreset(copy, desempeno));
  copy[1]!.label = 'Inicial';
  assert.equal(usesPreset(copy, desempeno), false, 'si el docente cambia un nivel, ya es propia');
  assert.equal(desempeno.levels[1]!.label, 'Preformal', 'la plantilla no cambia');
});

test('una actividad con niveles de desempeño se califica y convierte en el servidor', async () => {
  const course = (await service.bootstrap(owner)).courses.find((item) => item.code === '5A')!;
  const activity = (
    await service.createSharedActivity(owner, {
      courseIds: [course.id],
      activity: {
        category: 'sequence',
        title: 'Actividad diaria',
        date: '2026-11-12',
        maxPoints: 10,
        requestId: randomUUID(),
      },
    })
  )[0]!;
  const criterionId = `scale:${activity.id}`;
  const rubric: Activity['rubric'] = [
    {
      id: criterionId,
      label: 'Desempeño de la actividad',
      weight: 10 / 5,
      levels: presetLevels(desempeno),
    },
  ];
  const configured = (
    await service.configureActivityEvaluation(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: activity.revision,
      scoringMode: 'scale',
      instrument: 'Escala de valoración',
      indicatorPoints: [],
      rubric,
    })
  )[0]!;
  const rows = (await service.grades(owner, configured.id)).rows;
  const level = (label: string) => desempeno.levels.findIndex((item) => item.label === label);
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: configured.id,
    revision: configured.revision,
    rows: [
      {
        studentId: rows[0]!.studentId,
        score: null,
        criterionLevels: { [criterionId]: level('Autónomo') },
      },
      {
        studentId: rows[1]!.studentId,
        score: null,
        criterionLevels: { [criterionId]: level('Estratégico') },
      },
      {
        studentId: rows[2]!.studentId,
        score: null,
        criterionLevels: { [criterionId]: level('Sin evidencia') },
      },
    ],
  });
  const graded = (await service.grades(owner, configured.id)).rows;
  assert.deepEqual(
    graded.slice(0, 3).map((row) => row.score),
    [8, 10, 0],
    'Autónomo es 4 de 5, Estratégico 5 de 5 y sin evidencia cuenta 0',
  );
});
