import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { DIRECT_INSTRUMENT, isActivityEvaluationReady } from '../src/lib/evaluation-readiness';
import type { ActivityInput } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';

let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-18' });
});
after(() => db.close());

async function classroom(owner: string) {
  const { plan } = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: 'LISTO',
    name: 'Curso',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const create = (input: Partial<ActivityInput>) =>
    service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      period: plan.period as 'P2',
      category: 'exam',
      title: 'Examen',
      date: '2026-11-10',
      maxPoints: 20,
      scoringMode: 'points',
      activeForGrading: true,
      ...input,
    });
  return { plan, course, create };
}

test('un examen de puntaje directo se puede calificar sin configurarlo otra vez', async () => {
  const { create } = await classroom('examen-listo');
  for (const instrument of Object.values(DIRECT_INSTRUMENT))
    assert.equal(isActivityEvaluationReady(await create({ instrument })), true, instrument);
  // Un instrumento que solo describe la intención sí espera su configuración.
  const pending = await create({ instrument: 'Lista de cotejo del cuaderno' });
  assert.equal(isActivityEvaluationReady(pending), false);
});

test('la revisión de libreta dice cuánto vale en el plan, en un curso o en varios', async () => {
  const owner = 'libreta-vale';
  const { plan, course, create } = await classroom(owner);
  const notebook = { category: 'notebook', title: 'Libreta', date: '2026-11-10' } as const;
  const message = /Cada revisión de libreta vale 2 puntos en el plan de P2\. Usa ese valor/;
  await assert.rejects(create({ ...notebook, maxPoints: 10 }), { status: 400, message });
  await assert.rejects(
    service.createSharedActivity(owner, {
      courseIds: [course.id],
      activity: {
        requestId: randomUUID(),
        period: plan.period as 'P2',
        scoringMode: 'points',
        ...notebook,
        maxPoints: 10,
      },
    }),
    { status: 400, message },
  );
  assert.equal((await create({ ...notebook, maxPoints: 2 })).maxPoints, 2);
});
