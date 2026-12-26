import { createHash, createHmac, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { verifyBackupBundle, type BackupVerificationReport } from './account-backup-bundle';
import type { DBAdapter } from './db';
import { payloadHash } from './engine';
import { AppError, type CourseClosingArchive } from './model';

export type RestoreExecutionMode = 'sql-dry-run' | 'restore-into-empty' | 'restore-as-new-workspace';

export interface RestoreBackupOptions {
  /** Cuenta autenticada raíz del docente. */
  accountOwnerId: string;
  /** Workspace destino cuando se usa `restore-into-empty` o `sql-dry-run`. */
  targetWorkspaceOwnerId: string;
  /** Etiqueta de año escolar si se crea un nuevo workspace aislado (`restore-as-new-workspace`). */
  targetSchoolYear?: string;
  mode: RestoreExecutionMode;
  /** Fuerza remapeo de todos los UUIDs aunque no colisionen en la base. */
  alwaysRemapUuids?: boolean;
}

export interface RestoreTableStats {
  courses: number;
  specificCompetencies: number;
  students: number;
  scheduledSessions: number;
  sessions: number;
  attendance: number;
  criteria: number;
  activities: number;
  grades: number;
  quickGradeBatches: number;
  quickGradeColumns: number;
  quickGradeScores: number;
  recoveries: number;
  followups: number;
  closingArchives: number;
}

export interface RestoreBackupResult {
  mode: RestoreExecutionMode;
  committed: boolean;
  targetOwnerId: string;
  schoolYear: string;
  remappedUuidCount: number;
  verification: BackupVerificationReport;
  inserted: RestoreTableStats;
}

interface RawExportPayload {
  format: string;
  schoolYear: string;
  exportedAt: string;
  plans?: Record<string, unknown>[];
  evaluationProfiles?: Record<string, unknown>[];
  teacherProfile?: Record<string, unknown>[];
  teacherTimetable?: Record<string, unknown>[];
  courses?: Record<string, unknown>[];
  specificCompetencies?: Record<string, unknown>[];
  students?: Record<string, unknown>[];
  scheduledSessions?: Record<string, unknown>[];
  sessions?: Record<string, unknown>[];
  attendance?: Record<string, unknown>[];
  criteria?: Record<string, unknown>[];
  criterionValues?: Record<string, unknown>[];
  activities?: Record<string, unknown>[];
  courseSequencePlans?: Record<string, unknown>[];
  activityCriteria?: Record<string, unknown>[];
  grades?: Record<string, unknown>[];
  criterionRatings?: Record<string, unknown>[];
  periodScorePlans?: Record<string, unknown>[];
  periodScores?: Record<string, unknown>[];
  quickGradeBatches?: Record<string, unknown>[];
  quickGradeColumns?: Record<string, unknown>[];
  quickGradeScores?: Record<string, unknown>[];
  coursePeriodParts?: Record<string, unknown>[];
  studentRecoveries?: Record<string, unknown>[];
  studentFollowups?: Record<string, unknown>[];
  curriculumSequences?: Record<string, unknown>[];
  dailyAssessmentWindows?: Record<string, unknown>[];
  familyMessages?: Record<string, unknown>[];
  teachingResources?: Record<string, unknown>[];
  attendanceImportBatches?: Record<string, unknown>[];
  closedRules?: Record<string, unknown>[];
  closingArchives?: Record<string, unknown>[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v === null || v === undefined ? fallback : String(v);
}

function asNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function asBool(v: unknown, fallback = false): boolean {
  if (typeof v === 'boolean') return v;
  return fallback;
}

function asJsonString(v: unknown, fallback: unknown): string {
  if (typeof v === 'string') {
    try {
      JSON.parse(v);
      return v;
    } catch {
      return JSON.stringify(fallback);
    }
  }
  if (v === null || v === undefined) return JSON.stringify(fallback);
  return JSON.stringify(v);
}

function computeArchiveSignature(archive: CourseClosingArchive, owner: string): string {
  const key = process.env.COURSE_ARCHIVE_SIGNING_KEY;
  const { integritySignature, markdownContent, ...metadata } = archive;
  void integritySignature;
  void markdownContent;
  const digest = payloadHash({
    owner,
    ...metadata,
    closedAt: new Date(archive.closedAt).toISOString(),
  });
  return key
    ? 'hmac:' + createHmac('sha256', key).update(digest).digest('hex')
    : 'sha256:' + digest;
}

class UuidGraphRemapper {
  private readonly map = new Map<string, string>();
  public remappedCount = 0;

  constructor(
    private readonly occupied: Set<string>,
    private readonly forceAll: boolean,
  ) {}

  resolve(rawId: unknown): string {
    const id = asStr(rawId).trim();
    if (!id) {
      const fresh = randomUUID();
      this.remappedCount += 1;
      return fresh;
    }
    const existing = this.map.get(id);
    if (existing) return existing;

    if (!UUID_RE.test(id) || this.forceAll || this.occupied.has(id.toLowerCase())) {
      const fresh = randomUUID();
      this.map.set(id, fresh);
      this.occupied.add(fresh.toLowerCase());
      this.remappedCount += 1;
      return fresh;
    }

    this.map.set(id, id);
    this.occupied.add(id.toLowerCase());
    return id;
  }

  resolveNullable(rawId: unknown): string | null {
    const id = asStr(rawId).trim();
    if (!id) return null;
    return this.resolve(id);
  }

  lookupOrKeep(rawId: unknown): string {
    const id = asStr(rawId).trim();
    return this.map.get(id) ?? id;
  }
}

async function collectOccupiedPrimaryUuids(
  tx: DBAdapter,
  candidateUuids: string[],
): Promise<Set<string>> {
  const valid = Array.from(
    new Set(candidateUuids.filter((u) => UUID_RE.test(u)).map((u) => u.toLowerCase())),
  );
  const occupied = new Set<string>();
  if (valid.length === 0) return occupied;

  const pkTables = [
    'courses',
    'students',
    'class_sessions',
    'activities',
    'evaluation_criteria',
    'course_sequence_plans',
    'quick_grade_batches',
    'quick_grade_columns',
    'specific_competencies',
    'evaluation_profiles',
    'student_followups',
    'family_messages',
    'teaching_resources',
    'attendance_import_batches',
    'course_closing_archives',
  ];

  for (const table of pkTables) {
    const rows = (
      await tx.query<{ id: string }>(`SELECT id::text AS id FROM ${table} WHERE id = ANY($1::uuid[])`, [
        valid,
      ])
    ).rows;
    for (const r of rows) occupied.add(r.id.toLowerCase());
  }
  return occupied;
}

/**
 * Restaura de forma atómica y verificada un paquete `.zip` generado por `buildAccountBackupBundle`.
 *
 * Garantías de seguridad y cero pérdida de datos:
 * 1. Ejecuta `verifyBackupBundle` primero (`MANIFEST.sha256` + Zod + FKs + `SHA-256` de actas `.md`).
 * 2. Nunca sobrescribe ni borra cursos existentes: exige que el workspace destino tenga `0` cursos
 *    (o crea un nuevo workspace aislado en `restore-as-new-workspace`).
 * 3. Remapea el grafo completo de UUIDs si algún ID ya existe en PostgreSQL (incluyendo referencias
 *    dentro de `teacher_timetables`, `rubric`, `criterion_levels` y cadena `previous_archive_id`).
 * 4. Inserta cursos abiertos mientras carga las tablas hijas para pasar limpiamente `course_guard`,
 *    y al final sella `archived` y `closed_periods` tal como estaban en el respaldo.
 * 5. En modo `sql-dry-run`, ejecuta el 100 % de los `INSERT`/`UPDATE` reales contra PostgreSQL
 *    dentro de un `SAVEPOINT` y hace `ROLLBACK TO SAVEPOINT`, probando todos los constraints SQL
 *    con `0` cambios persistidos.
 */
export async function restoreAccountBackupBundle(
  db: DBAdapter,
  zipBytes: Uint8Array,
  options: RestoreBackupOptions,
): Promise<RestoreBackupResult> {
  const verification = await verifyBackupBundle(zipBytes);
  if (!verification.valid || !verification.restorable) {
    const firstMsg = verification.issues[0]?.message ?? 'El paquete de respaldo no es íntegro.';
    throw new AppError(
      422,
      `Restauración bloqueada por verificación de integridad: ${firstMsg}`,
      'INVALID_BACKUP_BUNDLE',
    );
  }

  const zip = await JSZip.loadAsync(zipBytes);
  const jsonText = await zip.file('backup/workspace-export.json')!.async('string');
  const payload = JSON.parse(jsonText) as RawExportPayload;

  return db.transaction(async (tx) => {
    if (options.mode === 'sql-dry-run') {
      await tx.exec('SAVEPOINT backup_restore_dry_run');
    }

    // Asegurar que exista el workspace raíz de la cuenta docente
    await tx.query(
      'INSERT INTO workspaces(owner_id, school_year) VALUES($1, $2) ON CONFLICT (owner_id) DO NOTHING',
      [options.accountOwnerId, payload.schoolYear || '2026-2027'],
    );

    try {
      let targetOwner = options.targetWorkspaceOwnerId;
      let targetYear = options.targetSchoolYear?.trim() || payload.schoolYear || '2026-2027';

      if (options.mode === 'sql-dry-run') {
        targetOwner = `dry-run:${randomUUID()}`;
        await tx.query(
          'INSERT INTO workspaces(owner_id, school_year) VALUES($1, $2)',
          [targetOwner, targetYear],
        );
      } else if (options.mode === 'restore-as-new-workspace') {
        if (!/^\d{4}-\d{4}$/.test(targetYear)) {
          throw new AppError(400, 'El año escolar destino debe tener formato YYYY-YYYY.');
        }
        const collision = (
          await tx.query(
            'SELECT owner_id FROM workspaces WHERE (owner_id=$1 OR teacher_owner=$1) AND school_year=$2',
            [options.accountOwnerId, targetYear],
          )
        ).rows[0];
        if (collision) {
          throw new AppError(
            409,
            `Ya existe el año escolar ${targetYear} en tu cuenta. Elige otro año o un espacio vacío.`,
            'SCHOOL_YEAR_EXISTS',
          );
        }
        targetOwner = `school:${targetYear}:${randomUUID()}`;
        await tx.query(
          'INSERT INTO workspaces(owner_id, teacher_owner, school_year) VALUES($1, $2, $3)',
          [targetOwner, options.accountOwnerId, targetYear],
        );
      } else {
        await tx.query(
          'INSERT INTO workspaces(owner_id, school_year) VALUES($1, $2) ON CONFLICT (owner_id) DO NOTHING',
          [targetOwner, targetYear],
        );
        const wsRow = (
          await tx.query<{ school_year: string; teacher_owner: string | null }>(
            'SELECT school_year, teacher_owner FROM workspaces WHERE owner_id=$1 FOR UPDATE',
            [targetOwner],
          )
        ).rows[0];
        if (
          targetOwner !== options.accountOwnerId &&
          wsRow?.teacher_owner !== options.accountOwnerId
        ) {
          throw new AppError(403, 'No tienes permiso sobre el espacio destino.', 'FORBIDDEN');
        }
        if (wsRow?.school_year) targetYear = wsRow.school_year;

        const existingCourses = Number(
          (
            await tx.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM courses WHERE owner_id=$1',
              [targetOwner],
            )
          ).rows[0]?.n ?? 0,
        );
        if (existingCourses > 0) {
          throw new AppError(
            409,
            'Por seguridad no se sobrescribe un registro que ya tiene cursos. Inicia un año escolar vacío o restaura como nuevo espacio anual.',
            'WORKSPACE_NOT_EMPTY',
          );
        }
      }

      // Recolectar todos los UUIDs candidatos para detectar colisiones en la base
      const candidateUuids: string[] = [];
      const collectIds = (rows: Record<string, unknown>[] | undefined) => {
        for (const r of rows ?? []) {
          if (typeof r.id === 'string') candidateUuids.push(r.id);
        }
      };
      collectIds(payload.courses);
      collectIds(payload.specificCompetencies);
      collectIds(payload.students);
      collectIds(payload.sessions);
      collectIds(payload.criteria);
      collectIds(payload.activities);
      collectIds(payload.courseSequencePlans);
      collectIds(payload.quickGradeBatches);
      collectIds(payload.quickGradeColumns);
      collectIds(payload.evaluationProfiles);
      collectIds(payload.studentFollowups);
      collectIds(payload.familyMessages);
      collectIds(payload.teachingResources);
      collectIds(payload.attendanceImportBatches);
      collectIds(payload.closingArchives);

      const occupied = await collectOccupiedPrimaryUuids(tx, candidateUuids);
      const remapper = new UuidGraphRemapper(
        occupied,
        Boolean(options.alwaysRemapUuids) || options.mode === 'sql-dry-run',
      );

      // Limpiar configuración base autogenerada del workspace vacío antes de insertar la del respaldo
      await tx.query('DELETE FROM period_score_plans WHERE owner_id=$1', [targetOwner]);
      await tx.query('DELETE FROM curriculum_sequences WHERE owner_id=$1', [targetOwner]);
      await tx.query('DELETE FROM evaluation_plans WHERE owner_id=$1', [targetOwner]);
      await tx.query('DELETE FROM evaluation_profiles WHERE owner_id=$1', [targetOwner]);
      await tx.query('DELETE FROM teacher_timetables WHERE owner_id=$1', [targetOwner]);
      await tx.query('DELETE FROM teacher_profiles WHERE owner_id=$1', [targetOwner]);

      // 1. evaluation_plans (garantizando máximo 1 active=true por idx_active_plan)
      const plans = payload.plans ?? [];
      let activeAssigned = false;
      for (let i = 0; i < plans.length; i++) {
        const p = plans[i]!;
        const period = asStr(p.period, `P${i + 1}`);
        const wantActive = asBool(p.active, i === 0);
        const isActive = wantActive && !activeAssigned;
        if (isActive) activeAssigned = true;
        await tx.query(
          'INSERT INTO evaluation_plans(owner_id, period, config, active, revision) VALUES($1, $2, $3::jsonb, $4, $5)',
          [
            targetOwner,
            period,
            asJsonString(p.config, { period }),
            isActive,
            asNum(p.revision) ?? 0,
          ],
        );
      }
      if (plans.length === 0) {
        await tx.query(
          'INSERT INTO evaluation_plans(owner_id, period, config, active, revision) VALUES($1, $2, $3::jsonb, true, 0)',
          [
            targetOwner,
            'P2',
            JSON.stringify({ period: 'P2', startDate: '2026-10-01', endDate: '2026-12-20', categories: [] }),
          ],
        );
      }

      // Asegurar que todo período referenciado por actividades o matrices exista en evaluation_plans
      const knownPeriods = new Set(
        (
          await tx.query<{ period: string }>(
            'SELECT period FROM evaluation_plans WHERE owner_id=$1',
            [targetOwner],
          )
        ).rows.map((r) => r.period),
      );
      const referencedPeriods = new Set<string>();
      for (const a of payload.activities ?? []) {
        if (typeof a.period === 'string' && a.period) referencedPeriods.add(a.period);
      }
      for (const qb of payload.quickGradeBatches ?? []) {
        if (typeof qb.period === 'string' && qb.period) referencedPeriods.add(qb.period);
      }
      for (const csp of payload.courseSequencePlans ?? []) {
        if (typeof csp.assessment_period === 'string' && csp.assessment_period) {
          referencedPeriods.add(csp.assessment_period);
        }
      }
      for (const per of referencedPeriods) {
        if (!knownPeriods.has(per)) {
          await tx.query(
            'INSERT INTO evaluation_plans(owner_id, period, config, active, revision) VALUES($1, $2, $3::jsonb, false, 0)',
            [
              targetOwner,
              per,
              JSON.stringify({ period: per, startDate: '2026-08-01', endDate: '2027-06-30', categories: [] }),
            ],
          );
          knownPeriods.add(per);
        }
      }

      // 2. evaluation_profiles y curriculum_sequences
      for (const ep of payload.evaluationProfiles ?? []) {
        await tx.query(
          'INSERT INTO evaluation_profiles(id, owner_id, school_year, version, config) VALUES($1, $2, $3, $4, $5::jsonb)',
          [
            randomUUID(),
            targetOwner,
            targetYear,
            Math.max(1, asNum(ep.version) ?? 1),
            asJsonString(ep.config, {}),
          ],
        );
      }

      const csSeq = payload.curriculumSequences?.[0];
      if (csSeq) {
        await tx.query(
          'INSERT INTO curriculum_sequences(owner_id, config, revision) VALUES($1, $2::jsonb, $3)',
          [
            targetOwner,
            asJsonString(csSeq.config, {}),
            Math.max(0, asNum(csSeq.revision) ?? 0),
          ],
        );
      }

      // 3. teacher_profiles
      const tp = payload.teacherProfile?.[0];
      if (tp) {
        await tx.query(
          `INSERT INTO teacher_profiles(owner_id, revision, full_name, school_name, subject, education_level, regional, district, school_code, shift)
           VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            targetOwner,
            asNum(tp.revision) ?? 0,
            asStr(tp.full_name),
            asStr(tp.school_name),
            asStr(tp.subject),
            asStr(tp.education_level),
            asStr(tp.regional),
            asStr(tp.district),
            asStr(tp.school_code),
            asStr(tp.shift),
          ],
        );
      }

      // 4. courses (insertados abiertos inicialmente para permitir poblar hijos antes de aplicar candados)
      const deferredCourseLocks: {
        newCourseId: string;
        archived: boolean;
        archivedAt: string | null;
        closedPeriods: string[];
        lifecycleRevision: number;
      }[] = [];

      let insertedCourses = 0;
      for (const c of payload.courses ?? []) {
        const newCourseId = remapper.resolve(c.id);
        const closedPeriods = Array.isArray(c.closed_periods)
          ? c.closed_periods.map((x) => asStr(x)).filter(Boolean)
          : [];
        const archived = asBool(c.archived, false);
        const archivedAt = typeof c.archived_at === 'string' && c.archived_at ? c.archived_at : null;
        const lifecycleRevision = Math.max(0, asNum(c.lifecycle_revision) ?? 0);

        await tx.query(
          `INSERT INTO courses(id, owner_id, code, name, education_level, grade_level, section, subject, shift, evaluation_profile, archived, archived_at, closed_periods, lifecycle_revision)
           VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, false, NULL, '{}'::text[], 0)`,
          [
            newCourseId,
            targetOwner,
            asStr(c.code),
            asStr(c.name),
            c.education_level ? asStr(c.education_level) : null,
            asStr(c.grade_level),
            asStr(c.section),
            asStr(c.subject),
            c.shift ? asStr(c.shift) : null,
            c.evaluation_profile ? asJsonString(c.evaluation_profile, null) : null,
          ],
        );
        deferredCourseLocks.push({
          newCourseId,
          archived,
          archivedAt,
          closedPeriods,
          lifecycleRevision,
        });
        insertedCourses += 1;
      }

      // 5. teacher_timetables (remapeando courseId dentro de entries JSONB)
      const tt = payload.teacherTimetable?.[0];
      if (tt) {
        const rawEntries = Array.isArray(tt.entries)
          ? tt.entries
          : typeof tt.entries === 'string'
            ? (JSON.parse(tt.entries) as unknown[])
            : [];
        const remappedEntries = rawEntries.map((entry) => {
          if (!entry || typeof entry !== 'object') return entry;
          const obj = entry as Record<string, unknown>;
          return {
            ...obj,
            ...(typeof obj.courseId === 'string'
              ? { courseId: remapper.lookupOrKeep(obj.courseId) }
              : {}),
          };
        });
        await tx.query(
          'INSERT INTO teacher_timetables(owner_id, revision, entries, block_times) VALUES($1, $2, $3::jsonb, $4::jsonb)',
          [
            targetOwner,
            asNum(tt.revision) ?? 0,
            JSON.stringify(remappedEntries),
            asJsonString(tt.block_times, []),
          ],
        );
      }

      // 6. specific_competencies
      let insertedCompetencies = 0;
      for (const sc of payload.specificCompetencies ?? []) {
        await tx.query(
          'INSERT INTO specific_competencies(id, owner_id, course_id, position, code, label) VALUES($1, $2, $3, $4, $5, $6)',
          [
            remapper.resolve(sc.id),
            targetOwner,
            remapper.resolve(sc.course_id),
            Math.max(1, asNum(sc.position) ?? 1),
            asStr(sc.code, 'CE1'),
            asStr(sc.label, 'Competencia'),
          ],
        );
        insertedCompetencies += 1;
      }

      // 7. students
      let insertedStudents = 0;
      for (const st of payload.students ?? []) {
        await tx.query(
          'INSERT INTO students(id, owner_id, course_id, external_id, number, name, active) VALUES($1, $2, $3, $4, $5, $6, $7)',
          [
            remapper.resolve(st.id),
            targetOwner,
            remapper.resolve(st.course_id),
            asStr(st.external_id, `ext-${insertedStudents + 1}`),
            Math.max(1, asNum(st.number) ?? insertedStudents + 1),
            asStr(st.name, 'Estudiante'),
            asBool(st.active, true),
          ],
        );
        insertedStudents += 1;
      }

      // 8. scheduled_sessions y class_sessions
      let insertedScheduled = 0;
      for (const ss of payload.scheduledSessions ?? []) {
        await tx.query(
          'INSERT INTO scheduled_sessions(owner_id, course_id, session_date, block) VALUES($1, $2, $3::date, $4) ON CONFLICT DO NOTHING',
          [
            targetOwner,
            remapper.resolve(ss.course_id),
            asStr(ss.date || ss.session_date).slice(0, 10),
            Math.max(1, Math.min(12, asNum(ss.block) ?? 1)),
          ],
        );
        insertedScheduled += 1;
      }

      let insertedSessions = 0;
      for (const cs of payload.sessions ?? []) {
        const skippedDims = Array.isArray(cs.skipped_dimensions)
          ? cs.skipped_dimensions.map((x) => asStr(x)).filter(Boolean)
          : [];
        await tx.query(
          `INSERT INTO class_sessions(id, owner_id, course_id, session_date, block, lesson_type, topic, notes, revision, assessment_revision, skipped_dimensions)
           VALUES($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11::text[])`,
          [
            remapper.resolve(cs.id),
            targetOwner,
            remapper.resolve(cs.course_id),
            asStr(cs.date || cs.session_date).slice(0, 10),
            Math.max(1, Math.min(12, asNum(cs.block) ?? 1)),
            asStr(cs.lesson_type, 'teoria'),
            asStr(cs.topic),
            asStr(cs.notes),
            Math.max(0, asNum(cs.revision) ?? 0),
            Math.max(0, asNum(cs.assessment_revision) ?? 0),
            skippedDims,
          ],
        );
        insertedSessions += 1;
      }

      // 9. attendance y daily_assessment_windows
      let insertedAttendance = 0;
      for (const att of payload.attendance ?? []) {
        const behMax = Math.max(1, asNum(att.behavior_max) ?? 10);
        const partMax = Math.max(1, asNum(att.participation_max) ?? 10);
        const discMax = Math.max(1, asNum(att.discipline_max) ?? 10);
        await tx.query(
          `INSERT INTO attendance(
             owner_id, course_id, session_id, student_id, status,
             behavior, behavior_max, participation, participation_max,
             discipline, discipline_max, daily_assessment_required, comment
           ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            targetOwner,
            remapper.resolve(att.course_id),
            remapper.resolve(att.session_id),
            remapper.resolve(att.student_id),
            att.status ? asStr(att.status) : null,
            asNum(att.behavior),
            behMax,
            asNum(att.participation),
            partMax,
            asNum(att.discipline),
            discMax,
            asBool(att.daily_assessment_required, false),
            asStr(att.comment),
          ],
        );
        insertedAttendance += 1;
      }

      for (const daw of payload.dailyAssessmentWindows ?? []) {
        await tx.query(
          `INSERT INTO daily_assessment_windows(owner_id, course_id, period, date_from, date_to)
           VALUES($1, $2, $3, $4::date, $5::date) ON CONFLICT DO NOTHING`,
          [
            targetOwner,
            remapper.resolve(daw.course_id),
            asStr(daw.period, 'P2'),
            daw.date_from ? asStr(daw.date_from).slice(0, 10) : null,
            daw.date_to ? asStr(daw.date_to).slice(0, 10) : null,
          ],
        );
      }

      // 10. evaluation_criteria + evaluation_criterion_values
      const catalogCriterionIds = new Set<string>();
      let insertedCriteria = 0;
      for (const cr of payload.criteria ?? []) {
        const oldId = asStr(cr.id);
        const newId = remapper.resolve(oldId);
        catalogCriterionIds.add(oldId);
        await tx.query(
          'INSERT INTO evaluation_criteria(id, owner_id, label, levels, active) VALUES($1, $2, $3, $4::jsonb, $5)',
          [
            newId,
            targetOwner,
            asStr(cr.label, 'Criterio'),
            asJsonString(cr.levels, []),
            asBool(cr.active, true),
          ],
        );
        insertedCriteria += 1;
      }

      for (const cv of payload.criterionValues ?? []) {
        await tx.query(
          `INSERT INTO evaluation_criterion_values(owner_id, criterion_id, level_position, level_label, points, descriptor)
           VALUES($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
          [
            targetOwner,
            remapper.resolve(cv.criterion_id),
            Math.max(1, Math.min(6, asNum(cv.level_position) ?? 1)),
            asStr(cv.level_label, 'Nivel'),
            Math.max(0, asNum(cv.points) ?? 0),
            asStr(cv.descriptor),
          ],
        );
      }

      // 11. activities (remapeando rubric[].id si apuntaba a un evaluation_criteria del catálogo)
      const remapCriterionKey = (key: string): string =>
        catalogCriterionIds.has(key) ? remapper.lookupOrKeep(key) : key;

      let insertedActivities = 0;
      for (const act of payload.activities ?? []) {
        const rawRubric = Array.isArray(act.rubric)
          ? act.rubric
          : typeof act.rubric === 'string'
            ? (JSON.parse(act.rubric) as unknown[])
            : [];
        const remappedRubric = rawRubric.map((item) => {
          if (!item || typeof item !== 'object') return item;
          const obj = item as Record<string, unknown>;
          return {
            ...obj,
            ...(typeof obj.id === 'string' ? { id: remapCriterionKey(obj.id) } : {}),
          };
        });

        await tx.query(
          `INSERT INTO activities(
             id, owner_id, course_id, shared_id, period, category, title, activity_date, block,
             max_points, scoring_mode, rubric, indicator_points, description, sequence_code,
             sequence_activity_id, sequence_planned_period, evidence, instrument, activity_purpose,
             competency, indicator, active_for_grading, quick_capture, evaluation_configured,
             specific_competency_id, schedule_log, revision
           ) VALUES(
             $1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27::jsonb,$28
           )`,
          [
            remapper.resolve(act.id),
            targetOwner,
            remapper.resolve(act.course_id),
            remapper.resolveNullable(act.shared_id),
            asStr(act.period, 'P2'),
            asStr(act.category, 'sequence'),
            asStr(act.title, 'Actividad'),
            asStr(act.activity_date || act.date, '2026-11-01').slice(0, 10),
            Math.max(1, Math.min(12, asNum(act.block) ?? 1)),
            Math.max(0.01, asNum(act.max_points ?? act.maxPoints) ?? 100),
            asStr(act.scoring_mode ?? act.scoringMode, 'points'),
            JSON.stringify(remappedRubric),
            asJsonString(act.indicator_points ?? act.indicatorPoints, []),
            asStr(act.description),
            asStr(act.sequence_code ?? act.sequenceCode),
            act.sequence_activity_id ? asStr(act.sequence_activity_id) : null,
            asStr(act.sequence_planned_period),
            asStr(act.evidence),
            asStr(act.instrument),
            asStr(act.activity_purpose ?? act.purpose),
            asStr(act.competency),
            asStr(act.indicator),
            asBool(act.active_for_grading, true),
            asBool(act.quick_capture, false),
            asBool(act.evaluation_configured, true),
            remapper.resolveNullable(act.specific_competency_id),
            asJsonString(act.schedule_log, []),
            Math.max(0, asNum(act.revision) ?? 0),
          ],
        );
        insertedActivities += 1;
      }

      // 12. course_sequence_plans y activity_criteria
      for (const csp of payload.courseSequencePlans ?? []) {
        await tx.query(
          `INSERT INTO course_sequence_plans(
             id, owner_id, course_id, sequence_activity_id, start_date, end_date,
             assessment_period, assessment_category, assessment_method, assessment_format,
             activity_id, revision, active
           ) VALUES($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,$11,$12,$13)`,
          [
            remapper.resolve(csp.id),
            targetOwner,
            remapper.resolve(csp.course_id),
            asStr(csp.sequence_activity_id, 'seq-1'),
            asStr(csp.start_date, '2026-10-01').slice(0, 10),
            asStr(csp.end_date, '2026-10-15').slice(0, 10),
            csp.assessment_period ? asStr(csp.assessment_period) : null,
            csp.assessment_category ? asStr(csp.assessment_category) : null,
            asStr(csp.assessment_method, 'pending'),
            asStr(csp.assessment_format),
            remapper.resolveNullable(csp.activity_id),
            Math.max(0, asNum(csp.revision) ?? 0),
            asBool(csp.active, true),
          ],
        );
      }

      for (const ac of payload.activityCriteria ?? []) {
        const rawKey = asStr(ac.criterion_key);
        await tx.query(
          `INSERT INTO activity_criteria(
             owner_id, activity_id, criterion_key, catalog_criterion_id, criterion_label,
             indicator_id, competency, weight, position, levels_snapshot
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) ON CONFLICT DO NOTHING`,
          [
            targetOwner,
            remapper.resolve(ac.activity_id),
            remapCriterionKey(rawKey),
            remapper.resolveNullable(ac.catalog_criterion_id),
            asStr(ac.criterion_label, 'Criterio'),
            asStr(ac.indicator_id),
            asStr(ac.competency),
            Math.max(0.01, asNum(ac.weight) ?? 1),
            Math.max(1, asNum(ac.position) ?? 1),
            asJsonString(ac.levels_snapshot, []),
          ],
        );
      }

      // 13. grades + grade_criterion_ratings
      let insertedGrades = 0;
      for (const g of payload.grades ?? []) {
        let critLevelsJson: string | null = null;
        const rawLevels =
          typeof g.criterion_levels === 'string'
            ? (JSON.parse(g.criterion_levels) as unknown)
            : g.criterion_levels;
        if (rawLevels && typeof rawLevels === 'object' && !Array.isArray(rawLevels)) {
          const mappedObj: Record<string, unknown> = {};
          for (const [k, val] of Object.entries(rawLevels as Record<string, unknown>)) {
            mappedObj[remapCriterionKey(k)] = val;
          }
          critLevelsJson = JSON.stringify(mappedObj);
        }

        await tx.query(
          `INSERT INTO grades(owner_id, course_id, activity_id, student_id, score, criterion_levels, comment)
           VALUES($1, $2, $3, $4, $5, $6::jsonb, $7)`,
          [
            targetOwner,
            remapper.resolve(g.course_id),
            remapper.resolve(g.activity_id),
            remapper.resolve(g.student_id),
            asNum(g.score),
            critLevelsJson,
            asStr(g.comment),
          ],
        );
        insertedGrades += 1;
      }

      for (const gr of payload.criterionRatings ?? []) {
        await tx.query(
          `INSERT INTO grade_criterion_ratings(
             owner_id, activity_id, student_id, criterion_key, level_position, level_label, points, descriptor
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
          [
            targetOwner,
            remapper.resolve(gr.activity_id),
            remapper.resolve(gr.student_id),
            remapCriterionKey(asStr(gr.criterion_key)),
            Math.max(0, Math.min(5, asNum(gr.level_position) ?? 0)),
            asStr(gr.level_label, 'Nivel'),
            Math.max(0, asNum(gr.points) ?? 0),
            asStr(gr.descriptor),
          ],
        );
      }

      // 14. period_score_plans, period_scores, quick_grade_*, course_period_parts
      for (const psp of payload.periodScorePlans ?? []) {
        await tx.query(
          'INSERT INTO period_score_plans(owner_id, period, revision, enabled, columns) VALUES($1,$2,$3,$4,$5::jsonb)',
          [
            targetOwner,
            asStr(psp.period, 'P2'),
            Math.max(0, asNum(psp.revision) ?? 0),
            asBool(psp.enabled, false),
            asJsonString(psp.columns, []),
          ],
        );
      }

      for (const ps of payload.periodScores ?? []) {
        const scoreVal = asNum(ps.score);
        if (scoreVal === null) continue;
        await tx.query(
          'INSERT INTO period_scores(owner_id, period, course_id, student_id, column_id, score) VALUES($1,$2,$3,$4,$5,$6)',
          [
            targetOwner,
            asStr(ps.period, 'P2'),
            remapper.resolve(ps.course_id),
            remapper.resolve(ps.student_id),
            asStr(ps.column_id),
            scoreVal,
          ],
        );
      }

      let insertedQBatches = 0;
      for (const qb of payload.quickGradeBatches ?? []) {
        await tx.query(
          'INSERT INTO quick_grade_batches(id, owner_id, course_id, period, title, revision) VALUES($1,$2,$3,$4,$5,$6)',
          [
            remapper.resolve(qb.id),
            targetOwner,
            remapper.resolve(qb.course_id),
            asStr(qb.period, 'P2'),
            asStr(qb.title),
            Math.max(0, asNum(qb.revision) ?? 0),
          ],
        );
        insertedQBatches += 1;
      }

      let insertedQCols = 0;
      for (const qc of payload.quickGradeColumns ?? []) {
        await tx.query(
          `INSERT INTO quick_grade_columns(
             id, owner_id, batch_id, label, max_points, position, activity_id, title, category, part_number
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            remapper.resolve(qc.id),
            targetOwner,
            remapper.resolve(qc.batch_id),
            asStr(qc.label, 'Columna'),
            Math.max(0.01, asNum(qc.max_points) ?? 10),
            Math.max(1, asNum(qc.position) ?? 1),
            remapper.resolveNullable(qc.activity_id),
            qc.title ? asStr(qc.title) : null,
            qc.category ? asStr(qc.category) : null,
            asNum(qc.part_number),
          ],
        );
        insertedQCols += 1;
      }

      let insertedQScores = 0;
      for (const qs of payload.quickGradeScores ?? []) {
        await tx.query(
          'INSERT INTO quick_grade_scores(owner_id, batch_id, column_id, course_id, student_id, score) VALUES($1,$2,$3,$4,$5,$6)',
          [
            targetOwner,
            remapper.resolve(qs.batch_id),
            remapper.resolve(qs.column_id),
            remapper.resolve(qs.course_id),
            remapper.resolve(qs.student_id),
            asNum(qs.score),
          ],
        );
        insertedQScores += 1;
      }

      for (const cpp of payload.coursePeriodParts ?? []) {
        await tx.query(
          'INSERT INTO course_period_parts(owner_id, course_id, period, part_number, column_id) VALUES($1,$2,$3,$4,$5)',
          [
            targetOwner,
            remapper.resolve(cpp.course_id),
            asStr(cpp.period, 'P2'),
            Math.max(1, Math.min(4, asNum(cpp.part_number) ?? 1)),
            remapper.resolveNullable(cpp.column_id),
          ],
        );
      }

      // 15. student_recoveries y student_followups
      let insertedRecoveries = 0;
      for (const rec of payload.studentRecoveries ?? []) {
        await tx.query(
          `INSERT INTO student_recoveries(
             owner_id, course_id, student_id, rp1, rp2, rp3, rp4, completivo_exam, extraordinario_exam, notes, final_decision
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
          [
            targetOwner,
            remapper.resolve(rec.course_id),
            remapper.resolve(rec.student_id),
            asNum(rec.rp1),
            asNum(rec.rp2),
            asNum(rec.rp3),
            asNum(rec.rp4),
            asNum(rec.completivo_exam),
            asNum(rec.extraordinario_exam),
            asStr(rec.notes),
            rec.final_decision !== null && rec.final_decision !== undefined
              ? asJsonString(rec.final_decision, null)
              : null,
          ],
        );
        insertedRecoveries += 1;
      }

      let insertedFollowups = 0;
      for (const fol of payload.studentFollowups ?? []) {
        await tx.query(
          `INSERT INTO student_followups(
             id, owner_id, course_id, student_id, period, entry_date, kind, visibility, title, notes, resolved
           ) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11)`,
          [
            remapper.resolve(fol.id),
            targetOwner,
            remapper.resolve(fol.course_id),
            remapper.resolve(fol.student_id),
            asStr(fol.period, 'P2'),
            asStr(fol.entry_date, '2026-11-15').slice(0, 10),
            asStr(fol.kind, 'nota_docente'),
            asStr(fol.visibility, 'docente'),
            asStr(fol.title, 'Seguimiento'),
            asStr(fol.notes),
            asBool(fol.resolved, false),
          ],
        );
        insertedFollowups += 1;
      }

      // 15b. family_messages, teaching_resources y course_closed_rules (compatibilidad cruzada)
      for (const fm of payload.familyMessages ?? []) {
        await tx.query(
          `INSERT INTO family_messages(
             id, owner_id, course_id, student_id, category, subject, body, status, channel, sent_at
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz)`,
          [
            remapper.resolve(fm.id),
            targetOwner,
            remapper.resolve(fm.course_id),
            remapper.resolveNullable(fm.student_id),
            asStr(fm.category, 'general'),
            asStr(fm.subject, 'Comunicado'),
            asStr(fm.body),
            asStr(fm.status, 'borrador'),
            asStr(fm.channel),
            typeof fm.sent_at === 'string' && fm.sent_at ? fm.sent_at : null,
          ],
        );
      }

      for (const tr of payload.teachingResources ?? []) {
        await tx.query(
          `INSERT INTO teaching_resources(
             id, owner_id, course_id, title, url, kind, folder, tags, notes, favorite
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)`,
          [
            remapper.resolve(tr.id),
            targetOwner,
            remapper.resolveNullable(tr.course_id),
            asStr(tr.title, 'Recurso'),
            asStr(tr.url, 'https://minerd.gob.do'),
            asStr(tr.kind, 'enlace'),
            asStr(tr.folder, 'General'),
            asJsonString(tr.tags, []),
            asStr(tr.notes),
            asBool(tr.favorite, false),
          ],
        );
      }

      if ((payload.closedRules ?? []).length > 0) {
        const hasClosedRulesTable = Boolean(
          (
            await tx.query<{ reg: string | null }>(
              `SELECT to_regclass('public.course_closed_rules')::text AS reg`,
            )
          ).rows[0]?.reg,
        );
        if (hasClosedRulesTable) {
          for (const cr of payload.closedRules ?? []) {
            await tx.query(
              `INSERT INTO course_closed_rules(owner_id, course_id, period, plan, sheet, profile, inherited)
               VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7) ON CONFLICT DO NOTHING`,
              [
                targetOwner,
                remapper.resolve(cr.course_id),
                asStr(cr.period, 'P2'),
                cr.plan !== null && cr.plan !== undefined ? asJsonString(cr.plan, null) : null,
                cr.sheet !== null && cr.sheet !== undefined ? asJsonString(cr.sheet, null) : null,
                cr.profile !== null && cr.profile !== undefined ? asJsonString(cr.profile, null) : null,
                asBool(cr.inherited, false),
              ],
            );
          }
        }
      }

      // 16. Sellar estado archivado y closed_periods de cada curso después de poblar sus hijos
      for (const lock of deferredCourseLocks) {
        if (lock.archived || lock.closedPeriods.length > 0 || lock.lifecycleRevision > 0) {
          await tx.query(
            `UPDATE courses
             SET archived=$1, archived_at=$2::timestamptz, closed_periods=$3::text[], lifecycle_revision=$4
             WHERE owner_id=$5 AND id=$6`,
            [
              lock.archived,
              lock.archived ? (lock.archivedAt ?? new Date().toISOString()) : null,
              lock.closedPeriods,
              lock.lifecycleRevision,
              targetOwner,
              lock.newCourseId,
            ],
          );
        }
      }

      // 17. course_closing_archives ordenadas por version ASC para respetar FK previous_archive_id
      const orderedArchives = [...(payload.closingArchives ?? [])].sort(
        (a, b) => (asNum(a.version) ?? 1) - (asNum(b.version) ?? 1),
      );
      let insertedArchives = 0;
      for (const rawArch of orderedArchives) {
        const newArchId = remapper.resolve(rawArch.id);
        const newCourseId = remapper.resolveNullable(rawArch.courseId);
        const prevArchId = remapper.resolveNullable(rawArch.previousArchiveId);
        const markdownContent = asStr(rawArch.markdownContent);
        const sha256 = createHash('sha256').update(markdownContent, 'utf8').digest('hex');
        const closedAtIso = new Date(asStr(rawArch.closedAt, new Date().toISOString())).toISOString();

        const parsedSummary =
          rawArch.summary !== undefined && rawArch.summary !== null
            ? (JSON.parse(asJsonString(rawArch.summary, null)) as CourseClosingArchive['summary'])
            : null;

        const candidateDoc: CourseClosingArchive = {
          id: newArchId,
          courseId: newCourseId,
          courseCode: asStr(rawArch.courseCode),
          courseName: asStr(rawArch.courseName),
          period: asStr(rawArch.period, 'ANUAL'),
          educationLevel: rawArch.educationLevel ? asStr(rawArch.educationLevel) : null,
          studentCount: Math.max(0, asNum(rawArch.studentCount) ?? 0),
          schoolYear: targetYear,
          archiveType: (asStr(rawArch.archiveType, 'period') as CourseClosingArchive['archiveType']),
          version: Math.max(1, asNum(rawArch.version) ?? 1),
          previousArchiveId: prevArchId,
          sourceRevision: rawArch.sourceRevision !== null && rawArch.sourceRevision !== undefined
            ? asStr(rawArch.sourceRevision)
            : null,
          createdBy: rawArch.createdBy ? asStr(rawArch.createdBy) : options.accountOwnerId,
          integritySignature: null,
          markdownContent,
          sha256,
          closedAt: closedAtIso,
          summary: parsedSummary,
        };
        const signature =
          candidateDoc.archiveType === 'legacy'
            ? null
            : computeArchiveSignature(candidateDoc, targetOwner);

        await tx.query(
          `INSERT INTO course_closing_archives(
             id, owner_id, course_id, course_code, course_name, period, education_level,
             student_count, markdown_content, sha256, closed_at, school_year, archive_type,
             version, previous_archive_id, source_revision, created_by, integrity_signature, summary_json
           ) VALUES(
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12,$13,$14,$15,$16,$17,$18,$19::jsonb
           )`,
          [
            candidateDoc.id,
            targetOwner,
            candidateDoc.courseId,
            candidateDoc.courseCode,
            candidateDoc.courseName,
            candidateDoc.period,
            candidateDoc.educationLevel,
            candidateDoc.studentCount,
            candidateDoc.markdownContent,
            candidateDoc.sha256,
            candidateDoc.closedAt,
            candidateDoc.schoolYear,
            candidateDoc.archiveType,
            candidateDoc.version,
            candidateDoc.previousArchiveId,
            candidateDoc.sourceRevision !== null ? Number(candidateDoc.sourceRevision) : null,
            candidateDoc.createdBy,
            signature,
            parsedSummary !== null ? JSON.stringify(parsedSummary) : null,
          ],
        );
        insertedArchives += 1;
      }

      const stats: RestoreTableStats = {
        courses: insertedCourses,
        specificCompetencies: insertedCompetencies,
        students: insertedStudents,
        scheduledSessions: insertedScheduled,
        sessions: insertedSessions,
        attendance: insertedAttendance,
        criteria: insertedCriteria,
        activities: insertedActivities,
        grades: insertedGrades,
        quickGradeBatches: insertedQBatches,
        quickGradeColumns: insertedQCols,
        quickGradeScores: insertedQScores,
        recoveries: insertedRecoveries,
        followups: insertedFollowups,
        closingArchives: insertedArchives,
      };

      if (options.mode === 'sql-dry-run') {
        await tx.exec('ROLLBACK TO SAVEPOINT backup_restore_dry_run');
        await tx.exec('RELEASE SAVEPOINT backup_restore_dry_run');
        return {
          mode: options.mode,
          committed: false,
          targetOwnerId: targetOwner,
          schoolYear: targetYear,
          remappedUuidCount: remapper.remappedCount,
          verification,
          inserted: stats,
        };
      }

      await tx.query(
        `INSERT INTO audit_entries(id, owner_id, operation, entity_id, after_data)
         VALUES($1, $2, 'workspace.backup.restored', $3, $4::jsonb)`,
        [
          randomUUID(),
          targetOwner,
          targetYear,
          JSON.stringify({
            mode: options.mode,
            sourceSchoolYear: payload.schoolYear,
            manifestDigestSha256: verification.manifestDigestSha256,
            remappedUuidCount: remapper.remappedCount,
            stats,
          }),
        ],
      );

      return {
        mode: options.mode,
        committed: true,
        targetOwnerId: targetOwner,
        schoolYear: targetYear,
        remappedUuidCount: remapper.remappedCount,
        verification,
        inserted: stats,
      };
    } catch (error) {
      if (options.mode === 'sql-dry-run') {
        await tx.exec('ROLLBACK TO SAVEPOINT backup_restore_dry_run');
      }
      throw error;
    }
  });
}
