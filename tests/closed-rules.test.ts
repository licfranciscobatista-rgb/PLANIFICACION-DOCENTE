import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase, initializeDatabase, type DBAdapter } from '../src/lib/db';
import { defaultProfileForLevel } from '../src/lib/minerd';
import { RegistroService } from '../src/lib/service';
import { randomCourse } from './support/random-course';

/** Cerrar un período fija las reglas de ese curso sin limitar a los demás cursos del docente. */
let db: DBAdapter;
let service: RegistroService;

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2027-06-20' });
});
after(() => db.close());

/** Dos cursos con el mismo plan; el primero, sin nivel propio, depende de la escala de la cuenta. */
async function twoCourses(owner: string, seed: number) {
  const a = await randomCourse(db, service, owner, { seed, students: 5, code: 'A' });
  const b = await randomCourse(db, service, owner, { seed, students: 5, code: 'B' });
  await db.query(
    `UPDATE evaluation_plans SET config=jsonb_set(jsonb_set(config,'{status}','"confirmed"'),
       '{categories,3,dailyWeights}','{"participation":50,"behavior":30,"discipline":20}')
     WHERE owner_id=$1 AND period='P2'`,
    [owner],
  );
  await db.query('UPDATE courses SET education_level=NULL,evaluation_profile=NULL WHERE id=$1', [
    a.course.id,
  ]);
  return { a, b };
}
type Course = Awaited<ReturnType<typeof randomCourse>>;

async function close(owner: string, c: Course, period: string) {
  const cut = { courseId: c.course.id, period, freeClose: true };
  const { previewHash } = await service.prepareClosing(owner, cut, false);
  return service.generateClosingArchive(owner, { ...cut, previewHash });
}

/** Todo lo que un docente, una familia o la dirección ve como resultado del período. */
async function results(owner: string, c: Course, period: string) {
  const reports = [];
  for (const student of c.students) {
    const report = await service.report(owner, c.course.id, student.id, period);
    reports.push(report);
  }
  const ledger = await service.teacherLedger(owner, period, c.course.id);
  const family = await service.familyReports(owner, c.course.id, { period });
  // La evolución del boletín incluye los demás períodos, que pueden seguir abiertos.
  const evolution = family.reports.map((item) =>
    item.periodEvolution.find((entry) => entry.period === period),
  );
  return structuredClone({
    reports,
    rows: ledger.rows,
    family: family.reports.map((item) => item.report),
    evolution,
  });
}

const editP2 = async (owner: string) => {
  const p2 = (await service.bootstrap(owner)).plans.find((plan) => plan.period === 'P2')!;
  const shift = { exam: 5, homework: -5 } as Record<string, number>;
  await service.updatePlan(owner, {
    ...p2,
    categories: p2.categories.map((item) => ({
      ...item,
      weight: item.weight + (shift[item.key] ?? 0),
    })),
  });
};
const editSheet = (owner: string) =>
  service.savePeriodSheetPlan(owner, {
    period: 'P2',
    revision: 0,
    enabled: true,
    columns: [{ id: randomUUID(), label: 'Nota directa', maxPoints: 100, date: null }],
  });
const editScale = async (owner: string) => {
  const { version } = (await service.bootstrap(owner)).evaluationProfile;
  await service.saveEvaluationProfile(owner, {
    version,
    config: defaultProfileForLevel('primaria_c1'),
  });
};

