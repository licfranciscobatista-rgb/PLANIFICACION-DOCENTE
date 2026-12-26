import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  assemble,
  copyDocument,
  documents,
  impact,
  lockCourse,
  storeDocument,
} from './course-documents';
import type { DBAdapter } from './db';
import {
  AppError,
  type CourseHandovers,
  type HandoverCreated,
  type HandoverPreview,
} from './model';
import { formatReportTimestamp } from './school-clock';
import type { RegistroService } from './service';

/**
 * Entrega de un curso a otro docente. Quien entrega emite el acta y recibe un código; el curso queda
 * en solo lectura hasta que lo acepte la cuenta con el correo indicado o se cancele la entrega.
 *
 * Al aceptar no se copia nada: en una sola transacción cambia el dueño de todas las filas del curso,
 * que conservan su identidad y su contenido. Con quien entrega se queda el acta, su historial, su
 * biblioteca de recursos y, salvo que decida compartirlas, sus observaciones privadas.
 */
const VALID_DAYS = 14;

/** Tablas del curso que cambian de cuenta. `tests/course-handover.test.ts` avisa si falta una. */
export const MOVED_TABLES = [
  'students',
  'class_sessions',
  'scheduled_sessions',
  'attendance',
  'daily_assessment_windows',
  'specific_competencies',
  'activities',
  'course_sequence_plans',
  'grades',
  'period_scores',
  'quick_grade_batches',
  'quick_grade_scores',
  'course_period_parts',
  'student_recoveries',
  'student_followups',
  'family_messages',
  'course_closed_rules',
] as const;
/** Las que se reconocen por la actividad o la matriz a la que pertenecen. */
export const MOVED_BY_PARENT = {
  activity_criteria: ['activity_id', 'activities'],
  grade_criterion_ratings: ['activity_id', 'activities'],
  quick_grade_columns: ['batch_id', 'quick_grade_batches'],
} as const;
/** Lo que menciona un curso y sigue siendo de quien entrega. */
export const KEPT_TABLES = {
  course_closing_archives: 'actas que emitió; quien recibe obtiene la de entrega',
  teaching_resources: 'biblioteca del docente: solo pierde el vínculo con el curso',
  course_handovers: 'constancia de la entrega',
} as const;

const uuid = z.string().uuid();
const emailAddress = z.string().trim().toLowerCase().max(254).email('Escribe un correo válido.');
const createSchema = z.object({
  courseId: uuid,
  email: emailAddress,
  reason: z.string().trim().min(5, 'Escribe el motivo de la entrega.').max(300),
  sharePrivate: z.boolean().default(false),
});
const acceptSchema = z.object({
  code: z.string().trim(),
  courseCode: z.string().trim().min(1).max(40).optional(),
});
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new AppError(400, result.error.issues[0]!.message);
  return result.data;
}
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');
export interface Account {
  id: string;
  name: string;
  email: string;
}
const emailOf = (account: Account) => account.email.trim().toLowerCase();

async function log(
  tx: DBAdapter,
  owner: string,
  operation: string,
  courseId: string,
  before: unknown,
  after: unknown,
) {
  await tx.query(
    'INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
    [randomUUID(), owner, operation, courseId, JSON.stringify(before), JSON.stringify(after)],
  );
}

