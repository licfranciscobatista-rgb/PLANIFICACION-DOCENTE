import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import type { StudentFollowup, StudentReport } from '../src/lib/model';
import {
  attendanceEvents,
  attendanceHeatmap,
  computeCourseBenchmark,
  filterFollowupsForAudience,
  gradedActivities,
  isGeneratedStudentId,
  neighbours,
  periodGrade,
  studentRadarData,
  studentRiskAssessment,
} from '../src/lib/student-profile';
import { buildCourseFinalPdf, buildStudentFamilyPdf } from '../src/lib/student-reports-pdf';

type Timeline = StudentReport['timeline'][number];
type Grade = StudentReport['grades'][number];

const baseReport = (over: Partial<StudentReport> = {}): StudentReport =>
  ({
    student: {
      id: 's1',
      courseId: 'c1',
      externalId: 'E-1',
      number: 1,
      name: 'Estudiante Uno',
      active: true,
    },
    course: { id: 'c1', code: '5A', name: 'Quinto A' },
    plan: {
      period: 'P2',
      startDate: '2026-11-01',
      endDate: '2027-01-20',
      status: 'provisional',
      categories: [],
      note: '',
    },
    attendance: {
      present: 0,
      absent: 0,
      late: 0,
      excused: 0,
      pending: 0,
      sessions: 0,
      percent: null,
    },
    categories: [],
    competencies: [],
    bonusPoints: 0,
    bonusPossible: 0,
    total: null,
    provisionalTotal: null,
    grades: [],
    timeline: [],
    notices: [],
    ...over,
  }) as StudentReport;

const entry = (over: Partial<Timeline>): Timeline => ({
  date: '2026-11-10',
  block: 1,
  status: 'P',
  behavior: null,
  discipline: null,
  participation: null,
  dailyAssessmentRequired: false,
  comment: '',
  sessionStatus: 'impartida',
  ...over,
});

const grade = (over: Partial<Grade>): Grade =>
  ({
    studentId: 's1',
    number: 1,
    name: 'Estudiante Uno',
    score: null,
    criterionLevels: null,
    comment: '',
    activityId: randomUUID(),
    title: 'Actividad',
    date: '2026-11-10',
    category: 'exam',
    maxPoints: 10,
    included: true,
    rubric: [],
    indicatorPoints: [],
    scoringMode: 'points',
    competency: null,
    sequenceCode: '',
    evidence: '',
    instrument: '',
    purpose: '',
    ...over,
  }) as Grade;

test('la nota del perfil usa el acumulado del plan y distingue en proceso de completo', () => {
  assert.deepEqual(periodGrade(baseReport(), false), {
    value: 'Pendiente',
    detail: 'Todavía no hay notas en este período.',
    inProgress: true,
  });
  const inProgress = periodGrade(baseReport({ provisionalTotal: 42.5, total: null }), false);
  assert.equal(inProgress.value, '42.5 / 100');
  assert.equal(inProgress.inProgress, true);
  assert.match(inProgress.detail, /en proceso/);
  const done = periodGrade(baseReport({ provisionalTotal: 88, total: 88 }), false);
  assert.equal(done.value, '88 / 100');
  assert.equal(done.inProgress, false);
  assert.match(done.detail, /completo/);
});

test('la nota del perfil respeta el perfil de evaluación, el libro en cuatro partes y la captura directa', () => {
  const withProfile = baseReport({
    provisionalTotal: 50,
    profileGrade: {
      method: 'points_sum',
      score: 91,
      provisional: true,
      label: 'A',
      passing: true,
    },
  });
  assert.equal(periodGrade(withProfile, true).value, 'A');
  assert.match(periodGrade(withProfile, true).detail, /91 \/ 100 · provisional/);
  // Si el perfil no cambia la nota, se muestra el acumulado del plan.
  assert.equal(periodGrade(withProfile, false).value, '50 / 100');

  const parts = baseReport({
    parts: [{ number: 1, label: 'Parte 1', points: 20 }] as StudentReport['parts'],
    provisionalTotal: 20,
    total: null,
  });
  assert.match(periodGrade(parts, false).detail, /cuatro partes · en proceso/);

  const direct = baseReport({
    directEvaluationMode: 'exclusive',
    directEvaluation: {
      columns: [],
      scores: {},
      plannedPoints: 100,
      pending: 0,
      accumulated: 77,
      total: 77,
    },
    provisionalTotal: 10,
  });
  assert.equal(periodGrade(direct, false).value, '77 / 100');
  assert.match(periodGrade(direct, false).detail, /directa del período · completo/);
});

