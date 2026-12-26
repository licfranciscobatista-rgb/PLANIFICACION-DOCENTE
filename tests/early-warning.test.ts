import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import {
  attendanceSignal,
  evaluationSignal,
  followupSignal,
  monthlyAttendance,
  sortWarnings,
  warningLevel,
  type EarlyWarning,
  type MonthCounts,
} from '../src/lib/early-warning';
import type { AttendanceMark, Course } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';
import { randomCourse } from './support/random-course';

let db: DBAdapter;
let service: RegistroService;
const today = '2026-11-20';

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => today });
});
after(() => db.close());

test('los días de asistencia por mes son los del registro oficial', async () => {
  const owner = 'meses';
  for (const seed of [51, 52, 53, 54])
    await randomCourse(db, service, owner, { seed, students: 9 });
  const { courses } = await service.bootstrap(owner);
  const rows = await monthlyAttendance(
    db,
    owner,
    courses.map((course) => course.id),
  );
  let compared = 0;
  for (const course of courses) {
    const { months } = await service.registerSummary(owner, course.id);
    for (const month of months)
      for (const expected of month.rows) {
        if (!expected.student.active) continue;
        const { present, absent, late, excused, pending } = expected;
        const sessions = month.taught - expected.withdrawn;
        const found = rows.find(
          (row) => row.student_id === expected.student.id && row.key === month.key,
        );
        const label = `${course.code} ${month.key} ${expected.student.name}`;
        if (!sessions) assert.equal(found, undefined, label);
        else {
          compared++;
          assert.deepEqual(
            [found!.present, found!.absent, found!.late, found!.excused, found!.pending],
            [present, absent, late, excused, pending],
            label,
          );
          assert.equal(found!.sessions, sessions, label);
        }
      }
  }
  assert.ok(compared > 60, `${compared} meses comparados`);
});

const month = (key: string, present: number, absent: number): MonthCounts => ({
  key,
  present,
  absent,
  late: 0,
  excused: 0,
  pending: 0,
  sessions: present + absent,
});

test('la asistencia avisa en los límites del MINERD y cuando empeora', () => {
  // 80 % exacto cumple; un día menos, no.
  assert.equal(attendanceSignal([month('2026-10', 16, 4)], '2026-10'), null);
  const low = attendanceSignal([month('2026-10', 15, 5)], '2026-10')!;
  assert.equal(low.level, 'apoyo_prioritario');
  assert.match(low.text, /acumulada de 75 %/);
  // Con menos de diez días marcados una ausencia pesa demasiado: decide el mes.
  assert.equal(attendanceSignal([month('2026-10', 3, 0)], '2026-10'), null);
  // El mes va mal pero el año se sostiene.
  const dip = attendanceSignal([month('2026-10', 20, 0), month('2026-11', 7, 3)], '2026-11')!;
  assert.equal(dip.level, 'atencion');
  assert.match(dip.text, /70 % de los días de noviembre \(antes, 100 %\)/);
  // El mes va mal y el año ya está cerca del mínimo.
  const falling = attendanceSignal([month('2026-10', 18, 2), month('2026-11', 7, 3)], '2026-11')!;
  assert.equal(falling.level, 'apoyo_prioritario');
  // Entre 80 % y 85 % solo se avisa si viene bajando.
  assert.match(
    attendanceSignal([month('2026-10', 19, 1), month('2026-11', 21, 4)], '2026-11')!.text,
    /bajando: 84 % en noviembre, antes 95 %/,
  );
  assert.equal(
    attendanceSignal([month('2026-10', 16, 4), month('2026-11', 21, 4)], '2026-11'),
    null,
  );
  // Tres tardanzas valen una ausencia.
  const late = { ...month('2026-10', 11, 0), late: 9, sessions: 20 };
  assert.equal(attendanceSignal([late], '2026-10'), null);
  assert.match(
    attendanceSignal([{ ...late, present: 8, late: 12 }], '2026-10')?.text ?? 'al día',
    /al día/,
  );
  assert.match(attendanceSignal([{ ...late, present: 5, late: 15 }], '2026-10')!.text, /75 %/);
});

test('la racha de evaluaciones se corta con una aprobada y debe llegar al período activo', () => {
  const list = (...percents: number[]) =>
    percents.map((percent, index) => ({
      title: `Prueba ${index + 1}`,
      date: `2026-11-${20 - index}`,
      period: 'P2',
      percent,
    }));
  assert.equal(evaluationSignal([], 70, 'P2'), null);
  assert.equal(evaluationSignal(list(50), 70, 'P2'), null);
  assert.equal(evaluationSignal(list(50, 70, 50, 50), 70, 'P2'), null);
  assert.equal(evaluationSignal(list(50, 69.99), 70, 'P2')!.level, 'atencion');
  const urgent = evaluationSignal(list(10, 20, 30, 90), 70, 'P2')!;
  assert.equal(urgent.level, 'apoyo_prioritario');
  assert.match(urgent.text, /últimas 3 evaluaciones/);
  assert.equal(evaluationSignal(list(10, 20, 30), 70, 'P3'), null);
});

