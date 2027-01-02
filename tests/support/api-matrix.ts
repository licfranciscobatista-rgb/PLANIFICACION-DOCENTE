import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { acceptHandover, createHandover } from '../../src/lib/course-handover';
import type { DBAdapter } from '../../src/lib/db';
import { createQuickGradeBatch } from '../../src/lib/quick-grades';
import type { RegistroService } from '../../src/lib/service';

/** Texto que solo aparece en los datos de la otra cuenta. */
export const FOREIGN_MARK = 'ZAFIRO-AJENO';

const LEVELS = ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'].map((label, points) => ({
  label,
  points,
  description: `Descriptor ${label}`,
}));

/** Un registro con al menos un ejemplar de cada cosa que la API identifica por su ID. */
export async function dataset(db: DBAdapter, service: RegistroService, owner: string, tag: string) {
  const boot = await service.bootstrap(owner);
  await service.saveCurriculumSequence(owner, {
    source: 'manual',
    sourceName: `Secuencia ${tag}`,
    sourceText: '',
    reviewed: true,
    activities: [
      {
        id: 'tema-1',
        code: '1.1',
        theme: 'Números',
        title: `Tema ${tag}`,
        lessonType: null,
        description: '',
        evidence: '',
        indicatorIds: ['ind-1'],
      },
    ],
    indicators: [
      { id: 'ind-1', code: 'IL1', label: `Indicador ${tag}`, competency: 'logico_matematica' },
    ],
  });
  let number = 0;
  const course = async (level = true) => {
    const code = `${tag.slice(0, 5)}${++number}`.replace(/[^A-Za-z0-9]/g, '');
    const created = await service.createCourse(owner, {
      code,
      name: `Curso ${tag} ${number}`,
      ...(level
        ? { educationLevel: 'secundaria_c2_academica', gradeLevel: '5.º', subject: 'Matemática' }
        : { preloadCompetencies: false }),
      section: 'A',
      startDate: boot.plan.startDate,
      endDate: boot.plan.endDate,
    });
    const students = level
      ? await service.importRoster(owner, created.id, [
          { externalId: `${tag}-${number}-1`, number: 1, name: `Ana ${tag}` },
          { externalId: `${tag}-${number}-2`, number: 2, name: `Luis ${tag}` },
        ])
      : [];
    return { ...created, students };
  };
  const activity = (courseId: string, title: string, maxPoints = 10) =>
    service.createActivity(owner, {
      requestId: randomUUID(),
      courseId,
      period: 'P2',
      category: 'exam',
      title: `${title} ${tag}`,
      date: '2026-11-10',
      maxPoints,
      scoringMode: 'points',
      activeForGrading: true,
    });
  const main = await course();
  const [closed, archived, spare] = [await course(), await course(), await course()];
  const empty = await course(false);
  // Un curso que admite todas las formas de captura rápida.
  await db.query(
    `UPDATE courses SET evaluation_profile=jsonb_set(evaluation_profile,'{quickCapture}',
       (SELECT jsonb_object_agg(key,true) FROM jsonb_object_keys(evaluation_profile->'quickCapture') AS key))
     WHERE id=$1`,
    [main.id],
  );
  const marks = {
    requestId: randomUUID(),
    courseId: main.id,
    date: '2026-11-10',
    block: 2,
    revision: 0,
    lessonType: 'teoria' as const,
    rows: main.students.map((student) => ({ studentId: student.id, status: 'P' as const })),
  };
  await service.saveAttendance(owner, marks);
  const [graded, idle, instrument] = [
    await activity(main.id, 'Examen'),
    await activity(main.id, 'Sin notas'),
    await activity(main.id, 'Instrumento'),
  ];
  const followup = await service.saveStudentFollowup(owner, {
    courseId: main.id,
    studentId: main.students[0]!.id,
    period: 'P2',
    entryDate: '2026-11-18',
    kind: 'nota_docente',
    visibility: 'docente',
    title: `Bitácora ${tag}`,
    notes: tag,
  });
  const message = await service.saveFamilyMessage(owner, {
    courseId: main.id,
    studentId: main.students[0]!.id,
    category: 'aviso',
    subject: `Mensaje ${tag}`,
    body: tag,
    status: 'borrador',
    channel: '',
  });
  const resource = await service.saveTeachingResource(owner, {
    courseId: main.id,
    title: `Recurso ${tag}`,
    url: 'https://ejemplo.do/',
    kind: 'enlace',
  });
  const criterion = await service.saveEvaluationCriterion(owner, {
    label: `Criterio ${tag}`,
    levels: LEVELS,
  });
  const coursePlan = await service.saveCourseSequencePlan(owner, {
    requestId: randomUUID(),
    courseId: main.id,
    sequenceActivityId: 'tema-1',
    startDate: '2026-11-09',
    endDate: '2026-11-13',
    assessmentPeriod: 'P2',
    assessmentCategory: 'exam',
    assessmentMethod: 'points',
    assessmentFormat: 'Prueba',
  });
  const batch = async (columns: { label: string; maxPoints: number }[], period = 'P2') =>
    (await createQuickGradeBatch(db, owner, { courseId: main.id, period, columns })).batches.find(
      (item) => item.columns[0]!.label === columns[0]!.label,
    )!;
  const quick = await batch([{ label: `Rápida ${tag}`, maxPoints: 10 }]);
  const parts = await batch([
    { label: `Primera ${tag}`, maxPoints: 25 },
    { label: `Segunda ${tag}`, maxPoints: 25 },
  ]);
  const sheetColumn = randomUUID();
  await service.savePeriodSheetPlan(owner, {
    period: 'P3',
    revision: 0,
    enabled: true,
    columns: [{ id: sheetColumn, label: `Cuadro ${tag}`, maxPoints: 100, date: null }],
  });
  const cut = { courseId: closed.id, period: 'P2', freeClose: true };
  const { previewHash } = await service.prepareClosing(owner, cut, false);
  const acta = await service.generateClosingArchive(owner, { ...cut, previewHash });
  await service.archiveCourse(owner, { courseId: archived.id, archived: true });
  // Entregas a otro docente: una por crear, una en espera y una ya recibida.
  const [transfer, leaving, delivered] = [await course(), await course(), await course()];
  await service.saveStudentFollowup(owner, {
    courseId: delivered.id,
    studentId: delivered.students[0]!.id,
    period: 'P2',
    entryDate: '2026-11-18',
    kind: 'nota_docente',
    visibility: 'docente',
    title: `Privada ${tag}`,
    notes: tag,
  });
  const receiver = { id: `${owner}-relevo`, name: 'Relevo', email: `${owner}@relevo.do` };
  const handOver = (courseId: string) =>
    createHandover(
      db,
      service,
      owner,
      { id: owner, name: '', email: '' },
      { courseId, email: receiver.email, reason: `Reasignación ${tag}` },
    );
  const waiting = await handOver(leaving.id);
  const done = await handOver(delivered.id);
  await service.bootstrap(receiver.id);
  await acceptHandover(db, service, receiver, { code: done.code });
  return {
    owner,
    tag,
    boot,
    main,
    closed,
    archived,
    spare,
    empty,
    graded,
    idle,
    instrument,
    followup,
    message,
    resource,
    criterion,
    coursePlan,
    quick,
    parts,
    sheetColumn,
    acta,
    transfer,
    waiting,
    done,
    competencies: (await service.specificCompetencies(owner, db, main.id)).map(
      ({ id, code, label }) => ({ id, code, label }),
    ),
  };
}
export type Dataset = Awaited<ReturnType<typeof dataset>>;

