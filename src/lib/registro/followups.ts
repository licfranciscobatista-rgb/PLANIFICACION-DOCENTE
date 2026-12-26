/** Bitácora de seguimiento de los estudiantes. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { perStudent } from '../batch-reader';
import {
  AppError,
  type FollowupKind,
  type FollowupVisibility,
  type StudentFollowup,
} from '../model';
import { requireDate } from '../engine';
import { str } from '../values';
import { parse, uid } from './shared';
import type { RegistroService } from '../service';

const followupSaveSchema = z.object({
  id: z.string().uuid().optional(),
  courseId: z.string().uuid(),
  studentId: z.string().uuid(),
  period: z.string().trim().min(1).max(20),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(['nota_docente', 'reunion_padres', 'acuerdo', 'plan_refuerzo', 'orientacion']),
  visibility: z.enum(['docente', 'padres', 'direccion', 'todos']),
  title: z.string().trim().min(1, 'Escribe un título para la anotación.').max(200),
  notes: z.string().max(4000).optional().default(''),
  resolved: z.boolean().optional().default(false),
});
const followupFields =
  'id, course_id, student_id, period, entry_date::text AS entry_date, kind, visibility, title, notes, resolved, created_at::text AS created_at, updated_at::text AS updated_at';
const followupsOfStudent = perStudent(
  `SELECT ${followupFields}
   FROM student_followups
   WHERE owner_id=$1 AND course_id=$2 AND student_id=$3
   ORDER BY entry_date DESC, created_at DESC`,
  3,
);
function followupFromRow(row: Record<string, unknown>): StudentFollowup {
  return {
    id: str(row.id),
    courseId: str(row.course_id),
    studentId: str(row.student_id),
    period: str(row.period),
    entryDate: str(row.entry_date),
    kind: str(row.kind) as FollowupKind,
    visibility: str(row.visibility) as FollowupVisibility,
    title: str(row.title),
    notes: str(row.notes),
    resolved: Boolean(row.resolved),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export async function studentFollowups(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  studentId: string,
): Promise<StudentFollowup[]> {
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, courseId);
  const person = (await service.roster(ownerId, courseId)).find((s) => s.id === studentId);
  if (!person) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
  const rows = (await service.db.query(followupsOfStudent, [ownerId, courseId, studentId])).rows;
  return rows.map(followupFromRow);
}

export async function saveStudentFollowup(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<StudentFollowup> {
  await service.ensureOwner(ownerId);
  const parsed = parse(followupSaveSchema, input);
  await service.requireCourse(ownerId, parsed.courseId);
  const person = (await service.roster(ownerId, parsed.courseId)).find(
    (s) => s.id === parsed.studentId,
  );
  if (!person) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
  requireDate(parsed.entryDate);
  return service.db.transaction(async (tx) => {
    if (parsed.id) {
      const existing = (
        await tx.query(
          `SELECT ${followupFields} FROM student_followups WHERE id=$1 AND owner_id=$2 AND course_id=$3 AND student_id=$4 FOR UPDATE`,
          [parsed.id, ownerId, parsed.courseId, parsed.studentId],
        )
      ).rows[0];
      if (!existing) {
        throw new AppError(404, 'No se encontró la anotación seleccionada.', 'NOT_FOUND');
      }
      const updated = followupFromRow(
        (
          await tx.query(
            `UPDATE student_followups
             SET period=$5, entry_date=$6::date, kind=$7, visibility=$8, title=$9, notes=$10, resolved=$11, updated_at=now()
             WHERE id=$1 AND owner_id=$2 AND course_id=$3 AND student_id=$4
             RETURNING ${followupFields}`,
            [
              parsed.id,
              ownerId,
              parsed.courseId,
              parsed.studentId,
              parsed.period,
              parsed.entryDate,
              parsed.kind,
              parsed.visibility,
              parsed.title,
              parsed.notes.trim(),
              parsed.resolved,
            ],
          )
        ).rows[0]!,
      );
      await service.log(
        tx,
        ownerId,
        'student-followup.updated',
        updated.id,
        followupFromRow(existing),
        updated,
      );
      return updated;
    }
    const inserted = followupFromRow(
      (
        await tx.query(
          `INSERT INTO student_followups(id, owner_id, course_id, student_id, period, entry_date, kind, visibility, title, notes, resolved)
           VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11)
           RETURNING ${followupFields}`,
          [
            randomUUID(),
            ownerId,
            parsed.courseId,
            parsed.studentId,
            parsed.period,
            parsed.entryDate,
            parsed.kind,
            parsed.visibility,
            parsed.title,
            parsed.notes.trim(),
            parsed.resolved,
          ],
        )
      ).rows[0]!,
    );
    await service.log(tx, ownerId, 'student-followup.created', inserted.id, null, inserted);
    return inserted;
  });
}

export async function deleteStudentFollowup(
  service: RegistroService,
  ownerId: string,
  id: unknown,
): Promise<{ deleted: true; id: string }> {
  await service.ensureOwner(ownerId);
  const parsedId = parse(uid, id);
  return service.db.transaction(async (tx) => {
    const removed = (
      await tx.query(
        `DELETE FROM student_followups WHERE id=$1 AND owner_id=$2 RETURNING ${followupFields}`,
        [parsedId, ownerId],
      )
    ).rows[0];
    if (!removed) {
      throw new AppError(404, 'No se encontró la anotación que intentas eliminar.', 'NOT_FOUND');
    }
    await service.log(
      tx,
      ownerId,
      'student-followup.deleted',
      parsedId,
      followupFromRow(removed),
      null,
    );
    return { deleted: true as const, id: parsedId };
  });
}

/** Bitácora de todos los cursos (o de uno) para la vista de Observaciones. */
export async function allFollowups(
  service: RegistroService,
  ownerId: string,
  courseId?: string,
): Promise<StudentFollowup[]> {
  await service.ensureOwner(ownerId);
  if (courseId) await service.requireCourse(ownerId, courseId);
  const rows = (
    await service.db.query(
      `SELECT ${followupFields}
       FROM student_followups
       WHERE owner_id=$1 ${courseId ? 'AND course_id=$2' : ''}
       ORDER BY entry_date DESC, created_at DESC
       LIMIT 500`,
      courseId ? [ownerId, courseId] : [ownerId],
    )
  ).rows;
  return rows.map(followupFromRow);
}