export async function createHandover(
  db: DBAdapter,
  service: RegistroService,
  owner: string,
  account: Account,
  input: unknown,
): Promise<HandoverCreated> {
  const value = parse(createSchema, input);
  if (value.email === emailOf(account))
    throw new AppError(400, 'Usa el correo del docente que recibirá el curso.');
  const code = randomBytes(32).toString('base64url');
  return db.transaction(async (tx) => {
    // Espera a lo que se esté guardando; desde aquí el curso no cambia hasta que se entregue.
    const course = await lockCourse(tx, owner, value.courseId);
    await tx.query('SELECT period FROM evaluation_plans WHERE owner_id=$1 FOR SHARE', [owner]);
    await tx.query('SELECT period FROM period_score_plans WHERE owner_id=$1 FOR SHARE', [owner]);
    if (await openHandover(tx, course.id))
      throw new AppError(409, 'Este curso ya tiene una entrega en espera.');
    if (course.archived)
      throw new AppError(409, 'Restaura primero el curso archivado para poder entregarlo.');
    const reader = service.readOnly(tx);
    const teacher = await reader.teacherProfile(owner);
    const results = await reader.annualRecovery(owner, course.id);
    const counts = await impact(tx, owner, course.id);
    if (!counts.estudiantes)
      throw new AppError(409, 'Este curso no tiene estudiantes: no hay nada que entregar.');
    const { document } = await assemble(
      tx,
      owner,
      course,
      teacher,
      results,
      'ENTREGA',
      value.reason,
      {
        recipientEmail: value.email,
        closings: (
          await tx.query<{ period: string; version: number; sha256: string }>(
            `SELECT DISTINCT ON (period) period,version,sha256 FROM course_closing_archives
             WHERE owner_id=$1 AND course_id=$2 AND period=ANY($3::text[])
             ORDER BY period,version DESC`,
            [owner, course.id, course.closed_periods],
          )
        ).rows,
        pendingWork: (
          await tx.query<{
            period: string;
            title: string;
            date: string;
            graded: number;
            students: number;
          }>(
            `SELECT a.period,a.title,a.activity_date::text AS date,
               count(g.student_id) FILTER (WHERE g.score IS NOT NULL)::int AS graded,count(*)::int AS students
             FROM activities a JOIN students s ON s.owner_id=a.owner_id AND s.course_id=a.course_id AND s.active
             LEFT JOIN grades g ON g.owner_id=a.owner_id AND g.activity_id=a.id AND g.student_id=s.id
             WHERE a.owner_id=$1 AND a.course_id=$2 AND a.active_for_grading
             GROUP BY a.id HAVING count(g.student_id) FILTER (WHERE g.score IS NOT NULL)<count(*)
             ORDER BY a.period,a.activity_date,a.title LIMIT 200`,
            [owner, course.id],
          )
        ).rows,
        lastClass:
          (
            await tx.query<{ date: string | null }>(
              `SELECT max(s.session_date)::text AS date FROM class_sessions s WHERE s.owner_id=$1 AND s.course_id=$2
               AND EXISTS(SELECT 1 FROM attendance a WHERE a.owner_id=s.owner_id AND a.session_id=s.id AND a.status IS NOT NULL)`,
              [owner, course.id],
            )
          ).rows[0]?.date ?? null,
        privateNotes: value.sharePrivate ? 0 : (await privateNotes(tx, owner, course.id)).length,
      },
    );
    await storeDocument(tx, owner, document);
    const revision = (
      await tx.query<{ revision: string }>(
        `UPDATE courses SET archived=true,archived_at=now(),lifecycle_revision=lifecycle_revision+1
         WHERE owner_id=$1 AND id=$2 RETURNING lifecycle_revision::text AS revision`,
        [owner, course.id],
      )
    ).rows[0]!.revision;
    const id = randomUUID();
    const { expiresAt } = (
      await tx.query<{ expiresAt: string }>(
        `INSERT INTO course_handovers(id,owner_id,course_id,course_code,course_name,school_year,from_label,recipient_email,reason,archive_id,source_revision,counts,share_private,code_hash,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,now()+make_interval(days=>$15))
         RETURNING to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "expiresAt"`,
        [
          id,
          owner,
          course.id,
          course.code,
          course.name,
          course.school_year,
          (teacher.fullName || account.name || 'Docente').slice(0, 150),
          value.email,
          value.reason,
          document.id,
          revision,
          JSON.stringify(counts),
          value.sharePrivate,
          hashCode(code),
          VALID_DAYS,
        ],
      )
    ).rows[0]!;
    await log(
      tx,
      owner,
      'course.handover.created',
      course.id,
      {},
      {
        code: course.code,
        recipientEmail: value.email,
        reason: value.reason,
        archiveId: document.id,
        sha256: document.sha256,
      },
    );
    return { id, code, expiresAt, archiveId: document.id };
  });
}

