import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { isActivityEvaluationReady } from '../src/lib/evaluation-readiness';
import {
  createQuickGradeBatch,
  resolveQuickGradeColumn,
  saveQuickGradeScores,
} from '../src/lib/quick-grades';

const root = path.resolve('.local'),
  directory = path.join(root, `grading-integrity-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
const owner = 'grading-integrity-teacher';
before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-11-20' });
});
after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('grading-integrity-'));
  await rm(resolved, { recursive: true, force: true });
});

test('quitar y volver a incluir una actividad sin configurar no la deja lista para calificar', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '8R',
    name: 'Preparación',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const activity = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period,
    category: 'sequence',
    title: 'Sin configurar',
    date: plan.startDate,
    maxPoints: 10,
  });
  assert.equal(
    isActivityEvaluationReady(activity),
    false,
    'una actividad recién creada sin método no está lista',
  );
  const removed = await service.setActivityGradingState(owner, {
    requestId: randomUUID(),
    activityId: activity.id,
    revision: activity.revision,
    active: false,
  });
  assert.ok(removed.revision > activity.revision);
  assert.equal(
    isActivityEvaluationReady(removed),
    false,
    'cambiar la inclusión no configura la actividad',
  );
  await assert.rejects(
    service.setActivityGradingState(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: removed.revision,
      active: true,
    }),
    /Configura primero/,
  );
  const [configured] = await service.configureActivityEvaluation(owner, {
    requestId: randomUUID(),
    activityId: activity.id,
    revision: removed.revision,
    scoringMode: 'points',
    instrument: 'Lista de cotejo',
    indicatorPoints: [],
    rubric: [],
  });
  assert.equal(configured!.evaluationConfigured, true);
  assert.equal(
    isActivityEvaluationReady(configured!),
    true,
    'guardar el método la deja lista aunque el instrumento no sea «Puntaje directo»',
  );
});

test('asignar una columna de captura directa a una actividad existente sube su versión y queda auditado', async () => {
  const plan = (await service.bootstrap(owner)).plan;
  const period = plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '8Q',
    name: 'Captura',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const students = await service.importRoster(owner, course.id, [
    { externalId: 'one', number: 1, name: 'Estudiante Uno' },
    { externalId: 'two', number: 2, name: 'Estudiante Dos' },
  ]);
  const activity = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period,
    category: 'exam',
    title: 'Examen preparado',
    date: plan.startDate,
    maxPoints: 10,
    scoringMode: 'points',
    instrument: 'Puntaje directo',
  });
  const openedElsewhere = await service.grades(owner, activity.id);
  const sheet = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    columns: [{ label: 'Examen', maxPoints: 10 }],
  });
  const batch = sheet.batches[0]!;
  const column = batch.columns[0]!;
  const saved = await saveQuickGradeScores(db, owner, {
    batchId: batch.id,
    revision: batch.revision,
    rows: [
      { studentId: students[0]!.id, scores: { [column.id]: 8 } },
      { studentId: students[1]!.id, scores: { [column.id]: 6 } },
    ],
  });
  await resolveQuickGradeColumn(db, owner, {
    batchId: batch.id,
    revision: saved.revision,
    columnId: column.id,
    activityId: activity.id,
  });
  const afterAssign = await service.grades(owner, activity.id);
  assert.ok(
    afterAssign.activity.revision > openedElsewhere.activity.revision,
    'la actividad cambia de versión al recibir notas',
  );
  assert.equal(afterAssign.rows.find((row) => row.studentId === students[0]!.id)?.score, 8);
  await assert.rejects(
    service.saveGrades(owner, {
      requestId: randomUUID(),
      activityId: activity.id,
      revision: openedElsewhere.activity.revision,
      rows: [
        { studentId: students[0]!.id, score: 1 },
        { studentId: students[1]!.id, score: 1 },
      ],
    }),
    /otra pestaña/,
    'otra pestaña abierta antes no puede sobrescribir las notas en silencio',
  );
  const audit = (
    await db.query(
      "SELECT before_data,after_data FROM audit_entries WHERE owner_id=$1 AND entity_id=$2 AND operation='grades.quick-assigned'",
      [owner, activity.id],
    )
  ).rows;
  assert.equal(audit.length, 1, 'queda una entrada de auditoría sobre la actividad');
  const auditAfter = (
    typeof audit[0]!.after_data === 'string'
      ? JSON.parse(audit[0]!.after_data)
      : audit[0]!.after_data
  ) as { grades: { score: number | null }[] };
  assert.deepEqual(auditAfter.grades.map((item) => item.score).sort(), [6, 8]);
});