/** Lee la revisión actual para que ningún rechazo se deba a una versión vieja. */
const revisionOf = async (db: DBAdapter, table: string, id: string, column = 'revision') =>
  Number(
    (await db.query<{ value: number }>(`SELECT ${column} AS value FROM ${table} WHERE id=$1`, [id]))
      .rows[0]?.value ?? 0,
  );

const recovery = {
  rp1: null,
  rp2: 80,
  rp3: null,
  rp4: null,
  completivoExam: null,
  extraordinarioExam: null,
  notes: '',
};

/**
 * Acciones que con lo propio pasan todas las comprobaciones y se detienen en la última, porque el año
 * de estos datos no está completo. El caso que sí guarda está en `near-passing.test.ts`.
 */
export const EXPECTED_CONFLICT: Record<string, string> = {
  'decide-final-grade': 'FINAL_GRADE_CHANGED',
};

/**
 * Una entrada válida por cada acción que recibe el ID de algo. `d` es el dueño de esos ID y `me`,
 * quien envía la solicitud: con `d === me` la acción debe funcionar; con otro dueño, rechazarse.
 */
export function posts(db: DBAdapter, d: Dataset, me: Dataset): Record<string, () => unknown> {
  const [ana, luis] = d.main.students;
  const rows = d.main.students;
  const courseId = d.main.id;
  const session = async () =>
    (
      await db.query<{ revision: number; assessment_revision: number }>(
        "SELECT revision,assessment_revision FROM class_sessions WHERE course_id=$1 AND session_date='2026-11-10' AND block=2",
        [courseId],
      )
    ).rows[0];
  const quick = async (batch: Dataset['quick']) => ({
    batchId: batch.id,
    revision: await revisionOf(db, 'quick_grade_batches', batch.id),
  });
  return {
    attendance: () => ({
      requestId: randomUUID(),
      courseId,
      date: '2026-11-12',
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: rows.map((student) => ({ studentId: student.id, status: 'P' })),
    }),
    'daily-assessment': async () => ({
      requestId: randomUUID(),
      courseId,
      date: '2026-11-10',
      block: 2,
      revision: Number((await session())?.revision ?? 0),
      assessmentRevision: Number((await session())?.assessment_revision ?? 0),
      rows: rows.map((student) => ({
        studentId: student.id,
        participation: 5,
        behavior: 5,
        discipline: 5,
      })),
    }),
    grades: async () => ({
      requestId: randomUUID(),
      activityId: d.graded.id,
      revision: await revisionOf(db, 'activities', d.graded.id),
      rows: rows.map((student) => ({ studentId: student.id, score: 7 })),
    }),
    'save-recoveries': () => ({ courseId, rows: [{ studentId: ana!.id, ...recovery }] }),
    'decide-final-grade': () => ({
      courseId,
      studentId: ana!.id,
      stage: 'CF',
      exact: 69.5,
      choice: 'raised',
    }),
    activity: () => ({
      requestId: randomUUID(),
      courseId,
      period: 'P2',
      category: 'exam',
      title: 'Nueva',
      date: '2026-11-11',
      maxPoints: 10,
      scoringMode: 'points',
    }),
    'shared-activity': () => ({
      courseIds: [courseId, d.spare.id],
      activity: {
        requestId: randomUUID(),
        period: 'P2',
        category: 'exam',
        title: 'Compartida',
        date: '2026-11-11',
        maxPoints: 10,
        scoringMode: 'points',
      },
    }),
    'configure-activity': async () => ({
      requestId: randomUUID(),
      activityId: d.instrument.id,
      revision: await revisionOf(db, 'activities', d.instrument.id),
      scoringMode: 'points',
      instrument: 'Puntaje directo',
      indicatorPoints: [],
      rubric: [],
    }),
    'activity-grading-state': async () => ({
      requestId: randomUUID(),
      activityId: d.idle.id,
      revision: await revisionOf(db, 'activities', d.idle.id),
      // Siempre lo contrario de lo guardado, para que sea un cambio de verdad.
      active: !(await revisionOf(db, 'activities', d.idle.id, 'active_for_grading::int')),
    }),
    'postpone-activity': () => ({
      activityId: d.graded.id,
      newDate: '2026-11-17',
      reason: 'Lluvia',
    }),
    criterion: () => ({ id: d.criterion.id, label: `Criterio ${me.tag} editado`, levels: LEVELS }),
    course: () => ({
      code: 'COPIA',
      name: 'Copia de lista',
      startDate: me.boot.plan.startDate,
      endDate: me.boot.plan.endDate,
      copyRosterFromCourseId: courseId,
    }),
    'course-update': () => ({
      courseId,
      name: `Renombrado ${me.tag}`,
      educationLevel: 'secundaria_c2_academica',
      gradeLevel: '5.º',
      section: 'B',
      subject: 'Matemática',
      evaluationProfile: null,
    }),
    'configure-course': () => ({
      courseId: d.spare.id,
      educationLevel: 'primaria_c2',
      gradeLevel: '5.º',
      section: 'C',
      subject: 'Matemática',
    }),
    'preview-closing': () => ({ courseId: d.spare.id, period: 'P2', freeClose: true }),
    'reopen-period': () => ({
      courseId: d.closed.id,
      period: 'P2',
      reason: 'Corregir una nota',
    }),
    'archive-course': () => ({ courseId: d.closed.id, archived: true }),
    'create-handover': () => ({
      courseId: d.transfer.id,
      email: 'otra.persona@escuela.do',
      reason: 'Reasignación',
    }),
    'cancel-handover': () => ({ id: d.waiting.id }),
    'use-own-rules': () => ({ courseId }),
    'generate-closing-archive': () => ({ courseId: d.archived.id, period: 'RESPALDO' }),
    'delete-course': () => ({ courseId: d.empty.id, confirmCode: d.empty.code }),
    'specific-competencies': () => ({
      courseId,
      items: d.competencies.map((item) => ({ ...item, label: `${item.label} (editada)` })),
    }),
    'activity-specific-competency': () => ({
      activityId: d.graded.id,
      specificCompetencyId: d.competencies[0]!.id,
    }),
    'teacher-timetable': async () => ({
      revision: Number(
        (
          await db.query<{ revision: number }>(
            'SELECT revision FROM teacher_timetables WHERE owner_id=$1',
            [me.owner],
          )
        ).rows[0]?.revision ?? 0,
      ),
      entries: [{ id: 'l1', weekday: 1, startTime: '08:00', endTime: '08:40', courseId, block: 1 }],
    }),
    'course-sequence-plan': async () => ({
      requestId: randomUUID(),
      id: d.coursePlan.id,
      revision: await revisionOf(db, 'course_sequence_plans', d.coursePlan.id),
      courseId,
      sequenceActivityId: 'tema-1',
      startDate: '2026-11-09',
      endDate: '2026-11-20',
      assessmentPeriod: 'P2',
      assessmentCategory: 'exam',
      assessmentMethod: 'points',
      assessmentFormat: 'Prueba',
    }),
    'archive-course-sequence-plan': async () => ({
      requestId: randomUUID(),
      id: d.coursePlan.id,
      courseId,
      revision: await revisionOf(db, 'course_sequence_plans', d.coursePlan.id),
    }),
    'manage-roster': async () => {
      const before = (
        await db.query('SELECT id,name,number FROM students WHERE course_id=$1', [d.spare.id])
      ).rows;
      return {
        courseId: d.spare.id,
        before,
        rows: before.map((row) => ({ ...row, name: `${me.tag} corregido` })),
      };
    },
    'period-sheet-grades': async () => ({
      period: 'P3',
      revision: Number(
        (
          await db.query<{ revision: number }>(
            "SELECT revision FROM period_score_plans WHERE owner_id=$1 AND period='P3'",
            [me.owner],
          )
        ).rows[0]?.revision ?? 0,
      ),
      courseId,
      rows: rows.map((student) => ({ studentId: student.id, scores: { [me.sheetColumn]: 50 } })),
    }),
    'period-sheet-cells': () => ({
      requestId: randomUUID(),
      courseId,
      period: 'P3',
      cells: rows.map((student) => ({
        studentId: student.id,
        columnId: me.sheetColumn,
        before: null,
        score: 50,
      })),
    }),
    'quick-grade-create': () => ({
      courseId,
      period: 'P2',
      columns: [{ label: 'Otra', maxPoints: 10 }],
    }),
    'quick-grade-save': async () => ({
      ...(await quick(d.quick)),
      rows: rows.map((student) => ({
        studentId: student.id,
        scores: { [d.quick.columns[0]!.id]: 6 },
      })),
    }),
    'quick-grade-cells': () => ({
      requestId: randomUUID(),
      courseId,
      period: 'P2',
      batchId: d.parts.id,
      cells: [{ studentId: luis!.id, columnId: d.parts.columns[0]!.id, before: null, score: 20 }],
    }),
    'quick-grade-save-student': () => ({
      courseId,
      period: 'P2',
      studentId: luis!.id,
      cells: [{ columnId: d.parts.columns[0]!.id, before: null, score: 20 }],
    }),
    'quick-grade-edit-column': async () => ({
      ...(await quick(d.quick)),
      columnId: d.quick.columns[0]!.id,
      label: 'Renglón corregido',
      maxPoints: 10,
    }),
    'quick-grade-assign': async () => ({
      ...(await quick(d.quick)),
      columnId: d.quick.columns[0]!.id,
      title: 'Asignada',
      category: 'exam',
      date: '2026-11-12',
    }),
    'quick-grade-link-parts': async () => quick(d.parts),
    'quick-grade-add-column': async () => ({
      ...(await quick(d.quick)),
      label: 'Extra',
      maxPoints: 5,
      partNumber: null,
    }),
    roster: () => ({
      courseId: d.spare.id,
      rows: [{ externalId: 'nuevo-1', number: 9, name: 'Nuevo ingreso' }],
    }),
    'save-student-followup': () => ({
      id: d.followup.id,
      courseId,
      studentId: ana!.id,
      period: 'P2',
      entryDate: '2026-11-19',
      kind: 'acuerdo',
      visibility: 'docente',
      title: 'Editada',
      notes: '',
    }),
    'register-intervention': () => ({
      requestId: randomUUID(),
      courseId,
      studentId: ana!.id,
      kind: 'citacion',
      date: '2026-11-25',
      time: '08:00',
      notes: 'Motivo',
      message: 'Mensaje',
    }),
    'save-family-message': () => ({
      id: d.message.id,
      courseId,
      studentId: ana!.id,
      category: 'aviso',
      subject: 'Editado',
      body: '',
      status: 'borrador',
      channel: '',
    }),
    'save-teaching-resource': () => ({
      id: d.resource.id,
      courseId,
      title: 'Editado',
      url: 'https://ejemplo.do/2',
      kind: 'enlace',
    }),
    'save-daily-window': () => ({ courseId, period: 'P2', from: null, to: '2026-11-15' }),
    'delete-family-message': () => ({ id: d.message.id }),
    'delete-teaching-resource': () => ({ id: d.resource.id }),
    'delete-student-followup': () => ({ id: d.followup.id }),
    'archive-criterion': () => ({ id: d.criterion.id }),
  };
}

