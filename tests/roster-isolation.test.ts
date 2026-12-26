import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase } from '../src/lib/db';
import { EVALUATION_PROFILE_PRESETS } from '../src/lib/evaluation-profile';
import { AppError, type Course } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
const date = '2026-12-14';
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => date, enforcePlans: true });
});
after(async () => db?.close());

// Los modos describen los perfiles de prueba. El servicio todavía no tiene un tipo de curso.
const profiles = {
  MINERD: { educationLevel: 'primaria_c2', gradeLevel: '5.º', section: 'A' },
  independiente: {
    educationLevel: null,
    evaluationProfile: EVALUATION_PROFILE_PRESETS.simple,
    section: 'S1',
  },
};
const students = [
  { externalId: 'QA-1', name: 'Estudiante Uno' },
  { externalId: 'QA-2', name: 'Estudiante Dos' },
];
function create(owner: string, code: string, profile: keyof typeof profiles, sourceId?: string) {
  return service.createCourse(owner, {
    code,
    name: code,
    ...profiles[profile],
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    ...(sourceId ? { copyRosterFromCourseId: sourceId } : { recycledStudents: students }),
  });
}

function attendance(course: Course) {
  return {
    requestId: randomUUID(),
    courseId: course.id,
    date,
    block: 1,
    revision: 0,
    lessonType: 'teoria' as const,
    rows: course.students.map(({ id }) => ({ studentId: id, status: 'P' as const })),
  };
}

function followup(course: Course) {
  return {
    courseId: course.id,
    studentId: course.students[0].id,
    period: 'P2',
    entryDate: date,
    kind: 'nota_docente',
    visibility: 'docente',
    title: 'Seguimiento de ' + course.code,
  };
}

async function createActivity(owner: string, course: Course) {
  return service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period: 'P2',
    category: 'homework',
    title: 'Práctica',
    date,
    maxPoints: 20,
    scoringMode: 'points',
    activeForGrading: true,
  });
}

const rejected = (status: number, code?: string) => (error: unknown) =>
  error instanceof AppError && error.status === status && (!code || error.code === code);

const modes = ['MINERD', 'independiente'] as const;
for (const from of modes) {
  for (const to of modes) {
    test(`copia de matrícula ${from} → ${to} conserva la lista y aísla los registros`, async () => {
      const owner = randomUUID();
      const source = await create(owner, 'ORIGEN', from);
      await service.saveAttendance(owner, attendance(source));
      const original = await createActivity(owner, source);
      await service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: original.id,
        revision: original.revision,
        rows: source.students.map(({ id }, i) => ({ studentId: id, score: 18 - i })),
      });
      const note = await service.saveStudentFollowup(owner, followup(source));

      const target = await create(owner, 'DESTINO', to, source.id);
      assert.notEqual(source.id, target.id);
      assert.equal(target.students.length, 2);
      assert.equal(new Set([...source.students, ...target.students].map((s) => s.id)).size, 4);
      target.students.forEach((student, i) => {
        assert.deepEqual(student, { ...source.students[i], id: student.id, courseId: target.id });
      });
      const boot = await service.bootstrap(owner);
      const saved = boot.courses.find((c) => c.id === target.id)!;
      assert.deepEqual(saved.students, target.students);
      assert.equal(saved.educationLevel, profiles[to].educationLevel);
      assert.equal(saved.section, profiles[to].section);
      assert.equal(
        saved.evaluationProfile?.periodGrade,
        to === 'MINERD' ? 'specific_competencies' : 'points_sum',
      );
      assert.deepEqual(
        boot.activities.map((a) => a.id),
        [original.id],
      );
      assert.equal((await service.registerSummary(owner, target.id)).totals.taught, 0);
      for (const student of target.students) {
        assert.deepEqual(await service.studentFollowups(owner, target.id, student.id), []);
        assert.deepEqual((await service.report(owner, target.id, student.id, 'P2')).grades, []);
      }
      const creation = (await service.audit(owner)).find(
        (e) => e.operation === 'course.created' && e.entityId === target.id,
      );
      assert.ok(creation);
      assert.equal((creation.after as { copiedRosterFrom: string }).copiedRosterFrom, source.id);

      // Un lote con una fila válida y una inscripción ajena debe rechazarse completo.
      const duplicate = await createActivity(owner, target);
      const badAttendance = attendance(target);
      badAttendance.rows[1].studentId = source.students[1].id;
      await assert.rejects(
        service.saveAttendance(owner, badAttendance),
        rejected(400, 'CROSS_COURSE'),
      );
      await assert.rejects(
        service.saveGrades(owner, {
          requestId: randomUUID(),
          activityId: duplicate.id,
          revision: duplicate.revision,
          rows: [
            { studentId: target.students[0].id, score: 14 },
            { studentId: source.students[1].id, score: 15 },
          ],
        }),
        rejected(400, 'CROSS_COURSE'),
      );
      await assert.rejects(
        service.saveStudentFollowup(owner, {
          ...followup(target),
          studentId: source.students[0].id,
        }),
        rejected(404, 'NOT_FOUND'),
      );
      await assert.rejects(
        service.saveStudentFollowup(owner, {
          ...followup(target),
          id: note.id,
        }),
        rejected(404, 'NOT_FOUND'),
      );
      await assert.rejects(
        service.report(owner, target.id, source.students[0].id, 'P2'),
        rejected(404, 'NOT_FOUND'),
      );
      assert.deepEqual(
        (await service.grades(owner, duplicate.id)).rows.map((r) => r.score),
        [null, null],
      );
      assert.deepEqual(
        (await service.attendance(owner, target.id, date, 1)).rows.map((r) => r.status),
        [null, null],
      );

      // Misma fecha, bloque, título y matrícula externa. El destino conserva sus propios valores.
      await service.saveAttendance(owner, {
        ...attendance(target),
        rows: target.students.map(({ id }) => ({ studentId: id, status: 'A' })),
      });
      await service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: duplicate.id,
        revision: duplicate.revision,
        rows: target.students.map(({ id }, i) => ({ studentId: id, score: 12 - i })),
      });
      const otherNote = await service.saveStudentFollowup(owner, followup(target));
      for (const [course, activity, scores, marks, entry] of [
        [source, original, [18, 17], ['P', 'P'], note],
        [target, duplicate, [12, 11], ['A', 'A'], otherNote],
      ] as const) {
        assert.deepEqual(
          (await service.grades(owner, activity.id)).rows.map((r) => r.score),
          scores,
        );
        assert.deepEqual(
          (await service.attendance(owner, course.id, date, 1)).rows.map((r) => r.status),
          marks,
        );
        assert.deepEqual(await service.studentFollowups(owner, course.id, course.students[0].id), [
          entry,
        ]);
        const ledger = await service.teacherLedger(owner, 'P2', course.id);
        assert.deepEqual(
          ledger.rows.map((r) => r.student.id),
          course.students.map((s) => s.id),
        );
      }
    });
  }
}

