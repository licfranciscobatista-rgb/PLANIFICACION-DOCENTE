import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { failure } from '../src/lib/api-response';
import { initializeDatabase, type DBAdapter } from '../src/lib/db';
import { AppError, type EvaluationPlan } from '../src/lib/model';
import { createQuickGradeBatch } from '../src/lib/quick-grades';
import type { ScoreCell } from '../src/lib/score-cells';
import { RegistroService } from '../src/lib/service';
import { engines, gate, pause, type Engine } from './support/engines';

const options = { today: () => '2026-11-20' };

for (const [name, start] of Object.entries(engines))
  describe(`concurrencia · ${name}`, () => {
    let engine: Engine;
    let db: DBAdapter;
    let service: RegistroService;
    let sequence = 0;

    before(async () => {
      engine = await start();
      db = engine.db;
      service = new RegistroService(db, options);
    });
    after(() => engine.close());

    async function course(size = 4) {
      const owner = `docente-${++sequence}`;
      const boot = await service.bootstrap(owner);
      const created = await service.createCourse(owner, {
        code: `C${sequence}`,
        name: `Curso ${sequence}`,
        educationLevel: 'secundaria_c2_academica',
        gradeLevel: '5.º',
        section: 'A',
        subject: 'Matemática',
        startDate: boot.plan.startDate,
        endDate: boot.plan.endDate,
      });
      const students = await service.importRoster(
        owner,
        created.id,
        Array.from({ length: size }, (_, index) => ({
          externalId: `E${index + 1}`,
          number: index + 1,
          name: `Estudiante ${index + 1}`,
        })),
      );
      const activity = await newActivity(owner, created.id);
      return { owner, id: created.id, students, activity };
    }
    type Course = Awaited<ReturnType<typeof course>>;
    const newActivity = (owner: string, courseId: string, title = 'Examen') =>
      service.createActivity(owner, {
        requestId: randomUUID(),
        courseId,
        period: 'P2',
        category: 'exam',
        title,
        date: '2026-11-10',
        maxPoints: 20,
        scoringMode: 'points',
        activeForGrading: true,
      });
    const gradesOf = (c: Course, score: number, requestId = randomUUID(), revision = 0) => ({
      requestId,
      activityId: c.activity.id,
      revision,
      rows: c.students.map((student) => ({ studentId: student.id, score })),
    });
    const saved = async (c: Course) =>
      (
        await db.query<{ score: string }>(
          'SELECT score::text AS score FROM grades WHERE owner_id=$1 AND activity_id=$2',
          [c.owner, c.activity.id],
        )
      ).rows.map((row) => Number(row.score));
    const closing = (c: Course) => ({ courseId: c.id, period: 'P2', freeClose: true });

    test('dos envíos simultáneos con el mismo requestId guardan una sola vez', async () => {
      const c = await course();
      const input = gradesOf(c, 15);
      const receipts = await Promise.all([1, 2, 3].map(() => service.saveGrades(c.owner, input)));
      assert.equal(receipts.filter((item) => !item.replayed).length, 1);
      assert.deepEqual([...new Set(receipts.map((item) => item.revision))], [1]);
      const history = await db.query(
        "SELECT 1 FROM audit_entries WHERE owner_id=$1 AND operation='grades.saved'",
        [c.owner],
      );
      assert.equal(history.rows.length, 1);
      await assert.rejects(
        service.saveGrades(c.owner, gradesOf(c, 3, input.requestId)),
        /ya se utilizó con otros datos/,
      );
    });

    test('dos pestañas con la misma revisión: gana una completa y la otra recibe un conflicto', async () => {
      const c = await course(12);
      const results = await Promise.allSettled([
        service.saveGrades(c.owner, gradesOf(c, 11)),
        service.saveGrades(c.owner, gradesOf(c, 19)),
      ]);
      const rejected = results.filter((item) => item.status === 'rejected');
      assert.equal(rejected.length, 1);
      assert.equal((rejected[0]!.reason as AppError).code, 'REVISION_CONFLICT');
      const scores = new Set(await saved(c));
      assert.equal(scores.size, 1, 'no pueden quedar notas mezcladas de las dos pestañas');
      assert.equal([...scores][0], results[0]!.status === 'fulfilled' ? 11 : 19);
    });

    test('notas sueltas a la vez: las distintas entran todas y la misma se decide una vez', async () => {
      const c = await course(6);
      const sheetColumn = randomUUID();
      await service.savePeriodSheetPlan(c.owner, {
        period: 'P3',
        revision: 0,
        enabled: true,
        columns: [{ id: sheetColumn, label: 'Nota', maxPoints: 100, date: null }],
      });
      const { batches } = await createQuickGradeBatch(db, c.owner, {
        courseId: c.id,
        period: 'P2',
        columns: [{ label: 'Examen', maxPoints: 100 }],
      });
      const batch = batches[0]!;
      const tables = {
        'captura directa': {
          columnId: batch.columns[0]!.id,
          save: (requestId: string, cells: ScoreCell[]) =>
            service.saveQuickGradeCells(c.owner, {
              requestId,
              courseId: c.id,
              period: 'P2',
              batchId: batch.id,
              cells,
            }),
        },
        'cuadro del período': {
          columnId: sheetColumn,
          save: (requestId: string, cells: ScoreCell[]) =>
            service.savePeriodSheetCells(c.owner, {
              requestId,
              courseId: c.id,
              period: 'P3',
              cells,
            }),
        },
      };
      for (const [table, { columnId, save }] of Object.entries(tables)) {
        const cell = (index: number, before: number | null, score: number) => [
          { studentId: c.students[index]!.id, columnId, before, score },
        ];
        const receipts = await Promise.all(
          c.students.map((_, index) => save(randomUUID(), cell(index, null, index))),
        );
        assert.equal(new Set(receipts.map((item) => item.revision)).size, 6, table);
        const same = await Promise.allSettled(
          [51, 52, 53].map((score) => save(randomUUID(), cell(0, 0, score))),
        );
        const rejected = same.filter((item) => item.status === 'rejected');
        assert.deepEqual(
          rejected.map((item) => (item.reason as AppError).code),
          ['REVISION_CONFLICT', 'REVISION_CONFLICT'],
          table,
        );
        const requestId = randomUUID();
        const repeated = await Promise.all([1, 2, 3].map(() => save(requestId, cell(1, 1, 60))));
        assert.equal(repeated.filter((item) => !item.replayed).length, 1, table);
        assert.equal(new Set(repeated.map((item) => item.revision)).size, 1, table);
      }
    });

    test('dos asistencias a la vez para una clase nueva no se mezclan', async () => {
      const c = await course(6);
      const input = (status: 'P' | 'A') => ({
        requestId: randomUUID(),
        courseId: c.id,
        date: '2026-11-12',
        block: 1,
        revision: 0,
        lessonType: 'teoria' as const,
        rows: c.students.map((student) => ({ studentId: student.id, status })),
      });
      const results = await Promise.allSettled([
        service.saveAttendance(c.owner, input('P')),
        service.saveAttendance(c.owner, input('A')),
      ]);
      assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
      const marks = await db.query<{ status: string }>(
        'SELECT DISTINCT status FROM attendance WHERE owner_id=$1 AND course_id=$2',
        [c.owner, c.id],
      );
      assert.equal(marks.rows.length, 1);
    });

    test('dos cierres simultáneos del mismo período producen una sola acta', async () => {
      const c = await course();
      const { previewHash } = await service.prepareClosing(c.owner, closing(c), false);
      const results = await Promise.allSettled(
        [1, 2, 3].map(() =>
          service.generateClosingArchive(c.owner, { ...closing(c), previewHash }),
        ),
      );
      assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
      for (const item of results)
        if (item.status === 'rejected') {
          assert.ok(item.reason instanceof AppError, String(item.reason));
          assert.equal(item.reason.status, 409);
        }
      assert.equal((await service.listClosingArchives(c.owner)).length, 1);
      const row = await db.query<{ closed_periods: string[] }>(
        'SELECT closed_periods FROM courses WHERE id=$1',
        [c.id],
      );
      assert.deepEqual(row.rows[0]!.closed_periods, ['P2']);
    });

    test('el acta nunca omite una nota que se estaba guardando durante el cierre', async () => {
      const c = await course();
      const { previewHash } = await service.prepareClosing(c.owner, closing(c), false);
      const held = gate(db, /UPDATE activities SET revision/);
      const saving = new RegistroService(held.db, options).saveGrades(c.owner, gradesOf(c, 18));
      await held.reached;
      const close = service.generateClosingArchive(c.owner, { ...closing(c), previewHash });
      close.catch(() => undefined);
      await pause(150);
      held.open();
      await saving;
      await assert.rejects(close, /vista previa actualizada/);

      const review = await service.prepareClosing(c.owner, closing(c), false);
      const acta = await service.generateClosingArchive(c.owner, {
        ...closing(c),
        previewHash: review.previewHash,
      });
      // «Pendiente» significaría que el estudiante no tiene ninguna nota.
      assert.match(acta.markdownContent, /\| E1 \| Estudiante 1 \| P2 En curso/);
    });

    test('archivar durante un guardado: la nota entra antes del candado o se rechaza', async () => {
      const c = await course();
      // El guardado ya comprobó que el curso está abierto y se detiene antes de escribir.
      const held = gate(db, /INSERT INTO grades/);
      const saving = new RegistroService(held.db, options).saveGrades(c.owner, gradesOf(c, 14));
      saving.catch(() => undefined);
      await held.reached;
      const archiving = service.archiveCourse(c.owner, { courseId: c.id, archived: true });
      await Promise.race([archiving, pause(300)]);
      held.open();
      const [save] = await Promise.allSettled([saving, archiving]);
      if (save.status === 'rejected') {
        assert.match(String(save.reason), /COURSE_LOCKED/);
        assert.equal(failure(save.reason, 'prueba', '').status, 409);
      }
      assert.equal((await saved(c)).length, save.status === 'fulfilled' ? c.students.length : 0);
      if (name === 'PostgreSQL') assert.equal(save.status, 'rejected', 'el archivado iba primero');
    });

    test('muchos guardados a la vez terminan todos, aunque superen las conexiones disponibles', async () => {
      const c = await course(8);
      const activities = await Promise.all(
        Array.from({ length: 16 }, (_, index) => newActivity(c.owner, c.id, `Tarea ${index}`)),
      );
      const receipts = await Promise.all(
        activities.map((activity) =>
          service.saveGrades(c.owner, { ...gradesOf(c, 10), activityId: activity.id }),
        ),
      );
      assert.ok(receipts.every((item) => item.revision === 1));
    });

    test('crear dos veces el mismo curso a la vez deja uno y explica el otro', async () => {
      const owner = `doble-${name}`;
      const boot = await service.bootstrap(owner);
      const create = () =>
        service.createCourse(owner, {
          code: 'DOB',
          name: 'Doble',
          educationLevel: 'primaria_c2',
          gradeLevel: '5.º',
          section: 'A',
          subject: 'Matemática',
          startDate: boot.plan.startDate,
          endDate: boot.plan.endDate,
        });
      const results = await Promise.allSettled([create(), create()]);
      const rejected = results.filter((item) => item.status === 'rejected');
      assert.equal(rejected.length, 1);
      assert.equal(failure(rejected[0]!.reason, 'prueba', '').status, 409);
      assert.equal((await service.bootstrap(owner)).courses.length, 1);
    });

    test('importar un Excel no pisa la asistencia que se guarda en ese momento', async () => {
      const c = await course(3);
      const day = { courseId: c.id, date: '2026-11-12', block: 1 };
      const mark = (status: 'P' | 'T', revision: number) =>
        service.saveAttendance(c.owner, {
          ...day,
          requestId: randomUUID(),
          revision,
          lessonType: 'teoria',
          rows: c.students.map((student) => ({ studentId: student.id, status })),
        });
      await mark('P', 0);
      const file = {
        fileName: 'asistencia.xlsx',
        sourceFingerprint: 'a'.repeat(64),
        rows: c.students.map((student) => ({
          ...day,
          studentId: student.id,
          status: 'A' as const,
          sourceSheet: 'Hoja 1',
          sourceRow: student.number + 1,
          sourceStudentName: student.name,
          sourceStudentNumber: student.number,
        })),
      };
      const { previewId } = await service.previewAttendanceImport(c.owner, file);
      const held = gate(db, /INSERT INTO attendance\(/);
      const importing = new RegistroService(held.db, options).importAttendance(c.owner, {
        ...file,
        previewId,
        requestId: randomUUID(),
        replaceConflicts: true,
        confirmWithdrawals: false,
      });
      await held.reached;
      const saving = mark('T', 1);
      saving.catch(() => undefined);
      await Promise.race([saving, pause(150)].map((item) => item.catch(() => undefined)));
      held.open();
      await importing;
      // Quien guardaba se entera de que la clase cambió, en lugar de perder su marca en silencio.
      await assert.rejects(saving, /cambió desde otra pestaña/);
    });

    test('una pestaña vieja no borra el Completivo que otra ya guardó', async () => {
      const c = await course(2);
      const [ana, luis] = c.students;
      const empty = {
        rp1: null,
        rp2: null,
        rp3: null,
        rp4: null,
        completivoExam: null,
        extraordinarioExam: null,
        notes: '',
      };
      const save = (rows: object[]) => service.saveRecoveries(c.owner, { courseId: c.id, rows });
      const stored = async () =>
        new Map(
          (await service.annualRecovery(c.owner, c.id)).rows.map((row) => [
            row.student.id,
            row.recovery,
          ]),
        );
      // Las dos ventanas abrieron la hoja vacía. La primera guarda el Completivo de Ana.
      await save([{ studentId: ana!.id, ...empty, completivoExam: 88, before: empty }]);
      // La segunda corrige a Luis: su cambio entra y el de Ana no se toca.
      await save([{ studentId: luis!.id, ...empty, rp1: 70, before: empty }]);
      assert.equal((await stored()).get(ana!.id)!.completivoExam, 88);
      assert.equal((await stored()).get(luis!.id)!.rp1, 70);
      // Si corrige a Ana sin haber visto el 88, no se guarda nada.
      await assert.rejects(
        save([
          { studentId: luis!.id, ...empty, rp1: 95, before: { ...empty, rp1: 70 } },
          { studentId: ana!.id, ...empty, rp2: 60, before: empty },
        ]),
        (error: AppError) =>
          error.code === 'REVISION_CONFLICT' && /Estudiante 1/.test(error.message),
      );
      assert.equal((await stored()).get(ana!.id)!.completivoExam, 88);
      assert.equal(
        (await stored()).get(luis!.id)!.rp1,
        70,
        'el lote se guarda entero o no se guarda',
      );
      // Dos primeras notas a la vez para el mismo estudiante: una entra, la otra se avisa.
      const d = await course(1);
      const first = (completivoExam: number) =>
        service.saveRecoveries(d.owner, {
          courseId: d.id,
          rows: [{ studentId: d.students[0]!.id, ...empty, completivoExam, before: empty }],
        });
      const results = await Promise.allSettled([first(71), first(92)]);
      assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
    });

    test('un bloqueo cruzado se resuelve repitiendo la transacción', async () => {
      const [a, b] = [await course(1), await course(1)];
      const rename = (first: Course, second: Course) =>
        db.transaction(async (tx) => {
          await tx.query("UPDATE courses SET name=name||'+' WHERE id=$1", [first.id]);
          await pause(60);
          await tx.query("UPDATE courses SET name=name||'+' WHERE id=$1", [second.id]);
        });
      await Promise.all([rename(a, b), rename(b, a)]);
      const names = await db.query<{ name: string }>(
        'SELECT name FROM courses WHERE id=ANY($1::uuid[])',
        [[a.id, b.id]],
      );
      for (const row of names.rows)
        assert.match(row.name, /\+\+$/, 'cada cambio, exactamente una vez');
    });

    test('una transacción que falla no deja consultas pendientes fuera de ella', async () => {
      const c = await course(1);
      await assert.rejects(
        db.transaction((tx) =>
          Promise.all([
            tx.query('SELECT 1/0'),
            tx.query("UPDATE courses SET name='escrito tarde' WHERE id=$1", [c.id]),
          ]),
        ),
        /division by zero/,
      );
      await pause(50);
      const row = await db.query<{ name: string }>('SELECT name FROM courses WHERE id=$1', [c.id]);
      assert.notEqual(row.rows[0]!.name, 'escrito tarde');
    });

    test('dos pestañas que editan el plan: la segunda no borra lo que guardó la primera', async () => {
      const owner = `docente-${++sequence}`;
      // El navegador recibe el plan por JSON y lo devuelve así.
      const seen = async () =>
        JSON.parse(JSON.stringify((await service.bootstrap(owner)).plan)) as EvaluationPlan;
      const base = await seen();
      const weights = (exam: number) => ({
        ...base,
        base,
        categories: base.categories.map((category) => ({
          ...category,
          weight: { exam, homework: 100 - exam }[category.key as 'exam'] ?? 0,
        })),
      });
      const results = await Promise.allSettled([
        service.updatePlan(owner, weights(40)),
        service.updatePlan(owner, weights(70)),
      ]);
      const saved = results.filter((result) => result.status === 'fulfilled');
      const refused = results.filter((result) => result.status === 'rejected');
      assert.equal(saved.length, 1);
      assert.equal((refused[0]!.reason as AppError).code, 'STALE_PLAN');
      assert.deepEqual(await seen(), JSON.parse(JSON.stringify(saved[0]!.value)));
      // Con el plan al día se puede volver a guardar; un período nuevo se crea sin base.
      const current = await seen();
      await service.updatePlan(owner, { ...current, note: 'Revisado', base: current });
      const fresh = { ...current, period: 'P3', startDate: '2027-02-01', endDate: '2027-03-31' };
      await service.updatePlan(owner, { ...fresh, base: null });
      await assert.rejects(service.updatePlan(owner, { ...fresh, base: null }), {
        code: 'STALE_PLAN',
      });
    });

    if (name === 'PostgreSQL') {
      test('migrar durante un despliegue no falla ni pierde lo que se está guardando', async () => {
        const c = await course(6);
        const activities = await Promise.all(
          Array.from({ length: 12 }, (_, index) => newActivity(c.owner, c.id, `Durante ${index}`)),
        );
        const saves = activities.map(async (activity, index) => {
          await pause(index * 15);
          return service.saveGrades(c.owner, { ...gradesOf(c, 12), activityId: activity.id });
        });
        // Dos versiones de la aplicación arrancan a la vez, y cada una migra al empezar.
        const migrations = [initializeDatabase(db), pause(40).then(() => initializeDatabase(db))];
        await Promise.all([...saves, ...migrations]);
        const rows = await db.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM grades WHERE owner_id=$1 AND score=12',
          [c.owner],
        );
        assert.equal(rows.rows[0]!.n, 12 * 6);
      });

      test('un error silenciado dentro de la transacción no se confirma como guardado', async () => {
        const c = await course(1);
        await assert.rejects(
          db.transaction(async (tx) => {
            await tx.query("UPDATE courses SET name='perdido' WHERE id=$1", [c.id]);
            await tx.query('SELECT 1/0').catch(() => undefined);
          }),
          /no se guardó nada/,
        );
      });

      test('si el servidor corta las conexiones en espera, la siguiente consulta funciona', async () => {
        await Promise.all([1, 2, 3].map(() => db.query('SELECT 1')));
        await engine.cutConnections!();
        await pause(100);
        assert.equal((await db.query('SELECT 1 AS uno')).rows.length, 1);
      });
    }
  });

test('los errores de la base llegan al docente con una explicación, sin detalles internos', async () => {
  const cases = [
    [{ code: '23505', message: 'duplicate key value "x"' }, 409],
    [{ code: '40P01', message: 'deadlock detected' }, 409],
    [{ code: 'ECONNRESET', message: 'read ECONNRESET' }, 503],
    [{ code: '57P01', message: 'terminating connection' }, 503],
    [new Error('timeout exceeded when trying to connect'), 503],
    [new Error('detalle interno'), 500],
    [new AppError(400, 'Falta la fecha.'), 400],
    [new Error('PERIOD_LOCKED'), 409],
  ] as const;
  for (const [error, status] of cases) {
    const response = failure(error, 'prueba', 'Mensaje general.');
    assert.equal(response.status, status, JSON.stringify(error));
    const { error: text } = (await response.json()) as { error: string };
    assert.doesNotMatch(text, /duplicate|deadlock|ECONN|terminating|interno|LOCKED/);
  }
});
