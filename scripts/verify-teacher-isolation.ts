// Run from the project root with node --no-wasm-code-gc --import tsx scripts/verify-teacher-isolation.ts
// One in-memory PGlite database. This checks service isolation, not concurrent traffic or sign-in.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '../src/lib/db';
import { EVALUATION_PROFILE_PRESETS } from '../src/lib/evaluation-profile';
import { AppError, type AttendanceInput, type GradesInput } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';

const teachers = 100;
const date = '2026-11-16';
const period = 'P2';

async function seed(service: RegistroService, owner: string, index: number, school: boolean) {
  // Repeat codes, external student IDs, dates and blocks on purpose.
  const code = school ? '5A-P' : 'WEB-S1';
  const title = `${owner}/${code}`;
  const course = await service.createCourse(owner, {
    code,
    name: title,
    section: school ? 'A' : 'S1',
    ...(school
      ? { educationLevel: 'primaria_c2', gradeLevel: '5.º' }
      : { educationLevel: null, evaluationProfile: EVALUATION_PROFILE_PRESETS.simple }),
    startDate: date,
    endDate: '2026-11-17',
    weekly: [{ weekday: 1, blocks: [1] }],
    recycledStudents: [1, 2].map((n) => ({ externalId: 'M-' + n, name: title + '/' + n })),
  });
  const attendance: AttendanceInput = {
    requestId: randomUUID(),
    courseId: course.id,
    date,
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    topic: title,
    rows: course.students.map((s, i) => ({
      studentId: s.id,
      status: school ? (i ? 'T' : 'P') : i ? 'P' : 'A',
    })),
  };
  const session = await service.saveAttendance(owner, attendance);
  assert.equal(session.savedRows, 2);
  let activity = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period,
    title,
    date,
    category: school ? 'sequence' : 'homework',
    scoringMode: 'points',
    maxPoints: 100,
    activeForGrading: true,
  });
  if (school) {
    const c1 = (await service.bootstrap(owner)).specificCompetencies.find(
      (item) => item.courseId === course.id && item.code === 'C1',
    );
    assert.ok(c1);
    activity = await service.assignSpecificCompetency(owner, {
      activityId: activity.id,
      specificCompetencyId: c1.id,
    });
  }
  const grades: GradesInput = {
    requestId: randomUUID(),
    activityId: activity.id,
    revision: activity.revision,
    rows: course.students.map((s, i) => ({
      studentId: s.id,
      score: (index + i + (school ? 0 : 37)) % 101,
    })),
  };
  const saved = await service.saveGrades(owner, grades);
  assert.equal(saved.savedRows, 2);
  return { course, activity, attendance, grades, session, saved, school };
}

type Fixture = Awaited<ReturnType<typeof seed>>;
async function rejectForeign(
  service: RegistroService,
  owner: string,
  { course, activity, attendance, grades, session, saved }: Fixture,
) {
  const notFound = (error: unknown) =>
    error instanceof AppError && error.status === 404 && error.code === 'NOT_FOUND';
  await assert.rejects(service.attendance(owner, course.id, date, 1), notFound);
  await assert.rejects(service.grades(owner, activity.id), notFound);
  await assert.rejects(service.report(owner, course.id, course.students[0].id, period), notFound);
  await assert.rejects(service.teacherLedger(owner, period, course.id), notFound);
  await assert.rejects(
    service.saveAttendance(owner, {
      ...attendance,
      requestId: randomUUID(),
      revision: session.revision,
      rows: attendance.rows.map((row) => ({ ...row, status: 'E' })),
    }),
    notFound,
  );
  await assert.rejects(
    service.saveGrades(owner, {
      ...grades,
      requestId: randomUUID(),
      revision: saved.revision,
      rows: grades.rows.map((row) => ({ ...row, score: 0 })),
    }),
    notFound,
  );
}

async function checkOwn(service: RegistroService, owner: string, fixtures: Fixture[]) {
  const boot = await service.bootstrap(owner);
  assert.equal(boot.ownerId, owner);
  assert.deepEqual(boot.courses.map((c) => c.id).sort(), fixtures.map((f) => f.course.id).sort());
  assert.deepEqual(
    boot.activities.map((a) => a.id).sort(),
    fixtures.map((f) => f.activity.id).sort(),
  );
  const ledger = await service.teacherLedger(owner, period);
  assert.equal(ledger.rows.length, 4);
  const audit = await service.audit(owner);
  for (const { course, activity, attendance, grades, session, saved, school } of fixtures) {
    const marks = await service.attendance(owner, course.id, date, 1);
    assert.equal(marks.session.id, session.entityId);
    assert.equal(marks.session.revision, session.revision);
    assert.equal(marks.session.topic, course.name);
    assert.deepEqual(
      marks.rows.map(({ studentId, status }) => ({ studentId, status })),
      attendance.rows,
    );
    const scores = await service.grades(owner, activity.id);
    assert.equal(scores.activity.courseId, course.id);
    assert.equal(scores.activity.revision, saved.revision);
    assert.deepEqual(
      scores.rows.map(({ studentId, score }) => ({ studentId, score })),
      grades.rows,
    );
    assert.ok(
      audit.some(
        (event) => event.operation === 'attendance.saved' && event.entityId === session.entityId,
      ),
    );
    assert.ok(
      audit.some((event) => event.operation === 'grades.saved' && event.entityId === activity.id),
    );
    for (const [i, student] of course.students.entries()) {
      const row = ledger.rows.find((r) => r.student.id === student.id);
      assert.equal(row?.course.id, course.id);
      assert.equal(row?.student.name, student.name);
      assert.equal(row?.profileGrade?.score, grades.rows[i].score);
      assert.equal(row?.profileGrade?.method, school ? 'specific_competencies' : 'points_sum');
    }
  }
}

async function main() {
  const started = performance.now();
  const db = await createTestDatabase();
  try {
    const service = new RegistroService(db, { today: () => date });
    const accounts: { owner: string; fixtures: Fixture[] }[] = [];
    for (let i = 0; i < teachers; i++) {
      const owner = 'test-teacher-' + i.toString().padStart(3, '0');
      accounts.push({
        owner,
        fixtures: [await seed(service, owner, i, true), await seed(service, owner, i, false)],
      });
      if (i === 0) await checkOwn(service, owner, accounts[0].fixtures);
    }
    // Visit every account from another account, including the first from the last.
    for (const [index, { owner }] of accounts.entries()) {
      for (const neighbor of accounts[(index + 1) % teachers].fixtures) {
        await rejectForeign(service, owner, neighbor);
      }
    }
    for (const { owner, fixtures } of accounts) await checkOwn(service, owner, fixtures);
    const totals = (
      await db.query(`
      SELECT (SELECT count(*)::int FROM workspaces) AS teachers,
             (SELECT count(*)::int FROM courses) AS courses,
             (SELECT count(*)::int FROM students) AS students,
             (SELECT count(*)::int FROM class_sessions) AS sessions,
             (SELECT count(*)::int FROM attendance) AS attendance,
             (SELECT count(*)::int FROM activities) AS activities,
             (SELECT count(*)::int FROM grades) AS grades
    `)
    ).rows[0];
    assert.deepEqual(totals, {
      teachers,
      courses: teachers * 2,
      students: teachers * 4,
      sessions: teachers * 2,
      attendance: teachers * 4,
      activities: teachers * 2,
      grades: teachers * 4,
    });
    console.log(
      JSON.stringify({
        ...totals,
        foreignReadsRejected: teachers * 2 * 4,
        foreignWritesRejected: teachers * 2 * 2,
        seconds: Math.round((performance.now() - started) / 100) / 10,
      }),
    );
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
