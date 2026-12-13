import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import type { SequencePlan } from '../src/lib/model';

const root = path.resolve('.local');
const directory = path.join(root, `home-schedule-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  // Miércoles 11 de noviembre de 2026.
  service = new RegistroService(db, { today: () => '2026-11-11' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('home-schedule-'));
  await rm(resolved, { recursive: true, force: true });
});

test('el inicio muestra la clase planificada de hoy y la última clase registrada de cada curso', async () => {
  const owner = 'home-schedule-teacher';
  const period = (await service.bootstrap(owner)).plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '4C',
    name: 'Cuarto C · Ciencias',
    startDate: '2026-11-02',
    endDate: '2026-11-30',
    weekly: [
      { weekday: 1, blocks: [1] },
      { weekday: 3, blocks: [1] },
    ],
  });
  const roster = await service.importRoster(owner, course.id, [
    { externalId: 'h-1', number: 1, name: 'Estudiante Uno' },
    { externalId: 'h-2', number: 2, name: 'Estudiante Dos' },
  ]);
  const empty = await service.homeScheduleOverview(owner);
  assert.equal(empty.date, '2026-11-11');
  assert.equal(empty.courses.find((item) => item.courseId === course.id)?.lastClass ?? null, null);

  const indicator = {
    id: 'home-ind-1',
    code: 'I1',
    label: 'Explica el ciclo del agua',
    competency: 'comunicativa' as const,
  };
  const sequence: SequencePlan = {
    source: 'manual',
    sourceName: '',
    sourceText: '',
    reviewed: true,
    indicators: [indicator],
    activities: [
      {
        id: 'home-seq-1',
        code: '2.1',
        theme: 'El agua',
        title: 'Ciclo del agua',
        lessonType: 'practica',
        description: 'Dibujar y explicar el ciclo',
        evidence: 'Esquema',
        indicatorIds: [indicator.id],
        period: 'P1',
      },
    ],
  };
  await service.saveCurriculumSequence(owner, sequence);

  // Lunes: clase con asistencia. Debe salir como la última clase registrada.
  const monday = await service.attendance(owner, course.id, '2026-11-09', 1);
  await service.saveAttendance(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    date: '2026-11-09',
    block: 1,
    revision: monday.session.revision,
    lessonType: 'teoria',
    topic: 'Estados del agua',
    rows: roster.map((student) => ({ studentId: student.id, status: 'P' })),
  });

  // La clase planificada cubre hoy y tiene una evaluación con fecha de hoy.
  const planned = await service.saveCourseSequencePlan(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    sequenceActivityId: 'home-seq-1',
    startDate: '2026-11-09',
    endDate: '2026-11-13',
    assessmentPeriod: period,
    assessmentCategory: 'exam',
    assessmentMethod: 'points',
    assessmentFormat: 'Examen',
  });
  await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    coursePlanId: planned.id,
    period,
    category: 'exam',
    title: 'Prueba del ciclo del agua',
    date: '2026-11-11',
    maxPoints: 10,
    scoringMode: 'points',
    sequenceActivityId: 'home-seq-1',
    instrument: 'Puntaje directo',
    purpose: 'Examen',
  });
  // Una evaluación de hoy que no viene de la secuencia también aparece.
  await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period,
    category: 'homework',
    title: 'Laboratorio de evaporación',
    date: '2026-11-11',
    maxPoints: 10,
    scoringMode: 'points',
    instrument: 'Puntaje directo',
    purpose: 'Práctica',
  });

  const overview = await service.homeScheduleOverview(owner);
  const mine = overview.courses.find((item) => item.courseId === course.id);
  assert.ok(mine);
  assert.deepEqual(
    mine.plannedClasses.map((item) => [item.source, item.title]),
    [
      ['secuencia', 'Ciclo del agua'],
      ['evaluacion', 'Laboratorio de evaporación'],
    ],
    'la evaluación enlazada a la secuencia no se repite',
  );
  assert.equal(mine.plannedClasses[0]?.sequenceCode, '2.1');
  assert.equal(mine.plannedClasses[0]?.assessmentPeriod, period);
  assert.equal(mine.plannedClasses[0]?.evaluationTitle, 'Prueba del ciclo del agua');
  assert.deepEqual(mine.lastClass, {
    date: '2026-11-09',
    block: 1,
    lessonType: 'teoria',
    topic: 'Estados del agua',
  });

  // Otro docente no ve nada de este curso.
  const other = await service.homeScheduleOverview('home-schedule-other');
  assert.equal(
    other.courses.some((item) => item.courseId === course.id),
    false,
  );
});
