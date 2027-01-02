import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import {
  compareWithServer,
  forgetLocalWork,
  ownChanges,
  pendingBeforeSignOut,
  resolvePending,
  saveCapture,
  startOutbox,
} from '../src/lib/capture-queue';
import { forgetSeen, keepUnchanged, readRemote } from '../src/lib/client';
import type {
  AttendanceMark,
  AttendanceView,
  GradesView,
  PeriodSheetView,
  QuickGradeSheet,
} from '../src/lib/model';
import {
  Outbox,
  activityTarget,
  attendanceWithPending,
  blankAttendance,
  gradesWithPending,
  quickTarget,
  sessionTarget,
  sheetTarget,
  sheetWithPending,
  type PendingSave,
} from '../src/lib/outbox';
import { startOfflineCopy } from '../src/lib/offline-copy';
import { createQuickGradeBatch } from '../src/lib/quick-grades';
import type { Scores } from '../src/lib/score-cells';
import { RegistroService } from '../src/lib/service';
import { fakeCaches } from './support/almacen';
import { fakeBrowser, MemoryStorage, type Network } from './support/browser';
import { seeded } from './support/random-course';

const TODAY = '2026-11-20';

describe('guardados sin conexión', () => {
  let db: DBAdapter;
  let service: RegistroService;
  let browser: ReturnType<typeof fakeBrowser>;
  let owner = '';
  let sequence = 0;
  let stop = () => {};

  before(async () => {
    db = await createTestDatabase();
    service = new RegistroService(db, { today: () => TODAY });
  });
  after(async () => {
    Reflect.deleteProperty(globalThis, 'caches');
    await db.close();
  });
  beforeEach(async () => {
    stop();
    owner = `docente-${++sequence}`;
    browser = fakeBrowser(service, () => owner);
    await forgetLocalWork();
    Object.assign(globalThis, { caches: fakeCaches().caches });
    await startOfflineCopy(owner);
    stop = startOutbox(owner);
  });

  async function classroom(size = 5, code = `C${sequence}`) {
    const boot = await service.bootstrap(owner);
    const course = await service.createCourse(owner, {
      code,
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
      course.id,
      Array.from({ length: size }, (_, index) => ({
        externalId: `E${index + 1}`,
        number: index + 1,
        name: `Estudiante ${index + 1}`,
      })),
    );
    const activity = await service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      period: 'P2',
      category: 'exam',
      title: 'Examen',
      date: '2026-11-10',
      maxPoints: 20,
      scoringMode: 'points',
      activeForGrading: true,
    });
    return { ...course, students, activity };
  }
  type Classroom = Awaited<ReturnType<typeof classroom>>;

  const pending = (account = owner) =>
    Array.from({ length: browser.storage.length }, (_, index) => browser.storage.key(index)!)
      .filter((key) => key.startsWith(`registro-pendiente:${account}:`))
      .map((key) => JSON.parse(browser.storage.getItem(key)!) as PendingSave)
      .sort((a, b) => a.order - b.order);
  /** Espera a que la cola termine lo que tenga en camino. */
  const settle = async () => {
    for (let quiet = 0; quiet < 3;) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      quiet = browser.travelling ? 0 : quiet + 1;
    }
  };
  const reconnect = async (network: Network = 'bien') => {
    browser.network = network;
    browser.online = true;
    browser.window.dispatchEvent(new Event('online'));
    await settle();
  };
  const session = (course: Classroom, date = '2026-11-18', block = 1) => ({
    courseId: course.id,
    date,
    block,
  });
  const marks = (course: Classroom, status: AttendanceMark) =>
    course.students.map((student) => ({ studentId: student.id, status }));
  const attendance = (course: Classroom, status: AttendanceMark, revision = 0, date?: string) => {
    const where = session(course, date);
    return saveCapture(
      'attendance',
      {
        ...where,
        requestId: randomUUID(),
        revision,
        lessonType: 'teoria',
        topic: '',
        notes: '',
        rows: marks(course, status),
      },
      {
        target: sessionTarget(where.courseId, where.date, where.block),
        label: `Asistencia ${status}`,
      },
    );
  };
  const history = async (operation: string) =>
    Number(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM audit_entries WHERE owner_id=$1 AND operation=$2',
          [owner, operation],
        )
      ).rows[0]!.n,
    );
  const savedMarks = async (course: Classroom, date = '2026-11-18') =>
    (await service.attendance(owner, course.id, date, 1)).rows.map((row) => row.status).join('');

  test('sin internet se guarda en el equipo y se envía solo al volver la conexión', async () => {
    const course = await classroom();
    browser.online = false;
    const receipt = await attendance(course, 'P');
    assert.equal(receipt.queued, true);
    assert.equal(receipt.revision, 1);
    assert.equal(await savedMarks(course), '', 'todavía no hay nada en el servidor');
    assert.equal(pending().length, 1);
    await reconnect();
    assert.equal(await savedMarks(course), 'PPPPP');
    assert.deepEqual(pending(), []);
  });

  test('si el servidor guardó pero la respuesta se perdió, no se duplica', async () => {
    const course = await classroom();
    browser.network = 'sin-respuesta';
    const receipt = await attendance(course, 'T');
    assert.equal(receipt.queued, true);
    assert.equal(await savedMarks(course), 'TTTTT', 'el servidor sí lo guardó');
    await reconnect('sin-respuesta');
    await reconnect();
    assert.equal(await history('attendance.saved'), 1);
    assert.deepEqual(pending(), []);
    assert.equal((await service.attendance(owner, course.id, '2026-11-18', 1)).session.revision, 1);
  });

  test('cerrar la página no pierde lo pendiente, y solo lo envía la misma cuenta', async () => {
    const course = await classroom();
    browser.online = false;
    await attendance(course, 'E');
    stop();
    // En el mismo equipo entra otro docente.
    const mine = owner;
    owner = 'otra-persona';
    browser.online = true;
    stop = startOutbox(owner);
    await settle();
    assert.equal(browser.arrived, 0, 'otra cuenta no envía lo que no es suyo');
    assert.equal(pending(mine).length, 1);
    stop();
    owner = mine;
    stop = startOutbox(owner);
    await settle();
    assert.equal(await savedMarks(course), 'EEEEE');
    assert.deepEqual(pending(), []);
  });

  test('varias correcciones sin internet envían solo la última versión', async () => {
    const course = await classroom();
    browser.online = false;
    let revision = 0;
    for (const status of ['P', 'T', 'P', 'A', 'E'] as const)
      revision = (await attendance(course, status, revision)).revision;
    assert.equal(revision, 1);
    assert.equal(pending().length, 1);
    // Pasar por «ausente» borra la valoración del estudiante: ese paso no se puede omitir.
    revision = (await attendance(course, 'P', revision)).revision;
    assert.equal(revision, 2);
    assert.equal(pending().length, 2);
    await reconnect();
    assert.equal(await savedMarks(course), 'PPPPP');
    assert.equal(await history('attendance.saved'), 2);
  });

  test('lo que se escribe mientras un guardado viaja se encadena detrás', async () => {
    const course = await classroom();
    browser.online = false;
    const first = await attendance(course, 'P');
    let second: Awaited<ReturnType<typeof attendance>> | undefined;
    browser.beforeSend = async () => {
      browser.beforeSend = null;
      second = await attendance(course, 'A', first.revision);
    };
    await reconnect();
    assert.equal(second?.queued, true);
    assert.equal(second?.revision, 2);
    assert.equal(await savedMarks(course), 'AAAAA');
    assert.equal(await history('attendance.saved'), 2);
    assert.deepEqual(pending(), []);
  });

  test('un cambio desde otro equipo se detiene y pregunta; las demás clases siguen', async () => {
    const course = await classroom(3);
    browser.online = false;
    await attendance(course, 'P');
    await attendance(course, 'T', 0, '2026-11-17');
    // Mientras tanto, desde otro equipo se pasa la lista del 18.
    const [ana, luis, eva] = course.students;
    await service.saveAttendance(owner, {
      ...session(course),
      requestId: randomUUID(),
      revision: 0,
      lessonType: 'practica',
      topic: 'Fracciones',
      rows: [
        { studentId: ana!.id, status: 'P' },
        { studentId: luis!.id, status: 'A' },
        { studentId: eva!.id, status: 'T' },
      ],
    });
    await reconnect();
    assert.equal(await savedMarks(course, '2026-11-17'), 'TTT', 'la otra clase no espera');
    assert.equal(await savedMarks(course), 'PAT', 'no se pisa lo del otro equipo');
    const [stopped] = pending();
    assert.equal(pending().length, 1);
    assert.equal(stopped!.problem?.conflict, true);

    const target = sessionTarget(course.id, '2026-11-18', 1);
    assert.deepEqual(await compareWithServer(target), [
      { name: '', field: 'Tema', mine: 'Vacío', server: 'Fracciones' },
      { name: 'Estudiante 2', field: 'Asistencia', mine: 'Presente', server: 'Ausente' },
      { name: 'Estudiante 3', field: 'Asistencia', mine: 'Presente', server: 'Tardanza' },
    ]);
    await resolvePending(target, 'mine');
    await settle();
    assert.equal(await savedMarks(course), 'PPP');
    assert.deepEqual(pending(), []);
  });

  test('dejar la versión del servidor quita lo pendiente de esa clase, completo', async () => {
    const course = await classroom(3);
    const target = sessionTarget(course.id, '2026-11-18', 1);
    browser.online = false;
    const first = await attendance(course, 'P');
    await saveCapture(
      'daily-assessment',
      {
        ...session(course),
        requestId: randomUUID(),
        revision: first.revision,
        assessmentRevision: 0,
        rows: course.students.map((student) => ({
          studentId: student.id,
          behavior: 8,
          discipline: 8,
          participation: 10,
          comment: '',
        })),
        skip: [],
      },
      { target, label: 'Valoración' },
    );
    await service.saveAttendance(owner, {
      ...session(course),
      requestId: randomUUID(),
      revision: 0,
      lessonType: 'teoria',
      rows: marks(course, 'E'),
    });
    await reconnect();
    assert.equal(pending().length, 2, 'la valoración espera la decisión sobre su asistencia');
    await resolvePending(target, 'server');
    assert.deepEqual(pending(), []);
    assert.equal(await savedMarks(course), 'EEE');
  });

  test('un período cerrado se explica, y al reabrirlo se puede enviar', async () => {
    const course = await classroom(3);
    browser.online = false;
    await attendance(course, 'P');
    const cut = { courseId: course.id, period: 'P2', freeClose: true };
    const { previewHash } = await service.prepareClosing(owner, cut, false);
    await service.generateClosingArchive(owner, { ...cut, previewHash });
    await reconnect();
    const [stopped] = pending();
    assert.equal(stopped!.problem?.conflict, false);
    assert.match(stopped!.problem!.message, /protegido/);
    await service.reopenPeriod(owner, {
      courseId: course.id,
      period: 'P2',
      reason: 'Falta una lista',
    });
    await resolvePending(stopped!.target, 'retry');
    await settle();
    assert.deepEqual(pending(), []);
    assert.equal(await savedMarks(course), 'PPP');
  });

  test('con la sesión vencida espera; al iniciar sesión se envía', async () => {
    const course = await classroom(2);
    browser.network = 'sesion-vencida';
    const receipt = await attendance(course, 'P');
    assert.equal(receipt.queued, true);
    await reconnect('sesion-vencida');
    assert.equal(pending()[0]!.problem, null);
    await reconnect();
    assert.equal(await savedMarks(course), 'PP');
  });

  test('un guardado que siempre falla no detiene a los demás', async () => {
    const course = await classroom(2);
    browser.online = false;
    await attendance(course, 'P');
    for (let attempt = 0; attempt < 5; attempt++) await reconnect('error-interno');
    assert.match(pending()[0]!.problem!.message, /No se pudo completar/);
    browser.network = 'bien';
    const other = await attendance(course, 'T', 0, '2026-11-17');
    assert.equal(other.queued, undefined, 'otra clase se guarda directo en el servidor');
    await resolvePending(sessionTarget(course.id, '2026-11-18', 1), 'retry');
    await settle();
    assert.equal(await savedMarks(course), 'PP');
  });

  test('un error de datos no va a la cola: el docente lo ve al momento', async () => {
    const course = await classroom(2);
    await assert.rejects(
      attendance({ ...course, students: [{ ...course.students[0]!, id: randomUUID() }] }, 'P'),
      /no pertenece a este curso/,
    );
    assert.deepEqual(pending(), []);
  });

  test('sin espacio en el navegador avisa el error de red y el borrador sigue en pantalla', async () => {
    const course = await classroom(2);
    browser.network = 'no-llega';
    browser.storage.full = true;
    await assert.rejects(attendance(course, 'P'), /No hay conexión con el servidor/);
  });

  test('cerrar sesión avisa cuántos guardados se perderían y limpia el equipo', async () => {
    const course = await classroom(2);
    browser.network = 'no-llega';
    await attendance(course, 'P');
    browser.storage.setItem(`grades:${course.activity.id}`, '{"value":[]}');
    browser.storage.setItem('registro-docente-theme', 'dark');
    assert.equal(await pendingBeforeSignOut(), 1);
    browser.network = 'bien';
    assert.equal(await pendingBeforeSignOut(), 0, 'antes de salir intenta enviarlo');
    assert.equal(await savedMarks(course), 'PP');
    forgetLocalWork();
    assert.deepEqual(
      Array.from({ length: browser.storage.length }, (_, index) => browser.storage.key(index)),
      ['registro-docente-theme'],
    );
  });

  test('una lista en blanco nunca pisa las marcas que ya tenía la clase', async () => {
    const course = await classroom(3);
    await attendance(course, 'T');
    const blank = blankAttendance(
      { id: course.id, students: course.students },
      '2026-11-18',
      1,
      TODAY,
    );
    browser.online = false;
    await attendance(course, 'P', blank.session.revision);
    await reconnect();
    assert.equal(await savedMarks(course), 'TTT');
    assert.equal(pending()[0]!.problem?.conflict, true);
  });

  /*
   * El docente trabaja un buen rato con una red que falla de todas las formas posibles: guarda,
   * corrige, cambia de pantalla, cierra la página y vuelve. En todo momento debe ver lo último que escribió, y al
   * final el servidor debe tener exactamente eso, una sola vez.
   */
  const [first, last] = (process.env.JORNADAS ?? '1-12').split('-').map(Number);
  for (let seed = first!; seed <= last!; seed++)
    test(`jornada con mala conexión, semilla ${seed}`, async () => {
      const random = seeded(seed * 7919);
      const course = await classroom(4);
      const dates = ['2026-11-16', '2026-11-17', '2026-11-18'];
      // La prueba escribe sobre lo que abre; las pantallas nunca modifican los datos recibidos.
      const openSession = async (date: string) => {
        const { data } = await readRemote<AttendanceView>(
          'attendance',
          { courseId: course.id, date, block: 1 },
          undefined,
          () => blankAttendance({ id: course.id, students: course.students }, date, 1, TODAY),
        );
        const own = ownChanges(sessionTarget(course.id, date, 1));
        return structuredClone(attendanceWithPending(data, own));
      };
      const openGrades = async () => {
        const params = { activityId: course.activity.id };
        const { data } = await readRemote<GradesView>('grades', params);
        return structuredClone(
          gradesWithPending(data, ownChanges(activityTarget(course.activity.id))),
        );
      };
      const visible = (view: AttendanceView) =>
        view.rows.map(({ name, status, behavior, discipline, participation, comment }) => ({
          name,
          status,
          behavior,
          discipline,
          participation,
          comment,
        }));

      // Lo que cada pantalla tiene abierto; se vuelve a cargar cuando el docente regresa a ella.
      const sessions = new Map<string, AttendanceView>();
      for (const date of dates) sessions.set(date, await openSession(date));
      let grades = await openGrades();

      for (let step = 0; step < 45; step++) {
        browser.online = !random.chance(0.35);
        browser.network = random.pick(['bien', 'bien', 'no-llega', 'sin-respuesta'] as const);
        const date = random.pick(dates);
        const view = sessions.get(date)!;
        const target = sessionTarget(course.id, date, 1);
        switch (random.int(0, 6)) {
          case 0:
          case 1: {
            for (const row of view.rows)
              if (random.chance(0.6)) row.status = random.pick(['P', 'A', 'T', 'E'] as const);
            const topic = random.pick(['', 'Fracciones', 'Repaso']);
            const receipt = await saveCapture(
              'attendance',
              {
                ...session(course, date),
                requestId: randomUUID(),
                revision: view.session.revision,
                lessonType: 'teoria',
                topic,
                notes: '',
                rows: view.rows.map(({ studentId, status }) => ({ studentId, status })),
              },
              { target, label: 'Asistencia' },
            );
            view.session.revision = receipt.revision;
            view.session.topic = topic;
            for (const row of view.rows)
              if (row.status !== 'P' && row.status !== 'T')
                row.behavior = row.discipline = row.participation = null;
            break;
          }
          case 2: {
            if (!view.rows.some((row) => row.status === 'P' || row.status === 'T')) break;
            const skip = random.chance(0.2) ? (['participation'] as const) : [];
            for (const row of view.rows) {
              const present = row.status === 'P' || row.status === 'T';
              const value = () => (present && random.chance(0.8) ? random.int(0, 10) : null);
              row.behavior = row.discipline = value();
              row.participation = skip.length ? null : value();
              row.comment = present && random.chance(0.3) ? `Nota ${step}` : '';
            }
            const receipt = await saveCapture(
              'daily-assessment',
              {
                ...session(course, date),
                requestId: randomUUID(),
                revision: view.session.revision,
                assessmentRevision: view.session.assessmentRevision,
                rows: structuredClone(view.rows),
                skip,
              },
              { target, label: 'Valoración' },
            );
            view.session.assessmentRevision = receipt.revision;
            break;
          }
          case 3: {
            for (const row of grades.rows)
              if (random.chance(0.6))
                row.score = random.chance(0.15) ? null : random.int(0, 200) / 10;
            const receipt = await saveCapture(
              'grades',
              {
                activityId: course.activity.id,
                requestId: randomUUID(),
                revision: grades.activity.revision,
                rows: grades.rows.map(({ studentId, score, criterionLevels, comment }) => ({
                  studentId,
                  score,
                  criterionLevels,
                  comment,
                })),
              },
              { target: activityTarget(course.activity.id), label: 'Notas' },
            );
            grades.activity.revision = receipt.revision;
            break;
          }
          case 4:
          case 5: {
            // Cambia de pantalla y regresa, o cierra la página y la abre otra vez, con o sin red:
            // debe encontrar lo último que escribió.
            if (random.chance(0.5)) {
              if (random.chance(0.5)) await settle();
              stop();
              forgetSeen();
              stop = startOutbox(owner);
            }
            const again = await openSession(date);
            assert.deepEqual(visible(again), visible(view), `paso ${step}: asistencia`);
            assert.equal(again.session.revision, view.session.revision, `paso ${step}: revisión`);
            assert.equal(
              again.session.assessmentRevision,
              view.session.assessmentRevision,
              `paso ${step}: revisión de la valoración`,
            );
            sessions.set(date, again);
            const reopened = await openGrades();
            assert.deepEqual(reopened.rows, grades.rows, `paso ${step}: notas`);
            assert.equal(reopened.activity.revision, grades.activity.revision);
            grades = reopened;
            break;
          }
          default:
            browser.window.dispatchEvent(new Event('online'));
            if (random.chance(0.5)) await settle();
        }
      }

      await reconnect();
      assert.deepEqual(pending(), [], 'no queda nada por enviar ni por revisar');
      let revisions = 0;
      for (const date of dates) {
        const view = sessions.get(date)!;
        const final = await service.attendance(owner, course.id, date, 1);
        assert.deepEqual(visible(final), visible(view), date);
        assert.equal(final.session.revision, view.session.revision);
        revisions += final.session.revision;
      }
      assert.equal(await history('attendance.saved'), revisions, 'cada guardado se aplicó una vez');
      const final = await service.grades(owner, course.activity.id);
      assert.deepEqual(
        final.rows.map((row) => row.score),
        grades.rows.map((row) => row.score),
      );
      assert.equal(await history('grades.saved'), final.activity.revision);
    });

  /*
   * Lo mismo con las tablas de notas: la captura directa y el cuadro del período de dos cursos, que es
   * uno solo para la cuenta. Mientras tanto, otro equipo llena las notas del último de cada lista.
   */
  for (let seed = first!; seed <= last!; seed++)
    test(`tablas con mala conexión, semilla ${seed}`, async () => {
      const random = seeded(seed * 104_729);
      const rooms = [await classroom(4), await classroom(3, `D${sequence}`)];
      const sheetColumns = [60, 40].map((maxPoints, index) => ({
        id: randomUUID(),
        label: `Columna ${index + 1}`,
        maxPoints,
        date: null,
      }));
      await service.savePeriodSheetPlan(owner, {
        period: 'P3',
        revision: 0,
        enabled: true,
        columns: sheetColumns,
      });
      for (const title of ['Una', 'Otra'])
        await createQuickGradeBatch(db, owner, {
          courseId: rooms[0]!.id,
          period: 'P2',
          title,
          columns: [
            { label: 'Examen', maxPoints: 20 },
            { label: 'Libreta', maxPoints: 5 },
          ],
        });
      const open = async <T extends QuickGradeSheet | PeriodSheetView>(
        action: string,
        courseId: string,
        period: string,
        target: string,
      ) =>
        sheetWithPending(
          (await readRemote<T>(action, { courseId, period })).data,
          ownChanges(target),
        );
      const sheets = rooms.map((room) => {
        const target = sheetTarget(room.id, 'P3');
        return {
          action: 'period-sheet-cells' as const,
          input: { courseId: room.id, period: 'P3' },
          target,
          columns: sheetColumns,
          room,
          read: async (): Promise<Scores> =>
            Object.fromEntries(
              (await open<PeriodSheetView>('period-sheet', room.id, 'P3', target)).rows.map(
                (row) => [row.student.id, row.result.scores],
              ),
            ),
        };
      });
      const quick = async () =>
        (
          await open<QuickGradeSheet>(
            'quick-grades',
            rooms[0]!.id,
            'P2',
            quickTarget(rooms[0]!.id, 'P2'),
          )
        ).batches;
      const captures = (await quick()).map((batch) => ({
        action: 'quick-grade-cells' as const,
        input: { courseId: rooms[0]!.id, period: 'P2', batchId: batch.id },
        target: quickTarget(rooms[0]!.id, 'P2'),
        columns: batch.columns,
        room: rooms[0]!,
        read: async () => (await quick()).find((item) => item.id === batch.id)!.scores,
      }));
      const tables = [...sheets, ...captures];
      type Table = (typeof tables)[number];
      const mine = ({ room }: Table) => room.students.slice(0, -1);
      const seen = (table: Table, scores: Scores) =>
        mine(table).map(({ id }) => table.columns.map((column) => scores[id]?.[column.id] ?? null));

      const screens = new Map<Table, Scores>();
      for (const table of tables) screens.set(table, await table.read());
      const others = new Map<Table, Scores>(tables.map((table) => [table, {}]));
      for (let step = 0; step < 45; step++) {
        browser.online = !random.chance(0.35);
        browser.network = random.pick(['bien', 'bien', 'no-llega', 'sin-respuesta'] as const);
        const table = random.pick(tables);
        const scores = screens.get(table)!;
        const pickScore = (maximum: number) =>
          random.chance(0.15) ? null : random.int(0, maximum * 100) / 100;
        switch (random.int(0, 5)) {
          case 0:
          case 1:
          case 2: {
            const cells = mine(table).flatMap(({ id: studentId }) =>
              table.columns.flatMap(({ id: columnId, maxPoints }) => {
                if (!random.chance(0.4)) return [];
                const before = scores[studentId]?.[columnId] ?? null;
                return [{ studentId, columnId, before, score: pickScore(maxPoints) }];
              }),
            );
            if (!cells.length) break;
            await saveCapture(
              table.action,
              { ...table.input, requestId: randomUUID(), cells },
              { target: table.target, label: 'Notas' },
            );
            for (const { studentId, columnId, score } of cells)
              scores[studentId] = { ...scores[studentId], [columnId]: score };
            break;
          }
          case 3: {
            // Otro equipo, con buena conexión, guarda las del último estudiante de la lista.
            const { id: studentId } = table.room.students.at(-1)!;
            const columns: { id: string; maxPoints: number }[] = table.columns;
            const { id: columnId, maxPoints } = random.pick(columns);
            const theirs = others.get(table)!;
            const before = theirs[studentId]?.[columnId] ?? null;
            const score = pickScore(maxPoints);
            const input = {
              ...table.input,
              requestId: randomUUID(),
              cells: [{ studentId, columnId, before, score }],
            };
            if (table.action === 'quick-grade-cells')
              await service.saveQuickGradeCells(owner, input);
            else await service.savePeriodSheetCells(owner, input);
            theirs[studentId] = { ...theirs[studentId], [columnId]: score };
            break;
          }
          case 4: {
            if (random.chance(0.5)) {
              if (random.chance(0.5)) await settle();
              stop();
              forgetSeen();
              stop = startOutbox(owner);
            }
            const again = structuredClone(await table.read());
            assert.deepEqual(seen(table, again), seen(table, scores), `paso ${step}`);
            screens.set(table, again);
            break;
          }
          default:
            browser.window.dispatchEvent(new Event('online'));
            if (random.chance(0.5)) await settle();
        }
      }
      await reconnect();
      assert.deepEqual(pending(), [], 'no queda nada por enviar ni por revisar');
      forgetSeen();
      for (const table of tables) {
        const final = await table.read();
        assert.deepEqual(seen(table, final), seen(table, screens.get(table)!));
        const last = table.room.students.at(-1)!.id;
        for (const { id } of table.columns)
          assert.equal(final[last]?.[id] ?? null, others.get(table)![last]?.[id] ?? null);
      }
    });

  test('una nota que otro equipo cambió se detiene y pregunta, aunque haya varias en la tabla', async () => {
    const room = await classroom(3);
    const columnId = randomUUID();
    await service.savePeriodSheetPlan(owner, {
      period: 'P3',
      revision: 0,
      enabled: true,
      columns: [{ id: columnId, label: 'Examen', maxPoints: 100, date: null }],
    });
    const target = sheetTarget(room.id, 'P3');
    const [ana, luis] = room.students.map((student) => student.id) as [string, string];
    const save = (studentId: string, before: number | null, score: number | null) => ({
      requestId: randomUUID(),
      courseId: room.id,
      period: 'P3',
      cells: [{ studentId, columnId, before, score }],
    });
    const write = (studentId: string, before: number | null, score: number | null) =>
      saveCapture('period-sheet-cells', save(studentId, before, score), {
        target,
        label: 'Examen, P3',
      });
    const scores = async () =>
      (await service.periodSheet(owner, 'P3', room.id)).rows.map(
        (row) => row.result.scores[columnId],
      );
    browser.online = false;
    await write(ana, null, 70);
    await write(luis, null, 80);
    assert.equal(pending().length, 1, 'lo escrito sin internet viaja en un solo envío');
    await service.savePeriodSheetCells(owner, save(ana, null, 55));
    await reconnect();
    assert.equal(pending()[0]!.problem?.conflict, true);
    assert.deepEqual(await scores(), [55, null, null], 'no se guarda la mitad');
    assert.deepEqual(await compareWithServer(target), [
      { name: 'Estudiante 1', field: 'Examen', mine: '70', server: '55' },
      { name: 'Estudiante 2', field: 'Examen', mine: '80', server: 'Sin marcar' },
    ]);
    await resolvePending(target, 'mine');
    await settle();
    assert.deepEqual(pending(), []);
    assert.deepEqual(await scores(), [70, 80, null]);

    // Y si prefiere lo del servidor, queda lo del servidor.
    browser.online = false;
    await write(ana, 70, 71);
    await service.savePeriodSheetCells(owner, save(ana, 70, 60));
    await reconnect();
    await resolvePending(target, 'server');
    assert.deepEqual(pending(), []);
    assert.deepEqual(await scores(), [60, 80, null]);

    // Lo que este equipo ya envió no tapa un cambio posterior hecho desde otro.
    const shown = async () => {
      const params = { courseId: room.id, period: 'P3' };
      const { data } = await readRemote<PeriodSheetView>('period-sheet', params);
      return sheetWithPending(data, ownChanges(target)).rows.map(
        (row) => row.result.scores[columnId],
      );
    };
    await write(luis, 80, 81);
    assert.deepEqual(await shown(), [60, 81, null]);
    await service.savePeriodSheetCells(owner, save(luis, 81, 90));
    assert.deepEqual(await shown(), [60, 90, null]);
  });
});

