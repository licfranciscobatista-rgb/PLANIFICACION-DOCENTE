/** Cierre de períodos, archivado, borrado y actas de un curso. */
import {
  assemble,
  closingIndex,
  documents,
  impact,
  lockCourse,
  retentionMessage,
  storeDocument,
} from '../course-documents';
import { z } from 'zod';
import { freezeRules, releaseRules } from '../closed-rules';
import { assertNotInHandover } from '../course-handover';
import type { DBAdapter } from '../db';
import { AppError, type CourseClosingArchive } from '../model';
import { payloadHash } from '../engine';
import { str } from '../values';
import { nearPassingStudents } from '../recovery';
import { auditCourseMinerdCompliance, type MinerdComplianceIssue } from '../minerd-compliance';
import { parse, uid } from './shared';
import type { RegistroService } from '../service';

/** Los avisos que tocan al período que se cierra, sin repetir por estudiante lo que es general. */
function closingWarnings(issues: MinerdComplianceIssue[], period: string) {
  return issues
    .filter(
      (issue) =>
        issue.severity !== 'info' &&
        // Los períodos sin nota ya se cuentan como pendientes en la misma revisión, y las notas
        // finales a un paso del mínimo se muestran aparte, con sus dos opciones.
        issue.code !== 'PENDING_PERIOD_GRADES' &&
        issue.code !== 'BORDERLINE_FINAL_SCORE' &&
        (period === 'ANUAL'
          ? issue.code !== 'BORDERLINE_PERIOD_SCORE'
          : issue.period === period || !issue.studentId),
    )
    .map((issue) => issue.message);
}

export async function listClosingArchives(service: RegistroService, ownerId: string) {
  return documents(service.db, ownerId);
}

export async function closingDocument(service: RegistroService, ownerId: string, id: string) {
  return (await documents(service.db, ownerId, parse(uid, id)))[0];
}

export async function deletionInfo(service: RegistroService, ownerId: string, courseId: string) {
  return service.db.transaction(async (tx) => {
    const c = await lockCourse(tx, ownerId, parse(uid, courseId));
    const counts = await impact(tx, ownerId, c.id);
    const backup = (await closingIndex(tx, ownerId)).find(
      (a) =>
        a.courseId === c.id &&
        a.archiveType === 'backup' &&
        a.sourceRevision === String(c.lifecycle_revision),
    );
    const hasData = Object.values(counts).some(Boolean);
    return {
      counts,
      hasData,
      blocked: retentionMessage(c, counts),
      backupId: backup?.id ?? null,
    };
  });
}

export async function reopenPeriod(service: RegistroService, ownerId: string, input: unknown) {
  const v = parse(
    z.object({
      courseId: uid,
      period: z.enum(['P1', 'P2', 'P3', 'P4', 'ANUAL']),
      reason: z.string().trim().min(5).max(300),
    }),
    input,
  );
  return service.db.transaction(async (tx) => {
    const c = await lockCourse(tx, ownerId, v.courseId);
    if (
      c.archived ||
      !c.closed_periods.includes(v.period) ||
      (v.period !== 'ANUAL' && c.closed_periods.includes('ANUAL'))
    )
      throw new AppError(409, 'Restaura el curso o reabre primero el cierre anual.');
    await tx.query(
      'UPDATE courses SET closed_periods=array_remove(closed_periods,$3),lifecycle_revision=lifecycle_revision+1 WHERE owner_id=$1 AND id=$2',
      [ownerId, c.id, v.period],
    );
    await releaseRules(
      tx,
      ownerId,
      c.id,
      c.closed_periods.filter((period) => period !== v.period),
    );
    await service.log(
      tx,
      ownerId,
      'course.period.reopened',
      c.id,
      { period: v.period },
      { reason: v.reason },
    );
    return { period: v.period };
  });
}

export async function archiveCourse(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<{ courseId: string; archived: boolean }> {
  const value = parse(z.object({ courseId: z.string().uuid(), archived: z.boolean() }), input);
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    const existing = (
      await tx.query(
        'SELECT id, code, name, COALESCE(archived, false) AS archived FROM courses WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [ownerId, value.courseId],
      )
    ).rows[0];
    if (!existing) throw new AppError(404, 'No encontré el curso seleccionado.', 'NOT_FOUND');
    if (Boolean(existing.archived) === value.archived)
      return { courseId: value.courseId, archived: value.archived };
    await assertNotInHandover(tx, value.courseId);
    await tx.query(
      'UPDATE courses SET archived=$1, archived_at=$2,lifecycle_revision=lifecycle_revision+1 WHERE owner_id=$3 AND id=$4',
      [value.archived, value.archived ? new Date().toISOString() : null, ownerId, value.courseId],
    );
    await service.log(
      tx,
      ownerId,
      value.archived ? 'course.archived' : 'course.restored',
      value.courseId,
      { archived: Boolean(existing.archived) },
      { archived: value.archived, code: str(existing.code), name: str(existing.name) },
    );
    return { courseId: value.courseId, archived: value.archived };
  });
}