const privateNotes = async (tx: DBAdapter, owner: string, courseId: string) =>
  (
    await tx.query<{ note: Record<string, unknown> }>(
      `SELECT jsonb_build_object('date',f.entry_date,'period',f.period,'kind',f.kind,'title',f.title,'notes',f.notes,'resolved',f.resolved,'number',s.number,'student',s.name) AS note
       FROM student_followups f JOIN students s ON s.owner_id=f.owner_id AND s.id=f.student_id
       WHERE f.owner_id=$1 AND f.course_id=$2 AND f.visibility='docente' ORDER BY f.entry_date,s.number,f.id`,
      [owner, courseId],
    )
  ).rows.map((row) => row.note);

async function openHandover(tx: DBAdapter, courseId: string) {
  return (
    await tx.query(
      'SELECT id FROM course_handovers WHERE course_id=$1 AND accepted_at IS NULL AND cancelled_at IS NULL',
      [courseId],
    )
  ).rows[0];
}
/** Mientras espera al otro docente, el curso no se restaura ni se borra por otra vía. */
export async function assertNotInHandover(tx: DBAdapter, courseId: string) {
  if (await openHandover(tx, courseId))
    throw new AppError(
      409,
      'Este curso está en entrega a otro docente. Cancela primero la entrega en Ajustes avanzados.',
      'COURSE_IN_HANDOVER',
    );
}

/** Deshace la entrega: el código deja de servir y el curso vuelve a estar disponible. */
export async function cancelHandover(db: DBAdapter, owner: string, input: unknown) {
  const { id } = parse(z.object({ id: uuid }), input);
  return db.transaction(async (tx) => {
    const handover = (
      await tx.query<{
        course_id: string;
        accepted_at: string | null;
        cancelled_at: string | null;
      }>(
        'SELECT course_id,accepted_at,cancelled_at FROM course_handovers WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, id],
      )
    ).rows[0];
    if (!handover) throw new AppError(404, 'No se encontró la entrega.');
    if (handover.accepted_at)
      throw new AppError(
        409,
        'El otro docente ya recibió el curso; esta entrega no se puede deshacer.',
      );
    if (handover.cancelled_at) return { id };
    await tx.query('UPDATE course_handovers SET cancelled_at=now(),code_hash=NULL WHERE id=$1', [
      id,
    ]);
    await tx.query(
      'UPDATE courses SET archived=false,archived_at=NULL,lifecycle_revision=lifecycle_revision+1 WHERE owner_id=$1 AND id=$2',
      [owner, handover.course_id],
    );
    await log(tx, owner, 'course.handover.cancelled', handover.course_id, {}, { id });
    return { id };
  });
}