describe('cola de guardados', () => {
  const entry = (target: string, rows: unknown[] = [], revision = 0) => ({
    action: 'attendance' as const,
    input: { requestId: randomUUID(), revision, rows },
    target,
    label: target,
    year: null,
  });

  test('dos pestañas escriben a la vez sin borrarse nada', async () => {
    const storage = new MemoryStorage();
    const sent: string[] = [];
    const tab = () =>
      new Outbox({
        storage,
        prefix: 'p:',
        send: async (item) => {
          await Promise.resolve();
          sent.push(item.target);
        },
      });
    const [a, b] = [tab(), tab()];
    const flushing = (a.add(entry('clase-1'), false), a.flush());
    b.add(entry('clase-2'), false);
    a.add(entry('clase-3'), false);
    b.add(entry('clase-4'), false);
    await flushing;
    await a.flush();
    assert.deepEqual(sent, ['clase-1', 'clase-2', 'clase-3', 'clase-4']);
    b.refresh();
    assert.deepEqual(b.snapshot().items, []);
    assert.equal(storage.length, 0);
  });

  test('un contenido ilegible no impide trabajar ni se envía', async () => {
    const storage = new MemoryStorage();
    storage.setItem('p:roto', '{no es json');
    storage.setItem('p:ajeno', JSON.stringify({ id: 'x', action: 'grades' }));
    storage.setItem('otra-cosa', '1');
    const sent: string[] = [];
    const outbox = new Outbox({
      storage,
      prefix: 'p:',
      send: async (item) => void sent.push(item.target),
    });
    assert.deepEqual(outbox.snapshot().items, []);
    outbox.add(entry('clase'), false);
    await outbox.flush();
    assert.deepEqual(sent, ['clase']);
  });
});

