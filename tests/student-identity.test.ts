import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createTestDatabase } from '../src/lib/db';
import type { DBAdapter } from '../src/lib/db';
import { EVALUATION_PROFILE_PRESETS } from '../src/lib/evaluation-profile';
import { RegistroService } from '../src/lib/service';
import { filterFollowupsForAudience } from '../src/lib/student-profile';
import { hasOwnNumber, otherEnrolments, sameStudent } from '../src/lib/student-identity';

const person = (externalId: string, name: string) => ({ id: randomUUID(), externalId, name });

test('la misma matrícula solo cuenta si el nombre es compatible', () => {
  const ana = person('2019-0153', 'Ana María Pérez García');
  const match = (externalId: string, name: string) => sameStudent(ana, person(externalId, name));
  assert.equal(match('2019-0153', 'Ana María Pérez García'), 'matricula');
  assert.equal(match(' 2019-0153 ', 'PEREZ GARCIA, ANA MARIA'), 'matricula');
  assert.equal(match('2019-0153', 'Ana Pérez'), 'matricula', 'una lista puede abreviar');
  // Muchas listas se numeran 1, 2, 3… en cada curso.
  assert.equal(match('2019-0153', 'Luis Gómez Díaz'), null);
  assert.equal(match('2019-0153', 'Ana Gómez Díaz'), null, 'un solo nombre en común no basta');
  assert.equal(match('2019-0154', 'Ana María Pérez García'), null, 'son dos matrículas distintas');
  assert.equal(sameStudent(person('1', 'Ana'), person('1', 'Ana')), 'matricula');
  assert.equal(sameStudent(person('1', 'Ana'), person('1', 'Ana Luisa Peña')), null);
});

test('sin matrícula en alguna lista solo sirve el nombre completo idéntico', () => {
  const generated = 'workbook-5A-df5f2003b55fd59cbaaa2512';
  assert.equal(hasOwnNumber({ externalId: generated }), false);
  assert.equal(hasOwnNumber({ externalId: 'rec-1a2b3c4d' }), false);
  assert.equal(hasOwnNumber({ externalId: 'rec-uperación' }), true);
  const ana = person(generated, 'Ana Pérez García');
  assert.equal(sameStudent(ana, person('2019-0153', 'García, Ana Perez')), 'nombre');
  assert.equal(sameStudent(ana, person('rec-1a2b3c4d', 'ana pérez garcía')), 'nombre');
  assert.equal(sameStudent(ana, person('2019-0153', 'Ana Pérez')), null);
  assert.equal(sameStudent(person(generated, 'Ana'), person('7', 'Ana')), null, 'solo un nombre');
});

test('con dos homónimos en un curso no se adivina, salvo que la matrícula lo resuelva', () => {
  const ana = person('2019-0153', 'Ana Pérez García');
  const course = (id: string, ...students: ReturnType<typeof person>[]) => ({ id, students });
  const generated = (hash: string) => `workbook-5B-${hash.repeat(24)}`;
  const ambiguous = course(
    'b',
    person(generated('a'), 'Ana Pérez García'),
    person(generated('b'), 'Ana García Pérez'),
  );
  assert.deepEqual(otherEnrolments([course('a', ana), ambiguous], 'a', ana), []);
  const solved = course('c', ...ambiguous.students, person('2019-0153', 'Ana Pérez García'));
  const [found, ...rest] = otherEnrolments([course('a', ana), solved], 'a', ana);
  assert.equal(found?.student, solved.students[2]);
  assert.equal(found?.matchedBy, 'matricula');
  assert.deepEqual(rest, []);
});