test('otro docente no puede copiar ni abrir una matrícula ajena aunque repita códigos', async () => {
  const owner = randomUUID();
  const other = randomUUID();
  const source = await create(owner, 'ORIGEN', 'MINERD');
  const own = await create(other, 'ORIGEN', 'independiente');
  const activity = await createActivity(owner, source);
  const beforeAudit = await service.audit(other);
  await assert.rejects(create(other, 'DESTINO', 'independiente', source.id), rejected(404));
  await assert.rejects(
    service.saveAttendance(other, attendance(source)),
    rejected(404, 'NOT_FOUND'),
  );
  await assert.rejects(
    service.saveStudentFollowup(other, followup(source)),
    rejected(404, 'NOT_FOUND'),
  );
  await assert.rejects(
    service.saveGrades(other, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: activity.revision,
      rows: source.students.map(({ id }) => ({ studentId: id, score: 1 })),
    }),
    rejected(404, 'NOT_FOUND'),
  );
  await assert.rejects(service.registerSummary(other, source.id), rejected(404, 'NOT_FOUND'));
  await assert.rejects(service.teacherLedger(other, 'P2', source.id), rejected(404, 'NOT_FOUND'));
  assert.deepEqual(
    (await service.bootstrap(other)).courses.map((c) => c.id),
    [own.id],
  );
  assert.deepEqual(await service.audit(other), beforeAudit);
  assert.equal((await service.accountPlan(other)).students, 2);
});

test('el límite cuenta inscripciones activas y revierte una copia completa que lo excede', async () => {
  const owner = randomUUID();
  const source = await create(owner, 'ORIGEN', 'MINERD');
  for (let i = 1; i <= 4; i++) await create(owner, 'COPIA' + i, 'independiente', source.id);
  const plan = await service.accountPlan(owner);
  assert.equal(plan.students, 10);
  assert.equal(plan.studentLimit, 10);
  const beforeAudit = await service.audit(owner);
  await assert.rejects(create(owner, 'EXCESO', 'MINERD', source.id), rejected(402, 'PLAN_LIMIT'));
  assert.equal((await service.bootstrap(owner)).courses.length, 5);
  assert.deepEqual(await service.accountPlan(owner), plan);
  assert.deepEqual(await service.audit(owner), beforeAudit);
});
