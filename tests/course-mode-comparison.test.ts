import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { defaultProfileForLevel } from '../src/lib/minerd';
import type { EvaluationProfileConfig } from '../src/lib/evaluation-profile';
import type { Activity, EvaluationPeriodKey } from '../src/lib/model';

const root = path.resolve('.local');
const directory = path.join(root, `course-mode-comparison-${randomUUID()}`);
const owner = `course-mode-comparison-${randomUUID()}`;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2027-01-16' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('course-mode-comparison-'));
  await rm(resolved, { recursive: true, force: true });
});

test('MINERD e independiente conservan datos de sección, calendario, evaluación y bitácora separados', async () => {
  const initial = await service.bootstrap(owner);
  const period = 'P2' as EvaluationPeriodKey;
  const minerdDate = '2026-11-16';
  const independentDate = '2027-01-16';
  const minerdSchedule = [{ weekday: 1, blocks: [1] }];
  const independentSchedule = [{ weekday: 6, blocks: [2] }];
  const minerdProfile = defaultProfileForLevel('primaria_c2');
  const independentProfile: EvaluationProfileConfig = {
    version: 1,
    preset: 'custom',
    grading: { methods: ['points'], defaultMethod: 'points' },
    quickCapture: { matrix: true, categoryNotes: false },
    periodGrade: 'points_sum',
    competencyEvidence: 'average',
    scale: { type: 'number_100', passingScore: 70 },
  };

  const teacher = await service.saveTeacherProfile(owner, {
    revision: initial.teacherProfile.revision,
    profile: {
      fullName: 'Docente de prueba',
      schoolName: 'Centro Educativo de prueba',
      subject: 'Matemática',
      educationLevel: 'Primaria · 2.º ciclo',
      regional: 'Regional DEMO',
      district: 'Distrito DEMO-01',
      schoolCode: 'DEMO-5A',
      shift: 'Jornada Escolar Extendida',
    },
  });
  assert.equal(teacher.schoolName, 'Centro Educativo de prueba');

  const minerd = await service.createCourse(owner, {
    code: '5A-P',
    name: '5.º A · Matemática',
    educationLevel: 'primaria_c2',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    shift: 'jornada_extendida',
    evaluationProfile: minerdProfile,
    preloadCompetencies: true,
    startDate: '2026-10-01',
    endDate: '2027-06-30',
    weekly: minerdSchedule,
    recycledStudents: [
      { name: 'Estudiante MINERD 1', externalId: 'MIN-001' },
      { name: 'Estudiante MINERD 2', externalId: 'MIN-002' },
    ],
  });
  const independent = await service.createCourse(owner, {
    code: 'WEB-S1',
    name: 'Diseño web · Grupo sabatino S1',
    educationLevel: null,
    gradeLevel: '',
    section: 'S1',
    subject: 'Diseño web',
    shift: null,
    evaluationProfile: independentProfile,
    preloadCompetencies: false,
    startDate: '2026-11-21',
    endDate: '2027-01-16',
    weekly: independentSchedule,
    recycledStudents: [
      { name: 'Estudiante independiente 1', externalId: 'IND-001' },
      { name: 'Estudiante independiente 2', externalId: 'IND-002' },
    ],
  });

  assert.equal(minerd.code, '5A-P');
  assert.equal(minerd.gradeLevel, '5.º');
  assert.equal(minerd.section, 'A');
  assert.equal(minerd.subject, 'Matemática');
  assert.equal(minerd.shift, 'jornada_extendida');
  assert.equal(minerd.schoolYear, initial.teacherProfile.schoolYear);
  assert.deepEqual(minerdSchedule, [{ weekday: 1, blocks: [1] }]);
  assert.equal(independent.code, 'WEB-S1');
  assert.equal(independent.name, 'Diseño web · Grupo sabatino S1');
  assert.equal(independent.gradeLevel, '');
  assert.equal(independent.section, 'S1');
  assert.equal(independent.subject, 'Diseño web');
  assert.equal(independent.shift, null);
  assert.equal(independent.schoolYear, initial.teacherProfile.schoolYear);
  assert.deepEqual(independentSchedule, [{ weekday: 6, blocks: [2] }]);
  assert.equal(minerd.students.length, 2);
  assert.equal(independent.students.length, 2);
  assert.equal(minerd.evaluationProfile?.periodGrade, 'specific_competencies');
  assert.equal(minerd.evaluationProfile?.scale.type, 'minerd_desempeno');
  assert.equal(minerd.evaluationProfile?.scale.passingScore, 65);
  assert.equal(independent.educationLevel, null);
  assert.equal(independent.evaluationProfile?.periodGrade, 'points_sum');
  assert.equal(independent.evaluationProfile?.scale.type, 'number_100');
  assert.equal(independent.evaluationProfile?.scale.passingScore, 70);

  const minerdComponents = (await service.bootstrap(owner)).specificCompetencies.filter(
    (item) => item.courseId === minerd.id,
  );
  const component1 = minerdComponents.find((item) => item.code === 'C1')!;
  const component2 = minerdComponents.find((item) => item.code === 'C2')!;
  assert.ok(component1 && component2, 'MINERD precarga C1–C4 para asignar las evidencias');

  const attendanceReceipts: { courseId: string; entityId: string }[] = [];
  for (const { course, date, block, lessonType, topic } of [
    {
      course: minerd,
      date: minerdDate,
      block: 1,
      lessonType: 'teoria' as const,
      topic: 'Números naturales',
    },
    {
      course: independent,
      date: independentDate,
      block: 2,
      lessonType: 'practica' as const,
      topic: 'Maquetación web',
    },
  ]) {
    const current = await service.attendance(owner, course.id, date, block);
    assert.equal(current.session.scheduled, true);
    const receipt = await service.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      date,
      block,
      revision: current.session.revision,
      lessonType,
      topic,
      rows: course.students.map((student, index) => ({
        studentId: student.id,
        status: index === 0 ? 'P' : 'T',
        comment: `Asistencia registrada para ${course.code}`,
      })),
    });
    assert.equal(receipt.savedRows, 2);
    assert.equal(receipt.status, 'impartida');
    const stored = await service.attendance(owner, course.id, date, block);
    assert.deepEqual(
      stored.rows.map((row) => row.status),
      ['P', 'T'],
    );
    attendanceReceipts.push({ courseId: course.id, entityId: receipt.entityId });
  }

  const minerdActivities: Activity[] = [];
  for (const [index, competency] of [component1, component2].entries()) {
    const created = await service.createActivity(owner, {
      requestId: randomUUID(),
      courseId: minerd.id,
      period,
      category: 'sequence',
      title: `Evidencia MINERD C${index + 1}`,
      date: minerdDate,
      maxPoints: 100,
      scoringMode: 'points',
      instrument: 'Puntaje directo',
      activeForGrading: true,
    });
    minerdActivities.push(
      await service.assignSpecificCompetency(owner, {
        activityId: created.id,
        specificCompetencyId: competency.id,
      }),
    );
  }

  const independentActivities: Activity[] = [];
  for (const [index, maxPoints] of [20, 20].entries()) {
    independentActivities.push(
      await service.createActivity(owner, {
        requestId: randomUUID(),
        courseId: independent.id,
        period,
        category: 'homework',
        title: `Práctica independiente ${index + 1}`,
        date: independentDate,
        maxPoints,
        scoringMode: 'points',
        instrument: 'Puntaje directo',
        activeForGrading: true,
      }),
    );
  }

  const savedActivityIds = [];
  for (const [index, activity] of minerdActivities.entries()) {
    const rows = await service.grades(owner, activity.id);
    const receipt = await service.saveGrades(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: activity.revision,
      rows: rows.rows.map((row, studentIndex) => ({
        studentId: row.studentId,
        score: index === 0 ? (studentIndex === 0 ? 90 : 60) : studentIndex === 0 ? 80 : 64,
      })),
    });
    assert.equal(receipt.savedRows, 2);
    savedActivityIds.push(activity.id);
  }
  for (const [index, activity] of independentActivities.entries()) {
    const rows = await service.grades(owner, activity.id);
    const receipt = await service.saveGrades(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: activity.revision,
      rows: rows.rows.map((row, studentIndex) => ({
        studentId: row.studentId,
        score: index === 0 ? (studentIndex === 0 ? 18 : 12) : studentIndex === 0 ? 16 : 10,
      })),
    });
    assert.equal(receipt.savedRows, 2);
    savedActivityIds.push(activity.id);
  }

  const minerdReports = await Promise.all(
    minerd.students.map((student) => service.report(owner, minerd.id, student.id, period)),
  );
  const independentReports = await Promise.all(
    independent.students.map((student) =>
      service.report(owner, independent.id, student.id, period),
    ),
  );
  assert.deepEqual(
    minerdReports.map((report) => [
      report.profileGrade?.score,
      report.profileGrade?.label,
      report.profileGrade?.passing,
      report.profileGrade?.method,
    ]),
    [
      [85, 'Logrado', true, 'specific_competencies'],
      [62, 'Insuficiente', false, 'specific_competencies'],
    ],
  );
  assert.deepEqual(
    independentReports.map((report) => [
      report.profileGrade?.score,
      report.profileGrade?.label,
      report.profileGrade?.passing,
      report.profileGrade?.method,
    ]),
    [
      [85, '85', true, 'points_sum'],
      [55, '55', false, 'points_sum'],
    ],
  );
  for (const report of minerdReports) {
    assert.equal(report.grades.length, 2);
    assert.ok(
      report.grades.every((grade) => minerdActivities.some((item) => item.id === grade.activityId)),
    );
  }
  for (const report of independentReports) {
    assert.equal(report.grades.length, 2);
    assert.ok(
      report.grades.every((grade) =>
        independentActivities.some((item) => item.id === grade.activityId),
      ),
    );
  }

  const preview = await service.prepareClosing(owner, {
    courseId: minerd.id,
    period,
    freeClose: true,
  });
  const minerdAct = await service.generateClosingArchive(owner, {
    courseId: minerd.id,
    period,
    freeClose: true,
    previewHash: preview.previewHash,
  });
  assert.equal(minerdAct.studentCount, 2);
  assert.match(minerdAct.markdownContent, /Documento interno de apoyo al Registro de Grado/);
  assert.match(minerdAct.markdownContent, /Centro Educativo de prueba/);
  assert.match(minerdAct.markdownContent, /Regional DEMO \/ Distrito DEMO-01/);
  assert.match(minerdAct.markdownContent, /Código: DEMO-5A/);
  const minerdLockedActivity = await service.grades(owner, minerdActivities[0]!.id);
  await assert.rejects(
    () =>
      service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: minerdLockedActivity.activity.id,
        revision: minerdLockedActivity.activity.revision,
        rows: minerdLockedActivity.rows.map((row) => ({
          studentId: row.studentId,
          score: row.score,
        })),
      }),
    /PERIOD_LOCKED/,
  );

  const independentLockedActivity = await service.grades(owner, independentActivities[0]!.id);
  const independentArchive = await service.archiveCourse(owner, {
    courseId: independent.id,
    archived: true,
  });
  assert.equal(independentArchive.archived, true);
  await assert.rejects(
    () =>
      service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: independentLockedActivity.activity.id,
        revision: independentLockedActivity.activity.revision,
        rows: independentLockedActivity.rows.map((row) => ({
          studentId: row.studentId,
          score: row.score,
        })),
      }),
    /COURSE_LOCKED/,
  );
  const afterFinish = await service.bootstrap(owner);
  assert.ok(
    afterFinish.courses.find((item) => item.id === minerd.id)?.closedPeriods?.includes(period),
  );
  assert.ok(afterFinish.archivedCourses?.find((item) => item.id === independent.id)?.archived);

  const audit = await service.audit(owner);
  for (const course of [minerd, independent]) {
    assert.ok(
      audit.some((entry) => entry.operation === 'course.created' && entry.entityId === course.id),
    );
    const attendanceEntity = attendanceReceipts.find(
      (item) => item.courseId === course.id,
    )!.entityId;
    assert.ok(
      audit.some(
        (entry) => entry.operation === 'attendance.saved' && entry.entityId === attendanceEntity,
      ),
    );
  }
  const minerdCreation = audit.find(
    (entry) => entry.operation === 'course.created' && entry.entityId === minerd.id,
  );
  const independentCreation = audit.find(
    (entry) => entry.operation === 'course.created' && entry.entityId === independent.id,
  );
  assert.equal((minerdCreation?.after as { section?: string } | null)?.section, 'A');
  assert.equal((minerdCreation?.after as { gradeLevel?: string } | null)?.gradeLevel, '5.º');
  assert.equal((independentCreation?.after as { section?: string } | null)?.section, 'S1');
  assert.equal(
    (independentCreation?.after as { educationLevel?: string | null } | null)?.educationLevel,
    null,
  );
  for (const activityId of savedActivityIds) {
    assert.ok(
      audit.some(
        (entry) => entry.operation === 'activity.created' && entry.entityId === activityId,
      ),
    );
    assert.ok(
      audit.some((entry) => entry.operation === 'grades.saved' && entry.entityId === activityId),
    );
  }
  assert.ok(
    audit.some(
      (entry) =>
        entry.operation === 'course.closing_archive.created' &&
        (entry.after as { courseId?: string } | null)?.courseId === minerd.id,
    ),
  );
  assert.ok(
    audit.some(
      (entry) => entry.operation === 'course.archived' && entry.entityId === independent.id,
    ),
  );
});