test('una actualización silenciosa conserva los objetos que no cambiaron', () => {
  const before = {
    today: '2026-11-20',
    courses: [
      { id: 'a', students: [{ id: 1 }, { id: 2 }] },
      { id: 'b', students: [] },
    ],
    sequence: { reviewed: true, activities: [{ id: 'x' }] },
  };
  const same = keepUnchanged(before, structuredClone(before));
  assert.equal(same, before);
  const next = structuredClone(before);
  next.courses[1]!.students.push({ id: 3 });
  const merged = keepUnchanged(before, next);
  assert.deepEqual(merged, next);
  assert.notEqual(merged, before);
  assert.equal(merged.sequence, before.sequence);
  assert.equal(merged.courses[0], before.courses[0]);
  assert.notEqual(merged.courses[1], before.courses[1]);
  // Lo que desaparece o cambia de forma no se confunde con algo igual.
  assert.deepEqual(keepUnchanged({ a: 1, b: 2 }, { a: 1 } as object), { a: 1 });
  assert.deepEqual(keepUnchanged([1, 2, 3], [1, 2]), [1, 2]);
  assert.deepEqual(keepUnchanged({ a: null }, { a: {} }), { a: {} });
  assert.deepEqual(keepUnchanged({ 0: 'x' }, ['x'] as unknown as object), ['x']);
});
