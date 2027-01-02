import { documents } from './course-documents';
import type { DBAdapter } from './db';
import { yearForWorkspace } from './school-years';

/**
 * Sección del respaldo → tabla. Cada una se exporta con todas sus columnas. Una tabla nueva con
 * datos del docente se agrega aquí; `tests/backup.test.ts` avisa si falta.
 */
export const SECTIONS = {
  plans: 'evaluation_plans',
  curriculumSequences: 'curriculum_sequences',
  courses: 'courses',
  evaluationProfiles: 'evaluation_profiles',
  specificCompetencies: 'specific_competencies',
  teacherProfile: 'teacher_profiles',
  teacherTimetable: 'teacher_timetables',
  students: 'students',
  scheduledSessions: 'scheduled_sessions',
  sessions: 'class_sessions',
  attendance: 'attendance',
  dailyAssessmentWindows: 'daily_assessment_windows',
  activities: 'activities',
  courseSequencePlans: 'course_sequence_plans',
  criteria: 'evaluation_criteria',
  criterionValues: 'evaluation_criterion_values',
  activityCriteria: 'activity_criteria',
  grades: 'grades',
  criterionRatings: 'grade_criterion_ratings',
  periodScorePlans: 'period_score_plans',
  periodScores: 'period_scores',
  closedRules: 'course_closed_rules',
  quickGradeBatches: 'quick_grade_batches',
  quickGradeColumns: 'quick_grade_columns',
  quickGradeScores: 'quick_grade_scores',
  coursePeriodParts: 'course_period_parts',
  attendanceImportBatches: 'attendance_import_batches',
  studentRecoveries: 'student_recoveries',
  studentFollowups: 'student_followups',
  familyMessages: 'family_messages',
  teachingResources: 'teaching_resources',
  courseHandovers: 'course_handovers',
  audit: 'audit_entries',
} as const;

/** Tablas con dueño que no llevan datos del registro, o que se exportan de otra forma. */
export const NOT_IN_BACKUP = {
  workspaces: 'solo identifica la cuenta y el año, que van en la cabecera',
  course_closing_archives: 'va en closingArchives, con su integridad comprobada',
  save_operations: 'comprobantes técnicos para no repetir un guardado',
  account_plans: 'suscripción de la cuenta',
  supervision_access: 'permisos y correos de otras personas',
} as const;

export const BACKUP_TABLES: readonly string[] = Object.values(SECTIONS);

type Section = keyof typeof SECTIONS;

/** Todo lo que el docente registró en un año escolar. Se llama dentro de una transacción. */
export async function exportWorkspace(tx: DBAdapter, owner: string) {
  const sections = {} as Record<Section, Record<string, unknown>[]>;
  for (const [section, table] of Object.entries(SECTIONS) as [Section, string][])
    sections[section] = (
      await tx.query<{ row: Record<string, unknown> }>(
        // La huella del código de entrega no es un dato del registro.
        `SELECT to_jsonb(t)-ARRAY['owner_id','code_hash'] AS row FROM ${table} t WHERE owner_id=$1`,
        [owner],
      )
    ).rows.map(({ row }) =>
      // Nombre que ya usaban los respaldos anteriores para la fecha de una clase.
      'session_date' in row ? { ...row, date: row.session_date } : row,
    );
  return {
    format: 'registro-docente/v1',
    schoolYear: yearForWorkspace(owner),
    closingArchives: await documents(tx, owner),
    exportedAt: new Date().toISOString(),
    ownerId: owner,
    ...sections,
  };
}