/** Acciones que solo cambian datos generales de la propia cuenta: no reciben el ID de nada. */
export const OWN_ACCOUNT_ONLY = [
  'criteria-import',
  'start-school-year',
  'evaluation-profile',
  'evaluation-profile-preview',
  'teacher-profile',
  'period-sheet-plan',
  'curriculum-sequence',
  'sequence',
  'plan',
  'activate-plan',
];
/**
 * Dependen de algo que la persona ya tiene en sus manos: un documento
 * (tests/document-verifier.test.ts) o un código de entrega (tests/course-handover.test.ts).
 */
export const BY_CONTENT = ['verify-document', 'preview-handover', 'accept-handover'];
export const ADMIN_ONLY = ['find-accounts', 'set-account-plan', 'admin-accounts'];

/** Algo mío mezclado con algo de otra cuenta en la misma solicitud. */
export function mixtures(db: DBAdapter, mine: Dataset, other: Dataset) {
  const own = posts(db, mine, mine);
  const base = async (action: string) => (await own[action]!()) as Record<string, unknown>;
  const [stranger] = other.main.students;
  const cases: [string, string, () => Promise<unknown>][] = [
    [
      'attendance',
      'estudiante ajeno',
      async () => ({
        ...(await base('attendance')),
        rows: [{ studentId: stranger!.id, status: 'P' }],
      }),
    ],
    [
      'grades',
      'estudiante ajeno',
      async () => ({ ...(await base('grades')), rows: [{ studentId: stranger!.id, score: 5 }] }),
    ],
    [
      'save-recoveries',
      'estudiante ajeno',
      async () => ({
        ...(await base('save-recoveries')),
        rows: [{ studentId: stranger!.id, ...recovery }],
      }),
    ],
    [
      'decide-final-grade',
      'estudiante ajeno',
      async () => ({ ...(await base('decide-final-grade')), studentId: stranger!.id }),
    ],
    [
      'save-student-followup',
      'estudiante ajeno',
      async () => ({
        ...(await base('save-student-followup')),
        id: undefined,
        studentId: stranger!.id,
      }),
    ],
    [
      'register-intervention',
      'estudiante ajeno',
      async () => ({ ...(await base('register-intervention')), studentId: stranger!.id }),
    ],
    [
      'save-family-message',
      'estudiante ajeno',
      async () => ({
        ...(await base('save-family-message')),
        id: undefined,
        studentId: stranger!.id,
      }),
    ],
    [
      'period-sheet-grades',
      'estudiante ajeno',
      async () => ({
        ...(await base('period-sheet-grades')),
        rows: [{ studentId: stranger!.id, scores: { [mine.sheetColumn]: 5 } }],
      }),
    ],
    [
      'period-sheet-cells',
      'estudiante ajeno',
      async () => ({
        ...(await base('period-sheet-cells')),
        cells: [{ studentId: stranger!.id, columnId: mine.sheetColumn, before: null, score: 5 }],
      }),
    ],
    [
      'quick-grade-cells',
      'estudiante ajeno',
      async () => ({
        ...(await base('quick-grade-cells')),
        cells: [
          {
            studentId: stranger!.id,
            columnId: mine.parts.columns[0]!.id,
            before: null,
            score: 1,
          },
        ],
      }),
    ],
    [
      'quick-grade-cells',
      'columna ajena',
      async () => {
        const input = (await base('quick-grade-cells')) as { cells: object[] };
        return {
          ...input,
          cells: [{ ...input.cells[0], columnId: other.parts.columns[0]!.id }],
        };
      },
    ],
    [
      'quick-grade-save-student',
      'columna ajena',
      async () => ({
        ...(await base('quick-grade-save-student')),
        cells: [{ columnId: other.parts.columns[0]!.id, before: null, score: 1 }],
      }),
    ],
    [
      'quick-grade-assign',
      'actividad ajena',
      async () => ({
        ...(await base('quick-grade-assign')),
        title: undefined,
        category: undefined,
        date: undefined,
        activityId: other.idle.id,
      }),
    ],
    [
      'shared-activity',
      'un curso ajeno entre los propios',
      async () => ({
        ...(await base('shared-activity')),
        courseIds: [mine.main.id, other.main.id],
      }),
    ],
    [
      'configure-activity',
      'aplicar a una actividad ajena',
      async () => ({
        ...(await base('configure-activity')),
        applyToActivityIds: [other.instrument.id],
      }),
    ],
    [
      'activity',
      'plan de clase ajeno',
      async () => ({
        ...(await base('activity')),
        coursePlanId: other.coursePlan.id,
        sequenceActivityId: 'tema-1',
      }),
    ],
    [
      'activity-specific-competency',
      'competencia ajena',
      async () => ({
        activityId: mine.graded.id,
        specificCompetencyId: other.competencies[0]!.id,
      }),
    ],
    [
      'specific-competencies',
      'competencia ajena',
      async () => ({
        courseId: mine.main.id,
        items: [...mine.competencies, { ...other.competencies[0]!, code: 'ZZ' }],
      }),
    ],
    [
      'delete-course',
      'respaldo ajeno',
      async () => ({
        courseId: mine.main.id,
        confirmCode: mine.main.code,
        backupId: other.acta.id,
      }),
    ],
  ];
  return cases;
}

