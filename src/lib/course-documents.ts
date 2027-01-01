import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { DBAdapter } from './db';
import { payloadHash } from './engine';
import {
  AppError,
  type ClosingMetadata,
  type CourseClosingArchive,
  type TeacherProfile,
} from './model';
import { FINAL_STAGE_LABELS, stageScores, type CourseAnnualRecoverySummary } from './recovery';
import { formatReportTimestamp } from './school-clock';

const fields = `id, course_id AS "courseId",course_code AS "courseCode",course_name AS "courseName",period,education_level AS "educationLevel",student_count AS "studentCount",sha256,closed_at AS "closedAt",school_year AS "schoolYear",archive_type AS "archiveType",version,previous_archive_id AS "previousArchiveId",source_revision::text AS "sourceRevision",created_by AS "createdBy", integrity_signature AS "integritySignature"`;
export async function closingIndex(tx: DBAdapter, owner: string) {
  return (
    await tx.query<ClosingMetadata>(
      `SELECT ${fields} FROM course_closing_archives WHERE owner_id=$1 ORDER BY closed_at DESC,id`,
      [owner],
    )
  ).rows;
}
const hash = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/**
 * `hmac:` la firmó el servidor con su clave; `sha256:`, sin clave. `restored:` es la marca de un acta
 * que volvió de un respaldo sin poder demostrar que la emitió este sistema: se conserva y se puede
 * leer, pero no se certifica.
 */
type SignatureKind = 'hmac' | 'sha256' | 'restored';
function signature(
  a: CourseClosingArchive,
  owner: string,
  kind: SignatureKind = process.env.COURSE_ARCHIVE_SIGNING_KEY ? 'hmac' : 'sha256',
) {
  const { integritySignature, markdownContent, ...metadata } = a;
  void integritySignature;
  void markdownContent;
  const digest = payloadHash({ owner, ...metadata, closedAt: new Date(a.closedAt).toISOString() });
  const key = process.env.COURSE_ARCHIVE_SIGNING_KEY;
  return kind === 'hmac' && key
    ? 'hmac:' + createHmac('sha256', key).update(digest).digest('hex')
    : `${kind === 'restored' ? kind : 'sha256'}:${digest}`;
}
export const isRestored = (a: Pick<ClosingMetadata, 'integritySignature'>) =>
  Boolean(a.integritySignature?.startsWith('restored:'));

/** Solo quien tiene la clave del servidor pudo firmar así esa acta para ese registro. */
export const signedByServer = (a: CourseClosingArchive, owner: string) =>
  hash(a.markdownContent) === a.sha256 &&
  Boolean(process.env.COURSE_ARCHIVE_SIGNING_KEY) &&
  signature(a, owner, 'hmac') === a.integritySignature;

/** La misma acta, dato por dato: texto, resultados y versión. La firma no cuenta. */
export const sameDocument = (a: CourseClosingArchive, b: CourseClosingArchive) => {
  const content = (item: CourseClosingArchive) =>
    payloadHash({
      ...item,
      integritySignature: null,
      closedAt: new Date(item.closedAt).toISOString(),
    });
  return content(a) === content(b);
};

/** La firma que lleva un acta al entrar en otro registro de la misma cuenta. */
export const signRestored = (a: CourseClosingArchive, owner: string, certified: boolean) =>
  signature(a, owner, certified ? undefined : 'restored');