export async function listHandovers(db: DBAdapter, owner: string): Promise<CourseHandovers> {
  const utc = (column: string) =>
    `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
  const [outgoing, received] = await Promise.all([
    db.query<CourseHandovers['outgoing'][number]>(
      `SELECT id,course_id AS "courseId",course_code AS "courseCode",course_name AS "courseName",recipient_email AS "recipientEmail",
         ${utc('created_at')} AS "createdAt",${utc('expires_at')} AS "expiresAt",${utc('accepted_at')} AS "acceptedAt",
         archive_id AS "archiveId",jsonb_array_length(private_notes) AS "privateNotes",
         CASE WHEN accepted_at IS NOT NULL THEN 'entregado' WHEN expires_at<=now() THEN 'vencido' ELSE 'esperando' END AS status
       FROM course_handovers WHERE owner_id=$1 AND cancelled_at IS NULL ORDER BY created_at DESC,id`,
      [owner],
    ),
    db.query<CourseHandovers['received'][number]>(
      `SELECT h.id,h.course_id AS "courseId",h.course_code AS "courseCode",h.course_name AS "courseName",h.from_label AS "fromLabel",
         ${utc('h.accepted_at')} AS "acceptedAt",h.recipient_archive_id AS "archiveId",
         COALESCE((SELECT jsonb_agg(r.period ORDER BY r.period) FROM course_closed_rules r JOIN courses c ON c.id=r.course_id AND c.owner_id=r.owner_id
           WHERE r.owner_id=$1 AND r.course_id=h.course_id AND r.inherited AND NOT r.period=ANY(c.closed_periods) AND NOT 'ANUAL'=ANY(c.closed_periods)),'[]'::jsonb) AS "inheritedPeriods"
       FROM course_handovers h WHERE h.recipient_owner=$1 ORDER BY h.accepted_at DESC,h.id`,
      [owner],
    ),
  ]);
  return { outgoing: outgoing.rows, received: received.rows };
}

/** Observaciones privadas que se quedaron con quien entregó el curso. */
export async function privateNotesDocument(db: DBAdapter, owner: string, id: unknown) {
  const handover = (
    await db.query<{
      course_code: string;
      course_name: string;
      recipient_email: string;
      accepted_at: string;
      private_notes: Record<string, unknown>[];
    }>(
      'SELECT course_code,course_name,recipient_email,accepted_at,private_notes FROM course_handovers WHERE owner_id=$1 AND id=$2',
      [owner, parse(uuid, id)],
    )
  ).rows[0];
  if (!handover) throw new AppError(404, 'No se encontró la entrega.');
  if (!handover.private_notes.length)
    throw new AppError(404, 'Esta entrega no dejó observaciones privadas.');
  const text = (value: unknown) => String(value ?? '').replace(/\r?\n/g, '\n  ');
  return {
    code: handover.course_code,
    content: [
      `# Observaciones privadas · ${handover.course_code} — ${handover.course_name}`,
      '',
      `Curso entregado a ${handover.recipient_email} el ${formatReportTimestamp(new Date(handover.accepted_at))}. Estas notas no se compartieron.`,
      '',
      ...handover.private_notes.map(
        (note) =>
          `- ${text(note.date)} · ${text(note.number)}. ${text(note.student)} · ${text(note.title)}${note.resolved ? ' (resuelto)' : ''}${note.notes ? `\n  ${text(note.notes)}` : ''}`,
      ),
      '',
    ].join('\n'),
  };
}

type HandoverRow = {
  id: string;
  owner_id: string;
  course_id: string;
  course_code: string;
  course_name: string;
  school_year: string;
  from_label: string;
  archive_id: string;
  source_revision: string;
  counts: Record<string, number>;
  share_private: boolean;
  expires_at: string;
};
/** Busca una entrega vigente para esta cuenta. Ante cualquier fallo no dice cuál fue. */
async function claim(tx: DBAdapter, account: Account, code: string, lock: boolean) {
  const rows = /^[A-Za-z0-9_-]{43}$/.test(code)
    ? (
        await tx.query<HandoverRow>(
          `SELECT h.* FROM course_handovers h JOIN workspaces w ON w.owner_id=h.owner_id
           WHERE h.code_hash=$1 AND h.recipient_email=$2 AND h.accepted_at IS NULL AND h.cancelled_at IS NULL
             AND h.expires_at>now() AND coalesce(w.teacher_owner,w.owner_id)<>$3 ${lock ? 'FOR UPDATE OF h' : ''}`,
          [hashCode(code), emailOf(account), account.id],
        )
      ).rows
    : [];
  if (!rows[0])
    throw new AppError(
      403,
      'Este código no sirve para tu cuenta. Comprueba que esté completo, que no haya vencido y que la entrega se hiciera a tu correo.',
      'HANDOVER_NOT_AVAILABLE',
    );
  return rows[0];
}
/** El registro del mismo año escolar en la cuenta de quien recibe. */
async function recipientWorkspace(tx: DBAdapter, account: Account, year: string, lock: boolean) {
  return (
    await tx.query<{ owner_id: string }>(
      `SELECT owner_id FROM workspaces WHERE coalesce(teacher_owner,owner_id)=$1 AND school_year=$2 ${lock ? 'FOR UPDATE' : ''}`,
      [account.id, year],
    )
  ).rows[0]?.owner_id;
}
const codeTaken = async (tx: DBAdapter, owner: string, code: string) =>
  Boolean(
    (await tx.query('SELECT 1 FROM courses WHERE owner_id=$1 AND code=$2', [owner, code])).rows
      .length,
  );
