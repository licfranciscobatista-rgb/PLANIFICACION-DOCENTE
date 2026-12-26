import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { acceptHandover, createHandover, type Account } from '../src/lib/course-handover';
import { lockedPeriod } from '../src/lib/course-lock';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import type { Course } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';

let db: DBAdapter;
let service: RegistroService;
const account = (id: string): Account => ({ id, name: id, email: `${id}@escuela.do` });

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2027-06-20' });
});
after(() => db.close());

async function calendar(owner: string, ranges: Record<string, [string, string]>) {
  const { plan } = await service.bootstrap(owner);
  for (const [period, [startDate, endDate]] of Object.entries(ranges))
    await db.query(
      `INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config`,
      [
        owner,
        period,
        JSON.stringify({ ...plan, period, startDate, endDate, sequence: undefined }),
        period === plan.period,
      ],
    );
}
async function classroom(owner: string) {
  const { plan } = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: 'CIERRE',
    name: 'Curso',
    educationLevel: 'secundaria_c1',
    gradeLevel: '1.º',
    section: 'A',
    subject: 'Historia',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  await service.importRoster(owner, course.id, [{ externalId: 'C-1', number: 1, name: 'Ana' }]);
  return course.id;
}
async function close(owner: string, courseId: string, period: string) {
  const input = { courseId, period, freeClose: true };
  const { previewHash } = await service.prepareClosing(owner, input, false);
  await service.generateClosingArchive(owner, { ...input, previewHash });
}
const current = async (owner: string, id: string) =>
  (await service.bootstrap(owner)).courses.find((course) => course.id === id)!;

/** La pantalla avisa si y solo si la base rechaza guardar la clase de ese día. */
async function agrees(owner: string, course: Course, dates: string[]) {
  for (const date of dates) {
    const { session } = await service.attendance(owner, course.id, date, 1);
    const saved = await service
      .saveAttendance(owner, {
        requestId: randomUUID(),
        courseId: course.id,
        date,
        block: 1,
        revision: session.revision,
        lessonType: 'teoria',
        rows: [{ studentId: course.students[0]!.id, status: 'P' }],
      })
      .then(
        () => true,
        (error: Error) => {
          assert.match(error.message, /PERIOD_LOCKED/, date);
          return false;
        },
      );
    assert.equal(lockedPeriod(course, { date }) === null, saved, `${date} guardada: ${saved}`);
  }
}

test('el aviso de período cerrado coincide con lo que la base rechaza, día por día', async () => {
  const owner = 'candados';
  await calendar(owner, {
    P1: ['2026-10-01', '2026-10-31'],
    P2: ['2026-11-01', '2027-01-20'],
    P3: ['2027-01-25', '2027-03-31'],
  });
  const id = await classroom(owner);
  const days = [
    '2026-10-01',
    '2026-10-31',
    '2026-11-01',
    '2027-01-20',
    '2027-01-21',
    '2027-01-25',
    '2027-04-10',
  ];
  let course = await current(owner, id);
  assert.deepEqual(course.closedRanges, []);
  await agrees(owner, course, days);

  await close(owner, id, 'P2');
  course = await current(owner, id);
  assert.deepEqual(course.closedRanges, [
    { period: 'P2', startDate: '2026-11-01', endDate: '2027-01-20' },
  ]);
  assert.equal(lockedPeriod(course, { period: 'P2' }), 'P2');
  assert.equal(lockedPeriod(course, { period: 'P3' }), null);
  await agrees(owner, course, days);

  await service.reopenPeriod(owner, { courseId: id, period: 'P2', reason: 'Corregir una nota' });
  await agrees(owner, await current(owner, id), days);
  await close(owner, id, 'ANUAL');
  course = await current(owner, id);
  assert.equal(lockedPeriod(course, { date: '2027-04-10' }), 'ANUAL');
  assert.equal(lockedPeriod(course, { period: 'P4' }), 'ANUAL');
  await agrees(owner, course, days);
});

test('en un curso recibido valen las fechas con que lo cerró el otro docente', async () => {
  const [from, to] = [account('entrega'), account('recibe')];
  await calendar(from.id, {
    P1: ['2026-10-01', '2026-10-31'],
    P2: ['2026-11-01', '2027-01-20'],
  });
  await calendar(to.id, {
    P1: ['2026-10-01', '2026-10-15'],
    P2: ['2026-10-16', '2027-02-10'],
  });
  const id = await classroom(from.id);
  await close(from.id, id, 'P1');
  const { code } = await createHandover(db, service, from.id, from, {
    courseId: id,
    email: to.email,
    reason: 'Reasignación del centro',
  });
  await acceptHandover(db, service, to, { code });
  const course = await current(to.id, id);
  assert.deepEqual(course.closedRanges, [
    { period: 'P1', startDate: '2026-10-01', endDate: '2026-10-31' },
  ]);
  await agrees(to.id, course, ['2026-10-15', '2026-10-16', '2026-10-31', '2026-11-01']);
});