test('las anotaciones muestran faltas, tardanzas y comentarios de clases impartidas, recientes primero', () => {
  const events = attendanceEvents([
    entry({ date: '2026-11-03', status: 'A' }),
    entry({ date: '2026-11-04', status: 'P' }),
    entry({ date: '2026-11-05', status: 'P', comment: 'Trajo la tarea corregida' }),
    entry({ date: '2026-11-06', status: 'T', block: 2 }),
    entry({ date: '2026-11-06', status: 'E', block: 1 }),
    entry({ date: '2026-11-07', status: 'A', sessionStatus: 'no_impartida' }),
    entry({ date: '2026-11-08', status: null, comment: '   ' }),
  ]);
  assert.deepEqual(
    events.map((event) => `${event.date} B${event.block} ${event.statusLabel ?? '-'}`),
    [
      '2026-11-06 B2 Tardanza',
      '2026-11-06 B1 Excusa',
      '2026-11-05 B1 Presente',
      '2026-11-03 B1 Ausente',
    ],
  );
});

test('las actividades calificadas excluyen las pendientes y van de la más reciente a la más antigua', () => {
  const list = gradedActivities([
    grade({ title: 'Examen', date: '2026-11-02', score: 8 }),
    grade({ title: 'Práctica', date: '2026-11-09', score: null }),
    grade({ title: 'Proyecto', date: '2026-11-12', score: 0 }),
  ]);
  assert.deepEqual(
    list.map((item) => item.title),
    ['Proyecto', 'Examen'],
  );
});

test('el identificador creado al importar desde Excel se reconoce y la matrícula real no', () => {
  assert.equal(isGeneratedStudentId('workbook-5A-df5f2003b55fd59cbaaa2512'), true);
  assert.equal(isGeneratedStudentId('workbook-1RO-SEC-0123456789abcdef01234567'), true);
  for (const real of ['E-1', '20231234', '5A-01', 'workbook', 'workbook-5A-corto', 'MAT-2026-015'])
    assert.equal(isGeneratedStudentId(real), false, real);
});

test('anterior y siguiente siguen el número de lista', () => {
  const students = [
    { id: 'c', number: 3 },
    { id: 'a', number: 1 },
    { id: 'b', number: 2 },
  ];
  assert.deepEqual(neighbours(students, 'a'), {
    previous: null,
    next: { id: 'b', number: 2 },
    position: 1,
    total: 3,
  });
  assert.deepEqual(neighbours(students, 'c').previous, { id: 'b', number: 2 });
  assert.equal(neighbours(students, 'c').next, null);
});