test('reúne notas, asistencia y bitácora de las materias que cursa con el mismo docente', async () => {
  const db = await createTestDatabase();
  let queries = 0;
  const count = (inner: DBAdapter): DBAdapter => ({
    ...inner,
    query: (sql, params) => {
      queries++;
      return inner.query(sql, params);
    },
    transaction: (work) => inner.transaction((tx) => work(count(tx))),
  });
  try {
    const service = new RegistroService(count(db), { today: () => '2026-11-20' });
    const owner = 'docente';
    const boot = await service.bootstrap(owner);
    const create = async (code: string, subject: string, roster: [string, string][]) => {
      const course = await service.createCourse(owner, {
        code,
        name: `${subject} ${code}`,
        educationLevel: 'secundaria_c2_academica',
        gradeLevel: '5.º',
        section: 'A',
        subject,
        evaluationProfile: EVALUATION_PROFILE_PRESETS.mixed,
        startDate: boot.plan.startDate,
        endDate: boot.plan.endDate,
      });
      const students = await service.importRoster(
        owner,
        course.id,
        roster.map(([externalId, name], index) => ({ externalId, number: index + 1, name })),
      );
      return { id: course.id, students };
    };
    const math = await create('5A-MAT', 'Matemática', [
      ['2019-0153', 'Ana María Pérez García'],
      ['2019-0160', 'Luis Gómez'],
    ]);
    const physics = await create('5A-FIS', 'Física', [
      ['2019-0160', 'Luis Gómez'],
      ['2019-0153', 'Pérez García, Ana María'],
    ]);
    const other = await create('6B-MAT', 'Matemática', [['2019-0153', 'Carlos Tejada Mota']]);
    const [ana, luis] = math.students;
    const anaInPhysics = physics.students.find((item) => item.externalId === '2019-0153')!;

    const grade = async (course: typeof math, studentId: string, score: number) => {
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
      await service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: activity.id,
        revision: 0,
        rows: [{ studentId, score }],
      });
    };
    await grade(math, ana!.id, 18);
    await grade(physics, anaInPhysics.id, 5);
    await service.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: physics.id,
      date: '2026-11-10',
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: [
        { studentId: anaInPhysics.id, status: 'A' },
        { studentId: physics.students[0]!.id, status: 'P' },
      ],
    });
    for (const [visibility, title] of [
      ['docente', 'Privada'],
      ['padres', 'Para la familia'],
    ] as const)
      await service.saveStudentFollowup(owner, {
        courseId: physics.id,
        studentId: anaInPhysics.id,
        period: 'P2',
        entryDate: '2026-11-12',
        kind: 'nota_docente',
        visibility,
        title,
        notes: 'Detalle',
        resolved: false,
      });

    queries = 0;
    const result = await service.studentAcrossCourses(owner, math.id, ana!.id);
    assert.ok(queries <= 60, `dos cursos no deben costar ${queries} consultas`);
    assert.equal(result.period, 'P2');
    assert.deepEqual(
      result.courses.map((item) => [item.course.code, item.matchedBy, item.student.id]),
      [
        ['5A-MAT', 'actual', ana!.id],
        ['5A-FIS', 'matricula', anaInPhysics.id],
      ],
      'otra persona con la misma matrícula en 6B no se mezcla',
    );
    // Cada fila dice lo mismo que el boletín de ese curso.
    for (const item of result.courses) {
      const { reports } = await service.familyReports(owner, item.course.id, {
        studentId: item.student.id,
        period: 'P2',
      });
      assert.deepEqual(item.attendance, reports[0]!.report.attendance);
      assert.deepEqual(
        item.periods.map(({ period, score }) => ({ period, score })),
        reports[0]!.periodEvolution.map(({ period, score }) => ({ period, score })),
      );
    }
    const inMath = result.courses[0]!.periods.find((cell) => cell.period === 'P2')!;
    assert.notEqual(inMath.score, null);
    const inPhysics = result.courses[1]!;
    assert.equal(inPhysics.attendance.absent, 1);
    assert.equal(inPhysics.risk?.level, 'apoyo_prioritario');
    assert.deepEqual(
      filterFollowupsForAudience(inPhysics.followups, 'padres').map((entry) => entry.title),
      ['Para la familia'],
    );

    // Desde la otra materia se ve lo mismo, y quien no está en más listas aparece solo en la suya.
    const back = await service.studentAcrossCourses(owner, physics.id, anaInPhysics.id);
    assert.deepEqual(
      back.courses.map((item) => item.course.code),
      ['5A-FIS', '5A-MAT'],
    );
    const alone = await service.studentAcrossCourses(owner, other.id, other.students[0]!.id);
    assert.equal(alone.courses.length, 1);

    // Nunca cruza a la cuenta de otra persona ni acepta una ficha de otro curso.
    await service.bootstrap('otra-persona');
    await assert.rejects(service.studentAcrossCourses('otra-persona', math.id, ana!.id), {
      status: 404,
    });
    await assert.rejects(service.studentAcrossCourses(owner, physics.id, luis!.id), {
      status: 404,
    });
  } finally {
    await db.close();
  }
});
