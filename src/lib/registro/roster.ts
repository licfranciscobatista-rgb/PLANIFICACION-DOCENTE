/** Matrícula: importar listas y agregar, editar o retirar estudiantes. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from '../db';
import { AppError, type RosterRow, type Student } from '../model';
import { str } from '../values';
import { parse, uid } from './shared';
import type { RegistroService } from '../service';

const rosterRowSchema = z.object({
  externalId: z.string().trim().min(1).max(200),
  number: z.number().int().positive().max(10000),
  name: z.string().trim().min(1).max(250),
});
const rosterBatchesSchema = z
  .array(z.object({ courseId: uid, rows: z.array(rosterRowSchema).min(1).max(250) }))
  .min(1)
  .max(20);

export async function insertStudents(
  service: RegistroService,
  tx: DBAdapter,
  ownerId: string,
  courseId: string,
  rows: Student[],
) {
  if (!rows.length) return;
  await tx.query(
    `INSERT INTO students(id,owner_id,course_id,external_id,number,name,active)
     SELECT r.id,$1,$2::uuid,r."externalId",r.number,r.name,r.active
     FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,"externalId" text,number integer,name text,active boolean)`,
    [ownerId, courseId, JSON.stringify(rows)],
  );
}

async function reviewRosterBatches(
  service: RegistroService,
  ownerId: string,
  batches: z.infer<typeof rosterBatchesSchema>,
  tx: DBAdapter,
) {
  const seenCourses = new Set<string>();
  const conflictingNumbers = new Map<string, Set<number>>();
  const reviews: {
    courseId: string;
    courseCode: string;
    rows: RosterRow[];
    before: Student[];
    added: number;
    updated: number;
    total: number;
    retained: number;
  }[] = [];
  for (const batch of batches) {
    if (seenCourses.has(batch.courseId))
      throw new AppError(400, 'El archivo intenta importar dos listas al mismo curso.');
    seenCourses.add(batch.courseId);
    const course = await service.requireCourse(ownerId, batch.courseId, tx);
    const before = await service.roster(ownerId, batch.courseId, tx);
    const externalIds = new Set<string>(),
      incomingNumbers = new Set<number>();
    for (const row of batch.rows) {
      if (externalIds.has(row.externalId))
        throw new AppError(
          400,
          `La lista de ${str(course.code)} repite un identificador de estudiante.`,
        );
      if (incomingNumbers.has(row.number))
        throw new AppError(400, `La lista de ${str(course.code)} repite el número ${row.number}.`);
      externalIds.add(row.externalId);
      incomingNumbers.add(row.number);
    }
    const currentByExternalId = new Map(before.map((student) => [student.externalId, student]));
    const finalNumbers = new Map<
      string,
      { number: number; externalId: string; incoming: boolean }
    >();
    for (const student of before)
      finalNumbers.set(student.externalId, {
        number: student.number,
        externalId: student.externalId,
        incoming: false,
      });
    for (const row of batch.rows)
      finalNumbers.set(row.externalId, {
        number: row.number,
        externalId: row.externalId,
        incoming: true,
      });
    const numberOwners = new Map<number, { externalId: string; incoming: boolean }>();
    for (const item of finalNumbers.values()) {
      const existing = numberOwners.get(item.number);
      if (
        existing &&
        existing.externalId !== item.externalId &&
        (existing.incoming || item.incoming)
      ) {
        const code = str(course.code),
          numbers = conflictingNumbers.get(code) ?? new Set<number>();
        numbers.add(item.number);
        conflictingNumbers.set(code, numbers);
      }
      numberOwners.set(item.number, item);
    }
    const added = batch.rows.filter((row) => !currentByExternalId.has(row.externalId)).length;
    const updated = batch.rows.length - added;
    const retained = before.filter((student) => !externalIds.has(student.externalId)).length;
    reviews.push({
      courseId: batch.courseId,
      courseCode: str(course.code),
      rows: batch.rows,
      before,
      added,
      updated,
      total: batch.rows.length,
      retained,
    });
  }
  const conflicts = [...conflictingNumbers].map(([courseCode, numbers]) => ({
    courseCode,
    message: `Los números ${[...numbers].sort((a, b) => a - b).join(', ')} ya están asignados a otras identidades. No se mezclaron estudiantes ni se modificó ninguna lista.`,
  }));
  return { reviews, conflicts };
}

export async function previewRosterImport(
  service: RegistroService,
  ownerId: string,
  input: unknown,
) {
  const batches = parse(rosterBatchesSchema, input);
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    const { reviews, conflicts } = await reviewRosterBatches(service, ownerId, batches, tx);
    return {
      courses: reviews.map(({ courseId, courseCode, added, updated, total, retained }) => ({
        courseId,
        courseCode,
        added,
        updated,
        total,
        retained,
      })),
      conflicts,
    };
  });
}

export async function importRosters(service: RegistroService, ownerId: string, input: unknown) {
  const batches = parse(rosterBatchesSchema, input);
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    const { reviews, conflicts } = await reviewRosterBatches(service, ownerId, batches, tx);
    if (conflicts.length) throw new AppError(409, conflicts[0].message, 'ROSTER_IDENTITY_CONFLICT');
    // Dos listas a la vez se cuentan una después de otra, para respetar el límite de la cuenta.
    await tx.query('SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE', [ownerId]);
    const studentsBefore = await service.activeStudentCount(ownerId, tx);
    const results = [];
    for (const review of reviews) {
      await service.assertCourseEditable(tx, ownerId, review.courseId);
      await tx.query(
        `INSERT INTO students(id,owner_id,course_id,external_id,number,name)
         SELECT r.id,$1,$2::uuid,r.external_id,r.number,r.name
         FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,external_id text,number integer,name text)
         ON CONFLICT(owner_id,course_id,external_id) DO UPDATE SET number=EXCLUDED.number,name=EXCLUDED.name,active=true`,
        [
          ownerId,
          review.courseId,
          JSON.stringify(
            review.rows.map((row) => ({
              id: randomUUID(),
              external_id: row.externalId,
              number: row.number,
              name: row.name,
            })),
          ),
        ],
      );
      const after = await service.roster(ownerId, review.courseId, tx);
      await service.log(tx, ownerId, 'roster.imported', review.courseId, review.before, after);
      results.push({
        courseId: review.courseId,
        courseCode: review.courseCode,
        added: review.added,
        updated: review.updated,
        total: review.total,
        retained: review.retained,
      });
    }
    await service.assertStudentLimit(ownerId, tx, studentsBefore);
    return { courses: results, students: results.reduce((sum, item) => sum + item.total, 0) };
  });
}

export async function manageRoster(service: RegistroService, ownerId: string, input: unknown) {
  const rowSchema = z.object({
    id: uid,
    name: z.string().trim().min(1).max(250),
    number: z.number().int().positive().max(10000),
  });
  const value = parse(
    z.object({
      courseId: uid,
      before: z.array(rowSchema).max(1000),
      rows: z.array(rowSchema).max(1000),
    }),
    input,
  );
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    await service.requireCourse(ownerId, value.courseId, tx);
    await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 FOR UPDATE', [
      ownerId,
      value.courseId,
    ]);
    const before = await service.roster(ownerId, value.courseId, tx);
    const snapshot = (rows: { id: string; name: string; number: number }[]) =>
      JSON.stringify(
        rows
          .map(({ id, name, number }) => ({ id, name, number }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      );
    if (snapshot(before) !== snapshot(value.before))
      throw new AppError(
        409,
        'La lista cambió desde que la abriste. Recarga Cursos antes de volver a editar.',
      );
    const ids = new Set(value.rows.map((row) => row.id));
    if (
      ids.size !== value.rows.length ||
      ids.size !== before.length ||
      before.some((row) => !ids.has(row.id))
    )
      throw new AppError(400, 'La administración debe conservar los mismos estudiantes del curso.');
    if (new Set(value.rows.map((row) => row.number)).size !== value.rows.length)
      throw new AppError(400, 'Cada estudiante debe tener un lugar distinto.');
    await tx.query(
      `UPDATE students s SET name=r.name,number=r.number
       FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,name text,number integer)
       WHERE s.owner_id=$1 AND s.course_id=$2 AND s.id=r.id`,
      [ownerId, value.courseId, JSON.stringify(value.rows)],
    );
    const after = await service.roster(ownerId, value.courseId, tx);
    await service.log(tx, ownerId, 'roster.managed', value.courseId, before, after);
    return after;
  });
}

export async function importRoster(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  rows: RosterRow[],
) {
  await service.importRosters(ownerId, [{ courseId, rows }]);
  return service.roster(ownerId, courseId);
}