for (const [index, [name, edit]] of Object.entries({
  'los pesos del plan': editP2,
  'el cuadro directo del período': editSheet,
  'la escala de la cuenta': editScale,
}).entries())
  test(`cambiar ${name} no altera un período cerrado, pero sí el curso abierto`, async () => {
    const owner = `rules-${index}`;
    const { a, b } = await twoCourses(owner, 5 + index);
    await db.query('UPDATE courses SET education_level=NULL,evaluation_profile=NULL WHERE id=$1', [
      b.course.id,
    ]);
    await close(owner, a, 'P2');
    const [closed, open] = [await results(owner, a, 'P2'), await results(owner, b, 'P2')];
    await edit(owner);
    assert.deepEqual(await results(owner, a, 'P2'), closed);
    assert.notDeepEqual(await results(owner, b, 'P2'), open);

    // El libro de todos los cursos muestra a cada uno con sus reglas.
    const all = await service.teacherLedger(owner, 'P2');
    const total = (rows: typeof all.rows, id: string) =>
      rows
        .filter((row) => row.course.id === id)
        .map((row) => [row.student.id, row.weightedTotal, row.profileGrade?.label]);
    for (const c of [a, b])
      assert.deepEqual(
        total(all.rows, c.course.id),
        total((await service.teacherLedger(owner, 'P2', c.course.id)).rows, c.course.id),
      );

    // Al reabrirlo vuelve a seguir las reglas vigentes.
    await service.reopenPeriod(owner, {
      courseId: a.course.id,
      period: 'P2',
      reason: 'Corregir una nota',
    });
    assert.notDeepEqual(await results(owner, a, 'P2'), closed);
  });

test('el cierre anual fija todos los períodos y no admite los que se creen después', async () => {
  const owner = 'rules-year';
  const { a } = await twoCourses(owner, 9);
  const p4 = (
    await db.query<{ config: string }>(
      "SELECT config::text AS config FROM evaluation_plans WHERE owner_id=$1 AND period='P4'",
      [owner],
    )
  ).rows[0]!.config;
  // El curso se cierra cuando P4 todavía no existía.
  await db.query("DELETE FROM course_period_parts WHERE owner_id=$1 AND period='P4'", [owner]);
  await db.query(
    "DELETE FROM grades WHERE activity_id IN (SELECT id FROM activities WHERE owner_id=$1 AND period='P4')",
    [owner],
  );
  for (const table of ['quick_grade_batches', 'activities'])
    await db.query(`DELETE FROM ${table} WHERE owner_id=$1 AND period='P4'`, [owner]);
  await db.query("DELETE FROM evaluation_plans WHERE owner_id=$1 AND period='P4'", [owner]);
  await close(owner, a, 'P1');
  await close(owner, a, 'ANUAL');
  const year = await service.annualRecovery(owner, a.course.id);
  const executive = await service.courseExecutiveReport(owner, a.course.id, 'ANUAL');

  await db.query(
    "INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,'P4',$2::jsonb,false)",
    [owner, p4],
  );
  await editP2(owner);
  await editScale(owner);
  assert.deepEqual(await service.annualRecovery(owner, a.course.id), year);
  const now = await service.courseExecutiveReport(owner, a.course.id, 'ANUAL');
  assert.deepEqual(now.summary, executive.summary);

  // Repetir la migración no congela períodos nuevos ni cambia los que ya estaban.
  const frozen = async () =>
    (
      await db.query(
        'SELECT period,plan,sheet,profile FROM course_closed_rules WHERE owner_id=$1 ORDER BY period',
        [owner],
      )
    ).rows;
  const rows = await frozen();
  assert.deepEqual(
    rows.map((row) => row.period),
    ['ANUAL', 'P1', 'P2', 'P3'],
  );
  await initializeDatabase(db);
  assert.deepEqual(await frozen(), rows);

  // Reabrir el año deja cerrado solo lo que se había cerrado aparte.
  await service.reopenPeriod(owner, {
    courseId: a.course.id,
    period: 'ANUAL',
    reason: 'Corregir una nota',
  });
  assert.deepEqual(
    (await frozen()).map((row) => row.period),
    ['P1'],
  );
});

test('los períodos cerrados antes de esta versión toman sus reglas al migrar', async () => {
  const owner = 'rules-migration';
  const { a } = await twoCourses(owner, 12);
  await close(owner, a, 'P2');
  // Un curso sin escala propia sigue usando la de la cuenta: al migrar no se sabe cuál tenía.
  const grades = async () =>
    JSON.parse(
      JSON.stringify(await results(owner, a, 'P2'), (key, value) =>
        key === 'profileApplies' ? undefined : value,
      ),
    );
  const closed = await grades();
  await db.query('DELETE FROM course_closed_rules WHERE owner_id=$1', [owner]);
  await initializeDatabase(db);
  await editP2(owner);
  await editSheet(owner);
  assert.deepEqual(await grades(), closed);
});