const root = path.resolve('.local'),
  directory = path.join(root, `student-profile-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-11-20' });
});
after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('student-profile-'));
  await rm(resolved, { recursive: true, force: true });
});

test('el informe del perfil se puede pedir por período sin cambiar el período activo', async () => {
  const owner = 'student-profile-teacher';
  const boot = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: '7P',
    name: 'Perfil',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [student] = await service.importRoster(owner, course.id, [
    { externalId: 'perfil-1', number: 1, name: 'Estudiante Perfil' },
  ]);
  assert.ok(boot.plans.length >= 1);
  for (const plan of boot.plans) {
    const report = await service.report(owner, course.id, student!.id, plan.period);
    assert.equal(report.plan.period, plan.period);
    assert.equal(report.student.id, student!.id);
  }
  const current = await service.report(owner, course.id, student!.id);
  assert.equal(current.plan.period, boot.plan.period);
  assert.equal((await service.bootstrap(owner)).plan.period, boot.plan.period);
  await assert.rejects(
    service.report(owner, course.id, student!.id, 'P9'),
    (error: Error & { status?: number }) => error.status === 404,
  );
});

test('alerta temprana explica motivos, fortalezas, focos de mejora y respeta privacidad de bitácora', () => {
  const atRiskReport = baseReport({
    provisionalTotal: 62,
    total: 62,
    attendance: {
      present: 6,
      absent: 3,
      late: 3,
      excused: 0,
      pending: 0,
      sessions: 12,
      percent: 66.7,
    },
    grades: [
      grade({ title: 'Examen 1', score: 12, maxPoints: 20 }),
      grade({ title: 'Tarea 1', score: null }),
      grade({ title: 'Tarea 2', score: null }),
      grade({ title: 'Proyecto', score: null }),
    ],
    competencies: [
      {
        key: 'comunicativa',
        label: 'Competencia comunicativa',
        points: 18,
        possible: 20,
        percentage: 90,
        graded: 2,
        pending: 0,
      },
      {
        key: 'resolucion',
        label: 'Resolución de problemas',
        points: 10,
        possible: 20,
        percentage: 50,
        graded: 2,
        pending: 0,
      },
    ],
  });

  const assessment = studentRiskAssessment(atRiskReport, {
    passingScore: 70,
    useProfileGrade: false,
    previousPeriodScore: 80,
  });
  assert.equal(assessment.level, 'apoyo_prioritario');
  assert.ok(assessment.reasons.some((r) => r.includes('por debajo del mínimo')));
  assert.ok(assessment.reasons.some((r) => r.includes('Asistencia crítica')));
  assert.ok(assessment.reasons.some((r) => r.includes('tardanzas')));
  assert.ok(assessment.reasons.some((r) => r.includes('Descenso')));
  assert.ok(assessment.strengths.some((s) => s.includes('Competencia comunicativa')));
  assert.ok(assessment.focusAreas.some((f) => f.includes('Resolución de problemas')));

  const radar = studentRadarData(
    atRiskReport,
    false,
    computeCourseBenchmark([atRiskReport], false),
  );
  assert.equal(radar.length, 6);
  assert.equal(radar[0]?.axis, 'Rendimiento');
  assert.equal(radar[0]?.student, 62);
  assert.equal(radar[0]?.course, 62);

  const heat = attendanceHeatmap([
    entry({ date: '2026-11-12', block: 1, status: 'T' }),
    entry({ date: '2026-11-10', block: 1, status: 'P' }),
    entry({ date: '2026-11-11', block: 1, status: 'A', sessionStatus: 'no_impartida' }),
  ]);
  assert.deepEqual(
    heat.map((c) => `${c.date}:${c.status}`),
    ['2026-11-10:P', '2026-11-12:T'],
  );

  const sampleFollowups: StudentFollowup[] = [
    {
      id: '1',
      courseId: 'c1',
      studentId: 's1',
      period: 'P2',
      entryDate: '2026-11-15',
      kind: 'nota_docente',
      visibility: 'docente',
      title: 'Nota privada',
      notes: 'Solo mía',
      goal: '',
      action: '',
      reviewDate: null,
      outcome: '',
      resolved: false,
      createdAt: '',
      updatedAt: '',
    },
    {
      id: '2',
      courseId: 'c1',
      studentId: 's1',
      period: 'P2',
      entryDate: '2026-11-16',
      kind: 'acuerdo',
      visibility: 'padres',
      title: 'Acuerdo familiar',
      notes: 'Repasar lectura',
      goal: 'Practicar lectura con fluidez',
      action: 'Lectura breve en familia tres veces por semana',
      reviewDate: '2026-11-23',
      outcome: '',
      resolved: false,
      createdAt: '',
      updatedAt: '',
    },
    {
      id: '3',
      courseId: 'c1',
      studentId: 's1',
      period: 'P2',
      entryDate: '2026-11-17',
      kind: 'orientacion',
      visibility: 'direccion',
      title: 'Informe a dirección',
      notes: 'Seguimiento',
      goal: '',
      action: '',
      reviewDate: null,
      outcome: '',
      resolved: false,
      createdAt: '',
      updatedAt: '',
    },
    {
      id: '4',
      courseId: 'c1',
      studentId: 's1',
      period: 'P2',
      entryDate: '2026-11-18',
      kind: 'plan_refuerzo',
      visibility: 'todos',
      title: 'Plan de refuerzo',
      notes: 'Compartido',
      goal: 'Completar ejercicios de fracciones',
      action: 'Práctica guiada semanal',
      reviewDate: '2026-11-25',
      outcome: 'Resolvió correctamente los ejercicios',
      resolved: true,
      createdAt: '',
      updatedAt: '',
    },
  ];
  assert.equal(filterFollowupsForAudience(sampleFollowups, 'docente').length, 4);
  assert.deepEqual(
    filterFollowupsForAudience(sampleFollowups, 'padres').map((item) => item.id),
    ['2', '4'],
  );
  assert.deepEqual(
    filterFollowupsForAudience(sampleFollowups, 'direccion').map((item) => item.id),
    ['3', '4'],
  );
});

test('bitácora de seguimiento, benchmark de curso, reporte ejecutivo y PDFs funcionan de extremo a extremo', async () => {
  const owner = 'student-profile-360-teacher';
  const boot = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: '6B',
    name: 'Sexto B',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [s1, s2] = await service.importRoster(owner, course.id, [
    { externalId: 'e-1', number: 1, name: 'Ana Morales' },
    { externalId: 'e-2', number: 2, name: 'Carlos Núñez' },
  ]);

  const savedPrivate = await service.saveStudentFollowup(owner, {
    courseId: course.id,
    studentId: s1!.id,
    period: boot.plan.period,
    entryDate: '2026-11-18',
    kind: 'nota_docente',
    visibility: 'docente',
    title: 'Observación interna',
    notes: 'Revisar cuaderno el lunes',
  });
  const savedFamily = await service.saveStudentFollowup(owner, {
    courseId: course.id,
    studentId: s1!.id,
    period: boot.plan.period,
    entryDate: '2026-11-19',
    kind: 'reunion_padres',
    visibility: 'todos',
    title: 'Reunión con la familia',
    notes: 'Acordamos práctica semanal de 20 minutos.',
    goal: 'Mejorar fluidez lectora',
    action: 'Practicar 20 minutos cada semana',
    reviewDate: '2026-11-26',
  });
  const list = await service.studentFollowups(owner, course.id, s1!.id);
  assert.equal(list.length, 2);
  assert.equal(list[0]?.id, savedFamily.id);

  const updated = await service.saveStudentFollowup(owner, {
    id: savedPrivate.id,
    courseId: course.id,
    studentId: s1!.id,
    period: boot.plan.period,
    entryDate: '2026-11-18',
    kind: 'nota_docente',
    visibility: 'docente',
    title: 'Observación interna actualizada',
    notes: 'Ya revisado',
    resolved: true,
    outcome: 'Se revisó el cuaderno y completó las actividades.',
  });
  assert.equal(updated.resolved, true);
  assert.equal(updated.outcome, 'Se revisó el cuaderno y completó las actividades.');
  await assert.rejects(
    service.saveStudentFollowup(owner, {
      courseId: course.id,
      studentId: s1!.id,
      period: boot.plan.period,
      entryDate: '2026-11-20',
      kind: 'plan_refuerzo',
      visibility: 'docente',
      title: 'Plan sin estructura',
    }),
    /objetivo, una acción y una fecha de revisión/,
  );

  const withBenchmark = await service.report(owner, course.id, s1!.id, boot.plan.period, {
    includeBenchmark: true,
  });
  assert.equal(withBenchmark.courseBenchmark?.studentCount, 2);

  const executive = await service.courseExecutiveReport(owner, course.id, boot.plan.period);
  assert.equal(executive.course.code, '6B');
  assert.equal(executive.summary.activeStudents, 2);
  assert.equal(executive.students.length, 2);
  const anaRow = executive.students.find((row) => row.student.id === s1!.id);
  assert.equal(anaRow?.directionFollowups, 1);

  const executiveAnnual = await service.courseExecutiveReport(owner, course.id, 'ANUAL');
  assert.equal(executiveAnnual.period, 'ANUAL');
  assert.equal(executiveAnnual.students.length, 2);

  const failingFollowupDb: DBAdapter = {
    query: async <T>(sql: string, params?: unknown[]) => {
      if (sql.includes('FROM student_followups') && sql.includes('GROUP BY student_id'))
        throw new Error('fallo simulado al leer seguimientos');
      return db.query<T>(sql, params);
    },
    exec: (sql) => db.exec(sql),
    transaction: (work) => db.transaction(work),
    close: () => db.close(),
  };
  const failingFollowupService = new RegistroService(failingFollowupDb);
  await assert.rejects(
    failingFollowupService.courseExecutiveReport(owner, course.id, boot.plan.period),
    /fallo simulado al leer seguimientos/,
  );

  // Verify PDF generation produces valid PDF binaries
  const familyPdf = await buildStudentFamilyPdf({
    report: withBenchmark,
    periodEvolution: [{ period: boot.plan.period, score: 86, attendance: 95 }],
    followups: list,
    teacherProfile: boot.teacherProfile,
    useProfileGrade: false,
    passingScore: 70,
  });
  assert.equal(new TextDecoder().decode(familyPdf.slice(0, 5)), '%PDF-');

  const finalPdf = await buildCourseFinalPdf({
    executive,
    teacherProfile: boot.teacherProfile,
  });
  assert.equal(new TextDecoder().decode(finalPdf.slice(0, 5)), '%PDF-');

  const removed = await service.deleteStudentFollowup(owner, savedPrivate.id);
  assert.equal(removed.deleted, true);
  assert.equal((await service.studentFollowups(owner, course.id, s1!.id)).length, 1);
  assert.ok(s2);

  // Every change to the follow-up log stays in the history, like the rest of the register.
  const history = (await service.audit(owner)).filter((entry) =>
    entry.operation.startsWith('student-followup.'),
  );
  assert.deepEqual(history.map((entry) => entry.operation).sort(), [
    'student-followup.created',
    'student-followup.created',
    'student-followup.deleted',
    'student-followup.updated',
  ]);
  const updateEntry = history.find((entry) => entry.operation === 'student-followup.updated');
  assert.equal((updateEntry?.before as { title?: string } | null)?.title, 'Observación interna');
  assert.equal(
    (updateEntry?.after as { title?: string } | null)?.title,
    'Observación interna actualizada',
  );
  const deleteEntry = history.find((entry) => entry.operation === 'student-followup.deleted');
  assert.equal(deleteEntry?.entityId, savedPrivate.id);
  assert.equal(deleteEntry?.after, null);

  // The downloadable backup keeps the follow-up log too.
  const exported = await service.exportData(owner);
  assert.deepEqual(
    exported.studentFollowups.map((row) => row.id),
    [savedFamily.id],
  );
  assert.equal(exported.studentFollowups[0]?.goal, 'Mejorar fluidez lectora');
});

test('el tablero de revisiones incluye vencidas y los próximos 14 días, no resueltas ni ajenas', async () => {
  const owner = 'student-profile-reminder-dashboard';
  const boot = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: '5R',
    name: 'Quinto R',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [student] = await service.importRoster(owner, course.id, [
    { externalId: 'reminder-1', number: 1, name: 'Estudiante Seguimiento' },
  ]);
  assert.ok(student);
  const save = (title: string, reviewDate: string, resolved = false) =>
    service.saveStudentFollowup(owner, {
      courseId: course.id,
      studentId: student.id,
      period: boot.plan.period,
      entryDate: '2026-11-18',
      kind: 'plan_refuerzo',
      visibility: 'docente',
      title,
      goal: 'Practicar lectura',
      action: 'Lectura guiada',
      reviewDate,
      resolved,
      outcome: resolved ? 'Revisión completada.' : '',
    });

  const overdue = await save('Vencida', '2026-11-19');
  const today = await save('Para hoy', '2026-11-20');
  const upcoming = await save('Dentro de 14 días', '2026-12-04');
  await save('Fuera de ventana', '2026-12-05');
  await save('Ya resuelta', '2026-11-19', true);

  const reminders = await service.teacherFollowupReminders(owner);
  assert.deepEqual(
    reminders.map((item) => item.id),
    [overdue.id, today.id, upcoming.id],
  );
  assert.equal(reminders[0]?.studentName, 'Estudiante Seguimiento');
  assert.equal(reminders[0]?.courseCode, '5R');
  assert.deepEqual(await service.teacherFollowupReminders('another-reminder-owner'), []);
});