const activeStudents = async (tx: DBAdapter, owner: string, courseId: string) =>
  Number(
    (
      await tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM students WHERE owner_id=$1 AND course_id=$2 AND active',
        [owner, courseId],
      )
    ).rows[0]!.n,
  );

/** Qué se recibirá con un código, antes de aceptarlo. */
export async function previewHandover(
  db: DBAdapter,
  service: RegistroService,
  account: Account,
  input: unknown,
): Promise<HandoverPreview> {
  const { code } = parse(acceptSchema, input);
  const handover = await claim(db, account, code, false);
  const course = (
    await db.query<Record<string, string | string[] | null>>(
      'SELECT education_level,grade_level,section,subject,closed_periods FROM courses WHERE owner_id=$1 AND id=$2',
      [handover.owner_id, handover.course_id],
    )
  ).rows[0];
  const target = await recipientWorkspace(db, account, handover.school_year, false);
  const incoming = await activeStudents(db, handover.owner_id, handover.course_id);
  const plan = target ? await service.accountPlan(target) : null;
  return {
    courseCode: handover.course_code,
    courseName: handover.course_name,
    subject: String(course?.subject ?? ''),
    gradeLevel: String(course?.grade_level ?? ''),
    section: String(course?.section ?? ''),
    schoolYear: handover.school_year,
    fromLabel: handover.from_label,
    expiresAt: new Date(handover.expires_at).toISOString(),
    closedPeriods: (course?.closed_periods as string[] | undefined) ?? [],
    counts: handover.counts,
    codeTaken: target ? await codeTaken(db, target, handover.course_code) : false,
    blocked: !target
      ? `Abre primero el año escolar ${handover.school_year.replace('-', '–')} en tu cuenta.`
      : plan!.studentLimit !== null && plan!.students + incoming > plan!.studentLimit
        ? `Tu cuenta gratuita permite ${plan!.studentLimit} estudiantes y con este curso tendrías ${plan!.students + incoming}. Activa el plan completo para recibirlo.`
        : null,
  };
}

/** Períodos del curso que ya tienen datos: conservan las reglas con las que se registraron. */
const usedPeriods = async (tx: DBAdapter, owner: string, courseId: string) =>
  (
    await tx.query<{ period: string }>(
      `SELECT DISTINCT p.period FROM (
         SELECT period FROM activities WHERE owner_id=$1 AND course_id=$2
         UNION SELECT period FROM quick_grade_batches WHERE owner_id=$1 AND course_id=$2
         UNION SELECT period FROM period_scores WHERE owner_id=$1 AND course_id=$2
         UNION SELECT period FROM course_closed_rules WHERE owner_id=$1 AND course_id=$2
         UNION SELECT assessment_period FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2
         UNION SELECT e.period FROM evaluation_plans e JOIN class_sessions s ON s.owner_id=e.owner_id
           AND s.session_date BETWEEN (e.config->>'startDate')::date AND (e.config->>'endDate')::date
           WHERE e.owner_id=$1 AND s.course_id=$2
       ) p JOIN evaluation_plans e ON e.owner_id=$1 AND e.period=p.period ORDER BY 1`,
      [owner, courseId],
    )
  ).rows.map((row) => row.period);

