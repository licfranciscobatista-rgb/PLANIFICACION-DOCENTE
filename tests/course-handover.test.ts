import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  KEPT_TABLES,
  MOVED_BY_PARENT,
  MOVED_TABLES,
  acceptHandover,
  cancelHandover,
  createHandover,
  followOwnRules,
  listHandovers,
  previewHandover,
  privateNotesDocument,
  type Account,
} from '../src/lib/course-handover';
import type { DBAdapter } from '../src/lib/db';
import { verifyDocument } from '../src/lib/document-verifier';
import { EVALUATION_PROFILE_PRESETS } from '../src/lib/evaluation-profile';
import { AppError } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';
import { engines, type Engine } from './support/engines';
import { PERIODS, randomCourse } from './support/random-course';

const options = { today: () => '2026-11-20' };
const account = (id: string): Account => ({ id, name: `Docente ${id}`, email: `${id}@escuela.do` });
const code = (error: string) => (cause: unknown) => (cause as AppError).code === error;

for (const [name, start] of Object.entries(engines))
  describe(`entrega de un curso · ${name}`, () => {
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

    /** Una cuenta con sus propias reglas, distintas de las que usa `randomCourse`. */
    async function recipient() {
      const teacher = account(`recibe-${++sequence}`);
      await service.bootstrap(teacher.id);
      for (const [period, [startDate, endDate]] of Object.entries(PERIODS)) {
        const boot = await service.bootstrap(teacher.id);
        const config = {
          ...boot.plan,
          period,
          startDate,
          endDate: { P1: '2026-09-30', P2: '2027-01-15' }[period] ?? endDate,
          sequence: undefined,
          categories: boot.plan.categories.map((category) => ({
            ...category,
            weight: category.key === 'exam' ? 60 : 10,
          })),
        };
        await db.query(
          `INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,false)
           ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config`,
          [teacher.id, period, JSON.stringify(config)],
        );
      }
      await db.query(
        `INSERT INTO period_score_plans(owner_id,period,enabled,columns) VALUES($1,'P2',true,$2::jsonb)`,
        [
          teacher.id,
          JSON.stringify([{ id: randomUUID(), label: 'Nota', maxPoints: 100, date: null }]),
        ],
      );
      await service.saveEvaluationProfile(teacher.id, {
        version: 0,
        config: EVALUATION_PROFILE_PRESETS.simple,
      });
      return teacher;
    }
    async function sender(size = 5, seed = 100 + sequence) {
      const teacher = account(`entrega-${++sequence}`);
      const { course, students } = await randomCourse(db, service, teacher.id, {
        seed,
        students: size,
      });
      return { teacher, course, students };
    }
    const handOver = (from: Account, to: Account, courseId: string, sharePrivate = false) =>
      createHandover(db, service, from.id, from, {
        courseId,
        email: ` ${to.email.toUpperCase()} `,
        reason: 'Reasignación del centro',
        sharePrivate,
      });
    const accept = (to: Account, input: { code: string; courseCode?: string }) =>
      acceptHandover(db, service, to, input);

    /** Todo lo que se puede leer de un curso, sin lo que solo identifica a la cuenta. */
    async function everything(owner: string, courseId: string) {
      const course = (await service.bootstrap(owner)).courses.find((item) => item.id === courseId)!;
      const periods = Object.keys(PERIODS);
      const reports: unknown[] = [];
      for (const period of periods)
        for (const student of course.students) {
          const { plan, ...report } = await service.report(owner, courseId, student.id, period);
          const { sequence: _, note: __, ...rules } = plan;
          reports.push({ ...report, profileApplies: undefined, rules });
        }
      const executive = await service.courseExecutiveReport(owner, courseId, 'ANUAL');
      return JSON.parse(
        JSON.stringify({
          reports,
          students: course.students,
          annual: await service.annualRecovery(owner, courseId),
          register: await service.registerSummary(owner, courseId),
          executive: { ...executive, students: executive.students },
          sheets: await Promise.all(
            periods.map((period) => service.periodSheet(owner, period, courseId)),
          ),
        }),
      );
    }

    test('ninguna tabla del curso queda fuera de la entrega', async () => {
      const tables = (
        await db.query<{ name: string }>(
          `SELECT DISTINCT o.table_name AS name FROM information_schema.columns o
           JOIN information_schema.columns c ON c.table_schema=o.table_schema AND c.table_name=o.table_name
             AND c.column_name IN ('course_id','activity_id','batch_id','student_id')
           WHERE o.table_schema='public' AND o.column_name='owner_id' ORDER BY 1`,
        )
      ).rows.map((row) => row.name);
      const known = [...MOVED_TABLES, ...Object.keys(MOVED_BY_PARENT), ...Object.keys(KEPT_TABLES)];
      assert.deepEqual(tables, known.sort());
    });

    test('el curso pasa completo y ninguna nota cambia aunque el otro docente use otras reglas', async () => {
      for (const seed of [1, 2, 3]) {
        const { teacher: from, course, students } = await sender(5, seed);
        const to = await recipient();
        // Quien recibe ya tiene un curso propio: tampoco debe cambiar.
        const own = await randomCourse(db, service, to.id, { seed: seed + 50, students: 3 });
        // Y su calendario es otro: P1 termina antes.
        for (const [period, dates] of [
          ['P1', { endDate: '2026-10-10' }],
          ['P2', { startDate: '2026-10-11' }],
        ] as const)
          await db.query(
            'UPDATE evaluation_plans SET config=config||$3::jsonb WHERE owner_id=$1 AND period=$2',
            [to.id, period, JSON.stringify(dates)],
          );
        if (seed === 2) {
          const cut = { courseId: course.id, period: 'P1', freeClose: true };
          const { previewHash } = await service.prepareClosing(from.id, cut, false);
          await service.generateClosingArchive(from.id, { ...cut, previewHash });
        }
        const [mine, theirs] = [
          await everything(from.id, course.id),
          await everything(to.id, own.course.id),
        ];
        const followups = await service.allFollowups(from.id, course.id);
        const { code: secret, archiveId } = await handOver(from, to, course.id);
        const preview = await previewHandover(db, service, to, { code: secret });
        assert.equal(preview.blocked, null);
        assert.equal(preview.counts.estudiantes, students.length);
        const { rows } = await accept(to, { code: secret });
        assert.ok(rows > 100, `se movieron ${rows} filas`);

        assert.deepEqual(await everything(to.id, course.id), mine, `semilla ${seed}`);
        assert.deepEqual(await everything(to.id, own.course.id), theirs, 'su otro curso no cambia');

        // Las observaciones privadas se quedan con quien entregó.
        const shared = followups.filter((item) => item.visibility !== 'docente');
        assert.deepEqual(
          (await service.allFollowups(to.id, course.id)).map((item) => item.id).sort(),
          shared.map((item) => item.id).sort(),
        );
        const [sent] = (await listHandovers(db, from.id)).outgoing;
        assert.equal(sent!.status, 'entregado');
        assert.equal(sent!.privateNotes, followups.length - shared.length);
        if (sent!.privateNotes) {
          const notes = await privateNotesDocument(db, from.id, sent!.id);
          assert.equal(notes.content.match(/^- /gm)?.length, sent!.privateNotes);
          await assert.rejects(privateNotesDocument(db, to.id, sent!.id), { status: 404 });
        }

        // En la cuenta anterior no queda nada del curso, salvo la constancia.
        for (const table of MOVED_TABLES)
          assert.deepEqual(
            (
              await db.query(`SELECT 1 FROM ${table} WHERE owner_id=$1 AND course_id=$2`, [
                from.id,
                course.id,
              ])
            ).rows,
            [],
            table,
          );
        await assert.rejects(service.annualRecovery(from.id, course.id), { status: 404 });
        const act = await service.closingDocument(from.id, archiveId);
        assert.match(act!.markdownContent, /^# Acta de entrega parcial/);
        // El acta deja por escrito cada nota y lo acumulado en los períodos abiertos.
        const [graded] = (
          await db.query<{ title: string; score: string; name: string }>(
            `SELECT a.title,g.score::float8::text AS score,s.name FROM grades g JOIN activities a ON a.id=g.activity_id
             JOIN students s ON s.id=g.student_id WHERE g.course_id=$1 AND g.score IS NOT NULL ORDER BY a.period,a.id,s.number LIMIT 1`,
            [course.id],
          )
        ).rows;
        const key = new RegExp(`- (N\\d+) · P\\d · ${graded!.title} `).exec(
          act!.markdownContent,
        )?.[1];
        const table = act!.markdownContent.split('## Notas registradas hasta la entrega')[1]!;
        const cells = (line: string) => line.split('|').map((item) => item.trim());
        const header = cells(table.split('\n').find((line) => line.startsWith('| N.º'))!);
        const row = cells(table.split('\n').find((line) => line.includes(`| ${graded!.name} |`))!);
        assert.equal(row[header.indexOf(key!)], graded!.score);
        assert.match(act!.markdownContent, /En curso, acumulado \d/);
        for (const person of [from, to])
          assert.equal(
            (await verifyDocument(db, person.id, act!.markdownContent)).status,
            'authentic',
          );
        const [received] = (await listHandovers(db, to.id)).received;
        const copy = await service.closingDocument(to.id, received!.archiveId);
        assert.equal(copy!.markdownContent, act!.markdownContent);
      }
    });

    test('quien recibe sigue trabajando donde quedó el curso', async () => {
      const { teacher: from, course, students } = await sender(4, 7);
      const to = await recipient();
      const cut = { courseId: course.id, period: 'P1', freeClose: true };
      const { previewHash } = await service.prepareClosing(from.id, cut, false);
      await service.generateClosingArchive(from.id, { ...cut, previewHash });
      const { code: secret } = await handOver(from, to, course.id);
      await accept(to, { code: secret });
      const [first] = students;

      await service.saveAttendance(to.id, {
        requestId: randomUUID(),
        courseId: course.id,
        date: '2026-11-19',
        block: 5,
        revision: 0,
        lessonType: 'teoria',
        rows: students.map((student) => ({ studentId: student.id, status: 'P' })),
      });
      const activity = await service.createActivity(to.id, {
        requestId: randomUUID(),
        courseId: course.id,
        period: 'P2',
        category: 'exam',
        title: 'Examen del docente nuevo',
        date: '2026-11-19',
        maxPoints: 20,
        scoringMode: 'points',
        activeForGrading: true,
      });
      await service.saveGrades(to.id, {
        requestId: randomUUID(),
        activityId: activity.id,
        revision: 0,
        rows: [{ studentId: first!.id, score: 19 }],
      });
      // Las columnas del cuadro directo que traía el curso se siguen llenando.
      const sheet = await service.periodSheet(to.id, 'P3', course.id);
      const [column] = sheet.plan.columns;
      const save = (score: number, revision: number) =>
        service.savePeriodSheetGrades(to.id, {
          period: 'P3',
          revision,
          courseId: course.id,
          rows: [{ studentId: first!.id, scores: { [column!.id]: score } }],
        });
      await save(11, sheet.plan.revision);
      await assert.rejects(save(1, sheet.plan.revision), /cambió en otra sesión/);
      const shared = (await service.periodSheet(to.id, 'P3', '')).plan.revision;
      const { revision } = await service.savePeriodSheetCells(to.id, {
        requestId: randomUUID(),
        courseId: course.id,
        period: 'P3',
        cells: [{ studentId: first!.id, columnId: column!.id, before: 11, score: 12.5 }],
      });
      const again = await service.periodSheet(to.id, 'P3', course.id);
      assert.equal(again.plan.revision, revision);
      assert.equal((await service.periodSheet(to.id, 'P3', '')).plan.revision, shared);
      const row = again.rows.find((item) => item.student.id === first!.id);
      assert.equal(row!.result.scores[column!.id], 12.5);
      // También puede cambiar esas columnas, sin tocar el cuadro de sus demás cursos.
      const own = await service.periodSheet(to.id, 'P3', '');
      const extra = { ...column!, id: randomUUID(), label: 'Recuperación', maxPoints: 5 };
      const edited = await service
        .savePeriodSheetPlan(to.id, {
          ...again.plan,
          courseId: course.id,
          columns: [...again.plan.columns.filter((item) => item.category !== 'extra'), extra].map(
            (item) => (item.id === extra.id ? { ...item, category: 'extra' } : item),
          ),
        })
        .catch((error: AppError) => error);
      assert.match(
        (edited as AppError).message,
        /ya tiene notas/,
        'una columna con notas se conserva',
      );
      await service.savePeriodSheetPlan(to.id, {
        ...again.plan,
        courseId: course.id,
        columns: [...again.plan.columns, { ...extra, category: 'extra' }],
      });
      const changed = await service.periodSheet(to.id, 'P3', course.id);
      assert.deepEqual(changed.plan.columns.at(-1)?.label, 'Recuperación');
      assert.deepEqual((await service.periodSheet(to.id, 'P3', '')).plan, own.plan);

      // El período que cerró el docente anterior sigue cerrado, con las fechas de su plan.
      await assert.rejects(
        service.saveAttendance(to.id, {
          requestId: randomUUID(),
          courseId: course.id,
          date: '2026-10-06',
          block: 9,
          revision: 0,
          lessonType: 'teoria',
          rows: [{ studentId: first!.id, status: 'P' }],
        }),
        /PERIOD_LOCKED/,
      );
      // Y puede cerrar el suyo.
      const next = { courseId: course.id, period: 'P2', freeClose: true };
      const review = await service.prepareClosing(to.id, next, false);
      await service.generateClosingArchive(to.id, { ...next, previewHash: review.previewHash });
    });

    test('con sus propias reglas, los períodos abiertos siguen el plan de quien recibe', async () => {
      const { teacher: from, course } = await sender(3, 9);
      const to = await recipient();
      const { code: secret } = await handOver(from, to, course.id);
      await accept(to, { code: secret });
      const inherited = async () => (await listHandovers(db, to.id)).received[0]!.inheritedPeriods;
      assert.deepEqual(await inherited(), ['P1', 'P2', 'P3', 'P4']);
      await assert.rejects(
        followOwnRules(db, to.id, { courseId: course.id }),
        /P1, P3 tiene notas en el cuadro directo/,
      );
      await db.query('DELETE FROM period_scores WHERE owner_id=$1 AND course_id=$2', [
        to.id,
        course.id,
      ]);
      const { periods } = await followOwnRules(db, to.id, { courseId: course.id });
      assert.deepEqual(periods, ['P1', 'P2', 'P3', 'P4']);
      assert.deepEqual(await inherited(), []);
      const { plan } = await service.report(
        to.id,
        course.id,
        (await service.bootstrap(to.id)).courses.find((item) => item.id === course.id)!.students[0]!
          .id,
        'P2',
      );
      assert.equal(plan.endDate, '2027-01-15');
    });

    test('mientras espera, el curso no cambia; al cancelar vuelve a estar disponible', async () => {
      const { teacher: from, course, students } = await sender(3, 11);
      const to = await recipient();
      const { id, code: secret } = await handOver(from, to, course.id);
      const mark = (block: number) =>
        service.saveAttendance(from.id, {
          requestId: randomUUID(),
          courseId: course.id,
          date: '2026-11-19',
          block,
          revision: 0,
          lessonType: 'teoria',
          rows: [{ studentId: students[0]!.id, status: 'P' }],
        });
      await assert.rejects(mark(7), code('COURSE_LOCKED'));
      await assert.rejects(
        service.archiveCourse(from.id, { courseId: course.id, archived: false }),
        code('COURSE_IN_HANDOVER'),
      );
      await assert.rejects(
        service.deleteCourse(from.id, { courseId: course.id, confirmCode: course.code }),
        code('COURSE_IN_HANDOVER'),
      );
      await assert.rejects(handOver(from, to, course.id), /ya tiene una entrega en espera/);
      await assert.rejects(cancelHandover(db, to.id, { id }), { status: 404 });
      await cancelHandover(db, from.id, { id });
      await cancelHandover(db, from.id, { id });
      await mark(7);
      await assert.rejects(accept(to, { code: secret }), code('HANDOVER_NOT_AVAILABLE'));
      assert.deepEqual((await listHandovers(db, from.id)).outgoing, []);
      // Una entrega nueva, con otra acta, sí funciona; después ya no se puede deshacer.
      const second = await handOver(from, to, course.id);
      assert.equal((await service.closingDocument(from.id, second.archiveId))!.version, 2);
      await accept(to, { code: second.code });
      await assert.rejects(cancelHandover(db, from.id, { id: second.id }), /ya recibió el curso/);
    });

    test('el código solo sirve a la cuenta indicada, una vez y antes de vencer', async () => {
      const { teacher: from, course } = await sender(3, 13);
      const [to, stranger] = [await recipient(), await recipient()];
      await assert.rejects(handOver(from, from, course.id), /docente que recibirá/);
      const { id, code: secret } = await handOver(from, to, course.id);
      const refused = code('HANDOVER_NOT_AVAILABLE');
      await assert.rejects(accept(stranger, { code: secret }), refused);
      await assert.rejects(previewHandover(db, service, stranger, { code: secret }), refused);
      // La misma persona que entrega no puede aceptarlo cambiando su correo.
      await assert.rejects(accept({ ...from, email: to.email }, { code: secret }), refused);
      await assert.rejects(accept(to, { code: secret.replace(/.$/, '-') }), refused);
      await assert.rejects(accept(to, { code: '' }), refused);
      await db.query(
        "UPDATE course_handovers SET expires_at=now()-interval '1 minute' WHERE id=$1",
        [id],
      );
      await assert.rejects(accept(to, { code: secret }), refused);
      assert.equal((await listHandovers(db, from.id)).outgoing[0]!.status, 'vencido');
      await db.query("UPDATE course_handovers SET expires_at=now()+interval '1 day' WHERE id=$1", [
        id,
      ]);
      const results = await Promise.allSettled([1, 2, 3].map(() => accept(to, { code: secret })));
      assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
      const stored = await db.query('SELECT code_hash FROM course_handovers WHERE id=$1', [id]);
      assert.equal(stored.rows[0]!.code_hash, null);
    });

    test('código repetido, cupo y año escolar se resuelven antes de mover nada', async () => {
      const { teacher: from, course } = await sender(4, 15);
      const to = await recipient();
      await service.createCourse(to.id, {
        code: course.code,
        name: 'Otro',
        educationLevel: 'primaria_c2',
        gradeLevel: '5.º',
        section: 'B',
        subject: 'Matemática',
        startDate: PERIODS.P2[0],
        endDate: PERIODS.P2[1],
      });
      const { code: secret } = await handOver(from, to, course.id);
      const preview = await previewHandover(db, service, to, { code: secret });
      assert.equal(preview.codeTaken, true);
      await assert.rejects(accept(to, { code: secret }), code('COURSE_CODE_TAKEN'));

      const limited = new RegistroService(db, { ...options, enforcePlans: true });
      await db.query('DELETE FROM account_plans WHERE owner_id=$1', [to.id]);
      const fill = await randomCourse(db, service, to.id, { seed: 77, students: 8 });
      assert.ok(fill.students.length + 4 > 10);
      assert.match(
        (await previewHandover(db, limited, to, { code: secret })).blocked!,
        /10 estudiantes/,
      );
      await assert.rejects(
        acceptHandover(db, limited, to, { code: secret, courseCode: 'NUEVO' }),
        code('PLAN_LIMIT'),
      );
      const accepted = await accept(to, { code: secret, courseCode: 'nuevo' });
      assert.equal(accepted.code, 'NUEVO');

      const other = await sender(2, 17);
      const missing = account(`sin-registro-${sequence}`);
      const pending = await handOver(other.teacher, missing, other.course.id);
      assert.match(
        (await previewHandover(db, service, missing, { code: pending.code })).blocked!,
        /Abre primero el año escolar 2026–2027/,
      );
      await assert.rejects(accept(missing, { code: pending.code }), { status: 409 });
    });

    test('si algo falla a mitad de la entrega, el curso sigue entero donde estaba', async () => {
      const { teacher: from, course } = await sender(3, 19);
      const to = await recipient();
      const { id, code: secret } = await handOver(from, to, course.id);
      const breakAt = (match: RegExp): DBAdapter => {
        const wrap = (inner: DBAdapter): DBAdapter => ({
          ...inner,
          query: (sql, params) => {
            if (match.test(sql)) throw new Error('fallo simulado');
            return inner.query(sql, params);
          },
          transaction: (work) => inner.transaction((tx) => work(wrap(tx))),
        });
        return wrap(db);
      };
      for (const step of [/UPDATE grades SET/, /UPDATE courses SET owner_id/, /recipient_owner=/]) {
        await assert.rejects(
          acceptHandover(breakAt(step), service, to, { code: secret }),
          /fallo simulado/,
        );
        assert.deepEqual(
          (
            await db.query('SELECT 1 FROM students WHERE owner_id=$1 AND course_id=$2', [
              to.id,
              course.id,
            ])
          ).rows,
          [],
        );
        assert.equal((await listHandovers(db, from.id)).outgoing[0]!.status, 'esperando');
      }
      await cancelHandover(db, from.id, { id });
      assert.ok((await service.annualRecovery(from.id, course.id)).rows.length);
    });

    test('el curso puede volver a quien lo entregó', async () => {
      const { teacher: from, course } = await sender(3, 21);
      const to = await recipient();
      const before = await everything(from.id, course.id);
      const first = await handOver(from, to, course.id, true);
      await accept(to, { code: first.code, courseCode: 'PRESTADO' });
      const back = await handOver(to, from, course.id, true);
      await accept(from, { code: back.code, courseCode: course.code });
      assert.deepEqual(await everything(from.id, course.id), before);
      const handovers = await listHandovers(db, from.id);
      assert.equal(handovers.outgoing.length, 1);
      assert.equal(handovers.received.length, 1);
    });
  });
