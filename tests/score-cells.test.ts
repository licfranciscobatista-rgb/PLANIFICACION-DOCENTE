import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { AppError, type SaveReceipt } from '../src/lib/model';
import {
  createQuickGradeBatch,
  getQuickGradeSheet,
  resolveQuickGradeColumn,
} from '../src/lib/quick-grades';
import { joinCells, realChanges, withCells, type ScoreCell } from '../src/lib/score-cells';
import { RegistroService } from '../src/lib/service';

test('dos tandas de cambios se unen sin perder el valor que se vio al principio', () => {
  const cell = (columnId: string, before: number | null, score: number | null): ScoreCell => ({
    studentId: 'ana',
    columnId,
    before,
    score,
  });
  const joined = joinCells(
    [cell('examen', null, 12), cell('tarea', 3, 4)],
    [cell('examen', 12, 15), cell('tarea', 4, 3), cell('libreta', 1, null)],
  );
  assert.deepEqual(joined, [
    cell('examen', null, 15),
    cell('tarea', 3, 3),
    cell('libreta', 1, null),
  ]);
  // La tarea volvió a su valor: no hay nada que guardar en ella.
  assert.deepEqual(
    realChanges(joined).map((item) => item.columnId),
    ['examen', 'libreta'],
  );
  const saved = { ana: { examen: null, tarea: 3 }, luis: { tarea: 1 } };
  assert.deepEqual(withCells(saved, joined), {
    ana: { examen: 15, tarea: 3, libreta: null },
    luis: { tarea: 1 },
  });
  assert.equal(saved.ana.examen, null, 'no modifica lo que recibe');
});