export async function assertCourseEditable(
  service: RegistroService,
  tx: DBAdapter,
  ownerId: string,
  courseId: string,
  period?: string | null,
) {
  const row = (
    await tx.query<{ archived: boolean; closed_periods: string[] }>(
      'SELECT COALESCE(archived,false) AS archived, COALESCE(closed_periods, ARRAY[]::text[]) AS closed_periods FROM courses WHERE owner_id=$1 AND id=$2',
      [ownerId, courseId],
    )
  ).rows[0];
  if (!row) return;
  if (row.archived) {
    throw new AppError(
      409,
      'Este curso está culminado/archivado en modo solo lectura (COURSE_LOCKED). Restáuralo desde Ajustes avanzados para editarlo.',
      'COURSE_LOCKED',
    );
  }
  if (period && (row.closed_periods.includes('ANUAL') || row.closed_periods.includes(period))) {
    throw new AppError(
      409,
      `El período ${period} está cerrado en solo lectura (PERIOD_LOCKED). Reábrelo desde Ajustes avanzados si necesitas corregirlo.`,
      'PERIOD_LOCKED',
    );
  }
}

export async function generateClosingArchive(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<CourseClosingArchive> {
  return (await service.prepareClosing(ownerId, input, true)).document;
}

export async function prepareClosing(
  service: RegistroService,
  ownerId: string,
  input: unknown,
  save = false,
) {
  const v = parse(
    z.object({
      courseId: uid,
      period: z.enum(['P1', 'P2', 'P3', 'P4', 'ANUAL', 'RESPALDO']),
      reason: z.string().trim().max(300).default(''),
      previewHash: z.string().optional(),
      freeClose: z.boolean().optional(),
      archiveAfterClose: z.boolean().optional(),
    }),
    input,
  );
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    // El bloqueo del curso espera a las notas y marcas que se están guardando, y detiene las
    // nuevas. Todo lo que se lee después ya las incluye: no uses REPEATABLE READ aquí, porque
    // fija los datos antes de esa espera y el acta saldría sin lo último que se guardó.
    const c = await lockCourse(tx, ownerId, v.courseId);
    await tx.query('SELECT period FROM evaluation_plans WHERE owner_id=$1 FOR SHARE', [ownerId]);
    await tx.query('SELECT period FROM period_score_plans WHERE owner_id=$1 FOR SHARE', [ownerId]);
    const backup = v.period === 'RESPALDO';
    if (
      !backup &&
      (c.archived || c.closed_periods.includes(v.period) || c.closed_periods.includes('ANUAL'))
    )
      throw new AppError(
        409,
        'El curso o período está cerrado. Para rectificar, reábrelo con un motivo.',
      );
    if (backup && !c.archived)
      throw new AppError(409, 'Archiva primero el curso para generar el respaldo preventivo.');
    if (backup) {
      const cached = (await closingIndex(tx, ownerId)).find(
        (a) =>
          a.courseId === c.id &&
          a.archiveType === 'backup' &&
          a.sourceRevision === String(c.lifecycle_revision),
      );
      if (cached)
        return {
          document: (await documents(tx, ownerId, cached.id))[0],
          pending: 0,
          active: 0,
          previewHash: cached.sha256,
          warnings: [],
          nearPassing: [],
        };
    }
    const reader = service.within(tx);
    const teacher = await reader.teacherProfile(ownerId);
    const results = await reader.annualRecovery(ownerId, c.id);
    const bundle = await assemble(tx, ownerId, c, teacher, results, v.period, v.reason);
    const a = bundle.document;
    const previewHash = payloadHash({
      course: c,
      period: v.period,
      summary: a.summary,
      version: a.version,
    });
    if (save) {
      if (!backup && !v.freeClose && (bundle.pending || !bundle.active))
        throw new AppError(409, 'Revisa la matrícula y las notas pendientes antes de cerrar.');
      if (!backup && a.previousArchiveId && v.reason.length < 5)
        throw new AppError(409, 'Indica el motivo de la nueva versión.');
      if (!backup && v.previewHash !== previewHash)
        throw new AppError(409, 'Revisa la vista previa actualizada antes de confirmar.');
      await storeDocument(tx, ownerId, a);
      if (!backup) {
        await freezeRules(
          tx,
          ownerId,
          c.id,
          v.period,
          await reader.courseEvaluationProfileConfig(ownerId, c.id),
        );
        if (v.archiveAfterClose) {
          await tx.query(
            'UPDATE courses SET closed_periods=array_append(closed_periods,$3),archived=true,archived_at=$4,lifecycle_revision=lifecycle_revision+1 WHERE owner_id=$1 AND id=$2',
            [ownerId, c.id, v.period, new Date().toISOString()],
          );
        } else {
          await tx.query(
            'UPDATE courses SET closed_periods=array_append(closed_periods,$3),lifecycle_revision=lifecycle_revision+1 WHERE owner_id=$1 AND id=$2',
            [ownerId, c.id, v.period],
          );
        }
      }
      await service.log(
        tx,
        ownerId,
        'course.closing_archive.created',
        a.id,
        {},
        {
          courseId: c.id,
          period: v.period,
          version: a.version,
          sha256: a.sha256,
          freeClose: Boolean(v.freeClose),
          archived: Boolean(v.archiveAfterClose),
        },
      );
    }
    const { issues } = auditCourseMinerdCompliance({ annualSummary: results });
    return {
      ...bundle,
      previewHash,
      // Avisan, no impiden cerrar: la decisión es del docente.
      warnings: backup ? [] : closingWarnings(issues, v.period),
      nearPassing: v.period === 'ANUAL' ? nearPassingStudents(results) : [],
    };
  });
}