test('un acuerdo abierto avisa después de dos semanas y dos señales piden prioridad', () => {
  const open = (entryDate: string) =>
    ({ id: entryDate, kind: 'acuerdo', title: 'Estudiar', entryDate }) as const;
  assert.equal(followupSignal([], today), null);
  assert.equal(followupSignal([open('2026-11-06')], today), null);
  const stale = followupSignal([open('2026-11-19'), open('2026-11-05')], today)!;
  assert.match(stale.text, /Acuerdo del 05\/11 sin cerrar: «Estudiar»/);
  assert.equal(warningLevel([stale]), 'atencion');
  assert.equal(
    warningLevel([stale, { kind: 'asistencia', level: 'atencion', text: '' }]),
    'apoyo_prioritario',
  );
  const item = (name: string, level: EarlyWarning['level'], attended: boolean): EarlyWarning => ({
    courseId: '',
    courseCode: 'A',
    studentId: name,
    number: 1,
    name,
    level,
    signals: [stale],
    intervention: attended ? open('2026-11-19') : null,
  });
  assert.deepEqual(
    sortWarnings([
      item('d', 'atencion', true),
      item('b', 'apoyo_prioritario', true),
      item('c', 'atencion', false),
      item('a', 'apoyo_prioritario', false),
    ]).map(({ name }) => name),
    ['a', 'b', 'c', 'd'],
  );
});

/** Un curso con cinco estudiantes, once clases y tres evaluaciones. */
async function classroom(owner: string, code = 'ALERTA') {
  const { plan } = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code,
    name: 'Curso con alertas',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const students = await service.importRoster(
    owner,
    course.id,
    ['Falta Mucho', 'Reprueba Seguido', 'Acuerdo Viejo', 'Va Bien', 'Retirado Pronto'].map(
      (name, index) => ({ externalId: `${code}-${index + 1}`, number: index + 1, name }),
    ),
  );
  for (let day = 2; day <= 12; day++)
    await service.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      date: `2026-11-${String(day).padStart(2, '0')}`,
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: students.map(({ id }, index) => ({
        studentId: id,
        status: (index === 0 && day > 8
          ? 'A'
          : index === 4 && day > 3
            ? 'R'
            : 'P') as AttendanceMark,
      })),
    });
  for (const [index, scores] of [
    [90, 40, 90, 90],
    [90, 50, 90, 90],
    [90, 69, 90, 90],
  ].entries()) {
    const activity = await service.createActivity(owner, {
      courseId: course.id,
      category: 'exam',
      title: `Prueba ${index + 1}`,
      date: `2026-11-${10 + index}`,
      maxPoints: 100,
      competency: 'logico_matematica',
      activeForGrading: true,
    });
    await service.saveGrades(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: activity.revision,
      rows: scores.map((score, position) => ({
        studentId: students[position]!.id,
        score,
        comment: '',
      })),
    });
  }
  await service.saveStudentFollowup(owner, {
    courseId: course.id,
    studentId: students[2]!.id,
    period: plan.period,
    entryDate: '2026-11-03',
    kind: 'acuerdo',
    visibility: 'padres',
    title: 'Traer el cuaderno',
    notes: '',
    resolved: false,
  });
  return { course: course as Course, students };
}