describe('notas sueltas de una tabla', () => {
  let db: DBAdapter;
  let service: RegistroService;
  const owner = 'docente-celdas';
  before(async () => {
    db = await createTestDatabase();
    service = new RegistroService(db, { today: () => '2026-11-20' });
  });
  after(() => db.close());

  let sequence = 0;
  async function classroom() {
    const plan = (await service.bootstrap(owner)).plan;
    const course = await service.createCourse(owner, {
      code: `T${++sequence}`,
      name: `Tabla ${sequence}`,
      startDate: plan.startDate,
      endDate: plan.endDate,
    });
    const students = await service.importRoster(
      owner,
      course.id,
      ['Ana', 'Luis', 'Rosa'].map((name, index) => ({
        externalId: `T${sequence}-${index}`,
        number: index + 1,
        name,
      })),
    );
    return { course, students, period: plan.period as 'P2', date: plan.startDate };
  }
  const conflict = (pattern: RegExp) => (error: unknown) =>
    error instanceof AppError &&
    error.status === 409 &&
    error.code === 'REVISION_CONFLICT' &&
    pattern.test(error.message);

  test('la captura directa guarda solo lo que cambió, una vez, y avisa si otra sesión tocó lo mismo', async () => {
    const { course, students, period, date } = await classroom();
    const [ana, luis, rosa] = students.map((student) => student.id) as [string, string, string];
    const sheet = async () => (await getQuickGradeSheet(db, owner, course.id, period)).batches[0]!;
    await createQuickGradeBatch(db, owner, {
      courseId: course.id,
      period,
      title: 'Parte',
      columns: [
        { label: 'Examen', maxPoints: 15 },
        { label: 'Libreta', maxPoints: 5 },
      ],
    });
    const batch = await sheet();
    const [examen, libreta] = batch.columns.map((column) => column.id) as [string, string];
    const request = (cells: ScoreCell[], requestId = randomUUID()) => ({
      requestId,
      courseId: course.id,
      period,
      batchId: batch.id,
      cells,
    });
    const cell = (
      studentId: string,
      columnId: string,
      before: number | null,
      score: number | null,
    ) => ({ studentId, columnId, before, score });

    const first = request([cell(ana, examen, null, 12), cell(luis, examen, null, 0)]);
    const receipt = await service.saveQuickGradeCells(owner, first);
    assert.equal(receipt.savedRows, 2);
    assert.equal(receipt.revision, batch.revision + 1);
    assert.equal(receipt.requestId, first.requestId);
    // La respuesta se perdió y el equipo lo envía otra vez: no se repite.
    const again = await service.saveQuickGradeCells(owner, first);
    assert.deepEqual(again, { ...receipt, replayed: true } satisfies SaveReceipt);
    assert.equal((await sheet()).revision, batch.revision + 1);
    await assert.rejects(
      service.saveQuickGradeCells(owner, request([cell(ana, examen, 12, 1)], first.requestId)),
      /ya se utilizó con otros datos/,
    );

    // Dos sesiones que cambian notas distintas no se estorban.
    await service.saveQuickGradeCells(owner, request([cell(ana, libreta, null, 4)]));
    await service.saveQuickGradeCells(owner, request([cell(luis, libreta, null, 3)]));
    const { scores } = await sheet();
    assert.deepEqual(scores[ana], { [examen]: 12, [libreta]: 4 });
    assert.deepEqual(scores[luis], { [examen]: 0, [libreta]: 3 });
    assert.equal(scores[rosa], undefined);

    // La misma nota: dice cuál y cuánto vale ahora, y no guarda ninguna del envío.
    await assert.rejects(
      service.saveQuickGradeCells(
        owner,
        request([cell(rosa, examen, null, 9), cell(ana, examen, null, 14)]),
      ),
      conflict(/^La nota de Ana en «Examen» cambió en otra sesión: ahora es 12\.$/),
    );
    assert.equal((await sheet()).scores[rosa], undefined);
    // Si las dos escribieron lo mismo no hay nada que decidir.
    const same = await service.saveQuickGradeCells(owner, request([cell(ana, examen, null, 12)]));
    assert.equal(same.savedRows, 0);
    assert.equal(same.revision, (await sheet()).revision);
    await assert.rejects(
      service.saveQuickGradeCells(owner, request([cell(ana, libreta, 4, 5.5)])),
      /Libreta admite hasta 5 puntos/,
    );

    // Mientras no había internet, otro equipo unió el renglón a una actividad y Luis se retiró.
    await service.saveQuickGradeCells(owner, request([cell(rosa, examen, null, 10)]));
    const linked = await resolveQuickGradeColumn(db, owner, {
      batchId: batch.id,
      revision: (await sheet()).revision,
      columnId: examen,
      title: 'Examen final',
      category: 'exam',
      date,
    });
    await db.query('UPDATE students SET active=false WHERE owner_id=$1 AND id=$2', [owner, luis]);
    const late = await service.saveQuickGradeCells(
      owner,
      request([cell(ana, examen, 12, 13), cell(luis, libreta, 3, 2)]),
    );
    assert.equal(late.savedRows, 2);
    const grades = await service.grades(owner, linked.activityId);
    assert.equal(grades.rows.find((row) => row.studentId === ana)?.score, 13);
  });

  test('el cuadro del período es común, pero las notas de un curso no estorban a las de otro', async () => {
    const [one, two] = [await classroom(), await classroom()];
    const period = 'P3';
    const columnId = randomUUID();
    const plan = await service.savePeriodSheetPlan(owner, {
      period,
      revision: 0,
      enabled: true,
      columns: [{ id: columnId, label: 'Nota', maxPoints: 100, date: null }],
    });
    const save = (
      room: typeof one,
      studentId: string,
      before: number | null,
      score: number | null,
      requestId = randomUUID(),
    ) =>
      service.savePeriodSheetCells(owner, {
        requestId,
        courseId: room.course.id,
        period,
        cells: [{ studentId, columnId, before, score }],
      });
    // Las dos pantallas se abrieron antes de guardar: cada una manda lo suyo.
    const first = await save(one, one.students[0]!.id, null, 80);
    const second = await save(two, two.students[0]!.id, null, 65.25);
    assert.deepEqual([first.revision, second.revision], [plan.revision + 1, plan.revision + 2]);
    assert.equal(
      (await service.periodSheet(owner, period, two.course.id)).rows[0]!.result.total,
      65.25,
    );
    await assert.rejects(
      save(one, one.students[0]!.id, null, 90),
      conflict(/Ana en «Nota» cambió en otra sesión: ahora es 80/),
    );
    const cleared = await save(one, one.students[0]!.id, 80, null);
    assert.equal(cleared.savedRows, 1);
    await assert.rejects(save(one, one.students[0]!.id, 80, 70), conflict(/ahora está vacía/));
    await assert.rejects(save(one, two.students[0]!.id, 65.25, 1), /estudiante ajeno/);
    await assert.rejects(save(one, one.students[1]!.id, null, 100.5));

    // Con el período cerrado no entra nada, ni siquiera un envío que no cambia la nota.
    await db.query("UPDATE courses SET closed_periods=ARRAY['P3'] WHERE owner_id=$1 AND id=$2", [
      owner,
      two.course.id,
    ]);
    for (const [before, score] of [
      [65.25, 70],
      [null, 65.25],
    ] as const)
      await assert.rejects(save(two, two.students[0]!.id, before, score), /cerrado/);
  });
});
