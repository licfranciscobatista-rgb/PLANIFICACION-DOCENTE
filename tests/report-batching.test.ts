import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { batchReader } from '../src/lib/batch-reader';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { PERIODS, randomCourse } from './support/random-course';

/**
 * Los informes de curso leen a todos los estudiantes en un solo viaje. Estas pruebas aseguran que
 * agrupar no cambia ninguna nota y que las consultas no crecen con el tamaño del curso.
 */
const options = { today: () => '2027-06-20' };
let db: DBAdapter;
let service: RegistroService;
let queries = 0;

function counting(inner: DBAdapter): DBAdapter {
  return {
    query(sql, params) {
      queries++;
      return inner.query(sql, params);
    },
    exec(sql) {
      queries++;
      return inner.exec(sql);
    },
    transaction: (work) => inner.transaction((tx) => work(counting(tx))),
    close: () => inner.close(),
  };
}

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, options);
});
after(() => db.close());

for (const seed of [1, 2, 3, 4])
  test(`agrupar las lecturas da el mismo informe que consultar a cada estudiante (curso ${seed})`, async () => {
    const owner = `batch-${seed}`;
    const { course, students } = await randomCourse(db, service, owner, { seed, students: 9 });
    const batched = new RegistroService(
      batchReader(
        db,
        students.map((student) => student.id),
      ),
      { ...options, readOnly: true },
    );
    for (const period of Object.keys(PERIODS))
      for (const student of students) {
        const direct = await service.report(owner, course.id, student.id, period);
        assert.ok(direct.timeline.length, 'el curso de prueba debe tener clases');
        assert.deepEqual(
          await batched.report(owner, course.id, student.id, period),
          direct,
          `${period} · estudiante ${student.number}`,
        );
      }
    for (const student of students)
      assert.deepEqual(
        await batched.studentFollowups(owner, course.id, student.id),
        await service.studentFollowups(owner, course.id, student.id),
      );
  });

test('las consultas de un informe de curso no crecen con la cantidad de estudiantes', async () => {
  const measured = new RegistroService(counting(db), options);
  const totals: Record<string, number[]> = {};
  for (const [index, size] of [3, 15].entries()) {
    const owner = `growth-${size}`;
    const { course, students } = await randomCourse(db, service, owner, {
      seed: 20,
      students: size,
      code: `G${index}`,
    });
    const reports: Record<string, () => Promise<unknown>> = {
      executive: () => measured.courseExecutiveReport(owner, course.id, 'ANUAL'),
      recovery: () => measured.annualRecovery(owner, course.id),
      ledger: () => measured.teacherLedger(owner, 'P2', course.id),
      competencies: () => measured.competencySummary(owner, course.id),
      benchmark: () =>
        measured.report(owner, course.id, students[0]!.id, 'P2', { includeBenchmark: true }),
      family: () => measured.familyReports(owner, course.id),
    };
    for (const [name, run] of Object.entries(reports)) {
      queries = 0;
      await run();
      (totals[name] ??= []).push(queries);
    }
  }
  for (const [name, [small, large]] of Object.entries(totals)) {
    assert.equal(large, small, `${name}: ${small} consultas con 3 estudiantes y ${large} con 15`);
    assert.ok(large! < 70, `${name} usa ${large} consultas`);
  }
});

test('el lector no admite escrituras y entrega copias independientes', async () => {
  const owner = 'batch-copies';
  await service.bootstrap(owner);
  const reader = batchReader(db, []);
  await assert.rejects(reader.query('DELETE FROM students'), /escrituras/);
  await assert.rejects(reader.exec('DROP TABLE students'), /escrituras/);
  const sql = 'SELECT config FROM evaluation_plans WHERE owner_id=$1';
  const [first] = (await reader.query<{ config: { period: string } }>(sql, [owner])).rows;
  first!.config.period = 'alterado';
  const [second] = (await reader.query<{ config: { period: string } }>(sql, [owner])).rows;
  assert.equal(second!.config.period, 'P2');
});

test('los boletines del curso salen también desde la vista anual, con el período activo', async () => {
  const owner = 'family-annual';
  const { course, students } = await randomCourse(db, service, owner, { seed: 7, students: 5 });
  await db.query('UPDATE students SET active=false WHERE owner_id=$1 AND id=$2', [
    owner,
    students[4]!.id,
  ]);
  const annual = await service.familyReports(owner, course.id, { period: 'ANUAL' });
  assert.equal(annual.period, 'P2');
  assert.deepEqual(annual, await service.familyReports(owner, course.id, { period: 'P2' }));
  assert.equal(annual.reports.length, 4, 'solo los estudiantes activos');
  assert.deepEqual(
    annual.reports[0]!.periodEvolution.map((item) => item.period),
    ['P1', 'P2', 'P3', 'P4'],
  );
  assert.deepEqual(
    annual.reports[1]!.report,
    await service.report(owner, course.id, students[1]!.id, 'P2'),
  );
  // El informe individual sí se puede emitir a un estudiante retirado.
  const single = await service.familyReports(owner, course.id, { studentId: students[4]!.id });
  assert.equal(single.reports.length, 1);
  await assert.rejects(service.familyReports(owner, course.id, { period: 'P9' }), /P9/);
  await assert.rejects(service.familyReports('otro', course.id), /no pertenece/);
});