/** Recibe el curso: todo o nada, y una sola vez aunque el código se envíe dos veces. */
export async function acceptHandover(
  db: DBAdapter,
  service: RegistroService,
  account: Account,
  input: unknown,
) {
  const value = parse(acceptSchema, input);
  return db.transaction(async (tx) => {
    const handover = await claim(tx, account, value.code, true);
    const from = handover.owner_id;
    const courseId = handover.course_id;
    const to = await recipientWorkspace(tx, account, handover.school_year, true);
    if (!to)
      throw new AppError(
        409,
        `Abre primero el año escolar ${handover.school_year.replace('-', '–')} en tu cuenta.`,
      );
    const course = await lockCourse(tx, from, courseId);
    if (!course.archived || String(course.lifecycle_revision) !== String(handover.source_revision))
      throw new AppError(409, 'El curso cambió después del acta. Pide una entrega nueva.');
    const code = (value.courseCode ?? course.code).toUpperCase();
    if (await codeTaken(tx, to, code))
      throw new AppError(
        409,
        `Ya tienes un curso con el código ${code}. Escribe otro para el que recibes.`,
        'COURSE_CODE_TAKEN',
      );
    const plan = await service.accountPlan(to, tx);
    const incoming = await activeStudents(tx, from, courseId);
    if (plan.studentLimit !== null && plan.students + incoming > plan.studentLimit)
      throw new AppError(
        402,
        `La cuenta gratuita permite hasta ${plan.studentLimit} estudiantes y con este curso tendrías ${plan.students + incoming}.`,
        'PLAN_LIMIT',
      );

    // Desde aquí la base solo admite cambiar de dueño las filas de este curso.
    await tx.query("SELECT set_config('registro.handover',$1,true)", [courseId]);
    await tx.query('SET CONSTRAINTS ALL DEFERRED');

    // Las reglas con las que se calificó viajan con el curso: el plan de quien recibe puede ser otro.
    const profile = await service.readOnly(tx).courseEvaluationProfileConfig(from, courseId);
    const periods = await usedPeriods(tx, from, courseId);
    await tx.query(
      `INSERT INTO course_closed_rules(owner_id,course_id,period,plan,sheet,profile,inherited)
       SELECT e.owner_id,$2::uuid,e.period,e.config-'sequence',
         jsonb_build_object('period',e.period,'revision',coalesce(s.revision,0),'enabled',coalesce(s.enabled,false),'columns',coalesce(s.columns,'[]'::jsonb)),
         $4::jsonb,true
       FROM evaluation_plans e LEFT JOIN period_score_plans s ON s.owner_id=e.owner_id AND s.period=e.period
       WHERE e.owner_id=$1 AND e.period=ANY($3::text[])
       ON CONFLICT(owner_id,course_id,period) DO NOTHING`,
      [from, courseId, periods, JSON.stringify(profile)],
    );
    await tx.query(
      "UPDATE course_closed_rules SET inherited=true WHERE owner_id=$1 AND course_id=$2 AND period<>'ANUAL'",
      [from, courseId],
    );
    // Quien recibe necesita que esos períodos existan en su registro; los suyos no se tocan.
    await tx.query(
      `INSERT INTO evaluation_plans(owner_id,period,config,active)
       SELECT $2,period,config-'sequence',false FROM evaluation_plans WHERE owner_id=$1 AND period=ANY($3::text[])
       ON CONFLICT(owner_id,period) DO NOTHING`,
      [from, to, periods],
    );
    await tx.query(
      `INSERT INTO period_score_plans(owner_id,period)
       SELECT DISTINCT $2,period FROM period_scores WHERE owner_id=$1 AND course_id=$3::uuid
       ON CONFLICT(owner_id,period) DO NOTHING`,
      [from, to, courseId],
    );

    const kept = handover.share_private ? [] : await privateNotes(tx, from, courseId);
    if (kept.length)
      await tx.query(
        "DELETE FROM student_followups WHERE owner_id=$1 AND course_id=$2 AND visibility='docente'",
        [from, courseId],
      );
    await tx.query(
      'UPDATE teaching_resources SET course_id=NULL WHERE owner_id=$1 AND course_id=$2',
      [from, courseId],
    );
    await tx.query(
      `UPDATE teacher_timetables SET entries=coalesce((SELECT jsonb_agg(item ORDER BY pos)
         FROM jsonb_array_elements(entries) WITH ORDINALITY AS e(item,pos) WHERE item->>'courseId' IS DISTINCT FROM $2),'[]'::jsonb),
         revision=revision+1,updated_at=now() WHERE owner_id=$1 AND entries @> jsonb_build_array(jsonb_build_object('courseId',$2::text))`,
      [from, courseId],
    );

    // Primero las que se buscan por su actividad o matriz, mientras esta sigue en la cuenta anterior.
    let rows = 0;
    const move = async (table: string, own: string, extra = '') => {
      const moved = await tx.query<{ n: number }>(
        `WITH moved AS (UPDATE ${table} SET owner_id=$2${extra} WHERE owner_id=$1 AND ${own} RETURNING 1) SELECT count(*)::int AS n FROM moved`,
        [from, to, courseId],
      );
      rows += Number(moved.rows[0]!.n);
    };
    for (const [table, [column, parent]] of Object.entries(MOVED_BY_PARENT))
      await move(
        table,
        `${column} IN (SELECT id FROM ${parent} WHERE owner_id=$1 AND course_id=$3)`,
        table === 'activity_criteria' ? ',catalog_criterion_id=NULL' : '',
      );
    for (const table of MOVED_TABLES)
      await move(table, 'course_id=$3', table === 'activities' ? ',shared_id=NULL' : '');
    await tx.query(
      `UPDATE courses SET owner_id=$2,code=$4,archived=false,archived_at=NULL,lifecycle_revision=lifecycle_revision+1,
         evaluation_profile=coalesce(evaluation_profile,$5::jsonb) WHERE owner_id=$1 AND id=$3`,
      [from, to, courseId, code, JSON.stringify(profile)],
    );
    // Comprueba ya todas las llaves: si algo del curso quedó atrás, no se entrega nada.
    await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
    await tx.query("SELECT set_config('registro.handover','',true)");

    const [document] = await documents(tx, from, handover.archive_id);
    const copy = await copyDocument(tx, to, document!);
    await tx.query(
      `UPDATE course_handovers SET accepted_at=now(),recipient_owner=$2,recipient_archive_id=$3,private_notes=$4::jsonb,code_hash=NULL WHERE id=$1`,
      [handover.id, to, copy.id, JSON.stringify(kept)],
    );
    const detail = { code, archiveId: copy.id, sha256: document!.sha256, rows };
    await log(
      tx,
      from,
      'course.handover.delivered',
      courseId,
      { code: course.code },
      {
        ...detail,
        archiveId: document!.id,
        privateNotesKept: kept.length,
      },
    );
    await log(tx, to, 'course.received', courseId, {}, { ...detail, from: handover.from_label });
    return { courseId, code, rows };
  });
}

