import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `activity-postpone-${randomUUID()}`);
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
  assert.ok(path.basename(resolved).startsWith('activity-postpone-'));
  await rm(resolved, { recursive: true, force: true });
});

test('posterga una actividad propuesta, guarda la bitácora y exige un motivo', async () => {
  const owner = 'postpone-teacher';
  const boot = await service.bootstrap(owner);
  const period = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const courseA = await service.createCourse(owner, {
    code: '5A-P',
    name: '5.º A · Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const courseB = await service.createCourse(owner, {
    code: '5B-P',
    name: '5.º B · Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [actA, actB] = await service.createSharedActivity(owner, {
    courseIds: [courseA.id, courseB.id],
    activity: {
      requestId: randomUUID(),
      period,
      category: 'exam',
      title: 'Prueba de fracciones',
      date: '2026-11-15',
      maxPoints: 20,
      scoringMode: 'points',
      instrument: 'Puntaje directo',
      activeForGrading: true,
    },
  });

  await assert.rejects(
    service.postponeActivity(owner, {
      activityId: actA!.id,
      newDate: '2026-11-25',
      reason: '   ',
    }),
    /motivo/,
  );

  const postponed = await service.postponeActivity(owner, {
    activityId: actA!.id,
    newDate: '2026-11-25',
    reason: 'Faltó tiempo en el bloque',
    applyToShared: true,
  });

  assert.equal(postponed.date, '2026-11-25');
  assert.equal(postponed.scheduleLog?.length, 2);
  assert.equal(postponed.scheduleLog?.[0]?.kind, 'created');
  assert.equal(postponed.scheduleLog?.[0]?.toDate, '2026-11-15');
  assert.equal(postponed.scheduleLog?.[1]?.kind, 'postponed');
  assert.equal(postponed.scheduleLog?.[1]?.fromDate, '2026-11-15');
  assert.equal(postponed.scheduleLog?.[1]?.toDate, '2026-11-25');
  assert.equal(postponed.scheduleLog?.[1]?.reason, 'Faltó tiempo en el bloque');

  const refreshedBoot = await service.bootstrap(owner);
  const copyB = refreshedBoot.activities.find((item) => item.id === actB!.id);
  assert.equal(copyB?.date, '2026-11-25', 'también posterga la copia compartida sin calificar');
  assert.equal(copyB?.gradedCount, 0);
});
