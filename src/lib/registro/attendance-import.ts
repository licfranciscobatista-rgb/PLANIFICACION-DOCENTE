/** Asistencia desde Excel: vista previa, importación y reversión de un lote. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from '../db';
import {
  AppError,
  type AttendanceImportEntry,
  type AttendanceImportRecord,
  type AttendanceImportReceipt,
  type Student,
} from '../model';
import { payloadHash, requireDate } from '../engine';
import { json, str, type Row } from '../values';
import { parse, uid } from './shared';
import type { RegistroService } from '../service';

const attendanceImportRowSchema = z.object({
  courseId: uid,
  date: z.string(),
  block: z.number().int().min(1).max(12),
  studentId: uid,
  status: z.enum(['P', 'A', 'T', 'E', 'R']),
  sourceSheet: z.string().min(1).max(200),
  sourceRow: z.number().int().positive(),
  sourceStudentName: z.string().max(250),
  sourceStudentNumber: z.number().int().positive().nullable(),
});
const attendanceImportRowsSchema = z.array(attendanceImportRowSchema).min(1).max(30_000);

async function buildAttendanceImportReview(
  service: RegistroService,
  ownerId: string,
  fileName: string,
  sourceFingerprint: string,
  rows: AttendanceImportRecord[],
  tx: DBAdapter,
  lock = false,
) {
  if (!/^[a-f0-9]{64}$/i.test(sourceFingerprint))
    throw new AppError(400, 'No pude verificar la huella del archivo Excel.');
  const rowKeys = new Set<string>();
  const sessions = new Map<
    string,
    {
      courseId: string;
      courseCode: string;
      date: string;
      block: number;
      revision: number;
      assessmentRevision: number;
      id: string | null;
      lessonType: string | null;
      topic: string;
      notes: string;
      rows: Map<string, Row | null>;
    }
  >();
  const courses = new Map<string, { code: string; roster: Student[] }>();
  const sortedRows = [...rows].sort(
    (a, b) =>
      a.courseId.localeCompare(b.courseId) ||
      a.date.localeCompare(b.date) ||
      a.block - b.block ||
      a.studentId.localeCompare(b.studentId),
  );
  for (const row of sortedRows) {
    requireDate(row.date);
    if (row.date > service.today())
      throw new AppError(
        400,
        'El libro contiene fechas futuras. Revisa el período antes de importar asistencia.',
        'FUTURE_ATTENDANCE',
      );
    const key = `${row.courseId}:${row.date}:${row.block}:${row.studentId}`;
    if (rowKeys.has(key))
      throw new AppError(
        400,
        'El libro repite a un estudiante en la misma fecha y bloque. Resuelve ese duplicado antes de importar.',
        'DUPLICATE_SOURCE_ROW',
      );
    rowKeys.add(key);
    if (!courses.has(row.courseId)) {
      const course = await service.requireCourse(ownerId, row.courseId, tx);
      courses.set(row.courseId, {
        code: str(course.code),
        roster: await service.roster(ownerId, row.courseId, tx),
      });
    }
    const course = courses.get(row.courseId)!;
    if (!course.roster.some((student) => student.id === row.studentId))
      throw new AppError(
        400,
        'Una fila vinculada no pertenece al curso seleccionado.',
        'CROSS_COURSE',
      );
    const sessionKey = `${row.courseId}:${row.date}:${row.block}`;
    if (!sessions.has(sessionKey))
      sessions.set(sessionKey, {
        courseId: row.courseId,
        courseCode: course.code,
        date: row.date,
        block: row.block,
        revision: 0,
        assessmentRevision: 0,
        id: null,
        lessonType: null,
        topic: '',
        notes: '',
        rows: new Map(),
      });
  }
  if (!sortedRows.length)
    throw new AppError(400, 'No hay marcas válidas para revisar en el archivo.');
  const courseIds = [...courses.keys()];
  const start = sortedRows.reduce(
      (value, row) => (row.date < value ? row.date : value),
      sortedRows[0]!.date,
    ),
    end = sortedRows.reduce(
      (value, row) => (row.date > value ? row.date : value),
      sortedRows[0]!.date,
    );
  const existing = (
    await tx.query(
      'SELECT cs.course_id,cs.session_date::text AS date,cs.block,cs.id AS session_id,cs.revision,cs.assessment_revision,cs.lesson_type,cs.topic,cs.notes,a.student_id,a.status,a.behavior,a.behavior_max,a.participation,a.participation_max,a.discipline,a.discipline_max,a.daily_assessment_required,a.comment FROM class_sessions cs LEFT JOIN attendance a ON a.owner_id=cs.owner_id AND a.session_id=cs.id WHERE cs.owner_id=$1 AND cs.course_id=ANY($2::uuid[]) AND cs.session_date BETWEEN $3 AND $4 ORDER BY cs.session_date,cs.block,a.student_id' +
        (lock ? ' FOR UPDATE OF cs' : ''),
      [ownerId, courseIds, start, end],
    )
  ).rows;
  const attendanceSnapshot = (row: Row | null) =>
    row
      ? {
          status: row.status === null ? null : str(row.status),
          behavior: row.behavior === null ? null : Number(row.behavior),
          behaviorMax: Number(row.behavior_max),
          participation: row.participation === null ? null : Number(row.participation),
          participationMax: Number(row.participation_max),
          discipline: row.discipline === null ? null : Number(row.discipline),
          disciplineMax: Number(row.discipline_max),
          dailyAssessmentRequired: Boolean(row.daily_assessment_required),
          comment: str(row.comment),
        }
      : null;
  for (const value of existing) {
    const date = str(value.date).slice(0, 10),
      courseId = str(value.course_id),
      block = Number(value.block),
      key = `${courseId}:${date}:${block}`,
      session = sessions.get(key);
    if (!session) continue;
    session.id = str(value.session_id);
    session.revision = Number(value.revision);
    session.assessmentRevision = Number(value.assessment_revision);
    session.lessonType = str(value.lesson_type);
    session.topic = str(value.topic);
    session.notes = str(value.notes);
    if (value.student_id) session.rows.set(str(value.student_id), attendanceSnapshot(value));
  }
  const entries: AttendanceImportEntry[] = [];
  const state = [] as unknown[];
  for (const row of sortedRows) {
    const session = sessions.get(`${row.courseId}:${row.date}:${row.block}`)!;
    const before = session.rows.get(row.studentId) ?? null;
    const existingStatus = (before?.status as AttendanceImportEntry['existingStatus']) ?? null;
    const outcome =
      existingStatus === row.status ? 'same' : existingStatus === null ? 'new' : 'conflict';
    const student = courses.get(row.courseId)!.roster.find((value) => value.id === row.studentId)!;
    const key = `${row.courseId}:${row.date}:${row.block}:${row.studentId}`;
    entries.push({
      ...row,
      courseCode: courses.get(row.courseId)!.code,
      studentName: student.name,
      studentNumber: student.number,
      existingStatus,
      outcome,
      revision: session.revision,
      key,
    });
    state.push({
      key,
      outcome,
      revision: session.revision,
      assessmentRevision: session.assessmentRevision,
      sessionId: session.id,
      lessonType: session.lessonType,
      topic: session.topic,
      notes: session.notes,
      before,
    });
  }
  const previewId = payloadHash({ fileName, sourceFingerprint, rows: sortedRows, state });
  const preview = {
    previewId,
    fileName,
    summary: {
      sourceRows: rows.length,
      mappedRows: entries.length,
      newRows: entries.filter((row) => row.outcome === 'new').length,
      sameRows: entries.filter((row) => row.outcome === 'same').length,
      conflictingRows: entries.filter((row) => row.outcome === 'conflict').length,
      sessions: sessions.size,
    },
    entries,
  };
  return { preview, sessions, attendanceSnapshot };
}

export async function previewAttendanceImport(
  service: RegistroService,
  ownerId: string,
  input: unknown,
) {
  const value = parse(
    z.object({
      fileName: z.string().trim().min(1).max(200),
      sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
      rows: attendanceImportRowsSchema,
    }),
    input,
  );
  await service.ensureOwner(ownerId);
  return service.db.transaction(
    async (tx) =>
      (
        await buildAttendanceImportReview(
          service,
          ownerId,
          value.fileName,
          value.sourceFingerprint,
          value.rows,
          tx,
        )
      ).preview,
  );
}

export async function importAttendance(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<AttendanceImportReceipt> {
  const value = parse(
    z.object({
      requestId: z.string().min(1).max(200),
      previewId: z.string().regex(/^[a-f0-9]{64}$/i),
      fileName: z.string().trim().min(1).max(200),
      sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
      replaceConflicts: z.boolean(),
      confirmWithdrawals: z.boolean(),
      rows: attendanceImportRowsSchema,
    }),
    input,
  );
  await service.ensureOwner(ownerId);
  return service.operation(ownerId, value.requestId, { ...value }, async (tx, operationId) => {
    const { preview, sessions, attendanceSnapshot } = await buildAttendanceImportReview(
      service,
      ownerId,
      value.fileName,
      value.sourceFingerprint,
      value.rows,
      tx,
      true,
    );
    if (preview.previewId !== value.previewId)
      throw new AppError(
        409,
        'Los registros o la base cambiaron desde la vista previa. Analiza el Excel otra vez; no se guardó nada.',
        'IMPORT_PREVIEW_STALE',
      );
    const eligible = preview.entries.filter(
      (entry) =>
        entry.outcome === 'new' || (entry.outcome === 'conflict' && value.replaceConflicts),
    );
    const withdrawalsSkipped = eligible.filter(
      (entry) => entry.status === 'R' && !value.confirmWithdrawals,
    ).length;
    const actionable = eligible.filter((entry) => entry.status !== 'R' || value.confirmWithdrawals);
    if (!actionable.length)
      throw new AppError(
        409,
        withdrawalsSkipped
          ? 'Las marcas R requieren confirmar que el estudiante se retiró y que eso afecta el registro desde esa fecha.'
          : 'No hay marcas nuevas para importar. Los registros iguales se conservaron y los conflictos no se reemplazaron.',
        'NOTHING_TO_IMPORT',
      );
    const bySession = new Map<string, AttendanceImportEntry[]>();
    for (const entry of actionable) {
      const key = `${entry.courseId}:${entry.date}:${entry.block}`,
        list = bySession.get(key) ?? [];
      list.push(entry);
      bySession.set(key, list);
    }
    const batchId = randomUUID();
    const restoreSessions = [] as unknown[];
    const summary = {
      imported: actionable.length,
      replaced: actionable.filter((entry) => entry.outcome === 'conflict').length,
      unchanged: preview.summary.sameRows,
      conflictsKept:
        preview.summary.conflictingRows -
        actionable.filter((entry) => entry.outcome === 'conflict').length,
      sessions: bySession.size,
      fileName: value.fileName,
      courseIds: [...new Set(actionable.map((entry) => entry.courseId))],
      courseCodes: [...new Set(actionable.map((entry) => entry.courseCode))],
      withdrawals: actionable.filter((entry) => entry.status === 'R').length,
      withdrawalsSkipped,
    };
    const targets = [...bySession].map(([sessionKey, entries]) => {
      const snapshot = sessions.get(sessionKey)!;
      return {
        entries,
        snapshot,
        id: snapshot.id ?? randomUUID(),
        lessonType: snapshot.id ? snapshot.lessonType : 'importada',
      };
    });
    const created = targets.filter((target) => !target.snapshot.id);
    if (created.length)
      await tx.query(
        `INSERT INTO class_sessions(id,owner_id,course_id,session_date,block,lesson_type,topic,notes,revision)
         SELECT r.id,$1,r.course_id,r.session_date,r.block,'importada','','',0
         FROM jsonb_to_recordset($2::jsonb) AS r(id uuid,course_id uuid,session_date date,block integer)`,
        [
          ownerId,
          JSON.stringify(
            created.map(({ id, snapshot }) => ({
              id,
              course_id: snapshot.courseId,
              session_date: snapshot.date,
              block: snapshot.block,
            })),
          ),
        ],
      );
    // Quien no asistió pierde las valoraciones de esa clase; a los demás se les conservan.
    const written = (
      await tx.query(
        `INSERT INTO attendance(owner_id,course_id,session_id,student_id,status)
         SELECT $1,r.course_id,r.session_id,r.student_id,r.status
         FROM jsonb_to_recordset($2::jsonb) AS r(course_id uuid,session_id uuid,student_id uuid,status text)
         ON CONFLICT(session_id,student_id) DO UPDATE SET status=EXCLUDED.status,behavior=CASE WHEN EXCLUDED.status IN ('A','E','R') THEN NULL ELSE attendance.behavior END,participation=CASE WHEN EXCLUDED.status IN ('A','E','R') THEN NULL ELSE attendance.participation END,discipline=CASE WHEN EXCLUDED.status IN ('A','E','R') THEN NULL ELSE attendance.discipline END,daily_assessment_required=CASE WHEN EXCLUDED.status IN ('A','E','R') THEN false ELSE attendance.daily_assessment_required END,updated_at=now()
         RETURNING session_id,student_id,status,behavior,behavior_max,participation,participation_max,discipline,discipline_max,daily_assessment_required,comment`,
        [
          ownerId,
          JSON.stringify(
            targets.flatMap(({ id, entries }) =>
              entries.map((entry) => ({
                course_id: entry.courseId,
                session_id: id,
                student_id: entry.studentId,
                status: entry.status,
              })),
            ),
          ),
        ],
      )
    ).rows;
    const after = new Map(
      written.map((row) => [`${str(row.session_id)}:${str(row.student_id)}`, row]),
    );
    await tx.query(
      'UPDATE class_sessions SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=ANY($2::uuid[])',
      [ownerId, targets.map((target) => target.id)],
    );
    const history = targets.map(({ id, snapshot, entries, lessonType }) => {
      const state = {
        id,
        lessonType,
        topic: snapshot.topic,
        notes: snapshot.notes,
        revision: snapshot.revision,
        assessmentRevision: snapshot.assessmentRevision,
      };
      const beforeRows = entries.map(({ studentId }) => ({
        studentId,
        row: snapshot.rows.get(studentId) ?? null,
      }));
      const afterRows = entries.map(({ studentId }) => ({
        studentId,
        row: attendanceSnapshot(after.get(`${id}:${studentId}`)!),
      }));
      restoreSessions.push({
        courseId: snapshot.courseId,
        date: snapshot.date,
        block: snapshot.block,
        beforeSession: snapshot.id ? state : null,
        afterSession: { ...state, revision: snapshot.revision + 1 },
        beforeRows,
        afterRows,
      });
      return {
        entityId: id,
        before: { fileName: value.fileName, rows: beforeRows },
        after: { fileName: value.fileName, rows: afterRows },
      };
    });
    await service.logAll(tx, ownerId, 'attendance.imported', history);
    await tx.query(
      'INSERT INTO attendance_import_batches(id,owner_id,file_name,summary,restoration) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)',
      [
        batchId,
        ownerId,
        value.fileName,
        JSON.stringify(summary),
        JSON.stringify({ sessions: restoreSessions }),
      ],
    );
    const receipt: AttendanceImportReceipt = {
      requestId: value.requestId,
      operationId,
      entityId: batchId,
      batchId,
      savedRows: actionable.length,
      revision: 1,
      replayed: false,
      savedAt: new Date().toISOString(),
      imported: summary.imported,
      replaced: summary.replaced,
      unchanged: summary.unchanged,
      conflictsKept: summary.conflictsKept,
      withdrawalsSkipped,
      sessions: summary.sessions,
    };
    return receipt;
  });
}

export async function revertAttendanceImport(
  service: RegistroService,
  ownerId: string,
  batchId: string,
) {
  await service.ensureOwner(ownerId);
  parse(uid, batchId);
  return service.db.transaction(async (tx) => {
    const batch = (
      await tx.query(
        'SELECT id,file_name,summary,restoration,status FROM attendance_import_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [ownerId, batchId],
      )
    ).rows[0];
    if (!batch) throw new AppError(404, 'No encontré esa importación de asistencia.', 'NOT_FOUND');
    if (str(batch.status) === 'reverted') return { batchId, reverted: 0, alreadyReverted: true };
    const restoration = json<{
      sessions: {
        courseId: string;
        date: string;
        block: number;
        beforeSession: {
          id: string;
          lessonType: string;
          topic: string;
          notes: string;
          revision: number;
          assessmentRevision: number;
        } | null;
        afterSession: {
          id: string;
          lessonType: string;
          topic: string;
          notes: string;
          revision: number;
          assessmentRevision: number;
        };
        beforeRows: { studentId: string; row: Row | null }[];
        afterRows: { studentId: string; row: Row | null }[];
      }[];
    }>(batch.restoration, { sessions: [] });
    const normalizeRow = (row: Row | null) =>
      row
        ? {
            status: row.status === null ? null : str(row.status),
            behavior: row.behavior === null ? null : Number(row.behavior),
            behaviorMax: Number(row.behavior_max),
            participation: row.participation === null ? null : Number(row.participation),
            participationMax: Number(row.participation_max),
            discipline: row.discipline === null ? null : Number(row.discipline),
            disciplineMax: Number(row.discipline_max),
            dailyAssessmentRequired: Boolean(row.daily_assessment_required),
            comment: str(row.comment),
          }
        : null;
    const conflicts: string[] = [];
    const sessionIds = restoration.sessions.map((session) => session.afterSession.id);
    const currentSessions = new Map(
      (
        await tx.query(
          'SELECT id,revision,assessment_revision,lesson_type,topic,notes FROM class_sessions WHERE owner_id=$1 AND id=ANY($2::uuid[]) ORDER BY session_date,block,id FOR UPDATE',
          [ownerId, sessionIds],
        )
      ).rows.map((row) => [str(row.id), row]),
    );
    const currentRows = new Map<string, Map<string, Row>>();
    for (const row of (
      await tx.query(
        'SELECT session_id,student_id,status,behavior,behavior_max,participation,participation_max,discipline,discipline_max,daily_assessment_required,comment FROM attendance WHERE owner_id=$1 AND session_id=ANY($2::uuid[])',
        [ownerId, sessionIds],
      )
    ).rows) {
      const marks = currentRows.get(str(row.session_id)) ?? new Map<string, Row>();
      marks.set(str(row.student_id), row);
      currentRows.set(str(row.session_id), marks);
    }
    for (const session of restoration.sessions) {
      const current = currentSessions.get(session.afterSession.id);
      if (
        !current ||
        Number(current.revision) !== session.afterSession.revision ||
        Number(current.assessment_revision) !== session.afterSession.assessmentRevision ||
        str(current.lesson_type) !== session.afterSession.lessonType ||
        str(current.topic) !== session.afterSession.topic ||
        str(current.notes) !== session.afterSession.notes
      ) {
        conflicts.push(`${session.date} bloque ${session.block}`);
        continue;
      }
      const marks = currentRows.get(session.afterSession.id) ?? new Map<string, Row>();
      for (const expected of session.afterRows)
        if (
          payloadHash(normalizeRow(marks.get(expected.studentId) ?? null)) !==
          payloadHash(expected.row)
        )
          conflicts.push(
            `${session.date} bloque ${session.block}, estudiante ${expected.studentId.slice(0, 8)}`,
          );
      if (!session.beforeSession && marks.size !== session.afterRows.length)
        conflicts.push(`${session.date} bloque ${session.block}, contiene registros posteriores`);
    }
    if (conflicts.length)
      throw new AppError(
        409,
        `No deshice nada porque hay cambios posteriores en: ${conflicts.slice(0, 8).join('; ')}${conflicts.length > 8 ? '…' : ''}.`,
        'IMPORT_REVERT_CONFLICT',
      );
    const restored = restoration.sessions.flatMap((session) =>
      session.beforeRows.map(({ studentId, row }) => ({
        session_id: session.afterSession.id,
        student_id: studentId,
        previous: row,
      })),
    );
    const reverted = restored.length;
    await tx.query(
      `DELETE FROM attendance a USING jsonb_to_recordset($2::jsonb) AS r(session_id uuid,student_id uuid)
       WHERE a.owner_id=$1 AND a.session_id=r.session_id AND a.student_id=r.student_id`,
      [ownerId, JSON.stringify(restored.filter((item) => !item.previous))],
    );
    await tx.query(
      `UPDATE attendance a SET status=r.status,behavior=r.behavior,behavior_max=r."behaviorMax",participation=r.participation,participation_max=r."participationMax",discipline=r.discipline,discipline_max=r."disciplineMax",daily_assessment_required=r."dailyAssessmentRequired",comment=r.comment,updated_at=now()
       FROM jsonb_to_recordset($2::jsonb) AS r(session_id uuid,student_id uuid,status text,behavior numeric,"behaviorMax" numeric,participation numeric,"participationMax" numeric,discipline numeric,"disciplineMax" numeric,"dailyAssessmentRequired" boolean,comment text)
       WHERE a.owner_id=$1 AND a.session_id=r.session_id AND a.student_id=r.student_id`,
      [
        ownerId,
        JSON.stringify(
          restored.flatMap(({ session_id, student_id, previous }) =>
            previous ? [{ ...previous, session_id, student_id }] : [],
          ),
        ),
      ],
    );
    // Las clases que creó la importación desaparecen; las que ya existían recuperan sus datos.
    await tx.query('DELETE FROM class_sessions WHERE owner_id=$1 AND id=ANY($2::uuid[])', [
      ownerId,
      restoration.sessions
        .filter((session) => !session.beforeSession)
        .map((session) => session.afterSession.id),
    ]);
    await tx.query(
      `UPDATE class_sessions s SET lesson_type=r."lessonType",topic=r.topic,notes=r.notes,revision=s.revision+1,updated_at=now()
       FROM jsonb_to_recordset($2::jsonb) AS r(id uuid,"lessonType" text,topic text,notes text)
       WHERE s.owner_id=$1 AND s.id=r.id`,
      [
        ownerId,
        JSON.stringify(
          restoration.sessions.flatMap((session) =>
            session.beforeSession
              ? [{ ...session.beforeSession, id: session.afterSession.id }]
              : [],
          ),
        ),
      ],
    );
    await service.logAll(
      tx,
      ownerId,
      'attendance.import.reverted',
      restoration.sessions.map((session) => ({
        entityId: session.afterSession.id,
        before: { fileName: str(batch.file_name), rows: session.afterRows },
        after: { fileName: str(batch.file_name), restored: session.beforeRows },
      })),
    );
    await tx.query(
      "UPDATE attendance_import_batches SET status='reverted',reverted_at=now() WHERE owner_id=$1 AND id=$2",
      [ownerId, batchId],
    );
    return { batchId, reverted, alreadyReverted: false };
  });
}

export async function attendanceImports(service: RegistroService, ownerId: string) {
  await service.ensureOwner(ownerId);
  return (
    await service.db.query(
      'SELECT id,file_name,summary,status,created_at::text AS created_at,reverted_at::text AS reverted_at FROM attendance_import_batches WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 30',
      [ownerId],
    )
  ).rows.map((row) => ({
    id: str(row.id),
    fileName: str(row.file_name),
    summary: json<Record<string, unknown>>(row.summary, {}),
    status: str(row.status),
    createdAt: str(row.created_at),
    revertedAt: row.reverted_at ? str(row.reverted_at) : null,
  }));
}