/** Deja de usar las reglas recibidas en los períodos abiertos y sigue el plan de esta cuenta. */
export async function followOwnRules(db: DBAdapter, owner: string, input: unknown) {
  const { courseId } = parse(z.object({ courseId: uuid }), input);
  return db.transaction(async (tx) => {
    const course = await lockCourse(tx, owner, courseId);
    if (course.archived) throw new AppError(409, 'Restaura primero el curso.', 'COURSE_LOCKED');
    const orphan = (
      await tx.query<{ period: string }>(
        `SELECT DISTINCT r.period FROM course_closed_rules r
         JOIN period_scores p ON p.owner_id=r.owner_id AND p.course_id=r.course_id AND p.period=r.period AND p.score IS NOT NULL
         LEFT JOIN period_score_plans s ON s.owner_id=r.owner_id AND s.period=r.period
         WHERE r.owner_id=$1 AND r.course_id=$2 AND r.inherited AND NOT r.period=ANY($3::text[])
           AND NOT coalesce(s.columns,'[]'::jsonb) @> jsonb_build_array(jsonb_build_object('id',p.column_id::text))`,
        [owner, courseId, course.closed_periods],
      )
    ).rows.map((row) => row.period);
    if (orphan.length)
      throw new AppError(
        409,
        `${orphan.join(', ')} tiene notas en el cuadro directo recibido con el curso. Tu cuadro no tiene esas columnas y las notas dejarían de contar.`,
      );
    const released = await tx.query<{ period: string }>(
      `DELETE FROM course_closed_rules WHERE owner_id=$1 AND course_id=$2 AND inherited AND period<>'ANUAL'
         AND NOT period=ANY($3::text[]) AND NOT 'ANUAL'=ANY($3::text[]) RETURNING period`,
      [owner, courseId, course.closed_periods],
    );
    const periods = released.rows.map((row) => row.period).sort();
    if (periods.length)
      await log(tx, owner, 'course.own-rules', courseId, { inherited: periods }, {});
    return { courseId, periods };
  });
}
