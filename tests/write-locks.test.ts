import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import {
  addQuickGradeColumn,
  createQuickGradeBatch,
  saveQuickGradeScores,
} from '../src/lib/quick-grades';

/**
 * Matriz de candados: cada escritura que toca un curso debe fallar cuando el curso está
 * archivado (COURSE_LOCKED) o su período está cerrado (PERIOD_LOCKED), y no debe dejar
 * ningún cambio en la base.
 */
const root = path.resolve('.local');
const directory = path.join(root, `write-locks-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
const locked = /COURSE_LOCKED|PERIOD_LOCKED|solo lectura|protegido|cerrado/i;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-11-20' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  await rm(resolved, { recursive: true, force: true });
});

async function fixture(owner: string, code: string) {
  const boot = await service.bootstrap(owner);
  const period = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code,
    name: `${code} · Matemática`,
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const students = await service.importRoster(owner, course.id, [
    { externalId: `${code}-1`, number: 1, name: 'Ana Prueba' },
    { externalId: `${code}-2`, number: 2, name: 'Luis Prueba' },
  ]);
  const activity = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period,
    category: 'exam',
    title: 'Examen base',
    date: '2026-11-10',
    maxPoints: 20,
    scoringMode: 'points',
    activeForGrading: true,
  });
  const followup = await service.saveStudentFollowup(owner, {
    courseId: course.id,
    studentId: students[0]!.id,
    period,
    entryDate: '2026-11-18',
    kind: 'nota_docente',
    visibility: 'docente',
    title: 'Observación',
    notes: 'Texto',
  });
  const sheet = await createQuickGradeBatch(db, owner, {
    courseId: course.id,
    period,
    columns: [{ label: 'Rápida', maxPoints: 10 }],
  });
  // La lista tal como la ve el docente antes de cualquier candado (la usa «Editar lista»).
  const roster = (await service.bootstrap(owner)).courses.find((c) => c.id === course.id)!.students;
  return { boot, period, course, students, roster, activity, followup, batch: sheet.batches[0]! };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function batchRevision(owner: string, batchId: string) {
  const row = (
    await db.query<{ revision: number }>(
      'SELECT revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2',
      [owner, batchId],
    )
  ).rows[0];
  return Number(row?.revision ?? 0);
}

/** Todas las escrituras de la API que reciben un curso, con datos válidos para un curso abierto. */
function writes(owner: string, f: Fixture): Record<string, () => Promise<unknown>> {
  const { course, students, activity, period, followup, batch } = f;
  return {
    saveAttendance: () =>
      service.saveAttendance(owner, {
        requestId: randomUUID(),
        courseId: course.id,
        date: '2026-11-12',
        block: 1,
        revision: 0,
        lessonType: 'teoria',
        rows: students.map((s) => ({ studentId: s.id, status: 'P' })),
      } as never),
    createActivity: () =>
      service.createActivity(owner, {
        requestId: randomUUID(),
        courseId: course.id,
        period,
        category: 'exam',
        title: 'Nueva',
        date: '2026-11-11',
        maxPoints: 10,
        scoringMode: 'points',
        activeForGrading: true,
      }),
    saveGrades: async () => {
      const sheet = await service.grades(owner, activity.id);
      return service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: activity.id,
        revision: sheet.activity.revision,
        rows: students.map((s) => ({ studentId: s.id, score: 15 })),
      } as never);
    },
    postponeActivity: () =>
      service.postponeActivity(owner, {
        activityId: activity.id,
        newDate: '2026-11-19',
        reason: 'Lluvia',
      }),
    updateCourse: () =>
      service.updateCourse(owner, {
        courseId: course.id,
        name: 'Nombre cambiado',
        educationLevel: 'secundaria_c2_academica',
        gradeLevel: '5.º',
        section: 'A',
        subject: 'Matemática',
      }),
    saveSpecificCompetencies: () =>
      service.saveSpecificCompetencies(owner, {
        courseId: course.id,
        items: [{ code: 'CE9', label: 'Nueva competencia' }],
      }),
    saveStudentFollowup: () =>
      service.saveStudentFollowup(owner, {
        courseId: course.id,
        studentId: students[1]!.id,
        period,
        entryDate: '2026-11-19',
        kind: 'nota_docente',
        visibility: 'docente',
        title: 'Otra',
        notes: 'Texto',
      }),
    deleteStudentFollowup: () => service.deleteStudentFollowup(owner, followup.id),
    manageRoster: () =>
      service.manageRoster(owner, {
        courseId: course.id,
        before: f.roster,
        rows: f.roster.map((s) => ({ ...s, name: s.name + ' X' })),
      } as never),
    saveDailyWindow: () =>
      service.saveDailyWindow(owner, { courseId: course.id, period, from: null, to: '2026-11-15' }),
    quickGradeCreate: () =>
      createQuickGradeBatch(db, owner, {
        courseId: course.id,
        period,
        columns: [{ label: 'Otra', maxPoints: 10 }],
      }),
    quickGradeAddColumn: async () =>
      addQuickGradeColumn(db, owner, {
        batchId: batch.id,
        revision: await batchRevision(owner, batch.id),
        label: 'Extra',
        maxPoints: 5,
        partNumber: null,
      }),
    quickGradeSave: async () =>
      saveQuickGradeScores(db, owner, {
        batchId: batch.id,
        revision: await batchRevision(owner, batch.id),
        rows: students.map((s) => ({ studentId: s.id, scores: { [batch.columns[0]!.id]: 7 } })),
      }),
    // Al final: agrega un estudiante y cambia la lista que esperan las matrices.
    importRoster: () =>
      service.importRoster(owner, course.id, [
        { externalId: `${course.code}-9`, number: 3, name: 'Nuevo Ingreso' },
      ]),
  };
}

async function snapshot(owner: string) {
  const data = (await service.exportData(owner)) as Record<string, unknown>;
  const { exportedAt, closingArchives, ...rest } = data;
  void exportedAt;
  void closingArchives;
  return JSON.stringify(rest);
}

async function expectAllLocked(owner: string, f: Fixture, skip: string[] = []) {
  const before = await snapshot(owner);
  const open: string[] = [];
  for (const [name, run] of Object.entries(writes(owner, f))) {
    if (skip.includes(name)) continue;
    try {
      await run();
      open.push(`${name}: se guardó`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!locked.test(message)) open.push(`${name}: falló por otra causa → ${message}`);
    }
  }
  assert.deepEqual(open, [], 'escrituras que no respetan el candado');
  assert.equal(await snapshot(owner), before, 'un intento bloqueado dejó cambios en la base');
}

test('las escrituras de prueba funcionan mientras el curso está abierto', async () => {
  const owner = 'locks-open';
  const f = await fixture(owner, 'OPEN');
  const failures: string[] = [];
  for (const [name, run] of Object.entries(writes(owner, f))) {
    try {
      await run();
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  // Si una escritura falla con el curso abierto, la matriz de candados no probaría nada.
  assert.deepEqual(failures, []);
});

test('un curso archivado rechaza toda escritura y no cambia nada', async () => {
  const owner = 'locks-archived';
  const f = await fixture(owner, 'ARCH');
  await service.archiveCourse(owner, { courseId: f.course.id, archived: true });
  await expectAllLocked(owner, f);
});

test('un período cerrado rechaza las escrituras de ese período y no cambia nada', async () => {
  const owner = 'locks-closed';
  const f = await fixture(owner, 'CLOS');
  const cut = { courseId: f.course.id, period: f.period, freeClose: true };
  const preview = await service.prepareClosing(owner, cut, false);
  await service.generateClosingArchive(owner, { ...cut, previewHash: preview.previewHash });
  // La matrícula y la identidad del curso no pertenecen a un período: siguen editables.
  await expectAllLocked(owner, f, [
    'updateCourse',
    'manageRoster',
    'importRoster',
    'saveSpecificCompetencies',
  ]);
});

test('un recurso cambia de curso si ambos están abiertos, y no se toca el de un curso archivado', async () => {
  const owner = 'locks-resources';
  const [a, b] = [await fixture(owner, 'RECA'), await fixture(owner, 'RECB')];
  const data = {
    title: 'Guía',
    url: 'https://ejemplo.do/guia',
    kind: 'documento',
    folder: 'General',
    tags: [],
    notes: '',
    favorite: false,
  };
  const { id } = await service.saveTeachingResource(owner, { ...data, courseId: a.course.id });
  const move = (courseId: string | null) =>
    service.saveTeachingResource(owner, { ...data, id, courseId });
  for (const target of [b.course.id, null, a.course.id])
    assert.equal((await move(target)).courseId, target);
  await service.archiveCourse(owner, { courseId: a.course.id, archived: true });
  for (const target of [b.course.id, null, a.course.id])
    await assert.rejects(move(target), /COURSE_LOCKED/);
  await assert.rejects(service.deleteTeachingResource(owner, id), /COURSE_LOCKED/);
  const free = await service.saveTeachingResource(owner, { ...data, courseId: null });
  await assert.rejects(
    service.saveTeachingResource(owner, { ...data, id: free.id, courseId: a.course.id }),
    /COURSE_LOCKED/,
  );
});

test('cerrar un período no impide pasar lista ni crear actividades en el siguiente', async () => {
  const owner = 'locks-next';
  const f = await fixture(owner, 'NEXT');
  const { plan } = f.boot;
  const later = new RegistroService(db, { today: () => '2027-03-01' });
  await later.updatePlan(owner, {
    ...plan,
    period: 'P3',
    startDate: '2027-01-21',
    endDate: '2027-03-31',
  });
  // El docente cierra P2 y sigue con ese período seleccionado.
  await later.activatePlan(owner, 'P2');
  const cut = { courseId: f.course.id, period: 'P2', freeClose: true };
  const preview = await later.prepareClosing(owner, cut, false);
  await later.generateClosingArchive(owner, { ...cut, previewHash: preview.previewHash });
  const attendance = (date: string) =>
    later.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: f.course.id,
      date,
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: f.students.map((student) => ({ studentId: student.id, status: 'P' as const })),
    });
  assert.equal((await attendance('2027-02-03')).savedRows, 2);
  await assert.rejects(attendance('2026-11-13'), /PERIOD_LOCKED/);
  const activity = await later.createActivity(owner, {
    requestId: randomUUID(),
    courseId: f.course.id,
    period: 'P3',
    category: 'exam',
    title: 'Examen de P3',
    date: '2027-02-10',
    maxPoints: 20,
    scoringMode: 'points',
    activeForGrading: true,
  });
  assert.equal(activity.period, 'P3');
});