export async function documents(tx: DBAdapter, owner: string, id?: string) {
  const rows = (
    await tx.query<CourseClosingArchive>(
      `SELECT ${fields},markdown_content AS "markdownContent",summary_json AS summary FROM course_closing_archives WHERE owner_id=$1 ${id ? 'AND id=$2' : ''} ORDER BY closed_at DESC,id`,
      id ? [owner, id] : [owner],
    )
  ).rows;
  if (id && !rows.length) throw new AppError(404, 'No se encontró el documento.');
  for (const a of rows) {
    const kind = a.integritySignature?.split(':')[0];
    const expected = signature(
      a,
      owner,
      kind === 'sha256' || kind === 'restored' ? kind : undefined,
    );
    if (
      hash(a.markdownContent) !== a.sha256 ||
      ((a.archiveType !== 'legacy' || kind === 'restored') && expected !== a.integritySignature)
    )
      throw new AppError(
        409,
        'El acta ' +
          a.id +
          ' no supera la verificación de integridad. Se conserva el original para revisión.',
      );
  }
  return rows;
}
export type LockedCourse = {
  id: string;
  code: string;
  name: string;
  education_level: string | null;
  grade_level: string;
  section: string;
  subject: string;
  shift: string;
  school_year: string;
  archived: boolean;
  closed_periods: string[];
  lifecycle_revision: string;
  archived_at: string | null;
};
export async function lockCourse(tx: DBAdapter, owner: string, id: string) {
  const row = (
    await tx.query<LockedCourse>('SELECT * FROM courses WHERE owner_id=$1 AND id=$2 FOR UPDATE', [
      owner,
      id,
    ])
  ).rows[0];
  if (!row) throw new AppError(404, 'Curso no encontrado.');
  return row;
}
export async function impact(tx: DBAdapter, owner: string, id: string) {
  const row = (
    await tx.query<Record<string, number>>(
      `SELECT
 (SELECT count(*)::int FROM students WHERE owner_id=$1 AND course_id=$2) AS estudiantes,
 (SELECT count(*)::int FROM activities WHERE owner_id=$1 AND course_id=$2) AS actividades,
 (SELECT count(*)::int FROM specific_competencies WHERE owner_id=$1 AND course_id=$2) AS competencias,
 (SELECT count(*)::int FROM quick_grade_scores WHERE owner_id=$1 AND course_id=$2) AS notas_rapidas,
 (SELECT count(*)::int FROM period_scores WHERE owner_id=$1 AND course_id=$2) AS notas_periodo,
 (SELECT count(*)::int FROM teacher_timetables t CROSS JOIN LATERAL jsonb_array_elements(t.entries) e WHERE t.owner_id=$1 AND e->>'courseId'=($2::uuid)::text) AS bloques,
 (SELECT count(*)::int FROM class_sessions WHERE owner_id=$1 AND course_id=$2) AS clases,
 (SELECT count(*)::int FROM attendance WHERE owner_id=$1 AND course_id=$2) AS asistencias,
 (SELECT count(*)::int FROM grades WHERE owner_id=$1 AND course_id=$2) AS calificaciones,
 (SELECT count(*)::int FROM quick_grade_batches WHERE owner_id=$1 AND course_id=$2) AS matrices,
 (SELECT count(*)::int FROM student_recoveries WHERE owner_id=$1 AND course_id=$2) AS recuperaciones,
 (SELECT count(*)::int FROM student_followups WHERE owner_id=$1 AND course_id=$2) AS seguimientos,
 (SELECT count(*)::int FROM family_messages WHERE owner_id=$1 AND course_id=$2) AS mensajes,
 (SELECT count(*)::int FROM teaching_resources WHERE owner_id=$1 AND course_id=$2) AS recursos,
 (SELECT count(*)::int FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2) AS planes,
 (SELECT count(*)::int FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2) AS sesiones,
 (SELECT count(*)::int FROM daily_assessment_windows WHERE owner_id=$1 AND course_id=$2) AS ventanas,
 (SELECT count(*)::int FROM course_period_parts WHERE owner_id=$1 AND course_id=$2) AS partes`,
      [owner, id],
    )
  ).rows[0];
  return row;
}
export function retentionMessage(c: LockedCourse, counts: Record<string, number>) {
  if (!Object.values(counts).some(Boolean)) return '';
  if (!c.archived || !c.archived_at) return 'Archiva primero el curso para proteger sus datos.';
  const days = process.env.COURSE_RETENTION_DAYS;
  if (!days || !/^\d{1,5}$/.test(days))
    return 'La conservación de cursos con datos es indefinida hasta que la institución configure un plazo.';
  const until = new Date(new Date(c.archived_at).getTime() + Number(days) * 86400000);
  return Date.now() < until.getTime()
    ? 'Conservación obligatoria hasta ' + formatReportTimestamp(until)
    : '';
}
function cell(v: unknown) {
  return String(v ?? '—')
    .replace(/[\r\n|]/g, ' ')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
/** Lo que el acta de entrega añade a los resultados del curso. */
export interface HandoverDetails {
  recipientEmail: string;
  /** Actas ya emitidas de los períodos cerrados. */
  closings: { period: string; version: number; sha256: string }[];
  /** Actividades que todavía no tienen la nota de todos los estudiantes activos. */
  pendingWork: { period: string; title: string; date: string; graded: number; students: number }[];
  lastClass: string | null;
  /** Observaciones que quedan con el docente que entrega. */
  privateNotes: number;
}
/** Cada nota escrita hasta hoy, en columnas: actividades, cuadro directo y capturas sin asignar. */
async function recordedScores(tx: DBAdapter, owner: string, courseId: string) {
  const { rows } = await tx.query<{
    id: string;
    period: string;
    label: string;
    max: string;
    scores: Record<string, number>;
  }>(
    `SELECT * FROM (
       SELECT a.id::text AS id,a.period,a.title||' ('||a.activity_date::text||')' AS label,a.max_points::text AS max,a.activity_date::text AS position,
         (SELECT jsonb_object_agg(g.student_id,g.score) FROM grades g WHERE g.owner_id=a.owner_id AND g.activity_id=a.id AND g.score IS NOT NULL) AS scores
       FROM activities a WHERE a.owner_id=$1 AND a.course_id=$2
       UNION ALL
       SELECT c->>'id',s.period,'Cuadro: '||(c->>'label'),c->>'maxPoints','x'||n::text,
         (SELECT jsonb_object_agg(p.student_id,p.score) FROM period_scores p WHERE p.owner_id=$1 AND p.course_id=$2 AND p.period=s.period AND p.column_id=(c->>'id')::uuid AND p.score IS NOT NULL)
       FROM (SELECT e.period,coalesce(r.sheet->'columns',s.columns,'[]'::jsonb) AS columns FROM evaluation_plans e
         LEFT JOIN period_score_plans s ON s.owner_id=e.owner_id AND s.period=e.period
         LEFT JOIN course_closed_rules r ON r.owner_id=e.owner_id AND r.course_id=$2 AND r.period=e.period WHERE e.owner_id=$1) s
       CROSS JOIN LATERAL jsonb_array_elements(s.columns) WITH ORDINALITY AS cols(c,n)
       UNION ALL
       SELECT q.id::text,b.period,'Captura: '||coalesce(nullif(q.title,''),q.label),q.max_points::text,'y'||q.position::text,
         (SELECT jsonb_object_agg(v.student_id,v.score) FROM quick_grade_scores v WHERE v.owner_id=$1 AND v.column_id=q.id AND v.score IS NOT NULL)
       FROM quick_grade_batches b JOIN quick_grade_columns q ON q.owner_id=b.owner_id AND q.batch_id=b.id
       WHERE b.owner_id=$1 AND b.course_id=$2 AND q.activity_id IS NULL
     ) evidence WHERE scores IS NOT NULL ORDER BY period,position,label,id`,
    [owner, courseId],
  );
  return rows.map((row, index) => ({ ...row, key: `N${index + 1}` }));
}
export async function assemble(
  tx: DBAdapter,
  owner: string,
  c: LockedCourse,
  teacher: TeacherProfile,
  recovery: CourseAnnualRecoverySummary,
  period: string,
  reason: string,
  handover?: HandoverDetails,
) {
  const slice = period.startsWith('P');
  const type = handover ? 'handover' : slice ? 'period' : period === 'ANUAL' ? 'annual' : 'backup';
  const plans = (
    await tx.query<{ period: string; config: { startDate: string; endDate: string } }>(
      `SELECT e.period,COALESCE(r.plan,e.config) AS config FROM evaluation_plans e
       LEFT JOIN course_closed_rules r ON r.owner_id=e.owner_id AND r.course_id=$3 AND r.period=e.period
       WHERE e.owner_id=$1 AND ($2::text IS NULL OR e.period=$2)
         AND (r.period IS NOT NULL OR NOT EXISTS(SELECT 1 FROM course_closed_rules y WHERE y.owner_id=$1 AND y.course_id=$3 AND y.period='ANUAL'))
       ORDER BY e.period`,
      [owner, slice ? period : null, c.id],
    )
  ).rows;
  const hasSlicePlan = slice && plans.length > 0;
  const from = hasSlicePlan ? plans[0].config.startDate : null,
    to = hasSlicePlan ? plans[0].config.endDate : null;
  const attendance = (
    await tx.query<{ student_id: string; status: string; n: number }>(
      `SELECT a.student_id,a.status,count(*)::int AS n FROM attendance a JOIN class_sessions s ON s.id=a.session_id AND s.owner_id=a.owner_id WHERE a.owner_id=$1 AND a.course_id=$2 AND ($3::date IS NULL OR s.session_date BETWEEN $3 AND $4) GROUP BY a.student_id,a.status`,
      [owner, c.id, from, to],
    )
  ).rows;
  const participants = (
    await tx.query<{ id: string; external_id: string }>(
      'SELECT id,external_id FROM students WHERE owner_id=$1 AND course_id=$2',
      [owner, c.id],
    )
  ).rows;
  const activities = (
    await tx.query(
      'SELECT id,title,period,indicator,competency,max_points,scoring_mode FROM activities WHERE owner_id=$1 AND course_id=$2 AND ($3::text IS NULL OR period=$3) AND active_for_grading ORDER BY period,activity_date,id',
      [owner, c.id, slice ? period : null],
    )
  ).rows;
  const rows = recovery.rows.map((r) => {
    const periods = r.periods.filter((p) => !slice || p.period === period);
    const stages = stageScores(r);
    return {
      student: r.student,
      matricula: participants.find((s) => s.id === r.student.id)?.external_id,
      periods,
      marks: Object.fromEntries(
        attendance
          .filter((a) => a.student_id === r.student.id)
          .map((a) => [a.status || 'pendiente', a.n]),
      ),
      ...(!slice
        ? {
            final: r.finalLabel,
            cf: recovery.qualitativeOnly ? r.finalLabel : stages.CF,
            status: r.statusLabel,
            provisional: r.annualProvisional,
            completivo: stages.CC,
            extraordinario: stages.CE,
            attendance: r.attendancePercent,
            ...(r.nearPassing?.choice === 'raised'
              ? {
                  raised: {
                    stage: r.nearPassing.stage,
                    exact: r.nearPassing.exact,
                    decidedAt: r.nearPassing.decidedAt!,
                  },
                }
              : {}),
          }
        : {}),
    };
  });
  const pending = rows.filter(
    (r) =>
      r.student.active &&
      (r.periods.some((p) => p.effective === null || p.inProgress) || (!slice && r.provisional)),
  );
  const latest = (
    await tx.query<{ id: string; version: number }>(
      `SELECT id,version FROM course_closing_archives WHERE owner_id=$1 AND course_id=$2 AND period=$3 ORDER BY version DESC,closed_at DESC LIMIT 1`,
      [owner, c.id, period],
    )
  ).rows[0];
  const actor = String(
    (
      await tx.query(
        'SELECT coalesce(teacher_owner,owner_id) AS actor FROM workspaces WHERE owner_id=$1',
        [owner],
      )
    ).rows[0].actor,
  );
  const recorded = handover ? await recordedScores(tx, owner, c.id) : [];
  const id = randomUUID(),
    now = new Date(),
    version = (latest?.version ?? 0) + 1;
  const title =
    type === 'handover'
      ? 'Acta de entrega parcial'
      : type === 'backup'
        ? 'Respaldo preventivo · sin certificación'
        : slice
          ? 'Cierre de período ' + period
          : 'Cierre anual';
  const lines = [
    '# ' + title + ' · ' + cell(c.code) + ' — ' + cell(c.name),
    '',
    'Documento interno de apoyo al Registro de Grado.',
    '',
    '- Identificador: ' + id + ' · Versión ' + version,
    '- Año escolar: ' + c.school_year + ' · Emitido: ' + formatReportTimestamp(now),
    '- Centro: ' + cell(teacher.schoolName) + ' · Código: ' + cell(teacher.schoolCode),
    '- Regional / Distrito: ' + cell(teacher.regional) + ' / ' + cell(teacher.district),
    '- Docente: ' + cell(teacher.fullName) + ' · Responsable: ' + actor,
    '- Nivel: ' +
      cell(c.education_level) +
      ' · Grado: ' +
      cell(c.grade_level) +
      ' · Sección: ' +
      cell(c.section),
    '- Asignatura: ' + cell(c.subject) + ' · Jornada: ' + cell(c.shift),
    '- Cortes: ' +
      (plans.length
        ? plans
            .map((p) => p.period + ' (' + p.config.startDate + ' a ' + p.config.endDate + ')')
            .join(', ')
        : 'Sin fechas configuradas (cierre libre)'),
    '- Escala: ' +
      (recovery.qualitativeOnly
        ? 'Cualitativa'
        : recovery.scaleType + ' · Mínimo ' + recovery.passingScore),
    '- Matrícula: ' + rows.length + ' · Pendientes: ' + pending.length,
    '- Versión anterior: ' +
      (latest?.id ?? '—') +
      ' · Motivo: ' +
      cell(reason || 'Emisión inicial'),
    '',
    ...(handover
      ? [
          '## Entrega del curso',
          '',
          '- Entrega: ' + cell(teacher.fullName) + ' · Recibe: ' + cell(handover.recipientEmail),
          '- Última clase registrada: ' + (handover.lastClass ?? 'Ninguna'),
          '- Períodos cerrados: ' +
            (handover.closings
              .map((item) => `${item.period} (acta v${item.version}, SHA-256 ${item.sha256})`)
              .join(', ') || 'Ninguno'),
          '- El curso pasa completo: matrícula, asistencia, actividades, notas, recuperaciones y observaciones, con las reglas de evaluación usadas hasta hoy.',
          ...(handover.privateNotes
            ? [
                `- Observaciones privadas que conserva quien entrega: ${handover.privateNotes}. No forman parte de esta acta.`,
              ]
            : []),
          '',
          '### Pendiente al momento de la entrega',
          '',
          ...(handover.pendingWork.length
            ? handover.pendingWork.map(
                (item) =>
                  `- ${item.period} · ${cell(item.title)} (${item.date}): ${item.graded} de ${item.students} calificados`,
              )
            : ['- Ninguna actividad con notas pendientes.']),
          '',
        ]
      : []),
    '## Resultados por estudiante',
    '',
    '| N.º | Matrícula | Estudiante | Evaluación y recuperación | Marcas por bloque P/A/T/E/R |' +
      (slice ? '' : ' CF | Situación | Completivo | Extraordinario | Asistencia |'),
    '| --- | --- | --- | --- | --- |' + (slice ? '' : ' --- | --- | --- | --- | --- |'),
  ];
  for (const r of rows) {
    const grades = r.periods
      .map(
        (p) =>
          p.period +
          ' ' +
          p.label +
          // Quien recibe el curso necesita saber cuánto llevaba cada uno en el período abierto.
          (handover && p.inProgress && p.original !== null ? ', acumulado ' + p.original : '') +
          (p.recovery === null ? '' : ' (RP ' + p.recovery + ')'),
      )
      .join(' · ');
    lines.push(
      '| ' +
        [
          r.student.number,
          r.matricula || r.student.id,
          r.student.name + (r.student.active ? '' : ' (inactivo)'),
          grades,
          ['P', 'A', 'T', 'E', 'R'].map((k) => r.marks[k] ?? 0).join('/'),
          ...(slice
            ? []
            : [
                r.cf,
                r.status,
                r.completivo,
                r.extraordinario,
                r.attendance == null ? '—' : r.attendance + '%',
              ]),
        ]
          .map(cell)
          .join(' | ') +
        ' |',
    );
  }
  const raised = rows.flatMap((r) => (r.raised ? [{ ...r, raised: r.raised }] : []));
  if (raised.length)
    lines.push(
      '',
      '## Notas elevadas por decisión del docente',
      '',
      ...raised.map(
        (r) =>
          `- ${r.student.number} · ${cell(r.student.name)}: terminó ${FINAL_STAGE_LABELS[r.raised.stage]} con ${r.raised.exact} y su nota final quedó en ${recovery.passingScore}. Decidido el ${formatReportTimestamp(new Date(r.raised.decidedAt))}.`,
      ),
    );
  if (recorded.length)
    lines.push(
      '',
      '## Notas registradas hasta la entrega',
      '',
      ...recorded.map(
        (item) => `- ${item.key} · ${item.period} · ${cell(item.label)}: sobre ${Number(item.max)}`,
      ),
      '',
      '| N.º | Estudiante | ' + recorded.map((item) => item.key).join(' | ') + ' |',
      '| --- | --- |' + ' --- |'.repeat(recorded.length),
      ...rows.map(
        (r) =>
          `| ${r.student.number} | ${cell(r.student.name)} | ` +
          recorded.map((item) => item.scores[r.student.id] ?? '—').join(' | ') +
          ' |',
      ),
    );
  lines.push('', '## Competencias');
  for (const r of rows)
    for (const p of r.periods)
      if (p.competencies.length)
        lines.push(
          '- ' +
            r.student.number +
            ' · ' +
            p.period +
            ' · ' +
            p.competencies
              .map((v) => cell(v.label) + ' ' + (v.effective ?? 'Pendiente'))
              .join(', '),
        );
  lines.push(
    '',
    '## Evidencias e indicadores',
    ...activities.map(
      (a) =>
        '- ' +
        [a.period, a.title, a.indicator || null, a.competency || null, a.max_points]
          .filter((item) => item !== null && item !== '')
          .map(cell)
          .join(' · '),
    ),
    '',
    ...(handover ? ['Entrega: __________________    Recibe: __________________', ''] : []),
    'Revisión de coordinación: __________________    Fecha: __________',
  );
  const markdownContent = lines.join('\n');
  const a: CourseClosingArchive = {
    id,
    courseId: c.id,
    courseCode: c.code,
    courseName: c.name,
    schoolYear: c.school_year,
    period,
    educationLevel: c.education_level,
    studentCount: rows.length,
    archiveType: type,
    previousArchiveId: latest?.id ?? null,
    version,
    createdBy: actor,
    sourceRevision: String(c.lifecycle_revision),
    closedAt: now.toISOString(),
    sha256: hash(markdownContent),
    integritySignature: null,
    markdownContent,
    summary: JSON.parse(
      JSON.stringify({
        format: 1,
        plans,
        rows,
        activities,
        reason,
        ...(handover ? { handover } : {}),
        teacher,
        grade: c.grade_level,
        section: c.section,
        subject: c.subject,
        shift: c.shift,
      }),
    ),
  };
  a.integritySignature = signature(a, owner);
  return {
    document: a,
    pending: pending.length,
    active: rows.filter((r) => r.student.active).length,
  };
}
/** El mismo documento en la bóveda de quien recibe el curso, con la firma de su cuenta. */
export async function copyDocument(
  tx: DBAdapter,
  owner: string,
  document: CourseClosingArchive,
): Promise<CourseClosingArchive> {
  const { rows } = await tx.query<{ version: number }>(
    'SELECT coalesce(max(version),0)::int+1 AS version FROM course_closing_archives WHERE owner_id=$1 AND course_id=$2 AND period=$3',
    [owner, document.courseId, document.period],
  );
  const copy: CourseClosingArchive = {
    ...document,
    id: randomUUID(),
    version: rows[0].version,
    previousArchiveId: null,
    integritySignature: null,
  };
  // Pasar por otro registro no certifica lo que no se pudo certificar antes.
  copy.integritySignature = signRestored(copy, owner, !isRestored(document));
  await storeDocument(tx, owner, copy);
  return copy;
}
export async function storeDocument(tx: DBAdapter, owner: string, a: CourseClosingArchive) {
  await tx.query(
    `INSERT INTO course_closing_archives(id,owner_id,course_id,course_code,course_name,period,education_level,student_count,markdown_content,sha256,closed_at,school_year,archive_type,version,source_revision,summary_json,previous_archive_id,created_by,integrity_signature)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19)`,
    [
      a.id,
      owner,
      a.courseId,
      a.courseCode,
      a.courseName,
      a.period,
      a.educationLevel,
      a.studentCount,
      a.markdownContent,
      a.sha256,
      a.closedAt,
      a.schoolYear,
      a.archiveType,
      a.version,
      a.sourceRevision,
      JSON.stringify(a.summary),
      a.previousArchiveId,
      a.createdBy,
      a.integritySignature,
    ],
  );
}