export const reads = (d: Dataset) =>
  new URLSearchParams({
    courseId: d.main.id,
    studentId: d.main.students[0]!.id,
    activityId: d.graded.id,
    id: d.acta.id,
    handoverId: d.done.id,
    period: 'P2',
    date: '2026-11-10',
    block: '2',
  });

/** Las acciones que la ruta atiende de verdad, leídas de su código. */
export async function declaredActions() {
  const source = await readFile('src/app/api/registro/route.ts', 'utf8');
  const [get, post] = source.split('export async function POST');
  const names = (text: string) => [...text.matchAll(/case '([a-z-]+)'/g)].map((match) => match[1]!);
  return { get: names(get!), post: names(post!) };
}

/** Todas las filas de una cuenta, en cualquier tabla que tenga dueño. */
export async function dump(db: DBAdapter, owner: string) {
  const tables = (
    await db.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.columns WHERE table_schema='public' AND column_name='owner_id' ORDER BY 1",
    )
  ).rows.map((row) => row.name);
  const result: Record<string, string[]> = {};
  for (const table of tables)
    result[table] = (
      await db.query<{ row: string }>(
        `SELECT to_jsonb(t)::text AS row FROM ${table} t WHERE owner_id=$1 ORDER BY 1`,
        [owner],
      )
    ).rows.map((row) => row.row);
  return result;
}