export async function deleteCourse(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<{ courseId: string; code: string; deleted: true }> {
  const value = parse(
    z.object({
      courseId: z.string().uuid(),
      confirmCode: z.string().trim().min(1).max(40),
      backupId: uid.optional(),
    }),
    input,
  );
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    const c = await lockCourse(tx, ownerId, value.courseId);
    const { code, name } = c;
    if (value.confirmCode.toUpperCase() !== code.trim().toUpperCase())
      throw new AppError(400, 'Escribe exactamente el código del curso.', 'CONFIRM_COURSE_CODE');
    await assertNotInHandover(tx, c.id);
    const counts = await impact(tx, ownerId, c.id);
    const blocked = retentionMessage(c, counts);
    if (blocked) throw new AppError(409, blocked);
    if (Object.values(counts).some(Boolean)) {
      if (!value.backupId)
        throw new AppError(
          409,
          'Genera y revisa un respaldo del curso archivado antes de eliminarlo.',
        );
      const doc = (await documents(tx, ownerId, value.backupId))[0];
      if (
        doc.courseId !== c.id ||
        doc.archiveType !== 'backup' ||
        doc.sourceRevision !== String(c.lifecycle_revision)
      )
        throw new AppError(409, 'El respaldo no corresponde a esta revisión del curso.');
    }
    await tx.query("SELECT set_config('registro.purging',$1,true)", [c.id]);
    // Remove only this assignment. Preserve the teacher's bell times and all other courses.
    await tx.query(
      `UPDATE teacher_timetables SET entries=coalesce((SELECT jsonb_agg(item ORDER BY pos)
       FROM jsonb_array_elements(entries) WITH ORDINALITY AS e(item,pos) WHERE item->>'courseId' IS DISTINCT FROM $2),'[]'::jsonb),
       revision=revision+1,updated_at=now() WHERE owner_id=$1 AND entries @> jsonb_build_array(jsonb_build_object('courseId',$2::text))`,
      [ownerId, c.id],
    );

    // Borrado atómico en orden inverso de llaves foráneas (deja intactas las Actas .md en course_closing_archives).
    await tx.query(
      'DELETE FROM grade_criterion_ratings WHERE owner_id=$1 AND activity_id IN (SELECT id FROM activities WHERE owner_id=$1 AND course_id=$2)',
      [ownerId, value.courseId],
    );
    await tx.query(
      'DELETE FROM activity_criteria WHERE owner_id=$1 AND activity_id IN (SELECT id FROM activities WHERE owner_id=$1 AND course_id=$2)',
      [ownerId, value.courseId],
    );
    await tx.query('DELETE FROM grades WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM course_period_parts WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM quick_grade_scores WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query(
      'DELETE FROM quick_grade_columns WHERE owner_id=$1 AND batch_id IN (SELECT id FROM quick_grade_batches WHERE owner_id=$1 AND course_id=$2)',
      [ownerId, value.courseId],
    );
    await tx.query('DELETE FROM quick_grade_batches WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM period_scores WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM attendance WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query(
      'UPDATE activities SET specific_competency_id=NULL WHERE owner_id=$1 AND course_id=$2',
      [ownerId, value.courseId],
    );
    await tx.query('DELETE FROM activities WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM specific_competencies WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM student_followups WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM student_recoveries WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM class_sessions WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM students WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM family_messages WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM teaching_resources WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM daily_assessment_windows WHERE owner_id=$1 AND course_id=$2', [
      ownerId,
      value.courseId,
    ]);
    await tx.query('DELETE FROM courses WHERE owner_id=$1 AND id=$2', [ownerId, value.courseId]);

    await service.log(
      tx,
      ownerId,
      'course.deleted',
      value.courseId,
      { code, name, counts, backupId: value.backupId ?? null },
      { deleted: true },
    );
    return { courseId: value.courseId, code, deleted: true as const };
  });
}