test('las alertas dicen a quién atender y por qué, sin repetir a quien va bien', async () => {
  const owner = 'alertas';
  const { students } = await classroom(owner);
  await classroom(owner, 'ARCHIVADO');
  await db.query("UPDATE courses SET archived=true WHERE owner_id=$1 AND code='ARCHIVADO'", [
    owner,
  ]);
  const warnings = await service.earlyWarnings(owner);
  assert.deepEqual(
    warnings.map((item) => [item.name, item.level, item.signals.map((signal) => signal.kind)]),
    [
      ['Falta Mucho', 'apoyo_prioritario', ['asistencia']],
      ['Reprueba Seguido', 'apoyo_prioritario', ['evaluaciones']],
      ['Acuerdo Viejo', 'atencion', ['seguimiento']],
    ],
  );
  assert.equal(warnings[0]!.intervention, null);

  const input = {
    requestId: randomUUID(),
    courseId: warnings[0]!.courseId,
    studentId: students[0]!.id,
    kind: 'citacion',
    date: '2026-11-25',
    time: '14:30',
    notes: warnings[0]!.signals[0]!.text,
    message: 'Le citamos el miércoles.',
  };
  const receipt = await service.registerIntervention(owner, input);
  assert.equal(receipt.followup.title, 'Citación para el 25/11/2026, 2:30 p. m.');
  assert.equal(receipt.followup.kind, 'reunion_padres');
  assert.equal(receipt.followup.entryDate, today);
  assert.deepEqual(
    [receipt.message!.category, receipt.message!.status, receipt.message!.body],
    ['reunion', 'borrador', 'Le citamos el miércoles.'],
  );
  // Sin respuesta por un corte, el navegador repite la misma solicitud.
  const again = await service.registerIntervention(owner, input);
  assert.equal(again.replayed, true);
  assert.equal(again.followup.id, receipt.followup.id);
  assert.equal((await service.studentFollowups(owner, input.courseId, input.studentId)).length, 1);
  assert.equal((await service.familyMessages(owner)).length, 1);

  const after = await service.earlyWarnings(owner);
  assert.deepEqual(
    after.map((item) => [item.name, item.intervention?.title ?? null]),
    [
      ['Reprueba Seguido', null],
      ['Falta Mucho', 'Citación para el 25/11/2026, 2:30 p. m.'],
      ['Acuerdo Viejo', null],
    ],
  );
  const agreement = await service.registerIntervention(owner, {
    ...input,
    requestId: randomUUID(),
    studentId: students[1]!.id,
    kind: 'acuerdo',
  });
  assert.equal(agreement.message, null);
  assert.equal(agreement.followup.title, 'Acuerdo con la familia, se revisa el 25/11/2026');
});

test('dos envíos simultáneos de la misma citación guardan una sola', async () => {
  const owner = 'alertas-dobles';
  const { course, students } = await classroom(owner);
  const input = {
    requestId: randomUUID(),
    courseId: course.id,
    studentId: students[0]!.id,
    kind: 'citacion',
    date: '2026-11-25',
    time: '08:00',
    notes: 'Motivo',
    message: 'Mensaje',
  };
  const results = await Promise.all(
    [1, 2, 3].map(() => service.registerIntervention(owner, input)),
  );
  assert.equal(new Set(results.map((item) => item.followup.id)).size, 1);
  assert.equal((await service.familyMessages(owner)).length, 1);
});

test('una citación no queda a medias ni entra en un curso archivado o ajeno', async () => {
  const owner = 'alertas-candado';
  const { course, students } = await classroom(owner);
  const stranger = await classroom('alertas-ajenas');
  const input = {
    requestId: randomUUID(),
    courseId: course.id,
    studentId: students[0]!.id,
    kind: 'citacion',
    date: '2026-11-25',
    notes: 'Motivo',
    message: 'Mensaje',
  };
  for (const [change, status] of [
    [{ studentId: stranger.students[0]!.id }, 404],
    [{ courseId: stranger.course.id }, 404],
    [{ date: '2026-02-30' }, 400],
    [{ time: '25:00' }, 400],
    [{ notes: '   ' }, 400],
  ] as const)
    await assert.rejects(service.registerIntervention(owner, { ...input, ...change }), { status });
  await db.query('UPDATE courses SET archived=true WHERE owner_id=$1 AND id=$2', [
    owner,
    course.id,
  ]);
  await assert.rejects(service.registerIntervention(owner, input));
  await db.query('UPDATE courses SET archived=false WHERE owner_id=$1 AND id=$2', [
    owner,
    course.id,
  ]);
  assert.equal((await service.studentFollowups(owner, course.id, students[0]!.id)).length, 0);
  assert.equal((await service.familyMessages(owner)).length, 0);
  // El intento fallido no gasta el identificador: se puede reintentar.
  assert.equal((await service.registerIntervention(owner, input)).replayed, false);
});

test('leer las alertas no cuesta más consultas por tener más estudiantes', async () => {
  const owner = 'alertas-volumen';
  await randomCourse(db, service, owner, { seed: 61, students: 5 });
  let queries = 0;
  const spy: DBAdapter = {
    ...db,
    query: ((sql: string, params?: unknown[]) => {
      queries++;
      return db.query(sql, params);
    }) as DBAdapter['query'],
  };
  const watched = new RegistroService(spy, { today: () => today, readOnly: true });
  const measure = async () => {
    queries = 0;
    await watched.earlyWarnings(owner);
    return queries;
  };
  const small = await measure();
  await service.importRoster(
    owner,
    (await service.bootstrap(owner)).courses[0]!.id,
    Array.from({ length: 40 }, (_, index) => ({
      externalId: `N-${index}`,
      number: 100 + index,
      name: `Nuevo ${index}`,
    })),
  );
  assert.equal(await measure(), small);
  assert.ok(small <= 10, `${small} consultas`);
});
