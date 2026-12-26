import { randomUUID } from 'node:crypto';
import { yearForWorkspace } from './school-years';
import {
  assemble,
  closingIndex,
  documents,
  impact,
  lockCourse,
  retentionMessage,
  storeDocument,
} from './course-documents';
import {
  deleteFamilyMessage,
  deleteTeachingResource,
  listFamilyMessages,
  listTeachingResources,
  saveFamilyMessage,
  saveTeachingResource,
  type ExtrasContext,
} from './classroom-extras';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { exportWorkspace } from './backup';
import { batchReader, perStudent } from './batch-reader';
import { freezeRules, readClosedRules, releaseRules } from './closed-rules';
import { assertNotInHandover } from './course-handover';
import type { DBAdapter } from './db';
import {
  defaultProfileForLevel,
  educationLevelKeySchema,
  getEducationLevelSpec,
  schoolShiftKeySchema,
  type EducationLevelKey,
  type SchoolShiftKey,
} from './minerd';
import {
  RECOVERY_PERIODS,
  computeAnnualStudentRow,
  emptyRecoveryRecord,
  sameRecovery,
  saveRecoveriesSchema,
  type CourseAnnualRecoverySummary,
  type RecoveryPeriodKey,
  type StudentRecoveryRecord,
} from './recovery';
import {
  Activity,
  ActivityCategoryKey,
  ActivityIndicatorPoint,
  ActivityInput,
  ActivityScheduleLogEntry,
  AppError,
  AttendanceImportEntry,
  AttendanceImportRecord,
  AttendanceImportReceipt,
  AttendanceInput,
  AttendanceMark,
  AttendanceRow,
  AttendanceView,
  AuditEntry,
  Bootstrap,
  CourseClosingArchive,
  CategoryReport,
  CompetencyKey,
  CompetencyScore,
  COMPETENCY_GROUPS,
  COURSE_SIZES,
  Course,
  RecyclableCourse,
  CourseExecutiveReport,
  CourseAttendance,
  CourseEvidence,
  CourseFamilyReports,
  StudentAcrossCourses,
  CourseRegisterSummary,
  CourseSequencePlanView,
  ClassLessonType,
  DailyAssessmentInput,
  EvaluationCriterion,
  EvaluationPlan,
  FollowupKind,
  FollowupVisibility,
  GradeRow,
  GradesInput,
  GradesView,
  HomeScheduleOverview,
  IndicatorUsageRecord,
  PERIOD_START,
  RubricCriterion,
  ScoringMethod,
  RosterRow,
  SaveReceipt,
  ServiceOptions,
  FREE_STUDENT_LIMIT,
  type AccountPlan,
  type AccountSummary,
  type AccountList,
  maskEmail,
  SharedActivityInput,
  Student,
  StudentFollowup,
  StudentReport,
  StudentRiskLevel,
  TeacherLedgerSummary,
  SequenceActivity,
  SequencePlan,
  TeacherTimetable,
  TeacherTimetableInput,
  TeacherTimetableEntry,
  TeacherTimetableBlockTime,
  TeacherProfile,
} from './model';
import {
  payloadHash,
  plan,
  requireDate,
  round,
  rubricMaximum,
  rubricScore,
  sessionStatus,
  todayInSchool,
} from './engine';
import classCalendar from './data/class-schedule-2026-27.json';
import {
  readPeriodSheet,
  periodSheetResult,
  studentPeriodSheet,
  savePeriodSheetPlan,
  savePeriodSheetGrades,
} from './period-sheet';
import { readCoursePeriodParts } from './course-period-parts';
import { isActivityEvaluationReady } from './evaluation-readiness';
import { comparablePeriodScore, profileChangesGrade, profileGrade } from './profile-grade';
import {
  closedPeriodScore,
  computeCourseBenchmark,
  hasEvidence,
  riskStatus,
  numericPeriodScore,
  periodGrade,
  studentRiskAssessment,
} from './student-profile';
import { otherEnrolments } from './student-identity';
import { computeReteachingAnalytics } from './classroom-analytics';
import { earlyWarnings, type EarlyWarning } from './early-warning';
import type { EvidenceBooklet } from './evidence-booklet';
import { registerIntervention, type InterventionReceipt } from './interventions';
import { json, num, parse as parseInput, str, type Row } from './values';
import { auditCourseMinerdCompliance, type MinerdComplianceIssue } from './minerd-compliance';
import type { EvaluationProfileConfig } from './evaluation-profile';
import type { SpecificCompetency } from './model';
import {
  SCHOOL_YEAR,
  METHOD_LABELS,
  SCORING_METHODS,
  defaultEvaluationProfile,
  evaluationProfileConfigSchema,
  isMethodAllowed,
  classifyPreset,
  type EvaluationProfile,
} from './evaluation-profile';
import { defaultTeacherProfile, normalizeTeacherBlockTimes, profileFields } from './teacher-config';
import { attendanceAlerts, type AttendanceAlert } from './attendance-alerts';

const uid = z.string().uuid();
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
// Consultas que un informe de curso repite por cada estudiante; `batchReader` las agrupa.
const studentSessions = perStudent(
  "SELECT s.id,s.session_date::text AS date,s.block,s.skipped_dimensions,a.status,a.behavior,a.behavior_max,a.participation,a.participation_max,a.discipline,a.discipline_max,a.daily_assessment_required,a.comment,EXISTS(SELECT 1 FROM scheduled_sessions cal WHERE cal.owner_id=s.owner_id AND cal.course_id=s.course_id AND cal.session_date=s.session_date AND cal.block=s.block) AS scheduled,(SELECT count(*) FROM attendance marks WHERE marks.session_id=s.id AND marks.owner_id=s.owner_id AND marks.status IN ('P','A','T','E')) AS mark_count FROM class_sessions s LEFT JOIN attendance a ON a.session_id=s.id AND a.student_id=$3 AND a.owner_id=s.owner_id WHERE s.owner_id=$1 AND s.course_id=$2 AND s.session_date BETWEEN $4 AND $5 ORDER BY s.session_date,s.block",
  3,
);
const studentWithdrawal = perStudent(
  "SELECT min(s.session_date)::text AS date FROM attendance a JOIN class_sessions s ON s.id=a.session_id AND s.owner_id=a.owner_id WHERE a.owner_id=$1 AND s.course_id=$2 AND a.student_id=$3 AND a.status='R'",
  3,
);
const studentGrades = perStudent(
  `SELECT a.id AS activity_id,a.title,a.activity_date::text AS date,a.block,a.category,a.max_points,a.scoring_mode,a.rubric,a.indicator_points,a.competency,a.specific_competency_id,a.indicator,a.sequence_code,a.sequence_activity_id,a.sequence_planned_period,a.evidence,a.instrument,a.activity_purpose,a.quick_capture,g.score,g.criterion_levels,g.comment FROM activities a LEFT JOIN grades g ON g.activity_id=a.id AND g.student_id=$3 AND g.owner_id=a.owner_id WHERE a.owner_id=$1 AND a.course_id=$2 AND a.period=$4 AND a.active_for_grading=true ORDER BY a.activity_date,a.title`,
  3,
);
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
const recoveryFields = 'student_id,rp1,rp2,rp3,rp4,completivo_exam,extraordinario_exam,notes';
function recoveryFromRow(row: Record<string, unknown>): StudentRecoveryRecord {
  return {
    studentId: str(row.student_id),
    rp1: num(row.rp1),
    rp2: num(row.rp2),
    rp3: num(row.rp3),
    rp4: num(row.rp4),
    completivoExam: num(row.completivo_exam),
    extraordinarioExam: num(row.extraordinario_exam),
    notes: str(row.notes),
  };
}
const specificCompetenciesSaveSchema = z.object({
  courseId: z.string().uuid(),
  items: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        code: z
          .string()
          .trim()
          .min(1, 'Escribe el código de cada competencia (por ejemplo, CE1).')
          .max(20),
        label: z
          .string()
          .trim()
          .min(1, 'Escribe la descripción de cada competencia específica.')
          .max(2000),
      }),
    )
    .max(12, 'Un curso puede tener hasta 12 competencias específicas.'),
});
const specificCompetencyAssignSchema = z.object({
  activityId: z.string().uuid(),
  specificCompetencyId: z.string().uuid().nullable(),
});
const text = z.string().max(4000);
const attendanceSchema = z.object({
  requestId: z.string().min(1).max(200),
  courseId: uid,
  date: z.string(),
  block: z.number().int().min(1).max(12),
  revision: z.number().int().min(0),
  lessonType: z.enum([
    'teoria',
    'practica',
    'ejercicios',
    'repaso',
    'correcciones',
    'actividad_escolar',
    'importada',
  ]),
  topic: text.optional(),
  notes: text.optional(),
  rows: z
    .array(
      z.object({
        studentId: uid,
        status: z.enum(['P', 'A', 'T', 'E', 'R']).nullable(),
        behavior: z.number().finite().min(0).max(10000).nullable().optional(),
        discipline: z.number().finite().min(0).max(10000).nullable().optional(),
        participation: z.number().finite().min(0).max(10000).nullable().optional(),
        dailyAssessmentRequired: z.boolean().optional(),
        comment: text.optional(),
      }),
    )
    .max(1000),
});
const dailyAssessmentSchema = z.object({
  requestId: z.string().min(1).max(200),
  courseId: uid,
  date: z.string(),
  block: z.number().int().min(1).max(12),
  revision: z.number().int().min(0),
  assessmentRevision: z.number().int().min(0),
  rows: z
    .array(
      z.object({
        studentId: uid,
        participation: z.number().finite().min(0).max(10000).nullable(),
        behavior: z.number().finite().min(0).max(10000).nullable(),
        discipline: z.number().finite().min(0).max(10000).nullable(),
        comment: z.string().max(500).optional(),
      }),
    )
    .max(1000),
  // Aspectos que no se evalúan en esta clase (por ejemplo, participación en un examen).
  skip: z
    .array(z.enum(['participation', 'behavior', 'discipline']))
    .max(3)
    .optional(),
});
const gradesSchema = z.object({
  requestId: z.string().min(1).max(200),
  activityId: uid,
  revision: z.number().int().min(0),
  rows: z
    .array(
      z.object({
        studentId: uid,
        score: z.number().finite().min(0).max(10000).nullable(),
        criterionLevels: z.record(z.string(), z.number().int().min(0).max(5)).nullable().optional(),
        comment: text.optional(),
      }),
    )
    .max(1000),
});
const competencyKey = z.enum(
  COMPETENCY_GROUPS.map((x) => x.key) as [CompetencyKey, ...CompetencyKey[]],
);
const rubricLevelSchema = z.object({
  label: z.string().trim().min(1).max(100),
  points: z.number().finite().min(0),
  description: z.string().max(1000).optional(),
});
const rubricLevelsSchema = z.array(rubricLevelSchema).min(2).max(6);
const sourceAssessmentSchema = z.object({
  annexNumber: z.number().int().min(1).max(99),
  title: z.string().max(500),
  kind: z.enum(['checklist', 'rubric', 'scale', 'exam_guide']),
  criteria: z.array(z.string().max(1000)).max(100),
  levels: rubricLevelsSchema.or(z.array(rubricLevelSchema).length(0)),
  maxPoints: z.number().finite().nonnegative().max(10000).nullable(),
  scoringNote: z.string().max(2000),
  scored: z.boolean(),
  relatedIndicatorText: z.string().max(2000).optional(),
  relatedCompetencyText: z.string().max(2000).optional(),
});
const finalAssessmentSchema = z.object({
  title: z.string().max(250),
  period: z.string().max(2),
  internalMaxPoints: z.number().finite().positive().max(10000).nullable(),
  periodPoints: z.number().finite().nonnegative().max(10000).nullable(),
  instrument: sourceAssessmentSchema,
});
const activitySchema = z.object({
  courseId: uid,
  period: z.enum(['P1', 'P2', 'P3', 'P4']).optional(),
  coursePlanId: uid.optional(),
  category: z.enum(['exam', 'participation', 'notebook', 'sequence', 'homework', 'extra']),
  title: z.string().trim().min(1).max(250),
  date: z.string(),
  block: z.number().int().min(1).max(12).optional(),
  maxPoints: z.number().finite().positive().max(10000),
  scoringMode: z.enum(['points', 'rubric', 'checklist', 'scale']).optional(),
  rubric: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        label: z.string().trim().min(1).max(200),
        competency: competencyKey.nullable().optional(),
        indicator: z.string().max(500).optional(),
        weight: z.number().finite().positive().max(10000).optional(),
        levels: rubricLevelsSchema,
      }),
    )
    .optional(),
  description: text.optional(),
  sequenceCode: z.string().max(80).optional(),
  sequenceActivityId: z.string().min(1).max(100).optional(),
  evidence: z.string().max(1000).optional(),
  instrument: z.string().max(250).optional(),
  purpose: z.string().max(500).optional(),
  competency: competencyKey.nullable().optional(),
  indicator: z.string().max(500).optional(),
  activeForGrading: z.boolean().optional().default(true),
  requestId: z.string().min(1).max(200).optional(),
});
const sharedActivitySchema = z.object({
  courseIds: z.array(uid).min(1).max(20),
  activity: activitySchema
    .omit({ courseId: true })
    .extend({ requestId: z.string().min(1).max(200) }),
});
const courseSequencePlanSchema = z.object({
  requestId: z.string().min(1).max(200),
  id: uid.optional(),
  revision: z.number().int().min(0).optional(),
  courseId: uid,
  sequenceActivityId: z.string().trim().min(1).max(100),
  startDate: z.string(),
  endDate: z.string(),
  assessmentPeriod: z.enum(['P1', 'P2', 'P3', 'P4']).nullable(),
  assessmentCategory: z.enum(['exam', 'sequence', 'homework', 'extra']).nullable(),
  assessmentMethod: z.enum(['pending', 'points', 'rubric', 'checklist', 'scale']),
  assessmentFormat: z.string().trim().max(100),
});
const sequenceActivitySchema = z.object({
  id: z.string().min(1).max(100),
  code: z.string().max(80),
  theme: z.string().max(250),
  title: z.string().trim().max(250),
  lessonType: z
    .enum(['teoria', 'practica', 'ejercicios', 'repaso', 'correcciones', 'actividad_escolar'])
    .nullable(),
  description: z.string().max(4000),
  evidence: z.string().max(1000),
  indicatorIds: z.array(z.string().min(1).max(100)).max(100),
  period: z.string().max(2).optional(),
  evaluationPurpose: z
    .enum(['diagnostica', 'formativa', 'sumativa', 'formativa_sumativa'])
    .nullable()
    .optional(),
  plannedPoints: z.number().finite().nonnegative().max(10000).nullable().optional(),
  plannedPercent: z.number().finite().min(0).max(100).nullable().optional(),
  instrument: z.string().max(1000).optional(),
  evaluationCriteria: z.array(z.string().max(1000)).max(100).optional(),
  feedback: z.string().max(2000).optional(),
  assessmentInstrument: sourceAssessmentSchema.optional(),
});
const sequenceSchema = z.object({
  source: z.enum(['manual', 'uploaded']),
  sourceName: z.string().max(250),
  sourceText: z.string().max(80000),
  reviewed: z.boolean(),
  planningMode: z.enum(['sequence', 'manual']).optional(),
  activePlanningPeriod: z.enum(['P1', 'P2', 'P3', 'P4']).nullable().optional(),
  periodAssignments: z
    .array(
      z.object({
        activityId: z.string().min(1).max(100),
        period: z.enum(['P1', 'P2', 'P3', 'P4']),
      }),
    )
    .max(1200)
    .optional(),
  activities: z.array(sequenceActivitySchema).max(300),
  indicators: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        code: z.string().max(80),
        label: z.string().trim().max(500),
        competency: competencyKey.nullable(),
      }),
    )
    .max(300),
  finalAssessment: finalAssessmentSchema.optional(),
});
const dailyWeightsSchema = z.object({
  participation: z.number().finite().min(0).max(100),
  behavior: z.number().finite().min(0).max(100),
  discipline: z.number().finite().min(0).max(100),
});
const planSchema = z.object({
  period: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  status: z.enum(['provisional', 'confirmed']),
  note: z.string().max(4000),
  categories: z
    .array(
      z.object({
        key: z.enum(['exam', 'participation', 'notebook', 'sequence', 'homework']),
        label: z.string().trim().min(1).max(200),
        group: z.string().trim().min(1).max(100).optional(),
        weight: z.number().finite(),
        expectedRaw: z.number().finite().nullable(),
        dailyMax: z.number().finite().nullable(),
        targetSessions: z.number().int().nullable(),
        competency: competencyKey.nullable().optional(),
        dailyWeights: dailyWeightsSchema.nullable().optional(),
      }),
    )
    .length(5),
  sequence: sequenceSchema.optional(),
});
const criterionSchema = z.object({
  id: uid.optional(),
  label: z.string().trim().min(1).max(200),
  levels: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        points: z.number().finite(),
        description: z.string().max(1000),
      }),
    )
    .length(4),
});
const criterionImportSchema = z.object({
  criteria: z
    .array(criterionSchema.omit({ id: true }))
    .min(1)
    .max(50),
});
const rosterRowSchema = z.object({
  externalId: z.string().trim().min(1).max(200),
  number: z.number().int().positive().max(10000),
  name: z.string().trim().min(1).max(250),
});
const rosterBatchesSchema = z
  .array(z.object({ courseId: uid, rows: z.array(rosterRowSchema).min(1).max(250) }))
  .min(1)
  .max(20);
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
const activityEvaluationSchema = z.object({
  requestId: z.string().min(1).max(200),
  activityId: uid,
  revision: z.number().int().min(0),
  scoringMode: z.enum(['points', 'rubric', 'checklist', 'scale']),
  instrument: z.string().max(250),
  manualIndicators: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        code: z.string().max(80),
        label: z.string().trim().min(1).max(500),
        competency: competencyKey,
      }),
    )
    .max(100)
    .optional()
    .default([]),
  indicatorPoints: z
    .array(
      z.object({ indicatorId: z.string().min(1).max(100), points: z.number().finite().positive() }),
    )
    .max(100),
  rubric: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        label: z.string().trim().min(1).max(200),
        competency: competencyKey.nullable().optional(),
        indicator: z.string().max(500).optional(),
        indicatorId: z.string().min(1).max(100).optional(),
        weight: z.number().finite().positive().max(10000).optional(),
        levels: rubricLevelsSchema,
      }),
    )
    .max(100),
  applyToActivityIds: z.array(uid).max(20).optional().default([]),
});
const activityGradingStateSchema = z.object({
  requestId: z.string().min(1).max(200),
  activityId: uid,
  revision: z.number().int().min(0),
  active: z.boolean(),
});
const courseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(12)
    .regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(120),
  startDate: z.string(),
  endDate: z.string(),
  educationLevel: educationLevelKeySchema.nullable().optional(),
  gradeLevel: z.string().trim().max(40).optional().default(''),
  section: z.string().trim().max(20).optional().default(''),
  subject: z.string().trim().max(120).optional().default(''),
  shift: schoolShiftKeySchema.nullable().optional(),
  evaluationProfile: evaluationProfileConfigSchema.nullable().optional(),
  preloadCompetencies: z.boolean().optional(),
  copyRosterFromCourseId: uid.nullable().optional(),
  recycledStudents: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(160),
        externalId: z.string().trim().max(80).optional(),
      }),
    )
    .max(120)
    .optional(),
  weekly: z
    .array(
      z.object({
        weekday: z.number().int().min(1).max(7),
        blocks: z.array(z.number().int().min(1).max(12)).min(1).max(12),
      }),
    )
    .min(1)
    .max(7)
    .optional(),
  noClassDates: z.array(z.string()).max(100).default([]),
});
const courseUpdateSchema = z.object({
  courseId: uid,
  name: z.string().trim().min(1).max(120),
  educationLevel: educationLevelKeySchema.nullable().optional(),
  gradeLevel: z.string().trim().max(40).optional().default(''),
  section: z.string().trim().max(20).optional().default(''),
  subject: z.string().trim().max(120).optional().default(''),
  shift: schoolShiftKeySchema.nullable().optional(),
  evaluationProfile: evaluationProfileConfigSchema.nullable().optional(),
  preloadCompetencies: z.boolean().optional(),
});
const configureCourseSchema = z.object({
  courseId: uid,
  educationLevel: educationLevelKeySchema,
  gradeLevel: z.string().trim().min(1).max(40),
  section: z.string().trim().max(20).optional().default(''),
  subject: z.string().trim().max(120).optional().default(''),
  shift: schoolShiftKeySchema.nullable().optional(),
});
const teacherProfileSchema = z.object({
  revision: z.number().int().min(0),
  profile: z.object({
    fullName: z.string().trim().min(1, 'Escribe el nombre que aparecerá en los informes.').max(160),
    schoolName: z.string().trim().max(180),
    subject: z.string().trim().max(120),
    educationLevel: z.string().trim().max(120),
    regional: z.string().trim().max(60).optional().default(''),
    district: z.string().trim().max(60).optional().default(''),
    schoolCode: z.string().trim().max(60).optional().default(''),
    shift: z.string().trim().max(60).optional().default(''),
  }),
});
const blockTimeSchema = z.object({
  block: z.number().int().min(1).max(12),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
const timetableSchema = z.object({
  revision: z.number().int().min(0),
  blockTimes: z.array(blockTimeSchema).min(1).max(12).optional(),
  entries: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        weekday: z.number().int().min(1).max(7),
        startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        courseId: uid,
        block: z.number().int().min(1).max(12),
      }),
    )
    .max(150),
});
const evaluationProfileSaveSchema = z.object({
  version: z.number().int().min(0),
  config: evaluationProfileConfigSchema,
});
const parse = <T>(schema: z.ZodType<T>, value: unknown) =>
  parseInput(schema, value, 'Datos inválidos: ');
function findLinkedSequenceActivity(
  sequence: SequencePlan | null | undefined,
  id: string | null | undefined,
  code: string | undefined,
  evaluationPeriod: string | null | undefined,
): SequenceActivity | undefined {
  if (!sequence) return undefined;
  if (id) return sequence.activities.find((item) => item.id === id);
  if (!code || code === 'MANUAL') return undefined;
  const matches = sequence.activities.filter((item) => item.code === code);
  return (
    matches.find((item) => item.period === evaluationPeriod) ??
    (matches.length === 1 ? matches[0] : undefined)
  );
}
function plannedPeriodForEvaluation(
  sequence: SequencePlan | null | undefined,
  item: SequenceActivity | undefined,
  evaluationPeriod: string,
): string {
  if (!item) return '';
  const assigned =
    sequence?.periodAssignments?.some(
      (row) => row.activityId === item.id && row.period === evaluationPeriod,
    ) ?? false;
  return assigned ? evaluationPeriod : (item.period ?? '');
}
function rejectUnscoredDiagnostic(source: SequenceActivity | undefined) {
  if (
    source?.evaluationPurpose === 'diagnostica' &&
    !(Number(source.plannedPoints) > 0 || Number(source.plannedPercent) > 0)
  ) {
    throw new AppError(
      400,
      'La secuencia marca esta actividad como diagnóstica sin ponderación. Consérvala en la secuencia; no la conviertas en una nota.',
      'DIAGNOSTIC_NOT_GRADED',
    );
  }
}
function unclassifiedIndicatorsUsedByActivities(
  sequence: Pick<SequencePlan, 'activities' | 'indicators'>,
) {
  const usedIds = new Set(sequence.activities.flatMap((item) => item.indicatorIds));
  return sequence.indicators.filter((item) => usedIds.has(item.id) && !item.competency);
}
function validateInstrumentCriteria(
  mode: ScoringMethod,
  criteria: RubricCriterion[],
  activityMaximum: number,
) {
  if (mode === 'points') {
    if (criteria.length)
      throw new AppError(400, 'Los puntos directos no utilizan criterios por niveles.');
    return;
  }
  if (!criteria.length)
    throw new AppError(400, 'Añade al menos un criterio para este instrumento.');
  if (
    (mode === 'checklist' || mode === 'scale') &&
    round(rubricMaximum(criteria)) !== round(activityMaximum)
  )
    throw new AppError(
      400,
      `Los criterios deben sumar ${activityMaximum} puntos; ahora suman ${rubricMaximum(criteria)}.`,
    );
  if (
    mode === 'checklist' &&
    criteria.some(
      (criterion) =>
        criterion.levels.length !== 2 ||
        criterion.levels[0]?.points !== 0 ||
        criterion.levels[1]?.points !== 1,
    )
  )
    throw new AppError(
      400,
      'Cada criterio de la lista de cotejo debe tener las opciones no logrado (0) y logrado (1).',
    );
  if (
    mode === 'scale' &&
    criteria.some((criterion) =>
      criterion.levels.some(
        (level, index) => index > 0 && level.points <= criterion.levels[index - 1]!.points,
      ),
    )
  )
    throw new AppError(400, 'Los puntajes de la escala deben aumentar en cada nivel.');
  if (
    mode === 'rubric' &&
    criteria.some((criterion) => criterion.levels.some((level) => !level.description?.trim()))
  )
    throw new AppError(400, 'Completa el descriptor de cada nivel de la rúbrica.');
}
function student(r: Row): Student {
  return {
    id: str(r.id),
    courseId: str(r.course_id),
    externalId: str(r.external_id),
    number: Number(r.number),
    name: str(r.name),
    active: Boolean(r.active),
  };
}
function activity(r: Row): Activity {
  return {
    id: str(r.id),
    courseId: str(r.course_id),
    sharedId: str(r.shared_id) || null,
    period: str(r.period),
    category: r.category as Activity['category'],
    title: str(r.title),
    date: str(r.date),
    createdAt: str(r.created_at) || null,
    block: Number(r.block),
    maxPoints: Number(r.max_points),
    scoringMode: r.scoring_mode as Activity['scoringMode'],
    rubric: json(r.rubric, []),
    indicatorPoints: json(r.indicator_points, []),
    description: str(r.description),
    sequenceCode: str(r.sequence_code),
    sequenceActivityId: str(r.sequence_activity_id) || null,
    sequencePlannedPeriod: str(r.sequence_planned_period) || null,
    evidence: str(r.evidence),
    instrument: str(r.instrument),
    purpose: str(r.activity_purpose),
    competency: (str(r.competency) as CompetencyKey) || null,
    indicator: str(r.indicator),
    activeForGrading: r.active_for_grading === undefined ? true : Boolean(r.active_for_grading),
    quickCapture: Boolean(r.quick_capture),
    evaluationConfigured: Boolean(r.evaluation_configured),
    gradingStarted: Boolean(r.grading_started),
    specificCompetencyId: str(r.specific_competency_id) || null,
    gradedCount: Number(r.graded_count ?? 0),
    scheduleLog: json<ActivityScheduleLogEntry[]>(r.schedule_log, []),
    revision: Number(r.revision),
  };
}
const activityFields =
  "id,course_id,shared_id,period,category,title,activity_date::text AS date,created_at::text AS created_at,block,max_points,scoring_mode,rubric,indicator_points,description,sequence_code,sequence_activity_id,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading,quick_capture,evaluation_configured,specific_competency_id,schedule_log,revision,EXISTS(SELECT 1 FROM grades g WHERE g.activity_id=activities.id AND (g.score IS NOT NULL OR (jsonb_typeof(g.criterion_levels)='object' AND g.criterion_levels<>'{}'::jsonb))) AS grading_started,(SELECT COUNT(*)::integer FROM grades g WHERE g.activity_id=activities.id AND g.score IS NOT NULL) AS graded_count";
const defaultCompetency: Record<ActivityCategoryKey, CompetencyKey> = {
  exam: 'logico_matematica',
  participation: 'desarrollo_personal',
  notebook: 'logico_matematica',
  sequence: 'logico_matematica',
  homework: 'logico_matematica',
  extra: 'logico_matematica',
};
function defaultForCategory(key: ActivityCategoryKey): CompetencyKey {
  return defaultCompetency[key] ?? 'logico_matematica';
}
function normalizedPlan(value: EvaluationPlan): EvaluationPlan {
  return {
    ...value,
    categories: value.categories.map((c) => ({
      ...c,
      competency: c.competency ?? defaultForCategory(c.key),
    })),
  };
}
/** Suma las partes que ya tienen nota. Si ninguna está calificada, el acumulado queda vacío. */
function recordedPartsTotal(parts: { points: number | null }[]): number | null {
  const recorded = parts.filter((part) => part.points !== null);
  if (!recorded.length) return null;
  return round(recorded.reduce((sum, part) => sum + part.points!, 0));
}
function periodSheetWeights(categories: EvaluationPlan['categories']) {
  const weights: Record<string, number> = {};
  for (const category of categories) {
    weights[category.key] = category.weight;
    if (category.key === 'participation' && category.dailyWeights) {
      weights['participation:participation'] =
        (category.weight * category.dailyWeights.participation) / 100;
      // Comportamiento y disciplina forman un solo aspecto de conducta.
      weights['participation:discipline'] =
        (category.weight * (category.dailyWeights.behavior + category.dailyWeights.discipline)) /
        100;
    }
  }
  return weights;
}
function mergeLegacySequences(plans: EvaluationPlan[]): SequencePlan | null {
  const legacyPlans = plans.filter((item) => item.sequence);
  if (!legacyPlans.length) return null;
  const activities = legacyPlans.flatMap((item) =>
    (item.sequence?.activities ?? []).map((activity) => ({
      ...activity,
      id: `legacy:${item.period}:${activity.id.slice(0, 80)}`,
      period: activity.period || item.period,
    })),
  );
  const indicators = [
    ...new Map(
      legacyPlans
        .flatMap((item) => item.sequence?.indicators ?? [])
        .map((indicator) => [indicator.id, indicator]),
    ).values(),
  ];
  return {
    source: legacyPlans.some((item) => item.sequence?.source === 'uploaded')
      ? 'uploaded'
      : 'manual',
    sourceName: 'Secuencias de períodos anteriores',
    sourceText: legacyPlans
      .map((item) => item.sequence?.sourceText ?? '')
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 80000),
    reviewed: legacyPlans.every((item) => Boolean(item.sequence?.reviewed)),
    activities,
    indicators,
  };
}
const monthNames = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];
function criterionMaximum(criterion: RubricCriterion) {
  return Math.max(...criterion.levels.map((level) => level.points)) * (criterion.weight ?? 1);
}
function indicatorRubricRatio(
  rubric: RubricCriterion[],
  levels: Record<string, number> | null,
  indicatorId: string,
) {
  const criteria = rubric.filter((item) => item.indicatorId === indicatorId);
  if (
    !criteria.length ||
    !levels ||
    criteria.some(
      (item) =>
        !Number.isInteger(levels[item.id]) ||
        levels[item.id] < 0 ||
        levels[item.id] >= item.levels.length,
    )
  )
    return null;
  const maximum = criteria.reduce((sum, item) => sum + criterionMaximum(item), 0);
  const earned = criteria.reduce(
    (sum, item) => sum + item.levels[levels[item.id]].points * (item.weight ?? 1),
    0,
  );
  return maximum ? Math.max(0, Math.min(1, earned / maximum)) : null;
}
function allocatedRubricScore(
  rubric: RubricCriterion[],
  levels: Record<string, number>,
  allocations: ActivityIndicatorPoint[],
) {
  return round(
    allocations.reduce(
      (sum, allocation) =>
        sum +
        (indicatorRubricRatio(rubric, levels, allocation.indicatorId) ?? 0) * allocation.points,
      0,
    ),
  );
}

type AuthUserSource = {
  table: 'user' | 'users_sync';
  name: 'name' | null;
  created: 'createdAt' | 'created_at' | null;
  deleted: 'deletedAt' | 'deleted_at' | null;
};
type AuthUser = {
  id: string;
  email: string;
  name: string;
  createdDay: string | null;
  createdMs: number | null;
};
/** Momento en que se publicaron los planes: las cuentas anteriores conservan el acceso completo. */
const PLANS_STARTED_MS = Date.parse('2026-12-16T16:44:43Z');

/** Cuentas cuyo registro ya se comprobó, por conexión a la base. */
const knownOwners = new WeakMap<DBAdapter, Set<string>>();

/** Los avisos que tocan al período que se cierra, sin repetir por estudiante lo que es general. */
function closingWarnings(issues: MinerdComplianceIssue[], period: string) {
  return issues
    .filter(
      (issue) =>
        issue.severity !== 'info' &&
        // Los períodos sin nota ya se cuentan como pendientes en la misma revisión.
        issue.code !== 'PENDING_PERIOD_GRADES' &&
        (period === 'ANUAL' || issue.period === period || !issue.studentId),
    )
    .map((issue) => issue.message);
}

export class RegistroService {
  constructor(
    private db: DBAdapter,
    private options: ServiceOptions = {},
  ) {}
  today() {
    return this.options.today?.() ?? todayInSchool();
  }
  /** Este mismo servicio dentro de una transacción ya abierta. */
  within(tx: DBAdapter) {
    return new RegistroService(tx, { ...this.options, readOnly: true });
  }
  /** Este mismo servicio, de solo lectura, para recorrer la lista de un curso sin repetir consultas. */
  private forStudents(students: { id: string }[]) {
    return new RegistroService(
      batchReader(
        this.db,
        students.map((item) => item.id),
      ),
      { ...this.options, readOnly: true },
    );
  }
  private validateOwner(ownerId: string) {
    if (typeof ownerId !== 'string' || ownerId.length < 1 || ownerId.length > 200)
      throw new AppError(401, 'La sesión de usuario no es válida.');
  }
  private async ensureOwner(ownerId: string) {
    this.validateOwner(ownerId);
    if (this.options.readOnly) return;
    // Un registro ya creado no se borra: basta comprobarlo una vez por proceso. La demo lo repite
    // porque además completa su horario de ejemplo.
    const known = knownOwners.get(this.db) ?? new Set<string>();
    if (known.has(ownerId) && !this.options.demo) return;
    await this.db.transaction(async (tx) => {
      const created = await tx.query(
        'INSERT INTO workspaces(owner_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING owner_id',
        [ownerId],
      );
      if (created.rows.length) {
        const initialPlan = plan();
        await tx.query(
          'INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,true)',
          [ownerId, initialPlan.period, JSON.stringify(initialPlan)],
        );
        if (this.options.demo && this.options.seedDemoRoster !== false)
          for (const [code, size] of Object.entries(COURSE_SIZES)) {
            const id = randomUUID();
            await tx.query('INSERT INTO courses(id,owner_id,code,name) VALUES($1,$2,$3,$4)', [
              id,
              ownerId,
              code,
              '5.º ' + code.slice(1),
            ]);
            for (let n = 1; n <= size; n++)
              await tx.query(
                'INSERT INTO students(id,owner_id,course_id,external_id,number,name) VALUES($1,$2,$3,$4,$5,$6)',
                [
                  randomUUID(),
                  ownerId,
                  id,
                  `${code}-${String(n).padStart(2, '0')}`,
                  n,
                  `Estudiante ${code} ${String(n).padStart(2, '0')}`,
                ],
              );
          }
      }
      const seeded = await tx.query('SELECT 1 FROM scheduled_sessions WHERE owner_id=$1 LIMIT 1', [
        ownerId,
      ]);
      if (!seeded.rows.length && this.options.demo && yearForWorkspace(ownerId) === SCHOOL_YEAR) {
        const courseIds = new Map(
          (
            await tx.query('SELECT id,code FROM courses WHERE owner_id=$1 AND NOT archived', [
              ownerId,
            ])
          ).rows.map((row) => [str(row.code), str(row.id)]),
        );
        const rows = classCalendar.sessions.filter((slot) => courseIds.has(slot.courseCode));
        const params: unknown[] = [];
        const values = rows.map((slot, index) => {
          const courseId = courseIds.get(slot.courseCode)!;
          const start = index * 4 + 1;
          params.push(ownerId, courseId, slot.date, slot.block);
          return `($${start},$${start + 1},$${start + 2}::date,$${start + 3}::integer)`;
        });
        if (values.length)
          await tx.query(
            `INSERT INTO scheduled_sessions(owner_id,course_id,session_date,block) VALUES ${values.join(',')} ON CONFLICT DO NOTHING`,
            params,
          );
      }
    });
    knownOwners.set(this.db, known.add(ownerId));
  }
  private async currentPlan(ownerId: string, tx = this.db): Promise<EvaluationPlan> {
    const r = await tx.query(
      'SELECT config FROM evaluation_plans WHERE owner_id=$1 AND active=true',
      [ownerId],
    );
    if (!r.rows.length) throw new AppError(409, 'Falta el plan evaluativo activo.');
    return normalizedPlan(json(r.rows[0].config, plan()));
  }
  async activePeriod(ownerId: string): Promise<string> {
    return (await this.currentPlan(ownerId)).period;
  }
  private async planForPeriod(
    ownerId: string,
    period: string,
    tx = this.db,
  ): Promise<EvaluationPlan> {
    const r = await tx.query(
      'SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2',
      [ownerId, period],
    );
    if (!r.rows.length)
      throw new AppError(404, `No hay un plan guardado para ${period}.`, 'NOT_FOUND');
    return normalizedPlan(json(r.rows[0].config, plan()));
  }
  private async curriculumSequence(
    ownerId: string,
    tx = this.db,
  ): Promise<Bootstrap['curriculumSequence']> {
    const row = (
      await tx.query('SELECT config FROM curriculum_sequences WHERE owner_id=$1', [ownerId])
    ).rows[0];
    if (row) return json<Bootstrap['curriculumSequence']>(row.config, null);
    const legacyRows = (
      await tx.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 ORDER BY period', [
        ownerId,
      ])
    ).rows;
    return mergeLegacySequences(
      legacyRows.map((item) => normalizedPlan(json(item.config, plan()))),
    );
  }
  private async requireCourse(ownerId: string, courseId: string, tx = this.db) {
    parse(uid, courseId);
    const r = await tx.query('SELECT id,code,name FROM courses WHERE owner_id=$1 AND id=$2', [
      ownerId,
      courseId,
    ]);
    if (!r.rows.length)
      throw new AppError(404, 'El curso no pertenece a este registro.', 'NOT_FOUND');
    return r.rows[0];
  }
  private async roster(ownerId: string, courseId: string, tx = this.db) {
    return (
      await tx.query(
        'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
        [ownerId, courseId],
      )
    ).rows.map(student);
  }
  private validateStudents(rows: { studentId: string }[], roster: Student[]) {
    const valid = new Set(roster.map((x) => x.id)),
      seen = new Set<string>();
    for (const row of rows) {
      if (!valid.has(row.studentId))
        throw new AppError(400, 'Hay un estudiante que no pertenece a este curso.', 'CROSS_COURSE');
      if (seen.has(row.studentId))
        throw new AppError(400, 'Un estudiante aparece más de una vez en el lote.');
      seen.add(row.studentId);
    }
  }
  private async log(
    tx: DBAdapter,
    ownerId: string,
    operation: string,
    entityId: string,
    before: unknown,
    after: unknown,
  ) {
    await tx.query(
      'INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
      [randomUUID(), ownerId, operation, entityId, JSON.stringify(before), JSON.stringify(after)],
    );
  }
  /** Varias entradas del historial en una sola escritura. */
  private async logAll(
    tx: DBAdapter,
    ownerId: string,
    operation: string,
    entries: { entityId: string; before: unknown; after: unknown }[],
  ) {
    await tx.query(
      `INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data)
       SELECT r.id,$1,$2,r.entity_id,r.before_data,r.after_data
       FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,entity_id text,before_data jsonb,after_data jsonb)`,
      [
        ownerId,
        operation,
        JSON.stringify(
          entries.map((entry) => ({
            id: randomUUID(),
            entity_id: entry.entityId,
            before_data: entry.before,
            after_data: entry.after,
          })),
        ),
      ],
    );
  }
  private async insertStudents(tx: DBAdapter, ownerId: string, courseId: string, rows: Student[]) {
    if (!rows.length) return;
    await tx.query(
      `INSERT INTO students(id,owner_id,course_id,external_id,number,name,active)
       SELECT r.id,$1,$2::uuid,r."externalId",r.number,r.name,r.active
       FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,"externalId" text,number integer,name text,active boolean)`,
      [ownerId, courseId, JSON.stringify(rows)],
    );
  }
  private async evaluationCriteria(
    ownerId: string,
    tx: DBAdapter = this.db,
    activeOnly = true,
  ): Promise<EvaluationCriterion[]> {
    const [criteriaResult, valuesResult] = await Promise.all([
      tx.query(
        `SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 ${activeOnly ? 'AND active=true' : ''} ORDER BY label,id`,
        [ownerId],
      ),
      tx.query(
        'SELECT criterion_id,level_label,points,descriptor FROM evaluation_criterion_values WHERE owner_id=$1 ORDER BY criterion_id,level_position',
        [ownerId],
      ),
    ]);
    const criteria = criteriaResult.rows;
    if (!criteria.length) return [];
    const rows = valuesResult.rows;
    const values = new Map<string, EvaluationCriterion['levels']>();
    for (const row of rows) {
      const id = str(row.criterion_id);
      const list = values.get(id) ?? [];
      list.push({
        label: str(row.level_label),
        points: Number(row.points),
        description: str(row.descriptor),
      });
      values.set(id, list);
    }
    return criteria.map((row) => ({
      id: str(row.id),
      label: str(row.label),
      levels: values.get(str(row.id)) ?? json(row.levels, []),
      active: Boolean(row.active),
    }));
  }
  private async persistActivityCriteria(
    ownerId: string,
    activityId: string,
    rubric: RubricCriterion[],
    tx: DBAdapter,
  ): Promise<void> {
    await tx.query('DELETE FROM activity_criteria WHERE owner_id=$1 AND activity_id=$2', [
      ownerId,
      activityId,
    ]);
    if (!rubric.length) return;
    const catalogIds = new Set(
      (await tx.query('SELECT id FROM evaluation_criteria WHERE owner_id=$1', [ownerId])).rows.map(
        (row) => str(row.id),
      ),
    );
    for (const [index, item] of rubric.entries())
      await tx.query(
        'INSERT INTO activity_criteria(owner_id,activity_id,criterion_key,catalog_criterion_id,criterion_label,indicator_id,competency,weight,position,levels_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',
        [
          ownerId,
          activityId,
          item.id,
          catalogIds.has(item.id) ? item.id : null,
          item.label,
          item.indicatorId ?? '',
          item.competency ?? '',
          item.weight ?? 1,
          index + 1,
          JSON.stringify(item.levels),
        ],
      );
  }
  private async activityWithCriteria(
    ownerId: string,
    row: Row,
    tx: DBAdapter = this.db,
  ): Promise<Activity> {
    const base = activity(row);
    const assignments = (
      await tx.query(
        'SELECT criterion_key,criterion_label,indicator_id,competency,weight,levels_snapshot FROM activity_criteria WHERE owner_id=$1 AND activity_id=$2 ORDER BY position',
        [ownerId, base.id],
      )
    ).rows;
    if (!assignments.length) return base;
    if (assignments.length !== base.rubric.length)
      throw new AppError(
        500,
        'Los criterios relacionados con la actividad no coinciden con su comprobante de valoración.',
        'ACTIVITY_CRITERIA_MISMATCH',
      );
    const rubric: RubricCriterion[] = assignments.map((item) => {
      const indicatorId = str(item.indicator_id);
      const indicator =
        base.indicatorPoints.find((point) => point.indicatorId === indicatorId)?.label ?? '';
      return {
        id: str(item.criterion_key),
        label: str(item.criterion_label),
        indicatorId,
        indicator,
        competency: str(item.competency) as CompetencyKey,
        weight: Number(item.weight),
        levels: json(item.levels_snapshot, []),
      };
    });
    return { ...base, rubric };
  }
  private async activitiesWithCriteria(ownerId: string, rows: Row[]): Promise<Activity[]> {
    const activities = rows.map(activity);
    if (!activities.length) return [];
    const assignments = (
      await this.db.query(
        'SELECT activity_id,criterion_key,criterion_label,indicator_id,competency,weight,position,levels_snapshot FROM activity_criteria WHERE owner_id=$1 AND activity_id=ANY($2::uuid[]) ORDER BY activity_id,position',
        [ownerId, activities.map((item) => item.id)],
      )
    ).rows;
    const byActivity = new Map<string, Row[]>();
    for (const assignment of assignments) {
      const id = str(assignment.activity_id);
      const list = byActivity.get(id) ?? [];
      list.push(assignment);
      byActivity.set(id, list);
    }
    return activities.map((base) => {
      const related = byActivity.get(base.id) ?? [];
      if (!related.length) return base;
      if (related.length !== base.rubric.length)
        throw new AppError(
          500,
          'Los criterios relacionados con la actividad no coinciden con su comprobante de valoración.',
          'ACTIVITY_CRITERIA_MISMATCH',
        );
      const rubric: RubricCriterion[] = related.map((item) => {
        const indicatorId = str(item.indicator_id);
        const indicator =
          base.indicatorPoints.find((point) => point.indicatorId === indicatorId)?.label ?? '';
        return {
          id: str(item.criterion_key),
          label: str(item.criterion_label),
          indicatorId,
          indicator,
          competency: str(item.competency) as CompetencyKey,
          weight: Number(item.weight),
          levels: json(item.levels_snapshot, []),
        };
      });
      return { ...base, rubric };
    });
  }
  /** Guarda una sola vez por `requestId`: repetir la solicitud devuelve el mismo comprobante. */
  async operation<T extends SaveReceipt>(
    ownerId: string,
    requestId: string,
    payload: unknown,
    work: (tx: DBAdapter, operationId: string) => Promise<T>,
  ): Promise<T> {
    const hash = payloadHash(payload);
    return this.db.transaction(async (tx) => {
      const id = randomUUID();
      const insert = await tx.query(
        'INSERT INTO save_operations(id,owner_id,request_id,payload_hash) VALUES($1,$2,$3,$4) ON CONFLICT(owner_id,request_id) DO NOTHING RETURNING id',
        [id, ownerId, requestId, hash],
      );
      if (!insert.rows.length) {
        const existing = (
          await tx.query(
            'SELECT payload_hash,receipt FROM save_operations WHERE owner_id=$1 AND request_id=$2',
            [ownerId, requestId],
          )
        ).rows[0];
        if (!existing || existing.payload_hash !== hash)
          throw new AppError(
            409,
            'Este identificador de guardado ya se utilizó con otros datos.',
            'IDEMPOTENCY_CONFLICT',
          );
        const receipt = json<T | null>(existing.receipt, null);
        if (!receipt)
          throw new AppError(
            409,
            'El guardado está en curso. Reintenta con el mismo identificador.',
          );
        return { ...receipt, replayed: true };
      }
      const receipt = await work(tx, id);
      await tx.query(
        'UPDATE save_operations SET receipt=$3::jsonb WHERE owner_id=$1 AND request_id=$2',
        [ownerId, requestId, JSON.stringify(receipt)],
      );
      return receipt;
    });
  }

  async plansForOwner(ownerId: string): Promise<EvaluationPlan[]> {
    const rows = (
      await this.db.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 ORDER BY period', [
        ownerId,
      ])
    ).rows;
    return rows.map((row) => normalizedPlan(json(row.config, plan())));
  }

  /**
   * Planes con los que se calcula un curso, en orden de fecha: los del cierre en cada período
   * cerrado y los vigentes en los demás. Con el año cerrado no se suman los creados después.
   */
  private async coursePlans(ownerId: string, courseId: string): Promise<EvaluationPlan[]> {
    const [live, closed] = await Promise.all([
      this.plansForOwner(ownerId),
      readClosedRules(this.db, ownerId, courseId),
    ]);
    return live
      .filter((item) => !closed.has('ANUAL') || closed.has(item.period))
      .map((item) => {
        const saved = closed.get(item.period)?.plan;
        return saved ? normalizedPlan(saved) : item;
      })
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.period.localeCompare(b.period));
  }

  async bootstrap(ownerId: string): Promise<Bootstrap> {
    await this.ensureOwner(ownerId);
    const [
      courseResult,
      studentsResult,
      current,
      plansResult,
      curriculumSequence,
      criteriaCatalog,
      activityResult,
      teacherProfile,
      activityDatesResult,
    ] = await Promise.all([
      this.db.query(
        'SELECT id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile,school_year,closed_periods,COALESCE(archived,false) AS archived,archived_at::text AS archived_at,created_at::date::text AS created_date FROM courses WHERE owner_id=$1 ORDER BY code',
        [ownerId],
      ),
      this.db.query(
        'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 ORDER BY course_id,number,id',
        [ownerId],
      ),
      this.currentPlan(ownerId),
      this.db.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 ORDER BY period', [
        ownerId,
      ]),
      this.curriculumSequence(ownerId),
      this.evaluationCriteria(ownerId),
      this.db.query(
        `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) ORDER BY period,activity_date,title,id`,
        [ownerId],
      ),
      this.teacherProfile(ownerId),
      this.db.query<{ course_id: string; last_session_date: string | null }>(
        `SELECT s.course_id, MAX(s.session_date)::text AS last_session_date
         FROM class_sessions s
         WHERE s.owner_id=$1 AND EXISTS (SELECT 1 FROM attendance a WHERE a.owner_id=s.owner_id AND a.session_id=s.id)
         GROUP BY s.course_id`,
        [ownerId],
      ),
    ]);
    const todayIso = this.today();
    const lastSessionByCourse = new Map<string, string>();
    for (const r of activityDatesResult.rows) {
      if (r.last_session_date) lastSessionByCourse.set(str(r.course_id), str(r.last_session_date));
    }
    const studentsByCourse = new Map<string, Student[]>();
    for (const row of studentsResult.rows) {
      const item = student(row);
      const list = studentsByCourse.get(item.courseId) ?? [];
      list.push(item);
      studentsByCourse.set(item.courseId, list);
    }
    const allCourses: Course[] = courseResult.rows.map((row) => {
      const id = str(row.id);
      const parsedLevel = educationLevelKeySchema.safeParse(row.education_level);
      const parsedShift = schoolShiftKeySchema.safeParse(row.shift);
      const rawProfile = json(row.evaluation_profile, null);
      const parsedProfile = rawProfile ? evaluationProfileConfigSchema.safeParse(rawProfile) : null;
      const archived = Boolean(row.archived);
      const lastActivityDate = lastSessionByCourse.get(id) ?? (str(row.created_date) || null);
      let inactiveDays = 0;
      if (lastActivityDate) {
        const a = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);
        const b = Date.parse(`${lastActivityDate.slice(0, 10)}T00:00:00Z`);
        if (Number.isFinite(a) && Number.isFinite(b)) {
          inactiveDays = Math.max(0, Math.floor((a - b) / 86400000));
        }
      }
      return {
        id,
        code: str(row.code),
        name: str(row.name),
        educationLevel: parsedLevel.success ? parsedLevel.data : null,
        gradeLevel: str(row.grade_level),
        section: str(row.section),
        subject: str(row.subject),
        shift: parsedShift.success ? parsedShift.data : null,
        evaluationProfile: parsedProfile?.success ? parsedProfile.data : null,
        schoolYear: str(row.school_year),
        closedPeriods: row.closed_periods as string[],
        archived,
        archivedAt: str(row.archived_at) || null,
        lastActivityDate,
        inactiveDays,
        isInactive: !archived && inactiveDays >= 20,
        students: studentsByCourse.get(id) ?? [],
      };
    });
    const courses = allCourses.filter((c) => !c.archived);
    const archivedCourses = allCourses.filter((c) => Boolean(c.archived));
    const plans = plansResult.rows.map((row) => normalizedPlan(json(row.config, plan())));
    const activities = await this.activitiesWithCriteria(ownerId, activityResult.rows);
    const evaluationProfile = await this.evaluationProfile(ownerId);
    const specificCompetencies = await this.specificCompetencies(ownerId);
    const closingArchives = await closingIndex(this.db, ownerId);
    return {
      courses,
      archivedCourses,
      closingArchives,
      activities,
      plan: current,
      plans,
      curriculumSequence,
      criteriaCatalog,
      evaluationProfile,
      teacherProfile,
      specificCompetencies,
      today: this.today(),
      demo: Boolean(this.options.demo),
      demoNote: this.options.demoNote,
      ownerId,
    };
  }

  async teacherProfile(ownerId: string, tx: DBAdapter = this.db): Promise<TeacherProfile> {
    await this.ensureOwner(ownerId);
    const row = (
      await tx.query(
        'SELECT revision,full_name,school_name,subject,education_level,regional,district,school_code,shift,updated_at::text AS updated_at FROM teacher_profiles WHERE owner_id=$1',
        [ownerId],
      )
    ).rows[0];
    if (!row) return { ...defaultTeacherProfile(), schoolYear: yearForWorkspace(ownerId) };
    return {
      fullName: str(row.full_name),
      schoolName: str(row.school_name),
      subject: str(row.subject),
      educationLevel: str(row.education_level),
      regional: str(row.regional),
      district: str(row.district),
      schoolCode: str(row.school_code),
      shift: str(row.shift),
      schoolYear: yearForWorkspace(ownerId),
      revision: Number(row.revision),
      updatedAt: str(row.updated_at) || null,
    };
  }

  async saveTeacherProfile(ownerId: string, input: unknown): Promise<TeacherProfile> {
    const value = parse(teacherProfileSchema, input);
    await this.ensureOwner(ownerId);
    const fields = profileFields(value.profile);
    await this.db.transaction(async (tx) => {
      const existing = (
        await tx.query(
          'SELECT revision,full_name,school_name,subject,education_level,regional,district,school_code,shift FROM teacher_profiles WHERE owner_id=$1 FOR UPDATE',
          [ownerId],
        )
      ).rows[0];
      const currentRevision = existing ? Number(existing.revision) : 0;
      if (currentRevision !== value.revision)
        throw new AppError(
          409,
          'Los datos del docente cambiaron en otra sesión. Recarga antes de guardar.',
          'STALE_REVISION',
        );
      const before = existing
        ? {
            fullName: str(existing.full_name),
            schoolName: str(existing.school_name),
            subject: str(existing.subject),
            educationLevel: str(existing.education_level),
            regional: str(existing.regional),
            district: str(existing.district),
            schoolCode: str(existing.school_code),
            shift: str(existing.shift),
          }
        : null;
      const revision = currentRevision + 1;
      await tx.query(
        'INSERT INTO teacher_profiles(owner_id,revision,full_name,school_name,subject,education_level,regional,district,school_code,shift,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()) ON CONFLICT(owner_id) DO UPDATE SET revision=EXCLUDED.revision,full_name=EXCLUDED.full_name,school_name=EXCLUDED.school_name,subject=EXCLUDED.subject,education_level=EXCLUDED.education_level,regional=EXCLUDED.regional,district=EXCLUDED.district,school_code=EXCLUDED.school_code,shift=EXCLUDED.shift,updated_at=now()',
        [
          ownerId,
          revision,
          fields.fullName,
          fields.schoolName,
          fields.subject,
          fields.educationLevel,
          fields.regional,
          fields.district,
          fields.schoolCode,
          fields.shift,
        ],
      );
      await this.log(tx, ownerId, 'teacher-profile.saved', 'profile', before, {
        ...fields,
        schoolYear: yearForWorkspace(ownerId),
        revision,
      });
    });
    return this.teacherProfile(ownerId);
  }

  async evaluationProfile(ownerId: string, tx: DBAdapter = this.db): Promise<EvaluationProfile> {
    const row = (
      await tx.query(
        'SELECT version,config,created_at::text AS created_at FROM evaluation_profiles WHERE owner_id=$1 AND school_year=$2 ORDER BY version DESC LIMIT 1',
        [ownerId, yearForWorkspace(ownerId)],
      )
    ).rows[0];
    if (!row) return { ...defaultEvaluationProfile(), schoolYear: yearForWorkspace(ownerId) };
    const config = evaluationProfileConfigSchema.safeParse(json(row.config, null));
    if (!config.success)
      throw new AppError(
        500,
        'El perfil de evaluación guardado no es válido. Revísalo en Plan de evaluación.',
        'INVALID_PROFILE',
      );
    const stored = config.data;
    const migratedConfig =
      stored.preset === 'mixed' &&
      stored.grading.methods.length === 2 &&
      stored.grading.methods.includes('points') &&
      stored.grading.methods.includes('rubric')
        ? {
            ...stored,
            grading: { ...stored.grading, methods: [...SCORING_METHODS] },
          }
        : stored;
    return {
      schoolYear: yearForWorkspace(ownerId),
      version: Number(row.version),
      config: migratedConfig,
      updatedAt: str(row.created_at) || null,
    };
  }

  async courseEvaluationProfileConfig(
    ownerId: string,
    courseId: string,
    tx: DBAdapter = this.db,
  ): Promise<EvaluationProfileConfig> {
    const year = uid.safeParse(courseId).success
      ? (await readClosedRules(tx, ownerId, courseId)).get('ANUAL')
      : undefined;
    return year?.profile ?? (await this.resolveEvaluationProfile(ownerId, courseId, tx)).config;
  }

  /**
   * The rules that apply to a course: its own profile, else its MINERD level's default, else the
   * account profile. The screens follow the same order, so the server checks what the teacher sees.
   */
  private async resolveEvaluationProfile(
    ownerId: string,
    courseId: string | null,
    tx: DBAdapter = this.db,
  ): Promise<{ config: EvaluationProfileConfig; source: 'course' | 'account' }> {
    const row =
      courseId && uid.safeParse(courseId).success
        ? (
            await tx.query(
              'SELECT education_level,evaluation_profile FROM courses WHERE owner_id=$1 AND id=$2',
              [ownerId, courseId],
            )
          ).rows[0]
        : undefined;
    if (row) {
      const rawProfile = json(row.evaluation_profile, null);
      if (rawProfile) {
        const parsed = evaluationProfileConfigSchema.safeParse(rawProfile);
        if (parsed.success) return { config: parsed.data, source: 'course' };
      }
      const parsedLevel = educationLevelKeySchema.safeParse(row.education_level);
      if (parsedLevel.success)
        return { config: defaultProfileForLevel(parsedLevel.data), source: 'course' };
    }
    return { config: (await this.evaluationProfile(ownerId, tx)).config, source: 'account' };
  }

  async saveEvaluationProfile(ownerId: string, input: unknown): Promise<EvaluationProfile> {
    const value = parse(evaluationProfileSaveSchema, input);
    await this.ensureOwner(ownerId);
    const config = classifyPreset(value.config);
    await this.db.transaction(async (tx) => {
      const current = await this.evaluationProfile(ownerId, tx);
      if (current.version !== value.version)
        throw new AppError(
          409,
          'El perfil de evaluación cambió en otra sesión. Recarga antes de guardarlo.',
          'STALE_REVISION',
        );
      const version = current.version + 1;
      try {
        await tx.query(
          'INSERT INTO evaluation_profiles(id,owner_id,school_year,version,config) VALUES($1,$2,$3,$4,$5::jsonb)',
          [randomUUID(), ownerId, yearForWorkspace(ownerId), version, JSON.stringify(config)],
        );
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          (error as { code?: string }).code === '23505'
        )
          throw new AppError(
            409,
            'El perfil de evaluación cambió en otra sesión. Recarga antes de guardarlo.',
            'STALE_REVISION',
          );
        throw error;
      }
      await this.log(
        tx,
        ownerId,
        'evaluation-profile.saved',
        yearForWorkspace(ownerId),
        { version: current.version, config: current.config },
        { version, config },
      );
    });
    return this.evaluationProfile(ownerId);
  }

  /** Compares the current profile with a proposed one over the current period, without saving anything. */
  async evaluationProfilePreview(ownerId: string, input: unknown) {
    const value = parse(z.object({ config: evaluationProfileConfigSchema }), input);
    await this.ensureOwner(ownerId);
    const proposed: EvaluationProfileConfig = classifyPreset(value.config);
    const period = (await this.currentPlan(ownerId)).period;
    const courses = (
      await this.db.query(
        'SELECT id,code FROM courses WHERE owner_id=$1 AND NOT archived ORDER BY code',
        [ownerId],
      )
    ).rows;
    const changes: {
      course: string;
      student: string;
      before: string;
      after: string;
      difference: number | null;
    }[] = [];
    let students = 0;
    for (const course of courses) {
      const courseCompetencies = await this.specificCompetencies(ownerId, this.db, str(course.id));
      const active = (await this.roster(ownerId, str(course.id))).filter((item) => item.active);
      const reader = this.forStudents(active);
      for (const person of active) {
        const report = await reader.report(ownerId, str(course.id), person.id, period);
        students++;
        const before = report.profileGrade!;
        const after = profileGrade(proposed, report, courseCompetencies);
        if (before.score === after.score && before.label === after.label) continue;
        changes.push({
          course: str(course.code),
          student: person.name,
          before: before.score === null ? 'Pendiente' : before.label,
          after: after.score === null ? 'Pendiente' : after.label,
          difference:
            before.score === null || after.score === null
              ? null
              : round(after.score - before.score),
        });
      }
    }
    changes.sort((a, b) => Math.abs(b.difference ?? 0) - Math.abs(a.difference ?? 0));
    return { period, students, changed: changes.length, largest: changes.slice(0, 8) };
  }

  async specificCompetencies(
    ownerId: string,
    tx: DBAdapter = this.db,
    courseId?: string,
  ): Promise<SpecificCompetency[]> {
    const rows = courseId
      ? (
          await tx.query(
            'SELECT id,course_id,position,code,label FROM specific_competencies WHERE owner_id=$1 AND course_id=$2 ORDER BY position,code,id',
            [ownerId, courseId],
          )
        ).rows
      : (
          await tx.query(
            'SELECT id,course_id,position,code,label FROM specific_competencies WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) ORDER BY course_id,position,code,id',
            [ownerId],
          )
        ).rows;
    return rows.map((row) => ({
      id: str(row.id),
      courseId: str(row.course_id),
      position: Number(row.position),
      code: str(row.code),
      label: str(row.label),
    }));
  }

  /** Replaces the specific competencies of one course. A competency that still has activities cannot be removed. */
  async saveSpecificCompetencies(ownerId: string, input: unknown): Promise<SpecificCompetency[]> {
    const value = parse(specificCompetenciesSaveSchema, input);
    await this.ensureOwner(ownerId);
    const codes = value.items.map((item) => item.code.toLocaleUpperCase());
    if (new Set(codes).size !== codes.length)
      throw new AppError(400, 'Dos competencias específicas tienen el mismo código.');
    return this.db.transaction(async (tx) => {
      await this.requireCourse(ownerId, value.courseId, tx);
      const before = await this.specificCompetencies(ownerId, tx, value.courseId);
      const existing = new Map(before.map((item) => [item.id, item]));
      if (value.items.some((item) => item.id && !existing.has(item.id)))
        throw new AppError(
          409,
          'Las competencias de este curso cambiaron en otra sesión. Recarga antes de guardar.',
          'STALE_COMPETENCIES',
        );
      const kept = new Set(value.items.flatMap((item) => (item.id ? [item.id] : [])));
      for (const removed of before.filter((item) => !kept.has(item.id))) {
        const used = Number(
          (
            await tx.query(
              'SELECT count(*)::integer AS count FROM activities WHERE owner_id=$1 AND specific_competency_id=$2',
              [ownerId, removed.id],
            )
          ).rows[0]?.count ?? 0,
        );
        if (used)
          throw new AppError(
            409,
            `${removed.code} tiene ${used} ${used === 1 ? 'actividad asignada' : 'actividades asignadas'}. Asígnalas a otra competencia antes de quitarla.`,
            'COMPETENCY_IN_USE',
          );
        await tx.query('DELETE FROM specific_competencies WHERE owner_id=$1 AND id=$2', [
          ownerId,
          removed.id,
        ]);
      }
      for (const [index, item] of value.items.entries()) {
        if (item.id)
          await tx.query(
            'UPDATE specific_competencies SET position=$3,code=$4,label=$5,updated_at=now() WHERE owner_id=$1 AND id=$2',
            [ownerId, item.id, index + 1, item.code, item.label],
          );
        else
          await tx.query(
            'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
            [randomUUID(), ownerId, value.courseId, index + 1, item.code, item.label],
          );
      }
      const after = await this.specificCompetencies(ownerId, tx, value.courseId);
      await this.log(tx, ownerId, 'specific-competencies.saved', value.courseId, before, after);
      return after;
    });
  }

  /** Assigns an activity to one specific competency of its course. Grades are not touched, so it works after grading too. */
  async assignSpecificCompetency(ownerId: string, input: unknown): Promise<Activity> {
    const value = parse(specificCompetencyAssignSchema, input);
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
      const row = (
        await tx.query(
          `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE`,
          [ownerId, value.activityId],
        )
      ).rows[0];
      if (!row) throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
      const current = activity(row);
      if (
        value.specificCompetencyId &&
        !(
          await tx.query(
            'SELECT 1 FROM specific_competencies WHERE owner_id=$1 AND id=$2 AND course_id=$3',
            [ownerId, value.specificCompetencyId, current.courseId],
          )
        ).rows.length
      )
        throw new AppError(
          400,
          'Esa competencia específica no pertenece al curso de la actividad.',
        );
      await tx.query(
        'UPDATE activities SET specific_competency_id=$3 WHERE owner_id=$1 AND id=$2',
        [ownerId, value.activityId, value.specificCompetencyId],
      );
      await this.log(
        tx,
        ownerId,
        'activity.specific-competency.assigned',
        value.activityId,
        { specificCompetencyId: current.specificCompetencyId ?? null },
        { specificCompetencyId: value.specificCompetencyId },
      );
      return this.activityWithCriteria(
        ownerId,
        (
          await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
            ownerId,
            value.activityId,
          ])
        ).rows[0]!,
        tx,
      );
    });
  }

  /** Checks the method against the rules of each course the activity belongs to. */
  private async requireAllowedMethod(
    ownerId: string,
    method: ScoringMethod,
    courseIds: readonly string[],
    tx: DBAdapter = this.db,
  ) {
    for (const courseId of new Set(courseIds)) {
      const profile = await this.resolveEvaluationProfile(ownerId, courseId, tx);
      if (isMethodAllowed(profile.config, method)) continue;
      const what =
        method === 'rubric'
          ? 'la calificación por competencias'
          : method === 'points'
            ? 'los puntos directos'
            : METHOD_LABELS[method].toLowerCase();
      throw new AppError(
        400,
        profile.source === 'course'
          ? `Las reglas de evaluación de ${await this.courseCodeLabel(ownerId, courseId, tx)} no usan ${what}. Esas reglas siguen el nivel MINERD del curso (Cursos › Configurar cursos).`
          : `Tu perfil de evaluación no usa ${what}. Cámbialo en Plan de evaluación si lo necesitas.`,
        'METHOD_NOT_ALLOWED',
      );
    }
  }

  /**
   * Checks quick capture against the course the request works on: the one it names, or the one
   * its quick-grade matrix belongs to. Without either, the account profile applies.
   */
  async requireQuickCapture(
    ownerId: string,
    kind: 'matrix' | 'categoryNotes',
    target: { courseId?: unknown; batchId?: unknown } | null = null,
  ) {
    let courseId: string | null = null;
    if (typeof target?.courseId === 'string' && uid.safeParse(target.courseId).success)
      courseId = target.courseId;
    else if (typeof target?.batchId === 'string' && uid.safeParse(target.batchId).success) {
      const batch = (
        await this.db.query(
          'SELECT course_id FROM quick_grade_batches WHERE owner_id=$1 AND id=$2',
          [ownerId, target.batchId],
        )
      ).rows[0];
      courseId = batch ? str(batch.course_id) : null;
    }
    const profile = await this.resolveEvaluationProfile(ownerId, courseId);
    if (profile.config.quickCapture[kind]) return;
    const what = kind === 'matrix' ? 'la captura directa' : 'la nota directa por categoría';
    throw new AppError(
      400,
      profile.source === 'course' && courseId
        ? `Las reglas de evaluación de ${await this.courseCodeLabel(ownerId, courseId)} no usan ${what}. Esas reglas siguen el nivel MINERD del curso (Cursos › Configurar cursos).`
        : `Tu perfil de evaluación no usa ${what}. Actívala en Plan de evaluación si la necesitas.`,
      'QUICK_CAPTURE_DISABLED',
    );
  }

  private async courseCodeLabel(ownerId: string, courseId: string, tx: DBAdapter = this.db) {
    const row = (
      await tx.query('SELECT code FROM courses WHERE owner_id=$1 AND id=$2', [ownerId, courseId])
    ).rows[0];
    return row ? str(row.code) : 'este curso';
  }

  async saveEvaluationCriterion(ownerId: string, input: unknown): Promise<EvaluationCriterion> {
    const value = parse(criterionSchema, input);
    await this.ensureOwner(ownerId);
    const labels = value.levels.map((level) => level.label.trim().toLocaleLowerCase());
    const points = value.levels.map((level) => level.points);
    if (
      new Set(labels).size !== 4 ||
      labels.some(
        (label, index) => label !== ['insuficiente', 'suficiente', 'bueno', 'excelente'][index],
      ) ||
      points.some((point, index) => index > 0 && point <= points[index - 1]!)
    )
      throw new AppError(
        400,
        'Usa los cuatro niveles del Excel en su orden y con valores crecientes; el valor sugerido es Insuficiente 1, Suficiente 2, Bueno 3 y Excelente 4, como en el Excel.',
      );
    const levels = value.levels.map((level, index) => ({
      ...level,
      label: ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'][index],
      description: level.description.trim(),
    }));
    const id = value.id ?? randomUUID();
    return this.db.transaction(async (tx) => {
      const existing = (
        await tx.query(
          'SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 AND id=$2',
          [ownerId, id],
        )
      ).rows[0];
      if (value.id && !existing)
        throw new AppError(404, 'El criterio no pertenece a este registro.', 'NOT_FOUND');
      if (
        (
          await tx.query(
            'SELECT id FROM evaluation_criteria WHERE owner_id=$1 AND lower(label)=lower($2) AND id<>$3',
            [ownerId, value.label.trim(), id],
          )
        ).rows.length
      )
        throw new AppError(409, 'Ya existe un criterio con ese nombre.');
      const before = existing
        ? {
            id: str(existing.id),
            label: str(existing.label),
            levels: json(existing.levels, []),
            active: Boolean(existing.active),
          }
        : null;
      await tx.query(
        'INSERT INTO evaluation_criteria(id,owner_id,label,levels,active) VALUES($1,$2,$3,$4::jsonb,true) ON CONFLICT(id) DO UPDATE SET label=EXCLUDED.label,levels=EXCLUDED.levels,active=true,updated_at=now() WHERE evaluation_criteria.owner_id=EXCLUDED.owner_id',
        [id, ownerId, value.label.trim(), JSON.stringify(levels)],
      );
      await tx.query(
        'DELETE FROM evaluation_criterion_values WHERE owner_id=$1 AND criterion_id=$2',
        [ownerId, id],
      );
      for (const [index, level] of levels.entries())
        await tx.query(
          'INSERT INTO evaluation_criterion_values(owner_id,criterion_id,level_position,level_label,points,descriptor) VALUES($1,$2,$3,$4,$5,$6)',
          [ownerId, id, index + 1, level.label, level.points, level.description],
        );
      const after = { id, label: value.label.trim(), levels, active: true };
      await this.log(
        tx,
        ownerId,
        existing ? 'criterion.updated' : 'criterion.created',
        id,
        before,
        after,
      );
      return after;
    });
  }

  async importEvaluationCriteria(
    ownerId: string,
    input: unknown,
  ): Promise<{ criteria: EvaluationCriterion[]; imported: number; unchanged: number }> {
    const value = parse(criterionImportSchema, input);
    await this.ensureOwner(ownerId);
    const expectedLabels = ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'];
    const seen = new Set<string>();
    const criteria = value.criteria.map((item) => {
      const key = item.label.trim().toLocaleLowerCase();
      if (seen.has(key)) throw new AppError(400, `El libro repite el criterio “${item.label}”.`);
      seen.add(key);
      const points = item.levels.map((level) => level.points);
      if (
        item.levels.some(
          (level, index) =>
            level.label.trim() !== expectedLabels[index] || !level.description.trim(),
        ) ||
        points[0] !== 1 ||
        points.some((point, index) => index > 0 && point <= points[index - 1]!)
      )
        throw new AppError(
          400,
          `El criterio “${item.label}” debe tener cuatro descriptores completos en el orden Insuficiente, Suficiente, Bueno y Excelente; Insuficiente vale 1 y los demás valores deben crecer.`,
        );
      return {
        label: item.label.trim(),
        levels: item.levels.map((level, index) => ({
          label: expectedLabels[index],
          points: level.points,
          description: level.description.trim(),
        })),
      };
    });
    return this.db.transaction(async (tx) => {
      const prepared: {
        criterion: EvaluationCriterion;
        existing: boolean;
        migrateLegacyDefaults: boolean;
        before: unknown;
      }[] = [];
      for (const item of criteria) {
        const result = await tx.query(
          'SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 AND lower(label)=lower($2)',
          [ownerId, item.label],
        );
        const old = result.rows[0];
        if (old) {
          const existingLevels = json<RubricCriterion['levels']>(old.levels, []);
          const same =
            str(old.label) === item.label &&
            JSON.stringify(existingLevels) === JSON.stringify(item.levels);
          const legacyDefault =
            existingLevels.length === 4 &&
            existingLevels.every(
              (level, index) =>
                level.label === item.levels[index]?.label &&
                level.points === index &&
                level.description === item.levels[index]?.description,
            );
          if ((!same && !legacyDefault) || !old.active)
            throw new AppError(
              409,
              `Ya existe “${item.label}” con otro contenido o retirado. Revísalo antes de importar; no se hicieron cambios.`,
            );
          prepared.push({
            criterion: {
              id: str(old.id),
              label: str(old.label),
              levels: same ? existingLevels : item.levels,
              active: true,
            },
            existing: true,
            migrateLegacyDefaults: !same && legacyDefault,
            before: same ? null : existingLevels,
          });
        } else {
          prepared.push({
            criterion: { id: randomUUID(), ...item, active: true },
            existing: false,
            migrateLegacyDefaults: false,
            before: null,
          });
        }
      }
      for (const item of prepared) {
        if (item.existing && !item.migrateLegacyDefaults) continue;
        if (item.migrateLegacyDefaults) {
          await tx.query(
            'UPDATE evaluation_criteria SET levels=$3::jsonb,updated_at=now() WHERE owner_id=$1 AND id=$2',
            [ownerId, item.criterion.id, JSON.stringify(item.criterion.levels)],
          );
          await tx.query(
            'DELETE FROM evaluation_criterion_values WHERE owner_id=$1 AND criterion_id=$2',
            [ownerId, item.criterion.id],
          );
        }
        if (!item.existing)
          await tx.query(
            'INSERT INTO evaluation_criteria(id,owner_id,label,levels,active) VALUES($1,$2,$3,$4::jsonb,true)',
            [
              item.criterion.id,
              ownerId,
              item.criterion.label,
              JSON.stringify(item.criterion.levels),
            ],
          );
        for (const [index, level] of item.criterion.levels.entries())
          await tx.query(
            'INSERT INTO evaluation_criterion_values(owner_id,criterion_id,level_position,level_label,points,descriptor) VALUES($1,$2,$3,$4,$5,$6)',
            [
              ownerId,
              item.criterion.id,
              index + 1,
              level.label,
              level.points,
              level.description ?? '',
            ],
          );
        await this.log(
          tx,
          ownerId,
          item.migrateLegacyDefaults ? 'criterion.imported-defaults.updated' : 'criterion.imported',
          item.criterion.id,
          item.before,
          item.criterion,
        );
      }
      return {
        criteria: prepared.map((item) => item.criterion),
        imported: prepared.filter((item) => !item.existing || item.migrateLegacyDefaults).length,
        unchanged: prepared.filter((item) => item.existing && !item.migrateLegacyDefaults).length,
      };
    });
  }

  async archiveEvaluationCriterion(ownerId: string, criterionId: string) {
    parse(uid, criterionId);
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
      const row = (
        await tx.query(
          'SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 AND id=$2',
          [ownerId, criterionId],
        )
      ).rows[0];
      if (!row) throw new AppError(404, 'El criterio no pertenece a este registro.', 'NOT_FOUND');
      const before = {
        id: str(row.id),
        label: str(row.label),
        levels: json(row.levels, []),
        active: Boolean(row.active),
      };
      await tx.query(
        'UPDATE evaluation_criteria SET active=false,updated_at=now() WHERE owner_id=$1 AND id=$2',
        [ownerId, criterionId],
      );
      const after = { ...before, active: false };
      await this.log(tx, ownerId, 'criterion.archived', criterionId, before, after);
      return after;
    });
  }

  async createCourse(ownerId: string, input: unknown): Promise<Course> {
    const value = parse(courseSchema, input);
    await this.ensureOwner(ownerId);
    const code = value.code.toLocaleUpperCase();
    requireDate(value.startDate);
    requireDate(value.endDate);
    if (value.endDate <= value.startDate || value.endDate > '2099-06-30')
      throw new AppError(
        400,
        'El rango del horario debe terminar después del inicio y no pasar del 30 de junio de 2099.',
      );
    const weekly = value.weekly ?? [];
    if (
      new Set(weekly.map((item) => item.weekday)).size !== weekly.length ||
      weekly.some((item) => new Set(item.blocks).size !== item.blocks.length)
    )
      throw new AppError(400, 'No repitas días ni bloques en el horario.');
    const noClassDates = new Set(value.noClassDates);
    for (const date of noClassDates) {
      requireDate(date);
      if (date < value.startDate || date > value.endDate)
        throw new AppError(400, 'Las fechas sin clase deben quedar dentro del horario.');
    }
    return this.db.transaction(async (tx) => {
      if (
        (
          await tx.query('SELECT 1 FROM courses WHERE owner_id=$1 AND upper(code)=upper($2)', [
            ownerId,
            code,
          ])
        ).rows.length
      )
        throw new AppError(409, 'Ya existe un curso con ese código.');
      const id = randomUUID();
      const educationLevel: EducationLevelKey | null = value.educationLevel ?? null;
      const shift: SchoolShiftKey | null = value.shift ?? null;
      const gradeLevel = value.gradeLevel.trim();
      const section = value.section.trim().toUpperCase();
      const subject = value.subject.trim();
      const courseProfile = value.evaluationProfile
        ? classifyPreset(value.evaluationProfile)
        : educationLevel
          ? defaultProfileForLevel(educationLevel)
          : null;
      await tx.query(
        'INSERT INTO courses(id,owner_id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',
        [
          id,
          ownerId,
          code,
          value.name.trim(),
          educationLevel,
          gradeLevel,
          section,
          subject,
          shift,
          courseProfile ? JSON.stringify(courseProfile) : null,
        ],
      );
      const levelSpec = getEducationLevelSpec(educationLevel);
      if (levelSpec && value.preloadCompetencies !== false) {
        for (let index = 0; index < levelSpec.defaultCompetencies.length; index++) {
          const item = levelSpec.defaultCompetencies[index]!;
          await tx.query(
            'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
            [randomUUID(), ownerId, id, index + 1, item.code, item.label],
          );
        }
      }
      const copiedStudents: Student[] = [];
      const studentsBefore = await this.activeStudentCount(ownerId, tx);
      if (value.copyRosterFromCourseId) {
        const sourceCourse = (
          await tx.query('SELECT id FROM courses WHERE owner_id=$1 AND id=$2', [
            ownerId,
            value.copyRosterFromCourseId,
          ])
        ).rows[0];
        if (!sourceCourse)
          throw new AppError(404, 'No se encontró el curso origen para copiar la lista.');
        const sourceStudents = (
          await tx.query(
            'SELECT external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
            [ownerId, value.copyRosterFromCourseId],
          )
        ).rows;
        for (const row of sourceStudents) {
          const studentId = randomUUID();
          const item: Student = {
            id: studentId,
            courseId: id,
            externalId: str(row.external_id),
            number: Number(row.number),
            name: str(row.name),
            active: Boolean(row.active),
          };
          copiedStudents.push(item);
        }
      } else if (value.recycledStudents?.length) {
        let num = 1;
        for (const recycled of value.recycledStudents) {
          const studentId = randomUUID();
          const extId = recycled.externalId?.trim() || `rec-${studentId.slice(0, 8)}`;
          const item: Student = {
            id: studentId,
            courseId: id,
            externalId: extId,
            number: num++,
            name: recycled.name.trim(),
            active: true,
          };
          copiedStudents.push(item);
        }
      }
      await this.insertStudents(tx, ownerId, id, copiedStudents);
      const hasLoadedCourseCalendar = classCalendar.sessions.some(
        (slot) =>
          slot.courseCode === code && slot.date >= value.startDate && slot.date <= value.endDate,
      );
      const loadedSlots = classCalendar.sessions.filter(
        (slot) =>
          slot.courseCode === code &&
          slot.date >= value.startDate &&
          slot.date <= value.endDate &&
          !noClassDates.has(slot.date),
      );
      const slots: { date: string; block: number }[] = loadedSlots.map((slot) => ({
        date: slot.date,
        block: slot.block,
      }));
      if (!hasLoadedCourseCalendar && weekly.length) {
        const weeklyMap = new Map(weekly.map((item) => [item.weekday, item.blocks]));
        const cursor = new Date(value.startDate + 'T12:00:00Z');
        const end = new Date(value.endDate + 'T12:00:00Z');
        for (; cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
          const weekday = cursor.getUTCDay() || 7;
          const blocks = weeklyMap.get(weekday);
          if (!blocks) continue;
          const date = cursor.toISOString().slice(0, 10);
          if (noClassDates.has(date)) continue;
          for (const block of blocks) slots.push({ date, block });
        }
      }
      if (slots.length > 7000)
        throw new AppError(
          400,
          'El horario es demasiado amplio. Reduce el rango o los bloques por semana.',
        );
      const params: unknown[] = [];
      const values = slots.map((slot, index) => {
        const start = index * 4 + 1;
        params.push(ownerId, id, slot.date, slot.block);
        return `($${start},$${start + 1},$${start + 2}::date,$${start + 3}::integer)`;
      });
      if (values.length)
        await tx.query(
          `INSERT INTO scheduled_sessions(owner_id,course_id,session_date,block) VALUES ${values.join(',')} ON CONFLICT DO NOTHING`,
          params,
        );
      const after: Course = {
        id,
        schoolYear: yearForWorkspace(ownerId),
        code,
        name: value.name.trim(),
        educationLevel,
        gradeLevel,
        section,
        subject,
        shift,
        evaluationProfile: courseProfile,
        students: copiedStudents,
      };
      await this.assertStudentLimit(ownerId, tx, studentsBefore);
      await this.log(tx, ownerId, 'course.created', id, null, {
        ...after,
        startDate: value.startDate,
        endDate: value.endDate,
        calendarSource: hasLoadedCourseCalendar
          ? 'preloaded_daily_calendar'
          : weekly.length
            ? 'manual_weekly'
            : 'none',
        noClassDates: [...noClassDates],
        scheduledSlots: slots.length,
        copiedRosterFrom: value.copyRosterFromCourseId ?? null,
      });
      return after;
    });
  }

  async updateCourse(ownerId: string, input: unknown): Promise<Course> {
    const value = parse(courseUpdateSchema, input);
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
      const existing = (
        await tx.query(
          'SELECT id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile FROM courses WHERE owner_id=$1 AND id=$2 FOR UPDATE',
          [ownerId, value.courseId],
        )
      ).rows[0];
      if (!existing) throw new AppError(404, 'No se encontró el curso.');
      await this.assertCourseEditable(tx, ownerId, value.courseId);
      const educationLevel: EducationLevelKey | null = value.educationLevel ?? null;
      const shift: SchoolShiftKey | null = value.shift ?? null;
      const gradeLevel = value.gradeLevel.trim();
      const section = value.section.trim().toUpperCase();
      const subject = value.subject.trim();
      const courseProfile = value.evaluationProfile
        ? classifyPreset(value.evaluationProfile)
        : educationLevel
          ? defaultProfileForLevel(educationLevel)
          : null;
      await tx.query(
        'UPDATE courses SET name=$3,education_level=$4,grade_level=$5,section=$6,subject=$7,shift=$8,evaluation_profile=$9::jsonb WHERE owner_id=$1 AND id=$2',
        [
          ownerId,
          value.courseId,
          value.name.trim(),
          educationLevel,
          gradeLevel,
          section,
          subject,
          shift,
          courseProfile ? JSON.stringify(courseProfile) : null,
        ],
      );
      const levelSpec = getEducationLevelSpec(educationLevel);
      if (levelSpec && value.preloadCompetencies) {
        const currentCompetencies = (
          await tx.query(
            'SELECT 1 FROM specific_competencies WHERE owner_id=$1 AND course_id=$2 LIMIT 1',
            [ownerId, value.courseId],
          )
        ).rows;
        if (!currentCompetencies.length) {
          for (let index = 0; index < levelSpec.defaultCompetencies.length; index++) {
            const item = levelSpec.defaultCompetencies[index]!;
            await tx.query(
              'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
              [randomUUID(), ownerId, value.courseId, index + 1, item.code, item.label],
            );
          }
        }
      }
      const students = (
        await tx.query(
          'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
          [ownerId, value.courseId],
        )
      ).rows.map(student);
      const after: Course = {
        id: str(existing.id),
        code: str(existing.code),
        name: value.name.trim(),
        educationLevel,
        gradeLevel,
        section,
        subject,
        shift,
        evaluationProfile: courseProfile,
        students,
      };
      await this.log(
        tx,
        ownerId,
        'course.updated',
        value.courseId,
        {
          name: str(existing.name),
          educationLevel: existing.education_level,
          gradeLevel: str(existing.grade_level),
          section: str(existing.section),
          subject: str(existing.subject),
          shift: existing.shift,
        },
        {
          name: after.name,
          educationLevel: after.educationLevel,
          gradeLevel: after.gradeLevel,
          section: after.section,
          subject: after.subject,
          shift: after.shift,
        },
      );
      return after;
    });
  }

  async listClosingArchives(ownerId: string) {
    return documents(this.db, ownerId);
  }
  async closingDocument(ownerId: string, id: string) {
    return (await documents(this.db, ownerId, parse(uid, id)))[0];
  }
  async deletionInfo(ownerId: string, courseId: string) {
    return this.db.transaction(async (tx) => {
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
  async reopenPeriod(ownerId: string, input: unknown) {
    const v = parse(
      z.object({
        courseId: uid,
        period: z.enum(['P1', 'P2', 'P3', 'P4', 'ANUAL']),
        reason: z.string().trim().min(5).max(300),
      }),
      input,
    );
    return this.db.transaction(async (tx) => {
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
      await this.log(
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

  async archiveCourse(
    ownerId: string,
    input: unknown,
  ): Promise<{ courseId: string; archived: boolean }> {
    const value = parse(z.object({ courseId: z.string().uuid(), archived: z.boolean() }), input);
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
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
      await this.log(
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

  private async assertCourseEditable(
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

  async listRecyclableCourses(accountOwnerId: string): Promise<RecyclableCourse[]> {
    const wsRows = (
      await this.db.query<{ owner_id: string }>(
        'SELECT owner_id FROM workspaces WHERE owner_id=$1 OR teacher_owner=$1 ORDER BY school_year DESC',
        [accountOwnerId],
      )
    ).rows;
    const ownerIds = Array.from(new Set([accountOwnerId, ...wsRows.map((r) => str(r.owner_id))]));
    if (!ownerIds.length) return [];
    const [courseRows, studentRows] = await Promise.all([
      this.db.query(
        'SELECT id,owner_id,code,name,education_level,grade_level,section,subject,shift,school_year,COALESCE(archived,false) AS archived FROM courses WHERE owner_id = ANY($1::text[]) ORDER BY school_year DESC, archived ASC, code ASC',
        [ownerIds],
      ),
      this.db.query(
        'SELECT id,course_id,number,name,active FROM students WHERE owner_id = ANY($1::text[]) ORDER BY course_id,number,id',
        [ownerIds],
      ),
    ]);
    const byCourse = new Map<
      string,
      { id: string; number: number; name: string; active: boolean }[]
    >();
    for (const row of studentRows.rows) {
      const cid = str(row.course_id);
      const list = byCourse.get(cid) ?? [];
      list.push({
        id: str(row.id),
        number: Number(row.number),
        name: str(row.name),
        active: Boolean(row.active),
      });
      byCourse.set(cid, list);
    }
    return courseRows.rows.map((row) => {
      const cid = str(row.id);
      const parsedLevel = educationLevelKeySchema.safeParse(row.education_level);
      const parsedShift = schoolShiftKeySchema.safeParse(row.shift);
      return {
        id: cid,
        code: str(row.code),
        name: str(row.name),
        educationLevel: parsedLevel.success ? parsedLevel.data : null,
        gradeLevel: str(row.grade_level),
        section: str(row.section),
        subject: str(row.subject),
        shift: parsedShift.success ? parsedShift.data : null,
        schoolYear: str(row.school_year),
        archived: Boolean(row.archived),
        students: byCourse.get(cid) ?? [],
      };
    });
  }

  async generateClosingArchive(ownerId: string, input: unknown): Promise<CourseClosingArchive> {
    return (await this.prepareClosing(ownerId, input, true)).document;
  }
  async prepareClosing(ownerId: string, input: unknown, save = false) {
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
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
      // El bloqueo del curso espera a las notas y marcas que se están guardando, y detiene las
      // nuevas. Todo lo que se lee después ya las incluye: no uses REPEATABLE READ aquí, porque
      // fija los datos antes de esa espera y el acta saldría sin lo último que se guardó.
      const c = await lockCourse(tx, ownerId, v.courseId);
      await tx.query('SELECT period FROM evaluation_plans WHERE owner_id=$1 FOR SHARE', [ownerId]);
      await tx.query('SELECT period FROM period_score_plans WHERE owner_id=$1 FOR SHARE', [
        ownerId,
      ]);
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
          };
      }
      const reader = this.within(tx);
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
        await this.log(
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
      };
    });
  }

  async deleteCourse(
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
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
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

      await this.log(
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

  async configureCourse(ownerId: string, input: unknown): Promise<Course> {
    const value = parse(configureCourseSchema, input);
    await this.ensureOwner(ownerId);
    const spec = getEducationLevelSpec(value.educationLevel);
    if (!spec?.grades.includes(value.gradeLevel))
      throw new AppError(
        400,
        'El grado seleccionado no pertenece al nivel educativo del curso.',
        'INVALID_COURSE_GRADE',
      );
    return this.db.transaction(async (tx) => {
      const existing = (
        await tx.query(
          'SELECT id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile FROM courses WHERE owner_id=$1 AND id=$2 FOR UPDATE',
          [ownerId, value.courseId],
        )
      ).rows[0];
      if (!existing) throw new AppError(404, 'No se encontró el curso.');
      await this.assertCourseEditable(tx, ownerId, value.courseId);
      const section = value.section.trim().toUpperCase();
      const subject = value.subject.trim();
      const shift: SchoolShiftKey | null = value.shift ?? null;
      // A course whose rules are still its level's defaults takes the new level's rules;
      // rules the teacher customized stay as they are.
      const storedProfile = json<EvaluationProfileConfig | null>(existing.evaluation_profile, null);
      const levelChanged = existing.education_level !== value.educationLevel;
      const previousLevel = educationLevelKeySchema.safeParse(existing.education_level);
      const followsLevel =
        !storedProfile ||
        (previousLevel.success &&
          isDeepStrictEqual(
            JSON.parse(JSON.stringify(classifyPreset(storedProfile))),
            JSON.parse(JSON.stringify(classifyPreset(defaultProfileForLevel(previousLevel.data)))),
          ));
      const evaluationProfile =
        levelChanged && followsLevel ? defaultProfileForLevel(value.educationLevel) : storedProfile;
      await tx.query(
        'UPDATE courses SET education_level=$3,grade_level=$4,section=$5,subject=$6,shift=$7,evaluation_profile=$8::jsonb WHERE owner_id=$1 AND id=$2',
        [
          ownerId,
          value.courseId,
          value.educationLevel,
          value.gradeLevel,
          section,
          subject,
          shift,
          evaluationProfile ? JSON.stringify(evaluationProfile) : null,
        ],
      );
      if (levelChanged) {
        const hasCompetencies = (
          await tx.query(
            'SELECT 1 FROM specific_competencies WHERE owner_id=$1 AND course_id=$2 LIMIT 1',
            [ownerId, value.courseId],
          )
        ).rows.length;
        if (!hasCompetencies)
          for (const [index, item] of spec.defaultCompetencies.entries())
            await tx.query(
              'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
              [randomUUID(), ownerId, value.courseId, index + 1, item.code, item.label],
            );
      }
      const students = (
        await tx.query(
          'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
          [ownerId, value.courseId],
        )
      ).rows.map(student);
      const after: Course = {
        id: str(existing.id),
        code: str(existing.code),
        name: str(existing.name),
        educationLevel: value.educationLevel,
        gradeLevel: value.gradeLevel,
        section,
        subject,
        shift,
        evaluationProfile,
        students,
      };
      await this.log(
        tx,
        ownerId,
        'course.academic-configuration-updated',
        value.courseId,
        {
          educationLevel: existing.education_level,
          gradeLevel: str(existing.grade_level),
          section: str(existing.section),
          subject: str(existing.subject),
          shift: existing.shift,
          ...(evaluationProfile !== storedProfile ? { evaluationProfile: storedProfile } : {}),
        },
        {
          educationLevel: after.educationLevel,
          gradeLevel: after.gradeLevel,
          section: after.section,
          subject: after.subject,
          shift: after.shift,
          ...(evaluationProfile !== storedProfile ? { evaluationProfile } : {}),
        },
      );
      return after;
    });
  }

  async teacherTimetable(ownerId: string): Promise<TeacherTimetable> {
    await this.ensureOwner(ownerId);
    const row = (
      await this.db.query(
        "SELECT revision,coalesce((SELECT jsonb_agg(e ORDER BY pos) FROM jsonb_array_elements(entries) WITH ORDINALITY AS s(e,pos) JOIN courses c ON c.owner_id=$1 AND c.id::text=e->>'courseId' AND NOT c.archived),jsonb_build_array()) AS entries,block_times FROM teacher_timetables WHERE owner_id=$1",
        [ownerId],
      )
    ).rows[0];
    const entries = row ? json<TeacherTimetableEntry[]>(row.entries, []) : [];
    const stored = row ? json<TeacherTimetableBlockTime[]>(row.block_times, []) : [];
    return {
      revision: row ? Number(row.revision) : 0,
      blockTimes: normalizeTeacherBlockTimes(stored, entries),
      entries,
    };
  }

  async homeScheduleOverview(ownerId: string): Promise<HomeScheduleOverview> {
    await this.ensureOwner(ownerId);
    const today = this.today();
    const [sequence, plans, datedActivities, sessions] = await Promise.all([
      this.curriculumSequence(ownerId),
      this.db.query(
        `SELECT p.course_id,p.sequence_activity_id,p.start_date::text AS start_date,p.end_date::text AS end_date,p.assessment_period,a.title AS evaluation_title
         FROM course_sequence_plans p
         LEFT JOIN activities a ON a.owner_id=p.owner_id AND a.course_id=p.course_id AND a.id=p.activity_id
         WHERE p.owner_id=$1 AND p.course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) AND p.active=true AND p.start_date<=$2 AND p.end_date>=$2
         ORDER BY p.course_id,p.start_date,p.created_at,p.id`,
        [ownerId, today],
      ),
      this.db.query(
        `SELECT course_id,id,sequence_activity_id,activity_date::text AS activity_date,period,title
         FROM activities
         WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) AND activity_date=$2 AND active_for_grading=true
         ORDER BY block,title,id`,
        [ownerId, today],
      ),
      this.db.query(
        `SELECT DISTINCT ON (s.course_id) s.course_id,s.session_date::text AS date,s.block,s.lesson_type,s.topic
         FROM class_sessions s
         WHERE s.owner_id=$1 AND s.course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) AND s.session_date<=$2
           AND EXISTS (
             SELECT 1 FROM attendance a
             WHERE a.owner_id=s.owner_id AND a.session_id=s.id
               AND a.status IS NOT NULL AND a.status<>'R'
           )
         ORDER BY s.course_id,s.session_date DESC,s.block DESC`,
        [ownerId, today],
      ),
    ]);
    const sequenceActivities = new Map(
      (sequence?.activities ?? []).map((activity) => [activity.id, activity]),
    );
    const byCourse = new Map<string, HomeScheduleOverview['courses'][number]>();
    const getCourseOverview = (courseId: string) => {
      const existing = byCourse.get(courseId);
      if (existing) return existing;
      const created: HomeScheduleOverview['courses'][number] = {
        courseId,
        plannedClasses: [],
        lastClass: null,
      };
      byCourse.set(courseId, created);
      return created;
    };
    for (const row of plans.rows) {
      const courseId = str(row.course_id);
      const sequenceActivityId = str(row.sequence_activity_id);
      const sequenceActivity = sequenceActivities.get(sequenceActivityId);
      const courseOverview = getCourseOverview(courseId);
      if (
        courseOverview.plannedClasses.some((item) => item.sequenceActivityId === sequenceActivityId)
      )
        continue;
      const period = str(row.assessment_period);
      courseOverview.plannedClasses.push({
        sequenceActivityId,
        source: 'secuencia',
        sequenceCode: sequenceActivity?.code ?? '',
        title: sequenceActivity?.title ?? (str(row.evaluation_title) || 'Plan de clase'),
        startDate: str(row.start_date),
        endDate: str(row.end_date),
        assessmentPeriod: ['P1', 'P2', 'P3', 'P4'].includes(period)
          ? (period as HomeScheduleOverview['courses'][number]['plannedClasses'][number]['assessmentPeriod'])
          : null,
        evaluationTitle: row.evaluation_title ? str(row.evaluation_title) : null,
      });
    }
    for (const row of datedActivities.rows) {
      const courseId = str(row.course_id);
      const sequenceActivityId = str(row.sequence_activity_id) || str(row.id);
      const courseOverview = getCourseOverview(courseId);
      if (
        courseOverview.plannedClasses.some((item) => item.sequenceActivityId === sequenceActivityId)
      )
        continue;
      const period = str(row.period);
      courseOverview.plannedClasses.push({
        sequenceActivityId,
        source: 'evaluacion',
        sequenceCode: '',
        title: str(row.title),
        startDate: str(row.activity_date),
        endDate: str(row.activity_date),
        assessmentPeriod: ['P1', 'P2', 'P3', 'P4'].includes(period)
          ? (period as HomeScheduleOverview['courses'][number]['plannedClasses'][number]['assessmentPeriod'])
          : null,
        evaluationTitle: null,
      });
    }
    for (const row of sessions.rows) {
      getCourseOverview(str(row.course_id)).lastClass = {
        date: str(row.date),
        block: Number(row.block),
        lessonType: str(row.lesson_type) as ClassLessonType,
        topic: str(row.topic),
      };
    }
    return { date: today, courses: [...byCourse.values()] };
  }

  async saveTeacherTimetable(ownerId: string, input: unknown): Promise<TeacherTimetable> {
    const value = parse(timetableSchema, input) as TeacherTimetableInput;
    await this.ensureOwner(ownerId);
    const blockTimes = normalizeTeacherBlockTimes(value.blockTimes ?? [], value.entries);
    const blockMap = new Map<number, TeacherTimetableBlockTime>();
    for (const period of blockTimes) {
      if (blockMap.has(period.block))
        throw new AppError(400, 'Cada bloque debe tener un solo horario.');
      blockMap.set(period.block, period);
    }
    const entries = value.blockTimes
      ? value.entries.map((entry) => {
          const period = blockMap.get(entry.block);
          if (!period)
            throw new AppError(
              400,
              `Configura la hora del bloque ${entry.block} antes de asignar un curso.`,
            );
          return { ...entry, startTime: period.startTime, endTime: period.endTime };
        })
      : value.entries;
    const toMinutes = (time: string) => {
      const [hours, minutes] = time.split(':').map(Number);
      return hours * 60 + minutes;
    };
    const blockSorted = [
      ...(value.blockTimes
        ? blockTimes
        : blockTimes.filter((period) =>
            value.entries.some((entry) => entry.block === period.block),
          )),
    ].sort((a, b) => a.block - b.block);
    for (let i = 0; i < blockSorted.length; i++) {
      const period = blockSorted[i]!;
      if (toMinutes(period.endTime) <= toMinutes(period.startTime))
        throw new AppError(
          400,
          `La hora final del bloque ${period.block} debe ser posterior a la hora inicial.`,
        );
      const next = blockSorted[i + 1];
      if (next && toMinutes(period.endTime) > toMinutes(next.startTime))
        throw new AppError(
          400,
          `Los bloques ${period.block} y ${next.block} se superponen. Revisa los horarios generales.`,
        );
    }
    const ids = new Set<string>();
    const dayBlocks = new Set<string>();
    for (const entry of entries) {
      if (ids.has(entry.id))
        throw new AppError(400, 'Cada franja del horario necesita un identificador único.');
      ids.add(entry.id);
      const dayBlock = `${entry.weekday}:${entry.block}`;
      if (dayBlocks.has(dayBlock))
        throw new AppError(400, 'Hay más de un curso asignado al mismo día y bloque.');
      dayBlocks.add(dayBlock);
      if (!blockMap.has(entry.block))
        throw new AppError(
          400,
          `Configura el horario general del bloque ${entry.block} antes de asignarlo.`,
        );
      if (toMinutes(entry.endTime) <= toMinutes(entry.startTime))
        throw new AppError(400, 'La hora final debe ser posterior a la hora inicial.');
    }
    const sorted = [...entries].sort(
      (a, b) => a.weekday - b.weekday || toMinutes(a.startTime) - toMinutes(b.startTime),
    );
    let overlapDay = 0;
    let latestEnd = 0;
    for (const current of sorted) {
      const start = toMinutes(current.startTime),
        end = toMinutes(current.endTime);
      if (current.weekday !== overlapDay) {
        overlapDay = current.weekday;
        latestEnd = end;
        continue;
      }
      if (start < latestEnd)
        throw new AppError(400, 'Hay dos franjas que se superponen el mismo día.');
      latestEnd = Math.max(latestEnd, end);
    }
    return this.db.transaction(async (tx) => {
      const courseIds = [...new Set(entries.map((item) => item.courseId))];
      if (courseIds.length) {
        const found = (
          await tx.query(
            'SELECT id FROM courses WHERE owner_id=$1 AND NOT archived AND id=ANY($2::uuid[]) ORDER BY id FOR SHARE',
            [ownerId, courseIds],
          )
        ).rows.map((row) => str(row.id));
        if (found.length !== courseIds.length)
          throw new AppError(
            400,
            'El horario contiene un curso que no pertenece a esta cuenta.',
            'CROSS_COURSE',
          );
      }
      const existing = (
        await tx.query(
          'SELECT revision,entries FROM teacher_timetables WHERE owner_id=$1 FOR UPDATE',
          [ownerId],
        )
      ).rows[0];
      const currentRevision = existing ? Number(existing.revision) : 0;
      if (currentRevision !== value.revision)
        throw new AppError(
          409,
          'El horario cambió desde que lo abriste. Recárgalo antes de guardar.',
          'STALE_REVISION',
        );
      const revision = currentRevision + 1;
      const before = existing ? json<TeacherTimetableEntry[]>(existing.entries, []) : [];
      // Keep hidden assignments unless their slot has explicitly been reused.
      const archivedIds = new Set(
        (
          await tx.query('SELECT id FROM courses WHERE owner_id=$1 AND archived', [ownerId])
        ).rows.map((r) => str(r.id)),
      );
      const retained = before.filter(
        (prev) =>
          archivedIds.has(prev.courseId) &&
          !entries.some(
            (e) =>
              e.id === prev.id ||
              (e.weekday === prev.weekday &&
                (e.block === prev.block ||
                  (e.startTime < prev.endTime && prev.startTime < e.endTime))),
          ),
      );
      const storedEntries = [...entries, ...retained];
      await tx.query(
        'INSERT INTO teacher_timetables(owner_id,revision,entries,block_times,updated_at) VALUES($1,$2,$3::jsonb,$4::jsonb,now()) ON CONFLICT(owner_id) DO UPDATE SET revision=EXCLUDED.revision,entries=EXCLUDED.entries,block_times=EXCLUDED.block_times,updated_at=now()',
        [ownerId, revision, JSON.stringify(storedEntries), JSON.stringify(blockTimes)],
      );
      await this.log(
        tx,
        ownerId,
        'teacher-timetable.saved',
        'weekly',
        { revision: currentRevision, entries: before },
        { revision, blockTimes, entries: storedEntries },
      );
      return { revision, blockTimes, entries };
    });
  }

  async courseSequencePlans(ownerId: string, courseId: string): Promise<CourseSequencePlanView[]> {
    await this.ensureOwner(ownerId);
    await this.requireCourse(ownerId, courseId);
    const [planRows, sequence] = await Promise.all([
      this.db.query(
        `SELECT p.id,p.course_id,p.sequence_activity_id,p.start_date::text AS start_date,p.end_date::text AS end_date,p.assessment_period,p.assessment_category,p.assessment_method,p.assessment_format,p.activity_id,p.revision,p.active,p.created_at::text AS created_at,a.title AS activity_title,a.scoring_mode,a.rubric,a.indicator_points,a.instrument,a.evaluation_configured AS activity_configured FROM course_sequence_plans p LEFT JOIN activities a ON a.owner_id=p.owner_id AND a.course_id=p.course_id AND a.id=p.activity_id WHERE p.owner_id=$1 AND p.course_id=$2 AND p.active=true ORDER BY p.start_date,p.end_date,p.created_at,p.id`,
        [ownerId, courseId],
      ),
      this.curriculumSequence(ownerId),
    ]);
    if (!planRows.rows.length) return [];
    const start = planRows.rows.reduce(
      (min, row) => (str(row.start_date) < min ? str(row.start_date) : min),
      str(planRows.rows[0]!.start_date),
    );
    const slots = (
      await this.db.query(
        `SELECT s.session_date::text AS date,s.block,cs.lesson_type,COUNT(a.student_id) FILTER(WHERE a.status IS NOT NULL AND a.status<>'R')::integer AS marked FROM scheduled_sessions s LEFT JOIN class_sessions cs ON cs.owner_id=s.owner_id AND cs.course_id=s.course_id AND cs.session_date=s.session_date AND cs.block=s.block LEFT JOIN attendance a ON a.owner_id=cs.owner_id AND a.session_id=cs.id WHERE s.owner_id=$1 AND s.course_id=$2 AND s.session_date >= $3 GROUP BY s.session_date,s.block,cs.lesson_type ORDER BY s.session_date,s.block`,
        [ownerId, courseId, start],
      )
    ).rows;
    const items = sequence?.activities ?? [];
    const today = this.today();
    return planRows.rows.map((row) => {
      const item = items.find((value) => value.id === str(row.sequence_activity_id));
      const from = str(row.start_date),
        to = str(row.end_date);
      const covered = slots.filter((slot) => str(slot.date) >= from && str(slot.date) <= to);
      const past = covered.filter((slot) => str(slot.date) <= today);
      const schoolActivitySessions = past.filter(
        (slot) => Number(slot.marked) > 0 && str(slot.lesson_type) === 'actividad_escolar',
      ).length;
      const taughtSessions = past.filter(
        (slot) => Number(slot.marked) > 0 && str(slot.lesson_type) !== 'actividad_escolar',
      ).length;
      const missedSessions = past.filter(
        (slot) => Number(slot.marked) === 0 || str(slot.lesson_type) === 'actividad_escolar',
      ).length;
      const activityExists = Boolean(row.activity_id && row.activity_title);
      const ready =
        row.scoring_mode === 'rubric'
          ? json<RubricCriterion[]>(row.rubric, []).length > 0 &&
            json<ActivityIndicatorPoint[]>(row.indicator_points, []).length > 0
          : row.scoring_mode === 'points'
            ? str(row.instrument).trim() === 'Puntaje directo' || Boolean(row.activity_configured)
            : json<RubricCriterion[]>(row.rubric, []).length > 0 &&
              Boolean(row.activity_configured);
      const future = slots.filter((slot) => str(slot.date) > to && str(slot.date) > today);
      const recoverySlot = missedSessions
        ? future[Math.min(missedSessions, future.length) - 1]
        : undefined;
      return {
        id: str(row.id),
        courseId: str(row.course_id),
        sequenceActivityId: str(row.sequence_activity_id),
        startDate: from,
        endDate: to,
        assessmentPeriod: (str(row.assessment_period) ||
          null) as CourseSequencePlanView['assessmentPeriod'],
        assessmentCategory: (str(row.assessment_category) ||
          null) as CourseSequencePlanView['assessmentCategory'],
        assessmentMethod: str(row.assessment_method) as CourseSequencePlanView['assessmentMethod'],
        assessmentFormat: str(row.assessment_format),
        activityId: row.activity_id ? str(row.activity_id) : null,
        revision: Number(row.revision),
        active: Boolean(row.active),
        createdAt: row.created_at ? str(row.created_at) : null,
        sequenceCode: item?.code ?? '',
        sequenceTitle: item?.title ?? 'Actividad de secuencia ya no disponible',
        activityTitle: activityExists ? str(row.activity_title) : null,
        activityReady: activityExists && ready,
        scheduledSessions: covered.length,
        taughtSessions,
        missedSessions,
        schoolActivitySessions,
        nextSessionDate: recoverySlot ? str(recoverySlot.date) : null,
      };
    });
  }

  async saveCourseSequencePlan(ownerId: string, input: unknown): Promise<CourseSequencePlanView> {
    const value = parse(courseSequencePlanSchema, input);
    requireDate(value.startDate);
    requireDate(value.endDate);
    if (value.endDate < value.startDate)
      throw new AppError(400, 'La semana final no puede ser anterior a la semana inicial.');
    await this.ensureOwner(ownerId);
    const receipt = await this.operation(
      ownerId,
      value.requestId,
      { operation: 'course.sequence-plan.save', ...value },
      async (tx, operationId) => {
        await this.requireCourse(ownerId, value.courseId, tx);
        if (value.assessmentPeriod) await this.planForPeriod(ownerId, value.assessmentPeriod, tx);
        const sequence = await this.curriculumSequence(ownerId, tx);
        if (!sequence?.reviewed)
          throw new AppError(
            409,
            'Confirma la secuencia antes de planificar sus actividades por curso.',
            'SEQUENCE_NOT_REVIEWED',
          );
        const linked = sequence.activities.find((item) => item.id === value.sequenceActivityId);
        if (!linked)
          throw new AppError(
            400,
            'La actividad seleccionada ya no pertenece a la secuencia actual.',
            'SEQUENCE_LINK_NOT_FOUND',
          );
        const before = value.id
          ? (
              await tx.query(
                'SELECT id,course_id,sequence_activity_id,start_date::text AS start_date,end_date::text AS end_date,assessment_period,assessment_category,assessment_method,assessment_format,activity_id,revision FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2 AND id=$3 FOR UPDATE',
                [ownerId, value.courseId, value.id],
              )
            ).rows[0]
          : null;
        if (value.id && !before)
          throw new AppError(404, 'No se encontró esta planificación para el curso.', 'NOT_FOUND');
        if (before && Number(before.revision) !== value.revision)
          throw new AppError(
            409,
            'La planificación cambió desde que la abriste. Recarga y vuelve a guardarla.',
            'STALE_REVISION',
          );
        if (before?.activity_id) {
          const graded =
            (
              await tx.query('SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 LIMIT 1', [
                ownerId,
                str(before.activity_id),
              ])
            ).rows.length > 0;
          if (
            graded &&
            (str(before.sequence_activity_id) !== value.sequenceActivityId ||
              str(before.assessment_period) !== (value.assessmentPeriod ?? '') ||
              str(before.start_date) !== value.startDate ||
              str(before.end_date) !== value.endDate)
          )
            throw new AppError(
              409,
              'Esta planificación ya tiene calificaciones guardadas. Conserva su historial y crea otra planificación para cambiar fechas o actividad.',
              'PLAN_HAS_GRADES',
            );
        }
        const id = value.id ?? randomUUID();
        const revision = before ? Number(before.revision) + 1 : 0;
        if (before) {
          await tx.query(
            'UPDATE course_sequence_plans SET sequence_activity_id=$4,start_date=$5::date,end_date=$6::date,assessment_period=$7,assessment_category=$8,assessment_method=$9,assessment_format=$10,revision=$11,updated_at=now() WHERE owner_id=$1 AND course_id=$2 AND id=$3',
            [
              ownerId,
              value.courseId,
              id,
              value.sequenceActivityId,
              value.startDate,
              value.endDate,
              value.assessmentPeriod,
              value.assessmentCategory,
              value.assessmentMethod,
              value.assessmentFormat,
              revision,
            ],
          );
        } else {
          await tx.query(
            'INSERT INTO course_sequence_plans(id,owner_id,course_id,sequence_activity_id,start_date,end_date,assessment_period,assessment_category,assessment_method,assessment_format,revision) VALUES($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,0)',
            [
              id,
              ownerId,
              value.courseId,
              value.sequenceActivityId,
              value.startDate,
              value.endDate,
              value.assessmentPeriod,
              value.assessmentCategory,
              value.assessmentMethod,
              value.assessmentFormat,
            ],
          );
        }
        await this.log(tx, ownerId, 'course.sequence-plan.saved', id, before ?? null, {
          id,
          courseId: value.courseId,
          sequenceActivityId: value.sequenceActivityId,
          startDate: value.startDate,
          endDate: value.endDate,
          assessmentPeriod: value.assessmentPeriod,
          assessmentCategory: value.assessmentCategory,
          assessmentMethod: value.assessmentMethod,
          assessmentFormat: value.assessmentFormat,
          revision,
        });
        return {
          requestId: value.requestId,
          operationId,
          savedRows: 1,
          revision,
          entityId: id,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      },
    );
    const plans = await this.courseSequencePlans(ownerId, value.courseId);
    const saved = plans.find((item) => item.id === receipt.entityId);
    if (!saved) throw new AppError(500, 'La planificación se guardó pero no pudo volver a leerse.');
    return saved;
  }

  async archiveCourseSequencePlan(ownerId: string, input: unknown): Promise<void> {
    const value = parse(
      z.object({
        requestId: z.string().min(1).max(200),
        id: uid,
        courseId: uid,
        revision: z.number().int().min(0),
      }),
      input,
    );
    await this.ensureOwner(ownerId);
    await this.operation(
      ownerId,
      value.requestId,
      { operation: 'course.sequence-plan.archive', ...value },
      async (tx, operationId) => {
        const row = (
          await tx.query(
            'SELECT id,revision,activity_id FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2 AND id=$3 AND active=true FOR UPDATE',
            [ownerId, value.courseId, value.id],
          )
        ).rows[0];
        if (!row) throw new AppError(404, 'No se encontró esta planificación activa.', 'NOT_FOUND');
        if (Number(row.revision) !== value.revision)
          throw new AppError(
            409,
            'La planificación cambió. Recarga antes de archivarla.',
            'STALE_REVISION',
          );
        if (
          row.activity_id &&
          (
            await tx.query('SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 LIMIT 1', [
              ownerId,
              str(row.activity_id),
            ])
          ).rows.length
        )
          throw new AppError(
            409,
            'Esta planificación ya tiene notas. No se archiva para conservar el historial.',
            'PLAN_HAS_GRADES',
          );
        await tx.query(
          'UPDATE course_sequence_plans SET active=false,revision=revision+1,updated_at=now() WHERE owner_id=$1 AND course_id=$2 AND id=$3',
          [ownerId, value.courseId, value.id],
        );
        await this.log(tx, ownerId, 'course.sequence-plan.archived', value.id, row, {
          active: false,
          revision: value.revision + 1,
        });
        return {
          requestId: value.requestId,
          operationId,
          savedRows: 1,
          revision: value.revision + 1,
          entityId: value.id,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      },
    );
  }

  async activatePlan(ownerId: string, period: string): Promise<EvaluationPlan> {
    await this.ensureOwner(ownerId);
    const value = parse(z.string().trim().min(1).max(80), period);
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE', [ownerId]);
      const target = await tx.query(
        'SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2',
        [ownerId, value],
      );
      if (!target.rows.length)
        throw new AppError(404, 'Ese período todavía no está guardado.', 'NOT_FOUND');
      const before = await this.currentPlan(ownerId, tx);
      const selected = normalizedPlan(json(target.rows[0].config, plan()));
      if (before.period !== selected.period) {
        await tx.query(
          'UPDATE evaluation_plans SET active=false WHERE owner_id=$1 AND active=true',
          [ownerId],
        );
        await tx.query('UPDATE evaluation_plans SET active=true WHERE owner_id=$1 AND period=$2', [
          ownerId,
          value,
        ]);
        await this.log(tx, ownerId, 'plan.activated', value, before, selected);
      }
      return selected;
    });
  }
  private async attendanceView(
    ownerId: string,
    courseId: string,
    date: string,
    block: number,
    tx: DBAdapter,
  ): Promise<AttendanceView> {
    // La revisión y las marcas salen de la misma consulta: son del mismo instante aunque otra
    // pestaña guarde a la vez.
    const sessions = await tx.query(
      `SELECT id,course_id,session_date::text AS date,block,lesson_type,topic,notes,revision,assessment_revision,skipped_dimensions,
         (SELECT jsonb_agg(to_jsonb(a)) FROM attendance a WHERE a.owner_id=class_sessions.owner_id AND a.session_id=class_sessions.id) AS marks
       FROM class_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4`,
      [ownerId, courseId, date, block],
    );
    const s = sessions.rows[0];
    const roster = await this.roster(ownerId, courseId, tx);
    const calendarSlot = await tx.query(
      'SELECT 1 FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4',
      [ownerId, courseId, date, block],
    );
    const courseCode = await tx.query('SELECT code FROM courses WHERE owner_id=$1 AND id=$2', [
      ownerId,
      courseId,
    ]);
    const through =
      courseCode.rows[0] && ['5A', '5B', '5C'].includes(str(courseCode.rows[0].code))
        ? { rows: [{ date: classCalendar.through }] }
        : await tx.query(
            'SELECT max(session_date)::text AS date FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2',
            [ownerId, courseId],
          );
    const saved = json<Record<string, unknown>[]>(s?.marks, []);
    const withdrawals = await tx.query(
      "SELECT a.student_id,min(cs.session_date)::text AS date FROM attendance a JOIN class_sessions cs ON cs.id=a.session_id AND cs.owner_id=a.owner_id WHERE a.owner_id=$1 AND cs.course_id=$2 AND a.status='R' GROUP BY a.student_id",
      [ownerId, courseId],
    );
    const withdrawnFrom = new Map(
      withdrawals.rows.map((row) => [str(row.student_id), str(row.date)]),
    );
    const byId = new Map(saved.map((x) => [str(x.student_id), x]));
    const rows: AttendanceRow[] = roster
      .filter((x) => x.active || byId.has(x.id))
      .map((x) => {
        const row = byId.get(x.id);
        const status =
          withdrawnFrom.has(x.id) && date >= withdrawnFrom.get(x.id)!
            ? 'R'
            : ((row?.status as AttendanceRow['status']) ?? null);
        const eligible = status === 'P' || status === 'T';
        return {
          studentId: x.id,
          number: x.number,
          name: x.name,
          status,
          behavior: eligible ? num(row?.behavior) : null,
          discipline: eligible ? num(row?.discipline) : null,
          participation: eligible ? num(row?.participation) : null,
          participationMax: eligible ? num(row?.participation_max) : null,
          dailyAssessmentRequired: eligible && Boolean(row?.daily_assessment_required),
          comment: str(row?.comment),
        };
      });
    const scheduled = calendarSlot.rows.length > 0;
    return {
      session: {
        id: s ? str(s.id) : null,
        courseId,
        date,
        block,
        lessonType: (s?.lesson_type as AttendanceView['session']['lessonType']) ?? 'teoria',
        topic: str(s?.topic),
        notes: str(s?.notes),
        revision: Number(s?.revision ?? 0),
        assessmentRevision: Number(s?.assessment_revision ?? 0),
        skippedDimensions: ((s?.skipped_dimensions as string[] | undefined) ?? []).filter(
          (key): key is 'participation' | 'behavior' | 'discipline' =>
            key === 'participation' || key === 'behavior' || key === 'discipline',
        ),
        scheduled,
        calendarThrough: str(through.rows[0]?.date) || classCalendar.through,
        status: sessionStatus(
          date,
          rows.map((x) => x.status),
          this.today(),
          scheduled,
        ),
      },
      rows,
    };
  }
  private async buildAttendanceImportReview(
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
      if (row.date > this.today())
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
        const course = await this.requireCourse(ownerId, row.courseId, tx);
        courses.set(row.courseId, {
          code: str(course.code),
          roster: await this.roster(ownerId, row.courseId, tx),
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
      const student = courses
        .get(row.courseId)!
        .roster.find((value) => value.id === row.studentId)!;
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
  async previewAttendanceImport(ownerId: string, input: unknown) {
    const value = parse(
      z.object({
        fileName: z.string().trim().min(1).max(200),
        sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
        rows: attendanceImportRowsSchema,
      }),
      input,
    );
    await this.ensureOwner(ownerId);
    return this.db.transaction(
      async (tx) =>
        (
          await this.buildAttendanceImportReview(
            ownerId,
            value.fileName,
            value.sourceFingerprint,
            value.rows,
            tx,
          )
        ).preview,
    );
  }
  async importAttendance(ownerId: string, input: unknown): Promise<AttendanceImportReceipt> {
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
    await this.ensureOwner(ownerId);
    return this.operation(ownerId, value.requestId, { ...value }, async (tx, operationId) => {
      const { preview, sessions, attendanceSnapshot } = await this.buildAttendanceImportReview(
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
      const actionable = eligible.filter(
        (entry) => entry.status !== 'R' || value.confirmWithdrawals,
      );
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
      await this.logAll(tx, ownerId, 'attendance.imported', history);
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
  async revertAttendanceImport(ownerId: string, batchId: string) {
    await this.ensureOwner(ownerId);
    parse(uid, batchId);
    return this.db.transaction(async (tx) => {
      const batch = (
        await tx.query(
          'SELECT id,file_name,summary,restoration,status FROM attendance_import_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',
          [ownerId, batchId],
        )
      ).rows[0];
      if (!batch)
        throw new AppError(404, 'No encontré esa importación de asistencia.', 'NOT_FOUND');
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
      await this.logAll(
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
  async attendanceImports(ownerId: string) {
    await this.ensureOwner(ownerId);
    return (
      await this.db.query(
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
  async attendance(
    ownerId: string,
    courseId: string,
    date: string,
    block: number,
  ): Promise<AttendanceView> {
    await this.ensureOwner(ownerId);
    requireDate(date);
    if (!Number.isInteger(block) || block < 1 || block > 12)
      throw new AppError(400, 'El bloque debe estar entre 1 y 12.');
    await this.requireCourse(ownerId, courseId);
    return this.attendanceView(ownerId, courseId, date, block, this.db);
  }
  /** Estudiantes bajo 85 % de asistencia en el último mes con clases de cada curso activo. */
  /** Estudiantes que conviene atender ya, con los motivos y lo que se esté haciendo por ellos. */
  async earlyWarnings(ownerId: string): Promise<EarlyWarning[]> {
    await this.ensureOwner(ownerId);
    return earlyWarnings({
      db: this.db,
      ownerId,
      today: this.today(),
      activePeriod: await this.activePeriod(ownerId),
      passingScore: async (courseId) =>
        (await this.courseEvaluationProfileConfig(ownerId, courseId)).scale.passingScore,
    });
  }
  /** Citación o acuerdo con la familia, en la bitácora y, si es citación, con su mensaje. */
  async registerIntervention(ownerId: string, input: unknown): Promise<InterventionReceipt> {
    await this.ensureOwner(ownerId);
    return registerIntervention(this, ownerId, input);
  }
  async attendanceAlerts(ownerId: string): Promise<AttendanceAlert[]> {
    await this.ensureOwner(ownerId);
    const courses = await this.db.query(
      'SELECT id,code FROM courses WHERE owner_id=$1 AND NOT archived ORDER BY code',
      [ownerId],
    );
    // Los cursos se leen a la vez: con la base en la nube, uno tras otro suma la espera de cada uno.
    const sources = await Promise.all(
      courses.rows.map(async (course) => ({
        courseId: str(course.id),
        courseCode: str(course.code),
        months: (await this.registerSummary(ownerId, str(course.id))).months,
      })),
    );
    return attendanceAlerts(sources, this.today());
  }

  async registerSummary(ownerId: string, courseId: string): Promise<CourseRegisterSummary> {
    await this.ensureOwner(ownerId);
    const c = await this.requireCourse(ownerId, courseId);
    const calendarThrough = ['5A', '5B', '5C'].includes(str(c.code))
      ? { rows: [{ date: classCalendar.through }] }
      : await this.db.query(
          'SELECT max(session_date)::text AS date FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2',
          [ownerId, courseId],
        );
    const roster = await this.roster(ownerId, courseId);
    const result = await this.db.query(
      `SELECT slots.session_date::text AS date,slots.block,slots.scheduled,s.id,s.lesson_type,s.topic,a.student_id,a.status,a.behavior,a.behavior_max,a.comment
   FROM (
    SELECT session_date,block,true AS scheduled FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date >= $3
    UNION
    SELECT s.session_date,s.block,EXISTS(SELECT 1 FROM scheduled_sessions cal WHERE cal.owner_id=s.owner_id AND cal.course_id=s.course_id AND cal.session_date=s.session_date AND cal.block=s.block) AS scheduled
     FROM class_sessions s WHERE s.owner_id=$1 AND s.course_id=$2 AND s.session_date >= $3
   ) slots
   LEFT JOIN class_sessions s ON s.owner_id=$1 AND s.course_id=$2 AND s.session_date=slots.session_date AND s.block=slots.block
   LEFT JOIN attendance a ON a.session_id=s.id AND a.owner_id=$1
   ORDER BY slots.session_date,slots.block,a.student_id`,
      [ownerId, courseId, PERIOD_START],
    );
    type SessionDraft = {
      id: string;
      date: string;
      block: number;
      scheduled: boolean;
      lessonType: AttendanceView['session']['lessonType'];
      topic: string;
      marks: AttendanceRow['status'][];
      rows: {
        studentId: string;
        status: AttendanceRow['status'];
        behavior: number | null;
        behaviorMax: number | null;
        comment: string;
      }[];
    };
    const withdrawnFrom = new Map<string, string>();
    for (const row of result.rows)
      if (row.student_id && row.status === 'R' && !withdrawnFrom.has(str(row.student_id)))
        withdrawnFrom.set(str(row.student_id), str(row.date));
    const sessions = new Map<string, SessionDraft>();
    for (const r of result.rows) {
      const id = `${str(r.date)}:${Number(r.block)}`;
      let s = sessions.get(id);
      if (!s) {
        s = {
          id,
          date: str(r.date),
          block: Number(r.block),
          scheduled: Boolean(r.scheduled),
          lessonType: (r.lesson_type as SessionDraft['lessonType']) ?? 'teoria',
          topic: str(r.topic),
          marks: [],
          rows: [],
        };
        sessions.set(id, s);
      }
      if (r.student_id) {
        const studentId = str(r.student_id);
        const retirementDate = withdrawnFrom.get(studentId);
        const status =
          retirementDate && str(r.date) >= retirementDate
            ? 'R'
            : ((r.status as AttendanceRow['status']) ?? null);
        const behavior = status === 'R' ? null : num(r.behavior);
        s.marks.push(status);
        s.rows.push({
          studentId,
          status,
          behavior,
          behaviorMax: status === 'R' ? null : num(r.behavior_max),
          comment: str(r.comment),
        });
      }
    }
    const today = this.today();
    const summaryRows = new Map(
      roster.map((student) => [
        student.id,
        {
          student,
          present: 0,
          absent: 0,
          late: 0,
          excused: 0,
          withdrawn: 0,
          pending: 0,
          sessions: 0,
          behaviorSum: 0,
          behaviorMax: 0,
          behaviorCount: 0,
          behaviorComments: 0,
        },
      ]),
    );
    const sessionRows: CourseRegisterSummary['sessions'] = [];
    type MonthStudent = {
      student: Student;
      marks: AttendanceRow['status'][];
      present: number;
      absent: number;
      late: number;
      excused: number;
      withdrawn: number;
      pending: number;
    };
    type MonthDraft = {
      key: string;
      label: string;
      startDate: string;
      endDate: string;
      taught: number;
      notTaught: number;
      slots: { date: string; block: number | null }[];
      rows: Map<string, MonthStudent>;
    };
    const monthly = new Map<string, MonthDraft>();
    type WeekStudent = {
      student: Student;
      marks: AttendanceRow['status'][];
      present: number;
      absent: number;
      late: number;
      excused: number;
      withdrawn: number;
      pending: number;
    };
    type WeekDraft = {
      startDate: string;
      endDate: string;
      taught: number;
      notTaught: number;
      slots: { date: string; block: number }[];
      rows: Map<string, WeekStudent>;
    };
    const weekly = new Map<string, WeekDraft>();
    const dailySessions = new Map<string, SessionDraft[]>();
    for (const s of sessions.values()) {
      const status = sessionStatus(s.date, s.marks, today, s.scheduled);
      const byStudent = new Map(s.rows.map((row) => [row.studentId, row]));
      const daySessions = dailySessions.get(s.date) ?? [];
      daySessions.push(s);
      dailySessions.set(s.date, daySessions);
      const counts = { P: 0, A: 0, T: 0, E: 0, marked: 0, behaviorRecorded: 0 };
      if (status === 'impartida') {
        for (const [studentId, student] of summaryRows) {
          const recorded = byStudent.get(studentId);
          const retirementDate = withdrawnFrom.get(studentId);
          const mark =
            retirementDate && s.date >= retirementDate ? 'R' : (recorded?.status ?? null);
          const behavior = mark === 'R' ? null : (recorded?.behavior ?? null);
          if (mark !== 'R') student.sessions++;
          if (mark === 'P') {
            counts.P++;
            student.present++;
          } else if (mark === 'A') {
            counts.A++;
            student.absent++;
          } else if (mark === 'T') {
            counts.T++;
            student.late++;
          } else if (mark === 'E') {
            counts.E++;
            student.excused++;
          } else if (mark === 'R') student.withdrawn++;
          else student.pending++;
          if (mark !== null) counts.marked++;
          if (behavior !== null && mark !== 'A' && mark !== 'E' && mark !== 'R') {
            student.behaviorSum += behavior;
            student.behaviorMax += recorded?.behaviorMax ?? 10;
            student.behaviorCount++;
            counts.behaviorRecorded++;
          }
          if (recorded?.comment.trim()) student.behaviorComments++;
        }
      }
      sessionRows.push({
        date: s.date,
        block: s.block,
        lessonType: s.lessonType,
        topic: s.topic,
        status,
        scheduled: s.scheduled,
        present: counts.P,
        absent: counts.A,
        late: counts.T,
        excused: counts.E,
        marked: counts.marked,
        behaviorRecorded: counts.behaviorRecorded,
      });
      const monday = new Date(`${s.date}T00:00:00Z`);
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
      const startDate = monday.toISOString().slice(0, 10);
      let week = weekly.get(startDate);
      if (!week) {
        const sunday = new Date(monday);
        sunday.setUTCDate(sunday.getUTCDate() + 6);
        week = {
          startDate,
          endDate: sunday.toISOString().slice(0, 10),
          taught: 0,
          notTaught: 0,
          slots: [],
          rows: new Map(
            roster.map((student) => [
              student.id,
              {
                student,
                marks: [],
                present: 0,
                absent: 0,
                late: 0,
                excused: 0,
                withdrawn: 0,
                pending: 0,
              },
            ]),
          ),
        };
        weekly.set(startDate, week);
      }
      if (status === 'impartida') {
        week.taught++;
        week.slots.push({ date: s.date, block: s.block });
        for (const weeklyRow of week.rows.values()) {
          const retirementDate = withdrawnFrom.get(weeklyRow.student.id);
          const mark =
            retirementDate && s.date >= retirementDate
              ? 'R'
              : (byStudent.get(weeklyRow.student.id)?.status ?? null);
          weeklyRow.marks.push(mark);
          if (mark === 'P') weeklyRow.present++;
          else if (mark === 'A') weeklyRow.absent++;
          else if (mark === 'T') weeklyRow.late++;
          else if (mark === 'E') weeklyRow.excused++;
          else if (mark === 'R') weeklyRow.withdrawn++;
          else weeklyRow.pending++;
        }
      } else if (status === 'no_impartida') week.notTaught++;
    }
    const combineDailyMarks = (marks: AttendanceRow['status'][]): AttendanceRow['status'] => {
      if (!marks.length || marks.some((mark) => mark === null)) return null;
      if (marks.every((mark) => mark === 'R')) return 'R';
      const active = marks.filter(
        (mark): mark is Exclude<AttendanceRow['status'], null> => mark !== 'R',
      );
      if (
        active.some((mark) => mark === 'A') &&
        active.some((mark) => mark === 'P' || mark === 'T')
      )
        return 'T';
      if (active.some((mark) => mark === 'T')) return 'T';
      if (active.some((mark) => mark === 'P')) return 'P';
      if (active.every((mark) => mark === 'E')) return 'E';
      if (active.some((mark) => mark === 'A')) return 'A';
      return null;
    };
    for (const [date, daySessions] of [...dailySessions.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const worked = daySessions.filter(
        (item) => sessionStatus(item.date, item.marks, today, item.scheduled) === 'impartida',
      );
      const monthKey = date.slice(0, 7);
      let month = monthly.get(monthKey);
      if (!month) {
        const year = Number(monthKey.slice(0, 4)),
          monthNumber = Number(monthKey.slice(5, 7));
        const monthLastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
        month = {
          key: monthKey,
          label: `${monthNames[monthNumber - 1]} ${year}`,
          startDate: `${monthKey}-01`,
          endDate: `${monthKey}-${String(monthLastDay).padStart(2, '0')}`,
          taught: 0,
          notTaught: 0,
          slots: [],
          rows: new Map(
            roster.map((person) => [
              person.id,
              {
                student: person,
                marks: [],
                present: 0,
                absent: 0,
                late: 0,
                excused: 0,
                withdrawn: 0,
                pending: 0,
              },
            ]),
          ),
        };
        monthly.set(monthKey, month);
      }
      if (worked.length) {
        month.taught++;
        month.slots.push({ date, block: null });
        for (const monthlyRow of month.rows.values()) {
          const retirementDate = withdrawnFrom.get(monthlyRow.student.id);
          const mark =
            retirementDate && date >= retirementDate
              ? 'R'
              : combineDailyMarks(
                  worked.map(
                    (slot) =>
                      slot.rows.find((row) => row.studentId === monthlyRow.student.id)?.status ??
                      null,
                  ),
                );
          monthlyRow.marks.push(mark);
          if (mark === 'P') monthlyRow.present++;
          else if (mark === 'A') monthlyRow.absent++;
          else if (mark === 'T') monthlyRow.late++;
          else if (mark === 'E') monthlyRow.excused++;
          else if (mark === 'R') monthlyRow.withdrawn++;
          else monthlyRow.pending++;
        }
      } else if (
        daySessions.some(
          (item) => sessionStatus(item.date, item.marks, today, item.scheduled) === 'no_impartida',
        )
      )
        month.notTaught++;
    }
    sessionRows.sort((a, b) => a.date.localeCompare(b.date) || a.block - b.block);
    const rows: CourseRegisterSummary['rows'] = [...summaryRows.values()]
      .filter((r) => r.student.active || r.sessions > 0)
      .map((r) => {
        const workedDays = r.sessions;
        const attendanceCount = r.present + r.late - Math.floor(r.late / 3);
        return {
          student: r.student,
          present: r.present,
          absent: r.absent,
          late: r.late,
          excused: r.excused,
          withdrawn: r.withdrawn,
          pending: r.pending,
          sessions: r.sessions,
          attendancePercent:
            workedDays && r.pending === 0 ? round((attendanceCount / workedDays) * 100) : null,
          behaviorAverage: r.behaviorCount ? round(r.behaviorSum / r.behaviorCount) : null,
          behaviorPercent: r.behaviorMax ? round((r.behaviorSum / r.behaviorMax) * 100) : null,
          behaviorCount: r.behaviorCount,
          behaviorComments: r.behaviorComments,
        };
      });
    const taught = sessionRows.filter((s) => s.status === 'impartida').length;
    const months: CourseRegisterSummary['months'] = [...monthly.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((month) => ({
        key: month.key,
        label: month.label,
        startDate: month.startDate,
        endDate: month.endDate,
        taught: month.taught,
        notTaught: month.notTaught,
        slots: month.slots,
        rows: [...month.rows.values()]
          .filter((row) => row.student.active || month.taught > 0)
          .map((row) => {
            const absenceEquivalent = row.absent + Math.floor(row.late / 3);
            const totalAttendance = row.present + row.late - Math.floor(row.late / 3);
            const workedDays = month.taught - row.withdrawn;
            return {
              student: row.student,
              marks: row.marks,
              present: row.present,
              absent: row.absent,
              late: row.late,
              excused: row.excused,
              withdrawn: row.withdrawn,
              pending: row.pending,
              attended: row.present + row.late,
              totalAttendance,
              absenceEquivalent,
              attendancePercent:
                workedDays && row.pending === 0
                  ? round((totalAttendance / workedDays) * 100)
                  : null,
            };
          }),
      }));
    const weeks: CourseRegisterSummary['weeks'] = [...weekly.values()]
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map((week) => ({
        ...week,
        rows: [...week.rows.values()]
          .filter((row) => row.student.active || week.taught > 0)
          .map((row) => {
            // La semana cuenta cada tardanza como asistencia. La equivalencia de tres tardanzas
            // por una ausencia se aplica en el registro mensual y en el resumen del año.
            const attended = row.present + row.late;
            const workedDays = week.taught - row.withdrawn;
            return {
              student: row.student,
              marks: row.marks,
              present: row.present,
              absent: row.absent,
              late: row.late,
              excused: row.excused,
              withdrawn: row.withdrawn,
              pending: row.pending,
              attended,
              totalAttendance: attended,
              attendancePercent:
                workedDays && row.pending === 0 ? round((attended / workedDays) * 100) : null,
            };
          }),
      }));
    return {
      course: { id: str(c.id), code: str(c.code), name: str(c.name) },
      calendarThrough: str(calendarThrough.rows[0]?.date) || classCalendar.through,
      totals: {
        sessions: sessionRows.length,
        taught,
        notTaught: sessionRows.filter((s) => s.status === 'no_impartida').length,
        scheduled: sessionRows.filter((s) => s.status === 'programada').length,
        notScheduled: sessionRows.filter((s) => s.status === 'no_programada').length,
      },
      sessions: sessionRows,
      months,
      weeks,
      rows,
    };
  }
  async saveAttendance(ownerId: string, input: AttendanceInput): Promise<SaveReceipt> {
    const v = parse(attendanceSchema, input);
    requireDate(v.date);
    await this.ensureOwner(ownerId);
    if (
      v.date > this.today() &&
      v.rows.some(
        (r) =>
          r.status !== null ||
          (r.behavior !== null && r.behavior !== undefined) ||
          (r.discipline !== null && r.discipline !== undefined) ||
          (r.participation !== null && r.participation !== undefined),
      )
    )
      throw new AppError(
        400,
        'Una sesión futura permanece programada: no admite asistencia ni valoraciones todavía.',
      );
    return this.operation(
      ownerId,
      v.requestId,
      { operation: 'attendance', ...v },
      async (tx, operationId) => {
        await this.requireCourse(ownerId, v.courseId, tx);
        const p = await this.currentPlan(ownerId, tx);
        // El período lo decide la fecha de la clase, no el que esté seleccionado: la base rechaza
        // las fechas de un período cerrado y permite pasar lista en el siguiente.
        await this.assertCourseEditable(tx, ownerId, v.courseId);
        const roster = await this.roster(ownerId, v.courseId, tx);
        this.validateStudents(v.rows, roster);
        const behaviorMax = p.categories.find((c) => c.key === 'participation')?.dailyMax ?? 10;
        if (
          v.rows.some((r) =>
            [r.behavior, r.discipline, r.participation].some(
              (value) => value !== null && value !== undefined && value > behaviorMax,
            ),
          )
        )
          throw new AppError(400, `Las valoraciones diarias deben estar entre 0 y ${behaviorMax}.`);
        await tx.query(
          'INSERT INTO class_sessions(id,owner_id,course_id,session_date,block) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,course_id,session_date,block) DO NOTHING',
          [randomUUID(), ownerId, v.courseId, v.date, v.block],
        );
        const locked = (
          await tx.query(
            'SELECT id,revision FROM class_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4 FOR UPDATE',
            [ownerId, v.courseId, v.date, v.block],
          )
        ).rows[0];
        if (Number(locked.revision) !== v.revision)
          throw new AppError(
            409,
            'La sesión cambió desde otra pestaña. Recarga conservando tu borrador.',
            'REVISION_CONFLICT',
          );
        const before = await this.attendanceView(ownerId, v.courseId, v.date, v.block, tx);
        // Lo que no se envió se conserva; quien no asistió queda sin valoración. La clase está
        // bloqueada desde arriba, así que las marcas leídas aquí no pueden cambiar a la vez.
        await tx.query(
          `INSERT INTO attendance(owner_id,course_id,session_id,student_id,status,behavior,behavior_max,participation,participation_max,discipline,discipline_max,daily_assessment_required,comment)
           SELECT $1,$2::uuid,$3::uuid,r.student_id,r.status,
             CASE WHEN r.present THEN CASE WHEN r.has_behavior THEN r.behavior ELSE old.behavior END END,$4::numeric,
             CASE WHEN r.present THEN CASE WHEN r.has_participation THEN r.participation ELSE old.participation END END,$4::numeric,
             CASE WHEN r.present THEN CASE WHEN r.has_discipline THEN r.discipline ELSE old.discipline END END,$4::numeric,
             r.present AND (r.has_behavior OR r.has_participation OR r.has_discipline OR COALESCE(old.daily_assessment_required,false)),
             COALESCE(r.comment,old.comment,'')
           FROM jsonb_to_recordset($5::jsonb) AS r(student_id uuid,status text,present boolean,behavior numeric,has_behavior boolean,participation numeric,has_participation boolean,discipline numeric,has_discipline boolean,comment text)
           LEFT JOIN attendance old ON old.session_id=$3::uuid AND old.student_id=r.student_id
           ON CONFLICT(session_id,student_id) DO UPDATE SET status=EXCLUDED.status,behavior=EXCLUDED.behavior,behavior_max=EXCLUDED.behavior_max,participation=EXCLUDED.participation,participation_max=EXCLUDED.participation_max,discipline=EXCLUDED.discipline,discipline_max=EXCLUDED.discipline_max,daily_assessment_required=EXCLUDED.daily_assessment_required,comment=EXCLUDED.comment,updated_at=now()`,
          [
            ownerId,
            v.courseId,
            locked.id,
            behaviorMax,
            JSON.stringify(
              v.rows.map((r) => ({
                student_id: r.studentId,
                status: r.status,
                present: r.status === 'P' || r.status === 'T',
                behavior: r.behavior ?? null,
                has_behavior: r.behavior !== undefined,
                participation: r.participation ?? null,
                has_participation: r.participation !== undefined,
                discipline: r.discipline ?? null,
                has_discipline: r.discipline !== undefined,
                comment: r.comment,
              })),
            ),
          ],
        );
        const revision = v.revision + 1;
        await tx.query(
          'UPDATE class_sessions SET lesson_type=$3,topic=$4,notes=$5,revision=$6,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [ownerId, locked.id, v.lessonType, v.topic ?? '', v.notes ?? '', revision],
        );
        const after = await this.attendanceView(ownerId, v.courseId, v.date, v.block, tx);
        await this.log(tx, ownerId, 'attendance.saved', str(locked.id), before, after);
        return {
          requestId: v.requestId,
          operationId,
          savedRows: v.rows.length,
          revision,
          entityId: str(locked.id),
          replayed: false,
          savedAt: new Date().toISOString(),
          status: after.session.status,
        };
      },
    );
  }

  async saveDailyAssessment(ownerId: string, input: DailyAssessmentInput): Promise<SaveReceipt> {
    const v = parse(dailyAssessmentSchema, input);
    requireDate(v.date);
    await this.ensureOwner(ownerId);
    if (v.date > this.today())
      throw new AppError(
        400,
        'Una sesión futura permanece programada: no admite participación, comportamiento ni disciplina todavía.',
      );
    return this.operation(
      ownerId,
      v.requestId,
      { operation: 'daily-assessment', ...v },
      async (tx, operationId) => {
        await this.requireCourse(ownerId, v.courseId, tx);
        const roster = await this.roster(ownerId, v.courseId, tx);
        this.validateStudents(v.rows, roster);
        const locked = (
          await tx.query(
            'SELECT id,revision,assessment_revision FROM class_sessions WHERE owner_id=$1 AND course_id=$2 AND session_date=$3 AND block=$4 FOR UPDATE',
            [ownerId, v.courseId, v.date, v.block],
          )
        ).rows[0];
        if (!locked)
          throw new AppError(
            409,
            'Primero confirma la asistencia de este curso, fecha y bloque.',
            'ATTENDANCE_REQUIRED',
          );
        if (Number(locked.revision) !== v.revision)
          throw new AppError(
            409,
            'La asistencia cambió desde que abriste la valoración. Conserva el borrador y vuelve a abrirla.',
            'REVISION_CONFLICT',
          );
        if (Number(locked.assessment_revision) !== v.assessmentRevision)
          throw new AppError(
            409,
            'La participación o conducta cambió desde otra pestaña. Conserva el borrador y vuelve a cargar la valoración.',
            'ASSESSMENT_REVISION_CONFLICT',
          );
        const plan = await this.currentPlan(ownerId, tx);
        const max =
          plan.categories.find((category) => category.key === 'participation')?.dailyMax ?? 10;
        if (
          v.rows.some((row) =>
            [row.behavior, row.discipline, row.participation].some(
              (value) => value !== null && value > max,
            ),
          )
        )
          throw new AppError(400, `Cada valoración debe estar entre 0 y ${max} puntos.`);
        const skip = new Set(v.skip ?? []);
        const before = await this.attendanceView(ownerId, v.courseId, v.date, v.block, tx);
        if (!before.rows.some((row) => row.status === 'P' || row.status === 'T'))
          throw new AppError(
            409,
            'No hay estudiantes presentes o tardíos para valorar en este bloque.',
            'NO_ASSESSABLE_STUDENTS',
          );
        const statusOf = new Map(before.rows.map((row) => [row.studentId, row.status]));
        // Un aspecto que no se evalúa en esta clase queda vacío; la clase lo registra aparte.
        // Quien no asistió queda sin valoración ni comentario.
        await tx.query(
          `UPDATE attendance a SET
             behavior=CASE WHEN r.present THEN r.behavior END,
             behavior_max=CASE WHEN r.present THEN $3::numeric ELSE a.behavior_max END,
             participation=CASE WHEN r.present THEN r.participation END,
             participation_max=CASE WHEN r.present THEN $3::numeric ELSE a.participation_max END,
             discipline=CASE WHEN r.present THEN r.discipline END,
             discipline_max=CASE WHEN r.present THEN $3::numeric ELSE a.discipline_max END,
             daily_assessment_required=r.present,
             comment=CASE WHEN r.present THEN r.comment ELSE '' END,
             updated_at=now()
           FROM jsonb_to_recordset($4::jsonb) AS r(student_id uuid,present boolean,behavior numeric,participation numeric,discipline numeric,comment text)
           WHERE a.owner_id=$1 AND a.session_id=$2 AND a.student_id=r.student_id`,
          [
            ownerId,
            locked.id,
            max,
            JSON.stringify(
              v.rows.map((row) => ({
                student_id: row.studentId,
                present: ['P', 'T'].includes(statusOf.get(row.studentId) ?? ''),
                behavior: skip.has('behavior') ? null : row.behavior,
                participation: skip.has('participation') ? null : row.participation,
                discipline: skip.has('discipline') ? null : row.discipline,
                comment: row.comment ?? '',
              })),
            ),
          ],
        );
        const revision = v.assessmentRevision + 1;
        await tx.query(
          'UPDATE class_sessions SET assessment_revision=$3,skipped_dimensions=$4,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [ownerId, locked.id, revision, [...skip]],
        );
        const after = await this.attendanceView(ownerId, v.courseId, v.date, v.block, tx);
        await this.log(tx, ownerId, 'daily-assessment.saved', str(locked.id), before, after);
        return {
          requestId: v.requestId,
          operationId,
          savedRows: v.rows.length,
          revision,
          entityId: str(locked.id),
          replayed: false,
          savedAt: new Date().toISOString(),
          status: after.session.status,
        };
      },
    );
  }

  async createActivity(ownerId: string, input: ActivityInput): Promise<Activity> {
    const v = parse(activitySchema, input);
    requireDate(v.date);
    await this.ensureOwner(ownerId);
    const mode = v.scoringMode ?? 'points',
      criteria = v.rubric ?? [];
    if (mode === 'points' && criteria.length)
      throw new AppError(400, 'Los puntos directos no utilizan criterios por niveles.');
    await this.requireAllowedMethod(ownerId, mode, [v.courseId]);
    const create = async (tx: DBAdapter) => {
      await this.requireCourse(ownerId, v.courseId, tx);
      const current = await this.currentPlan(ownerId, tx);
      const targetPeriod = v.period ?? current.period;
      await this.assertCourseEditable(tx, ownerId, v.courseId, targetPeriod);
      const targetPlan =
        targetPeriod === current.period
          ? current
          : await this.planForPeriod(ownerId, targetPeriod, tx);
      const sequence = (await this.curriculumSequence(ownerId, tx)) ?? targetPlan.sequence;
      const linkedSequenceActivity = findLinkedSequenceActivity(
        sequence,
        v.sequenceActivityId,
        v.sequenceCode,
        targetPeriod,
      );
      if (v.sequenceActivityId && !linkedSequenceActivity)
        throw new AppError(
          400,
          'El vínculo no coincide con una actividad de la secuencia revisada. Actualiza la secuencia y vuelve a elegir el tema.',
          'SEQUENCE_LINK_NOT_FOUND',
        );
      rejectUnscoredDiagnostic(linkedSequenceActivity);
      if (
        v.category === 'notebook' &&
        (v.date < targetPlan.startDate || v.date > targetPlan.endDate)
      )
        throw new AppError(
          400,
          'La revisión diaria de libreta debe corresponder a una sesión del período.',
        );
      const categoryCompetency =
        targetPlan.categories.find((c) => c.key === v.category)?.competency ?? null;
      const activityCompetency =
        v.competency ?? categoryCompetency ?? defaultForCategory(v.category);
      const preparedCriteria = criteria.map((c) => ({
        ...c,
        ...(mode === 'rubric' ? { competency: c.competency ?? activityCompetency } : {}),
        weight: c.weight ?? 1,
      }));
      if (mode === 'rubric' && preparedCriteria.length) {
        rubricMaximum(preparedCriteria);
        if (preparedCriteria.some((c) => !c.competency))
          throw new AppError(
            400,
            'Asigna cada criterio a una competencia antes de guardar la rúbrica.',
          );
        validateInstrumentCriteria(mode, preparedCriteria, v.maxPoints);
      }
      if ((mode === 'checklist' || mode === 'scale') && preparedCriteria.length)
        validateInstrumentCriteria(mode, preparedCriteria, v.maxPoints);
      if (mode === 'points' && !activityCompetency)
        throw new AppError(400, 'Asigna una competencia a esta actividad de puntos directos.');
      if (
        v.category === 'notebook' &&
        (
          await tx.query(
            "SELECT id FROM activities WHERE owner_id=$1 AND course_id=$2 AND category='notebook' AND activity_date=$3 AND block=$4",
            [ownerId, v.courseId, v.date, v.block ?? 1],
          )
        ).rows.length
      )
        throw new AppError(
          409,
          'Ya existe una revisión diaria de libreta para esta fecha y bloque.',
        );
      if (
        v.category === 'notebook' &&
        v.maxPoints !== (targetPlan.categories.find((c) => c.key === 'notebook')?.dailyMax ?? 2)
      )
        throw new AppError(
          400,
          'El máximo de la revisión diaria debe coincidir con su escala en el plan.',
        );
      let coursePlan: Row | undefined;
      if (v.coursePlanId) {
        coursePlan = (
          await tx.query(
            'SELECT id,sequence_activity_id,assessment_period,assessment_category,activity_id,revision FROM course_sequence_plans WHERE owner_id=$1 AND course_id=$2 AND id=$3 AND active=true FOR UPDATE',
            [ownerId, v.courseId, v.coursePlanId],
          )
        ).rows[0];
        if (!coursePlan)
          throw new AppError(
            404,
            'No se encontró el plan de clase de este curso.',
            'COURSE_PLAN_NOT_FOUND',
          );
        if (
          str(coursePlan.sequence_activity_id) !== (v.sequenceActivityId ?? '') ||
          str(coursePlan.assessment_period) !== targetPeriod
        )
          throw new AppError(
            409,
            'El contenido o período de nota cambió en el plan del curso. Actualízalo antes de crear la evaluación.',
            'COURSE_PLAN_CHANGED',
          );
        if (coursePlan.activity_id)
          throw new AppError(
            409,
            'Este plan ya tiene una evaluación vinculada. Ábrela desde Cursos para continuar.',
            'COURSE_PLAN_ALREADY_LINKED',
          );
      }
      const id = randomUUID();
      await tx.query(
        'INSERT INTO activities(id,owner_id,course_id,shared_id,period,category,title,activity_date,block,max_points,scoring_mode,rubric,description,sequence_code,sequence_activity_id,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading) VALUES($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)',
        [
          id,
          ownerId,
          v.courseId,
          targetPeriod,
          v.category,
          v.title,
          v.date,
          v.block ?? 1,
          v.maxPoints,
          mode,
          JSON.stringify(preparedCriteria),
          v.description ?? '',
          linkedSequenceActivity?.code ?? v.sequenceCode ?? '',
          linkedSequenceActivity?.id ?? null,
          plannedPeriodForEvaluation(sequence, linkedSequenceActivity, targetPeriod),
          v.evidence ?? '',
          v.instrument ?? '',
          v.purpose ?? '',
          activityCompetency ?? '',
          v.indicator ?? '',
          v.activeForGrading,
        ],
      );
      if (coursePlan) {
        const revision = Number(coursePlan.revision) + 1;
        await tx.query(
          'UPDATE course_sequence_plans SET activity_id=$4,assessment_category=$5,assessment_method=$6,revision=$7,updated_at=now() WHERE owner_id=$1 AND course_id=$2 AND id=$3',
          [ownerId, v.courseId, str(coursePlan.id), id, v.category, mode, revision],
        );
        await this.log(
          tx,
          ownerId,
          'course.sequence-plan.evaluation-linked',
          str(coursePlan.id),
          coursePlan,
          {
            activityId: id,
            period: targetPeriod,
            assessmentCategory: v.category,
            assessmentMethod: mode,
            revision,
          },
        );
      }
      await this.persistActivityCriteria(ownerId, id, preparedCriteria, tx);
      const result = await this.activityWithCriteria(
        ownerId,
        (
          await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
            ownerId,
            id,
          ])
        ).rows[0],
        tx,
      );
      await this.log(tx, ownerId, 'activity.created', id, null, result);
      return result;
    };
    if (!v.requestId) return this.db.transaction(create);
    const receipt = await this.operation(
      ownerId,
      v.requestId,
      { operation: 'activity.create', ...v },
      async (tx, operationId) => {
        const a = await create(tx);
        return {
          requestId: v.requestId!,
          operationId,
          savedRows: 1,
          revision: a.revision,
          entityId: a.id,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      },
    );
    return (await this.gradesView(ownerId, receipt.entityId, this.db)).activity;
  }

  async createSharedActivity(ownerId: string, input: SharedActivityInput): Promise<Activity[]> {
    const v = parse(sharedActivitySchema, input);
    if (new Set(v.courseIds).size !== v.courseIds.length)
      throw new AppError(400, 'La actividad común repite un curso.');
    requireDate(v.activity.date);
    await this.ensureOwner(ownerId);
    const first = parse(activitySchema, { ...v.activity, courseId: v.courseIds[0] });
    const mode = first.scoringMode ?? 'points',
      criteria = first.rubric ?? [];
    if (mode !== 'rubric' && criteria.length)
      throw new AppError(400, 'Una actividad de puntos directos no utiliza criterios de rúbrica.');
    await this.requireAllowedMethod(ownerId, mode, v.courseIds);
    const sharedId = randomUUID();
    const receipt = await this.operation(
      ownerId,
      first.requestId!,
      { operation: 'activity.create.shared', courseIds: v.courseIds, activity: first },
      async (tx, operationId) => {
        const current = await this.currentPlan(ownerId, tx);
        const sequence = (await this.curriculumSequence(ownerId, tx)) ?? current.sequence;
        const linkedSequenceActivity = findLinkedSequenceActivity(
          sequence,
          first.sequenceActivityId,
          first.sequenceCode,
          current.period,
        );
        if (first.sequenceActivityId && !linkedSequenceActivity)
          throw new AppError(
            400,
            'El vínculo no coincide con una actividad de la secuencia revisada. Actualiza la secuencia y vuelve a elegir el tema.',
            'SEQUENCE_LINK_NOT_FOUND',
          );
        rejectUnscoredDiagnostic(linkedSequenceActivity);
        if (
          first.category === 'notebook' &&
          (first.date < current.startDate || first.date > current.endDate)
        )
          throw new AppError(
            400,
            'La revisión diaria de libreta debe corresponder a una sesión del período.',
          );
        for (const courseId of v.courseIds) await this.requireCourse(ownerId, courseId, tx);
        const categoryCompetency =
          current.categories.find((c) => c.key === first.category)?.competency ?? null;
        const activityCompetency =
          first.competency ?? categoryCompetency ?? defaultForCategory(first.category);
        const preparedCriteria = criteria.map((c) => ({
          ...c,
          ...(mode === 'rubric' ? { competency: c.competency ?? activityCompetency } : {}),
          weight: c.weight ?? 1,
        }));
        if (mode === 'rubric' && preparedCriteria.length) {
          rubricMaximum(preparedCriteria);
          if (preparedCriteria.some((c) => !c.competency))
            throw new AppError(
              400,
              'Asigna cada criterio a una competencia antes de guardar la rúbrica.',
            );
          validateInstrumentCriteria(mode, preparedCriteria, first.maxPoints);
        }
        if ((mode === 'checklist' || mode === 'scale') && preparedCriteria.length)
          validateInstrumentCriteria(mode, preparedCriteria, first.maxPoints);
        if (mode === 'points' && !activityCompetency)
          throw new AppError(400, 'Asigna una competencia a esta actividad de puntos directos.');
        if (
          first.category === 'notebook' &&
          first.maxPoints !== (current.categories.find((c) => c.key === 'notebook')?.dailyMax ?? 2)
        )
          throw new AppError(
            400,
            'El máximo de la revisión diaria debe coincidir con su escala en el plan.',
          );
        for (const courseId of v.courseIds) {
          if (
            first.category === 'notebook' &&
            (
              await tx.query(
                "SELECT id FROM activities WHERE owner_id=$1 AND course_id=$2 AND category='notebook' AND activity_date=$3 AND block=$4",
                [ownerId, courseId, first.date, first.block ?? 1],
              )
            ).rows.length
          )
            throw new AppError(
              409,
              `Ya existe una revisión diaria de libreta para ${courseId} en esta fecha y bloque.`,
            );
          const id = randomUUID();
          await tx.query(
            'INSERT INTO activities(id,owner_id,course_id,shared_id,period,category,title,activity_date,block,max_points,scoring_mode,rubric,description,sequence_code,sequence_activity_id,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)',
            [
              id,
              ownerId,
              courseId,
              sharedId,
              current.period,
              first.category,
              first.title,
              first.date,
              first.block ?? 1,
              first.maxPoints,
              mode,
              JSON.stringify(preparedCriteria),
              first.description ?? '',
              linkedSequenceActivity?.code ?? first.sequenceCode ?? '',
              linkedSequenceActivity?.id ?? null,
              plannedPeriodForEvaluation(sequence, linkedSequenceActivity, current.period),
              first.evidence ?? '',
              first.instrument ?? '',
              first.purpose ?? '',
              activityCompetency ?? '',
              first.indicator ?? '',
              first.activeForGrading,
            ],
          );
          await this.persistActivityCriteria(ownerId, id, preparedCriteria, tx);
          const created = await this.activityWithCriteria(
            ownerId,
            (
              await tx.query(
                `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`,
                [ownerId, id],
              )
            ).rows[0],
            tx,
          );
          await this.log(tx, ownerId, 'activity.created.shared', id, null, created);
        }
        return {
          requestId: first.requestId!,
          operationId,
          savedRows: v.courseIds.length,
          revision: 0,
          entityId: sharedId,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      },
    );
    const result = await this.db.query(
      `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND shared_id=$2 ORDER BY course_id`,
      [ownerId, receipt.entityId],
    );
    return Promise.all(result.rows.map((row) => this.activityWithCriteria(ownerId, row)));
  }

  async configureActivityEvaluation(ownerId: string, input: unknown): Promise<Activity[]> {
    const value = parse(activityEvaluationSchema, input);
    await this.ensureOwner(ownerId);
    const receipt = await this.operation(
      ownerId,
      value.requestId,
      { operation: 'activity.evaluation.configure', ...value },
      async (tx, operationId) => {
        const result = await tx.query(
          `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE`,
          [ownerId, value.activityId],
        );
        if (!result.rows.length)
          throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
        const current = await this.activityWithCriteria(ownerId, result.rows[0], tx);
        if (current.revision !== value.revision)
          throw new AppError(
            409,
            'La actividad cambió desde que abriste esta configuración. Recarga y vuelve a revisarla.',
            'STALE_REVISION',
          );
        if (current.gradingStarted)
          throw new AppError(
            409,
            'La actividad ya comenzó a calificarse. Su instrumento y criterios quedaron bloqueados; crea otra actividad para usar un método distinto.',
            'ACTIVITY_GRADING_STARTED',
          );
        // Keep the entire scoring setup stable once the first student has been assessed.
        if (value.scoringMode !== current.scoringMode)
          await this.requireAllowedMethod(ownerId, value.scoringMode, [current.courseId], tx);
        const linkedRows = current.sharedId
          ? (
              await tx.query(
                'SELECT id FROM activities WHERE owner_id=$1 AND shared_id=$2 FOR UPDATE',
                [ownerId, current.sharedId],
              )
            ).rows
          : [{ id: current.id }];
        const linkedIds = linkedRows.map((row) => str(row.id));
        const requestedIds = [...new Set(value.applyToActivityIds)];
        if (requestedIds.includes(current.id))
          throw new AppError(
            400,
            'El curso actual ya está incluido; no lo repitas en la lista de cursos vinculados.',
          );
        if (requestedIds.some((id) => !linkedIds.includes(id)))
          throw new AppError(
            400,
            'Solo puedes copiar la valoración a las copias de esta actividad que pertenecen a tu registro.',
          );
        const ids = [current.id, ...requestedIds];
        // Copies in other courses follow their own course rules when their method changes.
        const changingCourseIds = (
          await tx.query(
            'SELECT DISTINCT course_id FROM activities WHERE owner_id=$1 AND id = ANY($2::uuid[]) AND scoring_mode<>$3',
            [ownerId, requestedIds, value.scoringMode],
          )
        ).rows.map((row) => str(row.course_id));
        await this.requireAllowedMethod(ownerId, value.scoringMode, changingCourseIds, tx);
        const existingGrades = await tx.query(
          "SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id = ANY($2::uuid[]) AND (score IS NOT NULL OR (jsonb_typeof(criterion_levels)='object' AND criterion_levels<>'{}'::jsonb)) LIMIT 1",
          [ownerId, ids],
        );
        if (existingGrades.rows.length)
          throw new AppError(
            409,
            'La actividad ya comenzó a calificarse. Su instrumento y criterios quedaron bloqueados; crea otra actividad para usar un método distinto.',
            'ACTIVITY_GRADING_STARTED',
          );
        const planForActivity = await this.planForPeriod(ownerId, current.period, tx);
        const globalSequence = await this.curriculumSequence(ownerId, tx);
        const sourceSequence = globalSequence ?? planForActivity.sequence;
        const useSequence = Boolean(sourceSequence?.reviewed);
        const plannedIndicators = useSequence ? sourceSequence!.indicators : [];
        const linkedSequenceActivity = useSequence
          ? findLinkedSequenceActivity(
              sourceSequence,
              current.sequenceActivityId,
              current.sequenceCode,
              current.sequencePlannedPeriod ?? current.period,
            )
          : null;
        if (!useSequence && (current.sequenceActivityId || current.sequenceCode))
          throw new AppError(
            409,
            'Esta actividad está vinculada a una secuencia. Revísala antes de modificar su valoración.',
            'SEQUENCE_NOT_REVIEWED',
          );
        const indicatorById = new Map(plannedIndicators.map((item) => [item.id, item]));
        const manualById = new Map(value.manualIndicators.map((item) => [item.id, item]));
        if (
          new Set(value.manualIndicators.map((item) => item.id)).size !==
          value.manualIndicators.length
        )
          throw new AppError(400, 'Un indicador manual aparece más de una vez.');
        const allocationIds = new Set<string>();
        let allocationTotal = 0;
        const allocations: ActivityIndicatorPoint[] = value.indicatorPoints.map((item) => {
          if (allocationIds.has(item.indicatorId))
            throw new AppError(400, 'Un indicador aparece más de una vez en el reparto.');
          allocationIds.add(item.indicatorId);
          const planned = useSequence
            ? indicatorById.get(item.indicatorId)
            : manualById.get(item.indicatorId);
          if (!planned)
            throw new AppError(
              400,
              useSequence
                ? 'Cada indicador debe pertenecer a la secuencia revisada del período activo.'
                : 'Define el indicador y su competencia en esta actividad manual.',
            );
          if (!planned.competency)
            throw new AppError(
              400,
              `Asigna una competencia al indicador “${planned.code || planned.label}” antes de calificar actividades.`,
            );
          allocationTotal += item.points;
          return {
            indicatorId: planned.id,
            code: planned.code,
            label: planned.label,
            competency: planned.competency,
            points: round(item.points),
          };
        });
        if (
          (value.scoringMode === 'checklist' || value.scoringMode === 'scale') &&
          (allocations.length > 0 || value.manualIndicators.length > 0)
        )
          throw new AppError(
            400,
            'Solo la rúbrica por competencias utiliza indicadores y reparto por competencia.',
          );
        if (value.scoringMode === 'rubric' && !allocations.length)
          throw new AppError(400, 'Selecciona al menos un indicador para la rúbrica.');
        if (
          linkedSequenceActivity?.indicatorIds.length &&
          allocations.some(
            (item) => !linkedSequenceActivity.indicatorIds.includes(item.indicatorId),
          )
        )
          throw new AppError(
            400,
            'La actividad solo puede recibir puntos de indicadores vinculados a su clase de la secuencia.',
          );
        if (allocations.length && round(allocationTotal) !== round(current.maxPoints))
          throw new AppError(
            400,
            `Los puntos asignados a indicadores deben sumar ${current.maxPoints}; ahora suman ${round(allocationTotal)}.`,
          );
        let rubric: RubricCriterion[] = [];
        let catalog = new Map<string, EvaluationCriterion>();
        if (value.scoringMode === 'rubric') {
          if (!value.rubric.length)
            throw new AppError(400, 'Selecciona al menos un criterio para valorar la actividad.');
          const rubricIds = new Set<string>();
          const catalogRows = await this.evaluationCriteria(ownerId, tx);
          catalog = new Map(catalogRows.map((item) => [item.id, item]));
          const sourceInstrument = linkedSequenceActivity?.assessmentInstrument;
          const activityCriterionPrefix = `activity:${current.sharedId ?? current.id}:`;
          rubric = value.rubric.map((item) => {
            if (rubricIds.has(item.id))
              throw new AppError(400, 'No repitas un criterio en la misma rúbrica.');
            rubricIds.add(item.id);
            const sourcePrefix = linkedSequenceActivity
              ? `sequence:${linkedSequenceActivity.id}:`
              : null;
            const sourceIndex =
              sourcePrefix && item.id.startsWith(sourcePrefix)
                ? Number(item.id.slice(sourcePrefix.length)) - 1
                : -1;
            const isSourceCriterion = sourceIndex >= 0;
            const isActivityCriterion = item.id.startsWith(activityCriterionPrefix);
            if (item.id.startsWith('activity:') && !isActivityCriterion)
              throw new AppError(400, 'El criterio local no pertenece a esta actividad.');
            if (item.id.startsWith('sequence:') && !isSourceCriterion)
              throw new AppError(
                400,
                'El criterio importado no pertenece al instrumento de la secuencia vinculada.',
              );
            if (isSourceCriterion) {
              const expectedLabel = sourceInstrument?.criteria[sourceIndex];
              if (
                !sourceInstrument?.scored ||
                sourceInstrument.kind === 'checklist' ||
                !expectedLabel
              )
                throw new AppError(
                  400,
                  'Este criterio no pertenece a un instrumento puntuable de la secuencia revisada.',
                );
            } else if (!isActivityCriterion && !catalog.has(item.id))
              throw new AppError(
                400,
                `El criterio “${item.label}” ya no está en el catálogo activo. Actualiza la selección antes de guardar.`,
              );
            const allocation = allocations.find((row) => row.indicatorId === item.indicatorId);
            if (!allocation)
              throw new AppError(
                400,
                `El criterio “${item.label}” debe vincularse con uno de los indicadores asignados.`,
              );
            const catalogCriterion = catalog.get(item.id);
            const currentLabel =
              isSourceCriterion || isActivityCriterion ? item.label : catalogCriterion!.label;
            const currentLevels = isSourceCriterion
              ? item.levels
              : isActivityCriterion
                ? item.levels
                : catalogCriterion!.levels;
            if (currentLevels.some((level) => !level.description?.trim()))
              throw new AppError(400, 'Completa los descriptores de cada nivel.');
            return {
              ...item,
              label: currentLabel,
              indicator: allocation.label,
              competency: allocation.competency,
              weight: item.weight ?? 1,
              levels: currentLevels.map((level) => ({
                ...level,
                label: level.label.trim(),
                description: level.description?.trim() ?? '',
              })),
            };
          });
          const rubricMaximumValue = rubricMaximum(rubric);
          if (
            rubric.every((item) => item.id.startsWith(activityCriterionPrefix)) &&
            round(rubricMaximumValue) !== round(current.maxPoints)
          )
            throw new AppError(
              400,
              `El valor de los criterios debe sumar ${current.maxPoints} puntos; ahora suma ${rubricMaximumValue}.`,
            );
          for (const allocation of allocations)
            if (!rubric.some((item) => item.indicatorId === allocation.indicatorId))
              throw new AppError(
                400,
                `Añade un criterio que permita valorar el indicador “${allocation.label}”.`,
              );
        } else if (value.scoringMode === 'checklist' || value.scoringMode === 'scale') {
          rubric = value.rubric.map((item) => ({
            id: item.id,
            label: item.label,
            weight: item.weight ?? 1,
            levels: item.levels.map((level) => ({
              label: level.label.trim(),
              points: level.points,
              ...(level.description?.trim() ? { description: level.description.trim() } : {}),
            })),
          }));
          validateInstrumentCriteria(value.scoringMode, rubric, current.maxPoints);
        } else if (value.rubric.length)
          throw new AppError(400, 'Los puntos directos no utilizan criterios por niveles.');
        const instrument = value.instrument.trim() || METHOD_LABELS[value.scoringMode];
        const affectedRows = current.sharedId
          ? (
              await tx.query(
                'SELECT id,revision FROM activities WHERE owner_id=$1 AND id = ANY($2::uuid[]) FOR UPDATE',
                [ownerId, ids],
              )
            ).rows
          : [{ id: current.id, revision: current.revision }];
        const revision = current.revision + 1;
        for (const id of ids) {
          const itemRevision =
            Number(affectedRows.find((row) => str(row.id) === id)?.revision ?? current.revision) +
            1;
          await tx.query(
            'UPDATE activities SET scoring_mode=$3,rubric=$4::jsonb,indicator_points=$5::jsonb,instrument=$6,revision=$7,evaluation_configured=true,updated_at=now() WHERE owner_id=$1 AND id=$2',
            [
              ownerId,
              id,
              value.scoringMode,
              JSON.stringify(rubric),
              JSON.stringify(allocations),
              instrument,
              itemRevision,
            ],
          );
          await this.persistActivityCriteria(ownerId, id, rubric, tx);
          await this.log(
            tx,
            ownerId,
            'activity.evaluation.configured',
            id,
            {
              scoringMode: current.scoringMode,
              rubric: current.rubric,
              indicatorPoints: current.indicatorPoints,
            },
            {
              scoringMode: value.scoringMode,
              rubric,
              indicatorPoints: allocations,
              instrument,
              revision: itemRevision,
            },
          );
        }
        return {
          requestId: value.requestId,
          operationId,
          savedRows: ids.length,
          revision,
          entityId: current.sharedId ?? current.id,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      },
    );
    const query =
      receipt.entityId === value.activityId
        ? await this.db.query(
            `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 ORDER BY course_id`,
            [ownerId, value.activityId],
          )
        : await this.db.query(
            `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND shared_id=$2 ORDER BY course_id`,
            [ownerId, receipt.entityId],
          );
    return Promise.all(query.rows.map((row) => this.activityWithCriteria(ownerId, row)));
  }

  async setActivityGradingState(ownerId: string, input: unknown): Promise<Activity> {
    const value = parse(activityGradingStateSchema, input);
    await this.ensureOwner(ownerId);
    const receipt = await this.operation(
      ownerId,
      value.requestId,
      { operation: 'activity.grading-state', ...value },
      async (tx, operationId) => {
        const row = (
          await tx.query(
            `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE`,
            [ownerId, value.activityId],
          )
        ).rows[0];
        if (!row)
          throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
        const current = await this.activityWithCriteria(ownerId, row, tx);
        if (current.revision !== value.revision)
          throw new AppError(
            409,
            'La actividad cambió desde que la abriste en Actividades. Recarga y vuelve a intentarlo.',
            'STALE_REVISION',
          );
        if (value.active && !isActivityEvaluationReady(current))
          throw new AppError(
            409,
            'Configura primero la forma de evaluación de esta actividad.',
            'EVALUATION_NOT_CONFIGURED',
          );
        if (!value.active && current.activeForGrading) {
          const graded = await tx.query(
            "SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 AND (score IS NOT NULL OR comment<>'' OR (jsonb_typeof(criterion_levels)='object' AND criterion_levels<>'{}'::jsonb)) LIMIT 1",
            [ownerId, current.id],
          );
          if (graded.rows.length)
            throw new AppError(
              409,
              'Esta actividad ya tiene notas. Conserva su inclusión para no ocultarlas de la captura del curso.',
              'ACTIVITY_HAS_GRADES',
            );
        }
        if (current.activeForGrading === value.active)
          return {
            requestId: value.requestId,
            operationId,
            savedRows: 0,
            revision: current.revision,
            entityId: current.id,
            replayed: false,
            savedAt: new Date().toISOString(),
          };
        const revision = current.revision + 1;
        await tx.query(
          'UPDATE activities SET active_for_grading=$3,revision=$4,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [ownerId, current.id, value.active, revision],
        );
        const updated = await this.activityWithCriteria(
          ownerId,
          (
            await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
              ownerId,
              current.id,
            ])
          ).rows[0],
          tx,
        );
        await this.log(tx, ownerId, 'activity.grading-state.changed', current.id, current, updated);
        return {
          requestId: value.requestId,
          operationId,
          savedRows: 1,
          revision,
          entityId: current.id,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      },
    );
    return (await this.gradesView(ownerId, receipt.entityId, this.db)).activity;
  }

  async savePlanSequence(
    ownerId: string,
    period: string,
    sequence: NonNullable<EvaluationPlan['sequence']>,
  ): Promise<EvaluationPlan> {
    const current = await this.planForPeriod(ownerId, period);
    const parsed = parse(sequenceSchema, sequence);
    const indicatorIds = new Set(parsed.indicators.map((item) => item.id));
    if (indicatorIds.size !== parsed.indicators.length)
      throw new AppError(400, 'La secuencia repite el identificador de un indicador.');
    const activityIds = new Set(parsed.activities.map((item) => item.id));
    if (activityIds.size !== parsed.activities.length)
      throw new AppError(400, 'La secuencia repite una actividad.');
    for (const item of parsed.activities)
      if (item.indicatorIds.some((id) => !indicatorIds.has(id)))
        throw new AppError(
          400,
          `La actividad “${item.title}” menciona un indicador que no está en el catálogo del período.`,
        );
    if (parsed.reviewed && parsed.activities.some((item) => !item.title.trim()))
      throw new AppError(
        400,
        'Completa el título de cada actividad antes de confirmar la revisión.',
      );
    if (parsed.reviewed && unclassifiedIndicatorsUsedByActivities(parsed).length)
      throw new AppError(
        400,
        'Asigna una competencia a cada indicador vinculado a una actividad antes de confirmar la revisión.',
      );
    const dependent = (
      await this.db.query(
        'SELECT id,indicator_points FROM activities WHERE owner_id=$1 AND period=$2',
        [ownerId, period],
      )
    ).rows;
    const preservedIds = new Set(parsed.indicators.map((item) => item.id));
    for (const row of dependent)
      for (const allocation of json<ActivityIndicatorPoint[]>(row.indicator_points, []))
        if (!preservedIds.has(allocation.indicatorId))
          throw new AppError(
            409,
            'No se puede quitar un indicador que ya está asignado a una actividad. Conserva el identificador o crea una versión nueva de la secuencia.',
            'INDICATOR_IN_USE',
          );
    const clean = normalizedPlan({ ...current, sequence: parsed });
    return this.db.transaction(async (tx) => {
      const before = await this.planForPeriod(ownerId, period, tx);
      await tx.query(
        'UPDATE evaluation_plans SET config=$3::jsonb,revision=revision+1 WHERE owner_id=$1 AND period=$2',
        [ownerId, period, JSON.stringify(clean)],
      );
      await this.log(tx, ownerId, 'plan.sequence.saved', period, before, clean);
      return clean;
    });
  }

  async saveCurriculumSequence(
    ownerId: string,
    input: unknown,
  ): Promise<NonNullable<Bootstrap['curriculumSequence']>> {
    const parsed = parse(sequenceSchema, input);
    await this.ensureOwner(ownerId);
    const indicatorIds = new Set(parsed.indicators.map((item) => item.id));
    if (indicatorIds.size !== parsed.indicators.length)
      throw new AppError(400, 'La secuencia repite el identificador de un indicador.');
    const activityIds = new Set(parsed.activities.map((item) => item.id));
    if (activityIds.size !== parsed.activities.length)
      throw new AppError(400, 'La secuencia repite una actividad.');
    const periodCodes = new Set<string>();
    const assignmentKeys = new Set<string>();
    for (const assignment of parsed.periodAssignments ?? []) {
      if (!activityIds.has(assignment.activityId))
        throw new AppError(
          400,
          'Una asignación de período apunta a una actividad que no existe en la secuencia.',
        );
      const key = `${assignment.activityId}:${assignment.period}`;
      if (assignmentKeys.has(key))
        throw new AppError(400, 'Una actividad aparece repetida en la misma lista de período.');
      assignmentKeys.add(key);
    }
    for (const item of parsed.activities) {
      if (item.indicatorIds.some((id) => !indicatorIds.has(id)))
        throw new AppError(
          400,
          `La actividad “${item.title}” menciona un indicador que no está en el catálogo anual.`,
        );
      if (item.period && !['P1', 'P2', 'P3', 'P4'].includes(item.period))
        throw new AppError(
          400,
          `El período asignado a “${item.title || 'la actividad'}” no es válido.`,
        );
      if (parsed.reviewed) {
        if (!item.title.trim())
          throw new AppError(
            400,
            'Completa el nombre de cada actividad antes de confirmar la revisión.',
          );
        if (!(item.description.trim() || item.theme.trim()))
          throw new AppError(
            400,
            `Describe qué se trabajará en “${item.title}” antes de confirmar la revisión.`,
          );
        if (item.period && item.code.trim()) {
          const key = `${item.period}:${item.code.trim().toLocaleLowerCase()}`;
          if (periodCodes.has(key))
            throw new AppError(
              400,
              `El código ${item.code} está repetido dentro de ${item.period}.`,
            );
          periodCodes.add(key);
        }
      }
    }
    if (parsed.reviewed && !parsed.activities.length)
      throw new AppError(
        400,
        'Añade al menos una actividad antes de confirmar la revisión de la secuencia.',
      );
    const current = await this.curriculumSequence(ownerId);
    if (current) {
      const dependent = (
        await this.db.query(
          'SELECT indicator_points FROM activities WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived)',
          [ownerId],
        )
      ).rows;
      const preservedIds = new Set(parsed.indicators.map((item) => item.id));
      for (const row of dependent)
        for (const allocation of json<ActivityIndicatorPoint[]>(row.indicator_points, []))
          if (!preservedIds.has(allocation.indicatorId))
            throw new AppError(
              409,
              'No se puede retirar un indicador que ya está asignado a una actividad calificada. Conserva el identificador o crea una versión nueva de la secuencia.',
              'INDICATOR_IN_USE',
            );
    }
    return this.db.transaction(async (tx) => {
      await tx.query(
        'INSERT INTO curriculum_sequences(owner_id,config,revision,updated_at) VALUES($1,$2::jsonb,0,now()) ON CONFLICT(owner_id) DO UPDATE SET config=EXCLUDED.config,revision=curriculum_sequences.revision+1,updated_at=now()',
        [ownerId, JSON.stringify(parsed)],
      );
      await this.log(
        tx,
        ownerId,
        current ? 'curriculum.sequence.updated' : 'curriculum.sequence.created',
        ownerId,
        current,
        parsed,
      );
      return parsed;
    });
  }

  async teacherLedger(
    ownerId: string,
    requestedPeriod?: string,
    requestedCourseId?: string,
  ): Promise<TeacherLedgerSummary> {
    await this.ensureOwner(ownerId);
    if (requestedCourseId) await this.requireCourse(ownerId, requestedCourseId);
    const selectedPeriod = requestedPeriod ?? (await this.currentPlan(ownerId)).period;
    const closed = requestedCourseId
      ? (await readClosedRules(this.db, ownerId, requestedCourseId)).get(selectedPeriod)
      : undefined;
    const directPlan = closed?.sheet ?? (await readPeriodSheet(this.db, ownerId, selectedPeriod));
    const availablePeriods = (
      await this.db.query(
        'SELECT period FROM evaluation_plans WHERE owner_id=$1 UNION SELECT period FROM period_score_plans WHERE owner_id=$1 ORDER BY period',
        [ownerId],
      )
    ).rows.map((row) => str(row.period));
    const courseRows = requestedCourseId
      ? (
          await this.db.query(
            'SELECT id,code,name FROM courses WHERE owner_id=$1 AND id=$2 ORDER BY code',
            [ownerId, requestedCourseId],
          )
        ).rows
      : (
          await this.db.query(
            'SELECT id,code,name FROM courses WHERE owner_id=$1 AND NOT archived ORDER BY code',
            [ownerId],
          )
        ).rows;
    if (directPlan.enabled && !directPlan.columns.some((column) => Boolean(column.category))) {
      const rows: TeacherLedgerSummary['rows'] = [];
      for (const course of courseRows) {
        // En la vista de todos los cursos, uno cerrado conserva su propia forma de cálculo.
        if (
          !requestedCourseId &&
          (await readClosedRules(this.db, ownerId, str(course.id))).has(selectedPeriod)
        ) {
          rows.push(...(await this.teacherLedger(ownerId, selectedPeriod, str(course.id))).rows);
          continue;
        }
        const sheet = await this.periodSheet(ownerId, selectedPeriod, str(course.id));
        for (const row of sheet.rows)
          rows.push({
            course: { id: str(course.id), code: str(course.code), name: str(course.name) },
            student: row.student,
            categories: [],
            scores: directPlan.columns.map((column) => ({
              key: column.id,
              points: row.result.scores[column.id],
              possible: column.maxPoints,
              state: row.result.scores[column.id] === null ? 'pending' : 'graded',
              pending: row.result.scores[column.id] === null ? 1 : 0,
            })),
            rawTotal: row.result.accumulated ?? 0,
            rawPossible: row.result.plannedPoints,
            bonusPoints: 0,
            bonusPossible: 0,
            weightedTotal: row.result.accumulated,
            finalized: row.result.total !== null,
            observations: row.result.pending
              ? [`${row.result.pending} valoraciones pendientes`]
              : [],
          });
      }
      return {
        period: selectedPeriod,
        availablePeriods,
        categories: [],
        groups: [],
        rows,
        directPlan,
        note: 'El cuadro del período es la fuente de la nota. Sus columnas suman directamente hasta 100; las actividades anteriores se conservan sin añadirse otra vez.',
      };
    }
    const p = closed?.plan
      ? normalizedPlan(closed.plan)
      : requestedPeriod
        ? await this.planForPeriod(ownerId, requestedPeriod)
        : await this.currentPlan(ownerId);
    const activityRowsRaw = requestedCourseId
      ? (
          await this.db.query(
            `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND period=$2 AND course_id=$3 AND active_for_grading=true ORDER BY activity_date,title,id`,
            [ownerId, p.period, requestedCourseId],
          )
        ).rows
      : (
          await this.db.query(
            `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND period=$2 AND active_for_grading=true ORDER BY activity_date,title,id`,
            [ownerId, p.period],
          )
        ).rows;
    const activityRows = await this.activitiesWithCriteria(ownerId, activityRowsRaw);
    const categoryLabels = new Map<string, string>([
      ...p.categories.map((category) => [category.key, category.label] as const),
      ['extra', 'Puntos extra'],
    ]);
    const columns = new Map<string, TeacherLedgerSummary['groups'][number]['columns'][number]>();
    const columnKeysByActivity = new Map<string, string[]>();
    const sharedKey = (item: Activity) =>
      item.sharedId ? `shared:${item.sharedId}` : `activity:${item.id}`;
    const activityCompetency = (item: Activity) =>
      item.competency ??
      p.categories.find((category) => category.key === item.category)?.competency ??
      defaultForCategory(item.category);

    for (const item of activityRows) {
      const baseKey = sharedKey(item);
      const rubricMaximumPoints = item.rubric.reduce(
        (sum, criterion) =>
          sum +
          Math.max(...criterion.levels.map((level) => level.points)) * (criterion.weight ?? 1),
        0,
      );
      const activityColumnKeys: string[] = [];
      if (item.scoringMode === 'rubric' && item.rubric.length) {
        for (const criterion of item.rubric) {
          const key = `${baseKey}:criterion:${criterion.id}`;
          const criterionMax = criterionMaximum(criterion);
          const allocation = item.indicatorPoints.find(
            (row) => row.indicatorId === criterion.indicatorId,
          );
          const groupMaximum = allocation
            ? item.rubric
                .filter((row) => row.indicatorId === allocation.indicatorId)
                .reduce((sum, row) => sum + criterionMaximum(row), 0)
            : rubricMaximumPoints;
          const columnMaximum = allocation
            ? (allocation.points * criterionMax) / (groupMaximum || 1)
            : (item.maxPoints * criterionMax) / (rubricMaximumPoints || 1);
          const column = columns.get(key);
          const courseIds = column?.courseIds ?? [];
          if (!courseIds.includes(item.courseId)) courseIds.push(item.courseId);
          columns.set(key, {
            key,
            label: `${item.title} · ${criterion.label}`,
            category: item.category,
            categoryLabel: categoryLabels.get(item.category) ?? item.category,
            competency: allocation?.competency ?? criterion.competency ?? activityCompetency(item),
            kind: 'criterion',
            date: item.date,
            maxPoints: round(columnMaximum),
            courseIds,
          });
          activityColumnKeys.push(key);
        }
      } else if (item.indicatorPoints.length) {
        for (const allocation of item.indicatorPoints) {
          const key = `${baseKey}:indicator:${allocation.indicatorId}`;
          const column = columns.get(key);
          const courseIds = column?.courseIds ?? [];
          if (!courseIds.includes(item.courseId)) courseIds.push(item.courseId);
          columns.set(key, {
            key,
            label: `${item.title} · ${allocation.code || allocation.label}`,
            category: item.category,
            categoryLabel: categoryLabels.get(item.category) ?? item.category,
            competency: allocation.competency,
            kind: 'activity',
            date: item.date,
            maxPoints: allocation.points,
            courseIds,
          });
          activityColumnKeys.push(key);
        }
      } else {
        const key = baseKey;
        const column = columns.get(key);
        const courseIds = column?.courseIds ?? [];
        if (!courseIds.includes(item.courseId)) courseIds.push(item.courseId);
        columns.set(key, {
          key,
          label: item.title,
          category: item.category,
          categoryLabel: categoryLabels.get(item.category) ?? item.category,
          competency: activityCompetency(item),
          kind: 'activity',
          date: item.date,
          maxPoints: item.maxPoints,
          courseIds,
        });
        activityColumnKeys.push(key);
      }
      columnKeysByActivity.set(item.id, activityColumnKeys);
    }

    const directCategories = new Set(
      directPlan.enabled
        ? directPlan.columns.flatMap((column) =>
            column.category &&
            column.captureKey !== 'participation' &&
            column.captureKey !== 'discipline'
              ? [column.category]
              : [],
          )
        : [],
    );
    if (directPlan.enabled)
      for (const item of directPlan.columns) {
        if (!item.category) continue;
        const key = `period:${item.id}`;
        columns.set(key, {
          key,
          label: item.label,
          category: item.category,
          categoryLabel: categoryLabels.get(item.category) ?? item.category,
          competency: item.competency ?? null,
          ...(item.group ? { group: item.group } : {}),
          kind: 'period-score',
          date: item.date,
          maxPoints: item.maxPoints,
          courseIds: courseRows.map((course) => str(course.id)),
        });
      }

    const participation = p.categories.find((category) => category.key === 'participation');
    const participationKey = 'participation:period',
      disciplineKey = 'discipline:period';
    columns.set(participationKey, {
      key: participationKey,
      label: 'Participación diaria',
      category: 'participation',
      categoryLabel: 'Valoración diaria',
      competency: participation?.competency ?? defaultForCategory('participation'),
      kind: 'participation',
      date: null,
      maxPoints: participation?.dailyMax ?? 10,
      courseIds: courseRows.map((course) => str(course.id)),
    });
    // Comportamiento y disciplina son lo mismo: una sola columna que cuenta una sola vez.
    columns.set(disciplineKey, {
      key: disciplineKey,
      label: 'Comportamiento y disciplina diaria',
      category: 'discipline',
      categoryLabel: 'Valoración diaria',
      competency: participation?.competency ?? defaultForCategory('participation'),
      kind: 'discipline',
      date: null,
      maxPoints: participation?.dailyMax ?? 10,
      courseIds: courseRows.map((course) => str(course.id)),
    });
    const allColumns = [...columns.values()];
    const groupMap = new Map<
      string,
      { key: string; label: string; columns: TeacherLedgerSummary['groups'][number]['columns'] }
    >();
    for (const column of allColumns) {
      const competency = column.competency
        ? COMPETENCY_GROUPS.find((item) => item.key === column.competency)
        : undefined;
      const label = column.group?.trim() || competency?.label || column.categoryLabel;
      const key = column.group?.trim()
        ? `custom:${column.group.trim().toLocaleLowerCase()}`
        : (column.competency ?? `category:${column.category}`);
      const group = groupMap.get(key) ?? { key, label, columns: [] };
      group.columns.push(column);
      groupMap.set(key, group);
    }
    const groups = [...groupMap.values()].map((group) => ({
      ...group,
      columns: group.columns.sort(
        (a, b) =>
          (a.date ?? '').localeCompare(b.date ?? '') ||
          a.category.localeCompare(b.category) ||
          a.label.localeCompare(b.label),
      ),
    }));

    const rows: TeacherLedgerSummary['rows'] = [];
    for (const c of courseRows) {
      const course = { id: str(c.id), code: str(c.code), name: str(c.name) };
      const roster = await this.roster(ownerId, course.id);
      const reader = this.forStudents(roster);
      for (const student of roster) {
        const report = await reader.report(ownerId, course.id, student.id, p.period);
        const scores: TeacherLedgerSummary['rows'][number]['scores'] = allColumns.map((column) => ({
          key: column.key,
          points: null,
          possible: column.maxPoints,
          state: column.courseIds.includes(course.id) ? 'pending' : 'not_applicable',
          pending: column.courseIds.includes(course.id) ? 1 : 0,
        }));
        const scoreByKey = new Map(scores.map((score) => [score.key, score]));
        for (const grade of report.grades) {
          const gradeColumnKeys = columnKeysByActivity.get(grade.activityId) ?? [];
          if (directCategories.has(grade.category) || grade.countedInPeriod === false) {
            for (const key of gradeColumnKeys) {
              const column = columns.get(key);
              if (!column || !scoreByKey.has(key)) continue;
              scoreByKey.set(key, {
                key,
                points: grade.score,
                possible: column.maxPoints,
                state: grade.included ? 'not_counted' : 'excluded',
                pending: 0,
                comment: grade.comment || undefined,
              });
            }
            continue;
          }
          if (grade.rubric.length && gradeColumnKeys.length) {
            grade.rubric.forEach((criterion, index) => {
              const key = gradeColumnKeys[index],
                column = columns.get(key);
              if (!column || !scoreByKey.has(key)) return;
              const selected = grade.criterionLevels?.[criterion.id];
              const level = Number.isInteger(selected) ? criterion.levels[selected!] : undefined;
              const allocation = grade.indicatorPoints.find(
                (row) => row.indicatorId === criterion.indicatorId,
              );
              const group = allocation
                ? grade.rubric.filter((row) => row.indicatorId === allocation.indicatorId)
                : grade.rubric;
              const maximum = group.reduce((sum, item) => sum + criterionMaximum(item), 0);
              const selectedPoints = level
                ? round(
                    ((allocation?.points ?? grade.maxPoints) *
                      (level.points * (criterion.weight ?? 1))) /
                      (maximum || 1),
                  )
                : null;
              scoreByKey.set(key, {
                key,
                points: selectedPoints,
                possible: column.maxPoints,
                state: !grade.included
                  ? 'excluded'
                  : selectedPoints === null
                    ? 'pending'
                    : 'graded',
                pending: selectedPoints === null ? 1 : 0,
                comment: grade.comment || undefined,
              });
            });
          } else if (grade.indicatorPoints.length && gradeColumnKeys.length > 1) {
            grade.indicatorPoints.forEach((allocation, index) => {
              const key = gradeColumnKeys[index],
                column = columns.get(key);
              if (!column || !scoreByKey.has(key)) return;
              const points =
                grade.score === null
                  ? null
                  : round((grade.score * allocation.points) / grade.maxPoints);
              scoreByKey.set(key, {
                key,
                points,
                possible: column.maxPoints,
                state: !grade.included ? 'excluded' : points === null ? 'pending' : 'graded',
                pending: points === null ? 1 : 0,
                comment: grade.comment || undefined,
              });
            });
          } else {
            const key = gradeColumnKeys[0],
              column = columns.get(key);
            if (!column || !scoreByKey.has(key)) continue;
            scoreByKey.set(key, {
              key,
              points: grade.score,
              possible: column.maxPoints,
              state: !grade.included ? 'excluded' : grade.score === null ? 'pending' : 'graded',
              pending: grade.score === null ? 1 : 0,
              comment: grade.comment || undefined,
            });
          }
        }
        const sessions = report.timeline.filter(
          (item) =>
            item.sessionStatus === 'impartida' &&
            item.status !== 'R' &&
            item.inDailyWindow !== false,
        );
        const dailyMax = participation?.dailyMax ?? 10;
        const participationValues = sessions
          .filter((item) => !item.skipped?.includes('participation'))
          .map((item) => (item.status === 'A' || item.status === 'E' ? 0 : item.participation));
        const participationPoints = round(
          participationValues.reduce<number>((sum, value) => sum + (value ?? 0), 0),
        );
        const participationPossible = round(participationValues.length * dailyMax);
        const participationPending = participationValues.filter((value) => value === null).length;
        const participationGraded = participationValues.length - participationPending;
        scoreByKey.set(participationKey, {
          key: participationKey,
          points: participationGraded ? participationPoints : null,
          possible: participationPossible,
          state:
            participationPossible === 0
              ? 'not_applicable'
              : participationPending
                ? 'pending'
                : 'graded',
          pending: participationPending,
        });
        const behaviorSessions = sessions.filter(
          (item) => item.status === 'P' || item.status === 'T' || item.status === null,
        );
        // Un solo valor de conducta por clase; las clases que no la evaluaron no cuentan.
        const disciplineValues = behaviorSessions
          .filter((item) => !item.skipped?.includes('behavior'))
          .map((item) => item.discipline ?? item.behavior);
        const disciplinePoints = round(
          disciplineValues.reduce<number>((sum, value) => sum + (value ?? 0), 0),
        );
        const disciplinePossible = round(disciplineValues.length * dailyMax);
        const disciplinePending = disciplineValues.filter((value) => value === null).length;
        const disciplineGraded = disciplineValues.length - disciplinePending;
        scoreByKey.set(disciplineKey, {
          key: disciplineKey,
          points: disciplineGraded ? disciplinePoints : null,
          possible: disciplinePossible,
          state:
            disciplinePossible === 0 ? 'not_applicable' : disciplinePending ? 'pending' : 'graded',
          pending: disciplinePending,
        });
        if (report.directEvaluation)
          for (const item of report.directEvaluation.columns) {
            if (!item.category) continue;
            const key = `period:${item.id}`,
              points = report.directEvaluation.scores[item.id] ?? null;
            const componentCapture =
              item.captureKey === 'participation' || item.captureKey === 'discipline';
            scoreByKey.set(key, {
              key,
              points,
              possible: item.maxPoints,
              state: componentCapture ? 'not_counted' : points === null ? 'pending' : 'graded',
              pending: componentCapture ? 0 : points === null ? 1 : 0,
            });
          }
        const finalScores = [...scoreByKey.values()];
        const counted = finalScores.filter(
          (score) =>
            score.state !== 'excluded' &&
            score.state !== 'not_applicable' &&
            score.state !== 'not_counted',
        );
        const rawTotal = round(counted.reduce((sum, score) => sum + (score.points ?? 0), 0));
        const rawPossible = round(counted.reduce((sum, score) => sum + score.possible, 0));
        const observations = [
          ...report.grades
            .filter((item) => item.comment.trim())
            .map((item) => `${item.title}: ${item.comment.trim()}`),
          ...report.timeline
            .filter((item) => item.comment.trim())
            .map((item) => `${item.date} · Registro diario: ${item.comment.trim()}`),
        ];
        const parts = report.parts ?? null;
        rows.push({
          course,
          student,
          categories: report.categories,
          scores: finalScores,
          ...(report.profileGrade ? { profileGrade: report.profileGrade } : {}),
          ...(parts ? { parts } : {}),
          rawTotal,
          rawPossible,
          bonusPoints: parts ? 0 : report.bonusPoints,
          bonusPossible: parts ? 0 : report.bonusPossible,
          weightedTotal: parts
            ? recordedPartsTotal(parts)
            : (report.total ?? report.provisionalTotal),
          finalized: parts ? parts.every((part) => part.points !== null) : report.total !== null,
          observations: parts
            ? [
                ...observations,
                'El total oficial de este curso se toma de cuatro partes de 25; las categorías se conservan como respaldo.',
              ]
            : observations,
        });
      }
    }
    return {
      period: p.period,
      availablePeriods,
      categories: p.categories.map(({ key, label, group, weight, expectedRaw }) => ({
        key,
        label,
        group,
        weight,
        expectedRaw,
      })),
      groups,
      rows,
      ...(directPlan.enabled ? { directPlan } : {}),
      note: directPlan.enabled
        ? 'El cuadro directo y las actividades alimentan la misma matriz. Una categoría con columnas directas no vuelve a sumar sus actividades; las demás categorías siguen su cálculo habitual. Los puntos extra se agregan aparte.'
        : 'El libro conserva cada actividad y cada criterio bajo su competencia. El resumen convierte cada categoría a su peso asignado; las categorías con el mismo grupo se muestran en una columna y conservan su desglose. Las valoraciones diarias usan solo sesiones impartidas. Los pendientes no son cero y las clases no impartidas no entran en esos promedios.',
    };
  }
  private async gradesView(
    ownerId: string,
    activityId: string,
    tx: DBAdapter,
  ): Promise<GradesView> {
    parse(uid, activityId);
    // Igual que la asistencia: la revisión y las notas deben ser del mismo instante.
    const result = await tx.query(
      `SELECT ${activityFields},
         (SELECT jsonb_agg(to_jsonb(g)) FROM grades g WHERE g.owner_id=activities.owner_id AND g.activity_id=activities.id) AS saved_grades,
         (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.student_id,r.criterion_key) FROM grade_criterion_ratings r WHERE r.owner_id=activities.owner_id AND r.activity_id=activities.id) AS saved_ratings
       FROM activities WHERE owner_id=$1 AND id=$2`,
      [ownerId, activityId],
    );
    if (!result.rows.length)
      throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
    const a = await this.activityWithCriteria(ownerId, result.rows[0], tx);
    const roster = await this.roster(ownerId, a.courseId, tx);
    const saved = json<Record<string, unknown>[]>(result.rows[0].saved_grades, []);
    const byId = new Map(saved.map((r) => [str(r.student_id), r]));
    const savedRatings = json<Record<string, unknown>[]>(result.rows[0].saved_ratings, []);
    const levelsByStudent = new Map<string, Record<string, number>>();
    for (const rating of savedRatings) {
      const studentId = str(rating.student_id);
      const levels = levelsByStudent.get(studentId) ?? {};
      levels[str(rating.criterion_key)] = Number(rating.level_position);
      levelsByStudent.set(studentId, levels);
    }
    const rows: GradeRow[] = roster
      .filter((x) => x.active || byId.has(x.id))
      .map((x) => {
        const r = byId.get(x.id);
        const normalized = levelsByStudent.get(x.id);
        return {
          studentId: x.id,
          number: x.number,
          name: x.name,
          score: num(r?.score),
          criterionLevels:
            normalized && Object.keys(normalized).length
              ? normalized
              : json(r?.criterion_levels, null),
          comment: str(r?.comment),
        };
      });
    return { activity: a, rows };
  }
  async grades(ownerId: string, activityId: string): Promise<GradesView> {
    await this.ensureOwner(ownerId);
    const result = await this.gradesView(ownerId, activityId, this.db);
    if (!result.activity.activeForGrading)
      throw new AppError(
        409,
        'Esta actividad aún no está incluida en las calificaciones de este curso. Inclúyela en Actividades, en la columna «Uso por curso».',
        'ACTIVITY_NOT_ACTIVE_FOR_GRADING',
      );
    return result;
  }
  async indicatorUsage(ownerId: string): Promise<IndicatorUsageRecord[]> {
    await this.ensureOwner(ownerId);
    const activities = (
      await this.db.query(
        `SELECT a.id,a.shared_id,a.course_id,c.code AS course_code,a.period,a.title,a.max_points,a.indicator_points FROM activities a JOIN courses c ON c.id=a.course_id AND c.owner_id=a.owner_id WHERE a.owner_id=$1 ORDER BY a.period,a.activity_date,a.title,a.course_id`,
        [ownerId],
      )
    ).rows;
    const gradeRows = (
      await this.db.query(
        `SELECT activity_id,COUNT(*) FILTER (WHERE score IS NOT NULL)::integer AS graded_students,COUNT(*) FILTER (WHERE score IS NOT NULL OR (jsonb_typeof(criterion_levels)='object' AND criterion_levels<>'{}'::jsonb) OR comment<>'')::integer AS students_with_data FROM grades WHERE owner_id=$1 GROUP BY activity_id`,
        [ownerId],
      )
    ).rows;
    const rosterRows = (
      await this.db.query(
        `SELECT course_id,COUNT(*)::integer AS students_in_course FROM students WHERE owner_id=$1 AND active=true GROUP BY course_id`,
        [ownerId],
      )
    ).rows;
    const gradesByActivity = new Map(gradeRows.map((row) => [str(row.activity_id), row]));
    const rosterByCourse = new Map(
      rosterRows.map((row) => [str(row.course_id), Number(row.students_in_course) || 0]),
    );
    const records: IndicatorUsageRecord[] = [];
    for (const activity of activities) {
      const activityId = str(activity.id),
        sharedId = str(activity.shared_id),
        courseId = str(activity.course_id),
        grade = gradesByActivity.get(activityId);
      const allocations = json<ActivityIndicatorPoint[]>(activity.indicator_points, []);
      for (const allocation of allocations)
        records.push({
          indicatorId: allocation.indicatorId,
          code: allocation.code,
          label: allocation.label,
          competency: allocation.competency,
          assignmentId: sharedId || activityId,
          activityId,
          courseId,
          courseCode: str(activity.course_code),
          period: str(activity.period),
          title: str(activity.title),
          maxPoints: Number(activity.max_points) || 0,
          points: Number(allocation.points) || 0,
          studentsWithData: Number(grade?.students_with_data) || 0,
          gradedStudents: Number(grade?.graded_students) || 0,
          studentsInCourse: rosterByCourse.get(courseId) || 0,
        });
    }
    return records;
  }
  async saveGrades(ownerId: string, input: GradesInput): Promise<SaveReceipt> {
    const v = parse(gradesSchema, input);
    await this.ensureOwner(ownerId);
    return this.operation(
      ownerId,
      v.requestId,
      { operation: 'grades', ...v },
      async (tx, operationId) => {
        const locked = await tx.query(
          'SELECT id,revision FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE',
          [ownerId, v.activityId],
        );
        if (!locked.rows.length)
          throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
        if (Number(locked.rows[0].revision) !== v.revision)
          throw new AppError(
            409,
            'Las notas cambiaron desde otra pestaña. Recarga conservando tu borrador.',
            'REVISION_CONFLICT',
          );
        const before = await this.gradesView(ownerId, v.activityId, tx),
          a = before.activity;
        await this.assertCourseEditable(tx, ownerId, a.courseId, a.period);
        if (!a.activeForGrading)
          throw new AppError(
            409,
            'Esta actividad aún no está incluida en las calificaciones de este curso. Inclúyela en Actividades, en la columna «Uso por curso».',
            'ACTIVITY_NOT_ACTIVE_FOR_GRADING',
          );
        this.validateStudents(v.rows, await this.roster(ownerId, a.courseId, tx));
        const periodPlan = await this.planForPeriod(ownerId, a.period, tx);
        const reviewedSequence =
          (await this.curriculumSequence(ownerId, tx)) ?? periodPlan.sequence;
        if (a.scoringMode !== 'points' && !a.rubric.length)
          throw new AppError(
            409,
            a.scoringMode === 'rubric'
              ? 'La rúbrica todavía no está configurada. Define sus criterios antes de capturar calificaciones.'
              : 'El instrumento todavía no está configurado. Define sus criterios antes de capturar calificaciones.',
            'EVALUATION_NOT_CONFIGURED',
          );
        if (
          a.scoringMode === 'rubric' &&
          a.category !== 'notebook' &&
          a.category !== 'participation' &&
          reviewedSequence?.reviewed &&
          reviewedSequence.indicators.length &&
          !a.indicatorPoints.length
        )
          throw new AppError(
            409,
            'Esta actividad todavía no está distribuida por indicador. Configura la rúbrica antes de guardar calificaciones.',
            'EVALUATION_NOT_CONFIGURED',
          );
        const normalized = v.rows.map((r) => {
          let score = r.score;
          const levels = r.criterionLevels ?? null;
          if (a.scoringMode !== 'points') {
            if (levels) {
              for (const [criterionId, index] of Object.entries(levels)) {
                const criterion = a.rubric.find((item) => item.id === criterionId);
                if (!criterion)
                  throw new AppError(
                    400,
                    'La selección contiene un criterio que no pertenece a la rúbrica.',
                  );
                if (!Number.isInteger(index) || index < 0 || index >= criterion.levels.length)
                  throw new AppError(400, `El nivel elegido para “${criterion.label}” no existe.`);
              }
              if (Object.keys(levels).length === a.rubric.length) rubricScore(a.rubric, levels);
              score =
                Object.keys(levels).length === a.rubric.length
                  ? a.scoringMode === 'rubric' && a.indicatorPoints.length
                    ? allocatedRubricScore(a.rubric, levels, a.indicatorPoints)
                    : round((rubricScore(a.rubric, levels) / rubricMaximum(a.rubric)) * a.maxPoints)
                  : null;
            } else if (score !== null)
              throw new AppError(
                400,
                'Este instrumento necesita una selección para cada criterio.',
              );
          } else if (levels)
            throw new AppError(
              400,
              'La actividad utiliza puntos directos, no criterios por nivel.',
            );
          if (score !== null && score > a.maxPoints)
            throw new AppError(400, `La nota no puede superar ${a.maxPoints}.`);
          return { ...r, score, levels };
        });
        await tx.query(
          `INSERT INTO grades(owner_id,course_id,activity_id,student_id,score,criterion_levels,comment)
           SELECT $1,$2::uuid,$3::uuid,r.student_id,r.score,r.levels,r.comment
           FROM jsonb_to_recordset($4::jsonb) AS r(student_id uuid,score numeric,levels jsonb,comment text)
           ON CONFLICT(activity_id,student_id) DO UPDATE SET score=EXCLUDED.score,criterion_levels=EXCLUDED.criterion_levels,comment=EXCLUDED.comment,updated_at=now()`,
          [
            ownerId,
            a.courseId,
            a.id,
            JSON.stringify(
              normalized.map((r) => ({
                student_id: r.studentId,
                score: r.score,
                levels: r.levels,
                comment: r.comment ?? '',
              })),
            ),
          ],
        );
        await tx.query(
          'DELETE FROM grade_criterion_ratings WHERE owner_id=$1 AND activity_id=$2 AND student_id=ANY($3::uuid[])',
          [ownerId, a.id, normalized.map((r) => r.studentId)],
        );
        const ratings = normalized.flatMap((r) =>
          Object.entries(r.levels ?? {}).map(([criterionKey, index]) => {
            const level = a.rubric.find((item) => item.id === criterionKey)!.levels[index]!;
            return {
              student_id: r.studentId,
              criterion_key: criterionKey,
              level_position: index,
              level_label: level.label,
              points: level.points,
              descriptor: level.description ?? '',
            };
          }),
        );
        if (ratings.length)
          await tx.query(
            `INSERT INTO grade_criterion_ratings(owner_id,activity_id,student_id,criterion_key,level_position,level_label,points,descriptor)
             SELECT $1,$2::uuid,r.student_id,r.criterion_key,r.level_position,r.level_label,r.points,r.descriptor
             FROM jsonb_to_recordset($3::jsonb) AS r(student_id uuid,criterion_key text,level_position integer,level_label text,points numeric,descriptor text)`,
            [ownerId, a.id, JSON.stringify(ratings)],
          );
        const revision = v.revision + 1;
        await tx.query(
          'UPDATE activities SET revision=$3,evaluation_configured=true,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [ownerId, a.id, revision],
        );
        const after = await this.gradesView(ownerId, a.id, tx);
        await this.log(tx, ownerId, 'grades.saved', a.id, before, after);
        return {
          requestId: v.requestId,
          operationId,
          savedRows: v.rows.length,
          revision,
          entityId: a.id,
          replayed: false,
          savedAt: new Date().toISOString(),
        };
      },
    );
  }

  private async reviewRosterBatches(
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
      const course = await this.requireCourse(ownerId, batch.courseId, tx);
      const before = await this.roster(ownerId, batch.courseId, tx);
      const externalIds = new Set<string>(),
        incomingNumbers = new Set<number>();
      for (const row of batch.rows) {
        if (externalIds.has(row.externalId))
          throw new AppError(
            400,
            `La lista de ${str(course.code)} repite un identificador de estudiante.`,
          );
        if (incomingNumbers.has(row.number))
          throw new AppError(
            400,
            `La lista de ${str(course.code)} repite el número ${row.number}.`,
          );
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

  async previewRosterImport(ownerId: string, input: unknown) {
    const batches = parse(rosterBatchesSchema, input);
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
      const { reviews, conflicts } = await this.reviewRosterBatches(ownerId, batches, tx);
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

  async importRosters(ownerId: string, input: unknown) {
    const batches = parse(rosterBatchesSchema, input);
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
      const { reviews, conflicts } = await this.reviewRosterBatches(ownerId, batches, tx);
      if (conflicts.length)
        throw new AppError(409, conflicts[0].message, 'ROSTER_IDENTITY_CONFLICT');
      // Dos listas a la vez se cuentan una después de otra, para respetar el límite de la cuenta.
      await tx.query('SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE', [ownerId]);
      const studentsBefore = await this.activeStudentCount(ownerId, tx);
      const results = [];
      for (const review of reviews) {
        await this.assertCourseEditable(tx, ownerId, review.courseId);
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
        const after = await this.roster(ownerId, review.courseId, tx);
        await this.log(tx, ownerId, 'roster.imported', review.courseId, review.before, after);
        results.push({
          courseId: review.courseId,
          courseCode: review.courseCode,
          added: review.added,
          updated: review.updated,
          total: review.total,
          retained: review.retained,
        });
      }
      await this.assertStudentLimit(ownerId, tx, studentsBefore);
      return { courses: results, students: results.reduce((sum, item) => sum + item.total, 0) };
    });
  }

  async manageRoster(ownerId: string, input: unknown) {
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
    await this.ensureOwner(ownerId);
    return this.db.transaction(async (tx) => {
      await this.requireCourse(ownerId, value.courseId, tx);
      await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 FOR UPDATE', [
        ownerId,
        value.courseId,
      ]);
      const before = await this.roster(ownerId, value.courseId, tx);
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
        throw new AppError(
          400,
          'La administración debe conservar los mismos estudiantes del curso.',
        );
      if (new Set(value.rows.map((row) => row.number)).size !== value.rows.length)
        throw new AppError(400, 'Cada estudiante debe tener un lugar distinto.');
      await tx.query(
        `UPDATE students s SET name=r.name,number=r.number
         FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,name text,number integer)
         WHERE s.owner_id=$1 AND s.course_id=$2 AND s.id=r.id`,
        [ownerId, value.courseId, JSON.stringify(value.rows)],
      );
      const after = await this.roster(ownerId, value.courseId, tx);
      await this.log(tx, ownerId, 'roster.managed', value.courseId, before, after);
      return after;
    });
  }

  async importRoster(ownerId: string, courseId: string, rows: RosterRow[]) {
    await this.importRosters(ownerId, [{ courseId, rows }]);
    return this.roster(ownerId, courseId);
  }
  async periodSheet(ownerId: string, period: string, courseId: string) {
    await this.ensureOwner(ownerId);
    const closed = courseId
      ? (await readClosedRules(this.db, ownerId, parse(uid, courseId))).get(period)
      : undefined;
    const sheetPlan = closed?.sheet ?? (await readPeriodSheet(this.db, ownerId, period));
    let categories: {
      key: ActivityCategoryKey;
      label: string;
      weight: number;
      dailyMax: number | null;
      competency: CompetencyKey | null;
      group?: string;
      dailyWeights: EvaluationPlan['categories'][number]['dailyWeights'];
    }[] = [];
    let categoryWeights: Record<string, number> = {};
    try {
      const evaluationPlan = closed?.plan
        ? normalizedPlan(closed.plan)
        : await this.planForPeriod(ownerId, period);
      categories = evaluationPlan.categories.map(
        ({ key, label, weight, dailyMax, competency, group, dailyWeights }) => ({
          key,
          label,
          weight,
          dailyMax,
          competency,
          dailyWeights,
          ...(group ? { group } : {}),
        }),
      );
      categoryWeights = periodSheetWeights(evaluationPlan.categories);
    } catch (error) {
      if (
        !(error instanceof AppError && error.status === 404) ||
        sheetPlan.columns.some((column) => Boolean(column.category))
      )
        throw error;
    }
    if (!courseId) return { plan: sheetPlan, courseId, categories, rows: [] };
    await this.requireCourse(ownerId, courseId);
    const roster = await this.roster(ownerId, courseId);
    const grades = (
      await this.db.query(
        'SELECT student_id,column_id,score FROM period_scores WHERE owner_id=$1 AND period=$2 AND course_id=$3',
        [ownerId, period, courseId],
      )
    ).rows;
    return {
      plan: sheetPlan,
      courseId,
      categories,
      rows: roster.map((student) => ({
        student,
        result: periodSheetResult(
          sheetPlan,
          Object.fromEntries(
            grades
              .filter((row) => row.student_id === student.id)
              .map((row) => [str(row.column_id), num(row.score)]),
          ),
          categoryWeights,
        ),
      })),
    };
  }
  async savePeriodSheetPlan(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    const period =
      typeof input === 'object' && input !== null && 'period' in input
        ? String((input as { period: unknown }).period)
        : '';
    const courseId = uid.safeParse((input as { courseId?: unknown } | null)?.courseId).data;
    let categoryWeights: Record<string, number> = {};
    try {
      // Un curso recibido de otro docente se rige por las reglas que traía.
      const own = courseId && (await readClosedRules(this.db, ownerId, courseId)).get(period);
      const evaluationPlan =
        own && own.inherited && own.plan
          ? normalizedPlan(own.plan)
          : await this.planForPeriod(ownerId, period);
      categoryWeights = periodSheetWeights(evaluationPlan.categories);
    } catch (error) {
      if (!(error instanceof AppError && error.status === 404)) throw error;
    }
    return savePeriodSheetPlan(this.db, ownerId, input, categoryWeights);
  }
  async savePeriodSheetGrades(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    return savePeriodSheetGrades(this.db, ownerId, input);
  }

  async updatePlan(ownerId: string, input: EvaluationPlan): Promise<EvaluationPlan> {
    const parsed = parse(planSchema, input);
    input = {
      ...parsed,
      categories: parsed.categories.map((c) => ({
        ...c,
        competency: c.competency ?? defaultForCategory(c.key),
      })) as EvaluationPlan['categories'],
    };
    await this.ensureOwner(ownerId);
    if (
      !input ||
      !/^[\p{L}\p{N} _.-]{1,80}$/u.test(input.period) ||
      !Array.isArray(input.categories) ||
      input.categories.length !== 5 ||
      new Set(input.categories.map((c) => c.key)).size !== 5
    )
      throw new AppError(400, 'El plan requiere un período y sus cinco categorías.');
    requireDate(input.startDate);
    requireDate(input.endDate);
    if (input.startDate > input.endDate)
      throw new AppError(400, 'El período termina antes de empezar.');
    const keys = new Set(plan().categories.map((c) => c.key));
    let total = 0;
    for (const c of input.categories) {
      if (
        !keys.has(c.key) ||
        !c.label?.trim() ||
        !Number.isFinite(c.weight) ||
        c.weight < 0 ||
        c.weight > 100 ||
        (c.expectedRaw !== null && (!Number.isFinite(c.expectedRaw) || c.expectedRaw <= 0)) ||
        (c.dailyMax !== null &&
          (!Number.isFinite(c.dailyMax) || c.dailyMax <= 0 || c.dailyMax > 10000)) ||
        (c.targetSessions !== null && (!Number.isInteger(c.targetSessions) || c.targetSessions < 1))
      )
        throw new AppError(400, 'Revisa pesos, máximos y número de sesiones del plan.');
      if (c.key === 'participation' && c.dailyWeights) {
        const totalShare =
          c.dailyWeights.participation + c.dailyWeights.behavior + c.dailyWeights.discipline;
        if (round(totalShare) !== 100)
          throw new AppError(
            400,
            'La distribución diaria entre participación y comportamiento y disciplina debe sumar 100%.',
          );
      }
      total += c.weight;
    }
    if (round(total) !== 100) throw new AppError(400, 'Los pesos del período deben sumar 100.');
    if (input.status !== 'provisional' && input.status !== 'confirmed')
      throw new AppError(400, 'El estado del plan no es válido.');
    if (
      input.status === 'confirmed' &&
      input.categories.some((c) => c.dailyMax === null && c.expectedRaw === null)
    )
      throw new AppError(
        400,
        'Completa el máximo bruto previsto de cada categoría antes de confirmar el plan.',
      );
    if (
      input.status === 'confirmed' &&
      !input.categories.find((c) => c.key === 'participation')?.dailyWeights
    )
      throw new AppError(
        400,
        'Distribuye los 100% internos entre participación, comportamiento y disciplina antes de confirmar el plan.',
      );
    const categories: EvaluationPlan['categories'] = input.categories.map((c) => ({
      key: c.key,
      label: c.label.trim(),
      ...(c.group ? { group: c.group.trim() } : {}),
      weight: c.weight,
      expectedRaw: c.expectedRaw,
      dailyMax: c.dailyMax,
      targetSessions: c.targetSessions,
      competency: c.competency ?? defaultForCategory(c.key),
      ...(c.key === 'participation' ? { dailyWeights: c.dailyWeights ?? null } : {}),
    }));
    const clean: EvaluationPlan = normalizedPlan({
      period: input.period,
      startDate: input.startDate,
      endDate: input.endDate,
      status: input.status,
      categories,
      note: str(input.note).slice(0, 4000),
      ...(input.sequence ? { sequence: input.sequence } : {}),
    });
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT owner_id FROM workspaces WHERE owner_id=$1 FOR UPDATE', [ownerId]);
      const before = await this.currentPlan(ownerId, tx);
      const saved =
        clean.period !== before.period && clean.note === before.note
          ? {
              ...clean,
              note: `Copia de ${before.period}. Revisa fechas, pesos, máximos y clases previstas antes de registrar notas.`,
            }
          : clean;
      await tx.query('UPDATE evaluation_plans SET active=false WHERE owner_id=$1 AND active=true', [
        ownerId,
      ]);
      await tx.query(
        'INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,true) ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config,active=true,revision=evaluation_plans.revision+1',
        [ownerId, saved.period, JSON.stringify(saved)],
      );
      await this.log(tx, ownerId, 'plan.updated', saved.period, before, saved);
      return saved;
    });
  }

  async audit(ownerId: string): Promise<AuditEntry[]> {
    await this.ensureOwner(ownerId);
    return (
      await this.db.query(
        'SELECT id,operation,entity_id,created_at::text AS created_at,before_data,after_data FROM audit_entries WHERE owner_id=$1 ORDER BY created_at DESC,id DESC LIMIT 200',
        [ownerId],
      )
    ).rows.map((r) => ({
      id: str(r.id),
      operation: str(r.operation),
      entityId: str(r.entity_id),
      createdAt: str(r.created_at),
      before: json(r.before_data, null),
      after: json(r.after_data, null),
    }));
  }
  async exportData(ownerId: string) {
    await this.ensureOwner(ownerId);
    return this.db.transaction((tx) => exportWorkspace(tx, ownerId));
  }

  async report(
    ownerId: string,
    courseId: string,
    studentId: string,
    requestedPeriod?: string,
    options?: { includeBenchmark?: boolean },
  ): Promise<StudentReport> {
    await this.ensureOwner(ownerId);
    const c = await this.requireCourse(ownerId, courseId);
    const person = (await this.roster(ownerId, courseId)).find((s) => s.id === studentId);
    if (!person) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
    const livePlan = requestedPeriod
      ? await this.planForPeriod(ownerId, requestedPeriod)
      : await this.currentPlan(ownerId);
    // Un período cerrado se calcula siempre con las reglas de su cierre.
    const closed = (await readClosedRules(this.db, ownerId, courseId)).get(livePlan.period);
    const p = closed?.plan ? normalizedPlan(closed.plan) : livePlan;
    const sessions = (
      await this.db.query(studentSessions, [ownerId, courseId, studentId, p.startDate, p.endDate])
    ).rows;
    const withdrawal = await this.db.query(studentWithdrawal, [ownerId, courseId, studentId]);
    const withdrawnFrom = str(withdrawal.rows[0]?.date) || null;
    const effectiveSessions: Row[] = sessions.map((row) => ({
      ...row,
      status:
        withdrawnFrom && str(row.date) >= withdrawnFrom
          ? 'R'
          : ((row.status as AttendanceRow['status']) ?? null),
    }));
    const taught = effectiveSessions.filter((s) => Number(s.mark_count) > 0);
    // Rango de fechas que el docente eligió para la participación y la conducta del período.
    const dailyWindow = await this.dailyWindow(ownerId, courseId, p.period);
    const inDailyWindow = (date: string) =>
      (!dailyWindow.from || date >= dailyWindow.from) &&
      (!dailyWindow.to || date <= dailyWindow.to);
    const stats = {
      present: 0,
      absent: 0,
      late: 0,
      excused: 0,
      pending: 0,
      sessions: 0,
      percent: null as number | null,
    };
    for (const s of taught) {
      if (s.status === 'R') continue;
      stats.sessions++;
      if (s.status === 'P') stats.present++;
      else if (s.status === 'A') stats.absent++;
      else if (s.status === 'T') stats.late++;
      else if (s.status === 'E') stats.excused++;
      else stats.pending++;
    }
    const creditedAttendance = stats.present + stats.late - Math.floor(stats.late / 3);
    stats.percent =
      stats.sessions && stats.pending === 0
        ? round((creditedAttendance / stats.sessions) * 100)
        : null;
    const gradeRecords = (
      await this.db.query(studentGrades, [ownerId, courseId, studentId, p.period])
    ).rows;
    const sessionKeys = new Set(taught.map((s) => `${str(s.date)}:${Number(s.block)}`));
    const directEvaluation = await studentPeriodSheet(
      this.db,
      ownerId,
      p.period,
      studentId,
      periodSheetWeights(p.categories),
      closed?.sheet,
    );
    const isDimensionCapture = (column: { captureKey?: string }) =>
      column.captureKey === 'participation' || column.captureKey === 'discipline';
    const directCategories = new Set(
      directEvaluation?.columns.flatMap((column) =>
        column.category && !isDimensionCapture(column) ? [column.category] : [],
      ) ?? [],
    );
    const quickNotebookDirect = gradeRecords.some(
      (row) => str(row.category) === 'notebook' && Boolean(row.quick_capture),
    );
    const directParticipation =
      directEvaluation?.columns.filter(
        (column) => column.category === 'participation' && column.captureKey === 'participation',
      ) ?? [];
    const directDiscipline =
      directEvaluation?.columns.filter(
        (column) => column.category === 'participation' && column.captureKey === 'discipline',
      ) ?? [];
    const grades: StudentReport['grades'] = gradeRecords.map((r) => ({
      studentId,
      number: person.number,
      name: person.name,
      score: num(r.score),
      criterionLevels: json(r.criterion_levels, null),
      comment: str(r.comment),
      activityId: str(r.activity_id),
      title: str(r.title),
      date: str(r.date),
      category: r.category as Activity['category'],
      maxPoints: Number(r.max_points),
      included:
        r.category !== 'notebook' ||
        Boolean(r.quick_capture) ||
        (sessionKeys.has(`${str(r.date)}:${Number(r.block)}`) &&
          !(withdrawnFrom && str(r.date) >= withdrawnFrom)),
      countedInPeriod:
        (r.category !== 'notebook' ||
          Boolean(r.quick_capture) ||
          (sessionKeys.has(`${str(r.date)}:${Number(r.block)}`) &&
            !(withdrawnFrom && str(r.date) >= withdrawnFrom))) &&
        !(quickNotebookDirect && r.category === 'notebook' && !r.quick_capture) &&
        !directCategories.has(r.category as Activity['category']) &&
        !(r.category === 'participation' && directParticipation.length > 0),
      quickCapture: Boolean(r.quick_capture),
      rubric: json(r.rubric, []),
      indicatorPoints: json(r.indicator_points, []),
      scoringMode: r.scoring_mode as Activity['scoringMode'],
      competency:
        (str(r.competency) as CompetencyKey) ||
        (p.categories.find((cat) => cat.key === r.category)?.competency ??
          (r.category === 'extra' ? defaultForCategory('extra') : null)),
      specificCompetencyId: str(r.specific_competency_id) || null,
      sequenceCode: str(r.sequence_code),
      sequenceActivityId: str(r.sequence_activity_id) || null,
      sequencePlannedPeriod: str(r.sequence_planned_period) || null,
      evidence: str(r.evidence),
      instrument: str(r.instrument),
      purpose: str(r.activity_purpose),
    }));
    const bonusActivities = grades.filter((g) => g.category === 'extra');
    const directExtraColumns =
      directEvaluation?.columns.filter((column) => column.category === 'extra') ?? [];
    const directExtraPoints = directExtraColumns.reduce(
      (sum, column) => sum + (directEvaluation?.scores[column.id] ?? 0),
      0,
    );
    const directExtraPossible = directExtraColumns.reduce(
      (sum, column) => sum + column.maxPoints,
      0,
    );
    const bonusPoints = round(
      directCategories.has('extra')
        ? directExtraPoints
        : bonusActivities.reduce((sum, g) => sum + (g.score ?? 0), 0),
    );
    const bonusPossible = round(
      directCategories.has('extra')
        ? directExtraPossible
        : bonusActivities.reduce((sum, g) => sum + g.maxPoints, 0),
    );
    const categories: CategoryReport[] = p.categories.map((cat) => {
      const directColumns =
        directEvaluation?.columns.filter(
          (column) => column.category === cat.key && !isDimensionCapture(column),
        ) ?? [];
      if (directColumns.length) {
        const rawPossible = round(directColumns.reduce((sum, column) => sum + column.maxPoints, 0));
        const graded = directColumns.filter(
          (column) =>
            directEvaluation?.scores[column.id] !== null &&
            directEvaluation?.scores[column.id] !== undefined,
        ).length;
        const pending = directColumns.length - graded;
        const rawEarned = round(
          directColumns.reduce(
            (sum, column) => sum + (directEvaluation?.scores[column.id] ?? 0),
            0,
          ),
        );
        const points = graded ? rawEarned : null;
        const observedDenominator = round(
          directColumns
            .filter(
              (column) =>
                directEvaluation?.scores[column.id] !== null &&
                directEvaluation?.scores[column.id] !== undefined,
            )
            .reduce((sum, column) => sum + column.maxPoints, 0),
        );
        return {
          key: cat.key,
          label: cat.label,
          group: cat.group,
          weight: cat.weight,
          rawEarned,
          rawPossible,
          expectedRaw: cat.weight,
          graded,
          pending,
          denominator: cat.weight,
          points,
          observedDenominator,
          observedPercent: observedDenominator
            ? round((rawEarned / observedDenominator) * 100)
            : null,
          planIncomplete: rawPossible !== cat.weight,
          provisional: p.status !== 'confirmed' || pending > 0 || rawPossible !== cat.weight,
        };
      }
      if (cat.key === 'participation' && cat.dailyWeights) {
        const maximum = cat.dailyMax ?? 10;
        const sessionsForDaily = taught.filter(
          (item) => item.status !== 'R' && inDailyWindow(str(item.date)),
        );
        const rated = (
          key: 'participation' | 'behavior' | 'discipline',
          eligible: (status: AttendanceRow['status']) => boolean,
          absenceIsZero: boolean,
        ) => {
          const entries = sessionsForDaily.flatMap((session) => {
            const status = (session.status as AttendanceRow['status']) ?? null;
            if (status === 'R') return [];
            // Un aspecto que no se evaluó en esa clase no cuenta ni a favor ni en contra.
            if (((session.skipped_dimensions as string[] | null) ?? []).includes(key)) return [];
            if (absenceIsZero && (status === 'A' || status === 'E'))
              return [{ score: 0, max: num(session.participation_max) ?? maximum }];
            if (status !== null && !eligible(status)) return [];
            const score = num(session[key]),
              max =
                num(
                  session[
                    key === 'participation'
                      ? 'participation_max'
                      : key === 'behavior'
                        ? 'behavior_max'
                        : 'discipline_max'
                  ],
                ) ?? maximum;
            return [{ score, max }];
          });
          return {
            earned: round(entries.reduce((sum, entry) => sum + (entry.score ?? 0), 0)),
            possible: round(entries.reduce((sum, entry) => sum + entry.max, 0)),
            observed: round(
              entries.reduce((sum, entry) => sum + (entry.score === null ? 0 : entry.max), 0),
            ),
            graded: entries.filter((entry) => entry.score !== null).length,
            pending: entries.filter((entry) => entry.score === null).length,
          };
        };
        let participation = rated(
          'participation',
          (status) => status === 'P' || status === 'T',
          true,
        );
        const behavior = rated('behavior', (status) => status === 'P' || status === 'T', false);
        let discipline = rated('discipline', (status) => status === 'P' || status === 'T', false);
        const dimensionResult = (columns: typeof directParticipation) => {
          const gradedColumns = columns.filter(
            (column) =>
              directEvaluation?.scores[column.id] !== null &&
              directEvaluation?.scores[column.id] !== undefined,
          );
          return {
            earned: round(
              columns.reduce((sum, column) => sum + (directEvaluation?.scores[column.id] ?? 0), 0),
            ),
            possible: round(columns.reduce((sum, column) => sum + column.maxPoints, 0)),
            observed: round(gradedColumns.reduce((sum, column) => sum + column.maxPoints, 0)),
            graded: gradedColumns.length,
            pending: columns.length - gradedColumns.length,
          };
        };
        if (directParticipation.length) participation = dimensionResult(directParticipation);
        if (directDiscipline.length) discipline = dimensionResult(directDiscipline);
        const activities = directParticipation.length
          ? []
          : grades.filter((grade) => grade.category === 'participation' && grade.included);
        participation.earned = round(
          participation.earned + activities.reduce((sum, grade) => sum + (grade.score ?? 0), 0),
        );
        participation.possible = round(
          participation.possible + activities.reduce((sum, grade) => sum + grade.maxPoints, 0),
        );
        participation.observed = round(
          participation.observed +
            activities.reduce(
              (sum, grade) => sum + (grade.score === null ? 0 : grade.maxPoints),
              0,
            ),
        );
        participation.graded += activities.filter((grade) => grade.score !== null).length;
        participation.pending += activities.filter((grade) => grade.score === null).length;
        const shares = cat.dailyWeights;
        const sharePoints = {
          participation: (cat.weight * shares.participation) / 100,
          behavior: (cat.weight * shares.behavior) / 100,
          discipline: (cat.weight * shares.discipline) / 100,
        };
        const conduct = directDiscipline.length
          ? { earned: discipline.earned, possible: discipline.possible }
          : {
              earned: round(behavior.earned + discipline.earned),
              possible: round(behavior.possible + discipline.possible),
            };
        const pointFor = (earned: number, possible: number, share: number) =>
          possible ? round((share * earned) / possible) : 0;
        const dailyBreakdown = {
          participation: {
            percentage: shares.participation,
            rawEarned: participation.earned,
            rawPossible: participation.possible,
            points: pointFor(
              participation.earned,
              participation.possible,
              sharePoints.participation,
            ),
          },
          // Comportamiento y disciplina son un solo aspecto con la suma de sus porcentajes.
          // La nota directa de disciplina del período reemplaza toda la conducta diaria.
          behavior: {
            percentage: shares.behavior + shares.discipline,
            rawEarned: conduct.earned,
            rawPossible: conduct.possible,
            points: pointFor(
              conduct.earned,
              conduct.possible,
              sharePoints.behavior + sharePoints.discipline,
            ),
          },
          discipline: { percentage: 0, rawEarned: 0, rawPossible: 0, points: 0 },
        };
        const rawEarned = round(participation.earned + behavior.earned + discipline.earned),
          rawPossible = round(participation.possible + behavior.possible + discipline.possible),
          observed = round(participation.observed + behavior.observed + discipline.observed);
        const pending =
          (shares.participation > 0 ? participation.pending : 0) +
          (shares.behavior > 0 ? behavior.pending : 0) +
          (shares.discipline > 0 ? discipline.pending : 0);
        const graded =
          (shares.participation > 0 ? participation.graded : 0) +
          (shares.behavior > 0 ? behavior.graded : 0) +
          (shares.discipline > 0 ? discipline.graded : 0);
        const points = rawPossible
          ? round(
              dailyBreakdown.participation.points +
                dailyBreakdown.behavior.points +
                dailyBreakdown.discipline.points,
            )
          : null;
        const periodOpen = p.endDate >= this.today();
        return {
          key: cat.key,
          label: cat.label,
          group: cat.group,
          weight: cat.weight,
          rawEarned,
          rawPossible,
          expectedRaw: rawPossible,
          graded,
          pending,
          denominator: rawPossible,
          points,
          observedDenominator: observed,
          observedPercent: observed ? round((rawEarned / observed) * 100) : null,
          planIncomplete: !rawPossible,
          provisional: p.status !== 'confirmed' || !rawPossible || pending > 0 || periodOpen,
          dailyBreakdown,
        };
      }
      if (cat.key === 'participation' || cat.key === 'notebook') {
        const quickActivities =
          cat.key === 'notebook'
            ? grades.filter((g) => g.category === 'notebook' && g.quickCapture && g.countedInPeriod)
            : [];
        if (cat.key === 'notebook' && quickActivities.length) {
          const rawEarned = round(quickActivities.reduce((sum, g) => sum + (g.score ?? 0), 0)),
            rawPossible = round(quickActivities.reduce((sum, g) => sum + g.maxPoints, 0)),
            observed = round(
              quickActivities.reduce((sum, g) => sum + (g.score === null ? 0 : g.maxPoints), 0),
            ),
            pending = quickActivities.filter((g) => g.score === null).length;
          return {
            key: cat.key,
            label: cat.label,
            group: cat.group,
            weight: cat.weight,
            rawEarned,
            rawPossible,
            expectedRaw: cat.weight,
            graded: quickActivities.length - pending,
            pending,
            denominator: cat.weight,
            points: observed && rawPossible <= cat.weight ? rawEarned : null,
            observedDenominator: observed,
            observedPercent: observed ? round((rawEarned / observed) * 100) : null,
            planIncomplete: rawPossible !== cat.weight,
            provisional: p.status !== 'confirmed' || pending > 0 || rawPossible !== cat.weight,
          };
        }
        const max = cat.dailyMax ?? (cat.key === 'participation' ? 10 : 2);
        const dailySessions =
          cat.key === 'participation'
            ? taught.filter((s) => s.status !== 'A' && s.status !== 'E' && s.status !== 'R')
            : taught.filter((s) => s.status !== 'R');
        const scores = dailySessions.map((s) =>
          cat.key === 'participation'
            ? num(s.behavior)
            : (grades.find(
                (g) =>
                  g.category === 'notebook' &&
                  !g.quickCapture &&
                  g.date === str(s.date) &&
                  Number(gradeRecords.find((r) => r.activity_id === g.activityId)?.block) ===
                    Number(s.block),
              )?.score ?? null),
        );
        const maxima = dailySessions.map((row) =>
          cat.key === 'participation' ? (num(row.behavior_max) ?? max) : max,
        );
        const participationActivities =
          cat.key === 'participation'
            ? grades.filter((g) => g.category === 'participation' && g.included)
            : [];
        const dailyEarned = scores.reduce<number>((sum, v) => sum + (v ?? 0), 0),
          dailyPossible = maxima.reduce((sum, n) => sum + n, 0);
        const activityEarned =
            participationActivities.reduce((sum, g) => sum + (g.score ?? 0), 0) +
            quickActivities.reduce((sum, g) => sum + (g.score ?? 0), 0),
          activityPossible =
            participationActivities.reduce((sum, g) => sum + g.maxPoints, 0) +
            quickActivities.reduce((sum, g) => sum + g.maxPoints, 0);
        const rawEarned = round(dailyEarned + activityEarned),
          rawPossible = round(dailyPossible + activityPossible),
          target = cat.expectedRaw ?? round(dailyPossible + activityPossible);
        const observedDenominator = round(
          maxima.reduce((sum, m, i) => sum + (scores[i] === null ? 0 : m), 0) +
            participationActivities.reduce(
              (sum, g) => sum + (g.score === null ? 0 : g.maxPoints),
              0,
            ) +
            quickActivities.reduce((sum, g) => sum + (g.score === null ? 0 : g.maxPoints), 0),
        );
        const observed = observedDenominator;
        const graded =
          scores.filter((x) => x !== null).length +
          participationActivities.filter((g) => g.score !== null).length;
        const pending =
          scores.filter((x) => x === null).length +
          participationActivities.filter((g) => g.score === null).length;
        const noAllocation = cat.key === 'participation';
        return {
          key: cat.key,
          label: cat.label,
          group: cat.group,
          weight: cat.weight,
          rawEarned,
          rawPossible,
          expectedRaw: target,
          graded,
          pending,
          denominator: target,
          points: noAllocation
            ? null
            : observed && target && rawPossible <= target
              ? round((rawEarned / target) * cat.weight)
              : null,
          observedDenominator: observed,
          observedPercent: observed ? round((rawEarned / observed) * 100) : null,
          planIncomplete: !target || rawPossible !== target || noAllocation,
          provisional:
            p.status !== 'confirmed' ||
            !target ||
            pending > 0 ||
            rawPossible !== target ||
            noAllocation,
        };
      }
      const relevant = grades.filter((g) => g.category === cat.key),
        rawEarned = round(relevant.reduce((sum, g) => sum + (g.score ?? 0), 0)),
        rawPossible = round(relevant.reduce((sum, g) => sum + g.maxPoints, 0)),
        target = cat.expectedRaw ?? rawPossible;
      const observedDenominator = round(
        relevant.reduce((sum, g) => sum + (g.score === null ? 0 : g.maxPoints), 0),
      );
      return {
        key: cat.key,
        label: cat.label,
        group: cat.group,
        weight: cat.weight,
        rawEarned,
        rawPossible,
        expectedRaw: target,
        graded: relevant.filter((g) => g.score !== null).length,
        pending: relevant.filter((g) => g.score === null).length,
        denominator: target,
        points:
          observedDenominator && target && rawPossible <= target
            ? round((rawEarned / target) * cat.weight)
            : null,
        observedDenominator,
        observedPercent: observedDenominator
          ? round((rawEarned / observedDenominator) * 100)
          : null,
        planIncomplete: rawPossible !== target,
        provisional:
          p.status !== 'confirmed' ||
          relevant.some((g) => g.score === null) ||
          rawPossible !== target,
      };
    });
    const competencyValues = new Map<
      CompetencyKey,
      {
        points: number;
        possible: number;
        observedPossible: number;
        graded: number;
        pending: number;
      }
    >();
    const addCompetency = (
      key: CompetencyKey | null,
      points: number,
      possible: number,
      graded: number,
      pending: number,
    ) => {
      if (!key) return;
      const current = competencyValues.get(key) ?? {
        points: 0,
        possible: 0,
        observedPossible: 0,
        graded: 0,
        pending: 0,
      };
      current.points += points;
      current.possible += possible;
      if (graded > 0) current.observedPossible += possible;
      current.graded += graded;
      current.pending += pending;
      competencyValues.set(key, current);
    };
    for (const g of grades) {
      if (!g.included || g.countedInPeriod === false || g.category === 'notebook') continue;
      if (directCategories.has(g.category)) continue;
      if (g.indicatorPoints.length) {
        for (const allocation of g.indicatorPoints) {
          const ratio =
            g.scoringMode === 'rubric'
              ? indicatorRubricRatio(g.rubric, g.criterionLevels, allocation.indicatorId)
              : g.score === null
                ? null
                : g.score / g.maxPoints;
          addCompetency(
            allocation.competency,
            ratio === null ? 0 : round(ratio * allocation.points),
            allocation.points,
            ratio === null ? 0 : 1,
            ratio === null ? 1 : 0,
          );
        }
      } else if (g.rubric.length) {
        const maximum = g.rubric.reduce(
          (sum, criterion) =>
            sum +
            Math.max(...criterion.levels.map((level) => level.points)) * (criterion.weight ?? 1),
          0,
        );
        for (const criterion of g.rubric) {
          const weight = criterion.weight ?? 1;
          const criterionMaximum =
            Math.max(...criterion.levels.map((level) => level.points)) * weight;
          const levelIndex = g.criterionLevels?.[criterion.id];
          const validLevel =
            Number.isInteger(levelIndex) &&
            levelIndex! >= 0 &&
            levelIndex! < criterion.levels.length;
          const earned = validLevel ? criterion.levels[levelIndex!].points * weight : null;
          addCompetency(
            criterion.competency ?? g.competency,
            earned === null || !maximum ? 0 : (g.maxPoints * earned) / maximum,
            maximum ? (g.maxPoints * criterionMaximum) / maximum : 0,
            earned === null ? 0 : 1,
            earned === null ? 1 : 0,
          );
        }
      } else {
        addCompetency(
          g.competency,
          g.score ?? 0,
          g.maxPoints,
          g.score === null ? 0 : 1,
          g.score === null ? 1 : 0,
        );
      }
    }
    if (directEvaluation)
      for (const column of directEvaluation.columns) {
        if (!column.competency || !column.category || column.category === 'extra') continue;
        const score = directEvaluation.scores[column.id];
        if (column.captureKey === 'participation' || column.captureKey === 'discipline') {
          const participationPlan = p.categories.find(
            (category) => category.key === 'participation',
          );
          const share = participationPlan?.dailyWeights
            ? (participationPlan.weight * participationPlan.dailyWeights[column.captureKey]) / 100
            : 0;
          const ratio = score === null || score === undefined ? null : score / column.maxPoints;
          addCompetency(
            column.competency,
            ratio === null ? 0 : round(ratio * share),
            share,
            ratio === null ? 0 : 1,
            ratio === null ? 1 : 0,
          );
        } else
          addCompetency(
            column.competency,
            score ?? 0,
            column.maxPoints,
            score === null || score === undefined ? 0 : 1,
            score === null || score === undefined ? 1 : 0,
          );
      }
    const notebookCategory = p.categories.find((cat) => cat.key === 'notebook');
    if (!directCategories.has('notebook') && !quickNotebookDirect && notebookCategory?.competency)
      for (const s of taught) {
        const daily = grades.find(
          (g) =>
            g.category === 'notebook' &&
            g.date === str(s.date) &&
            Number(gradeRecords.find((r) => r.activity_id === g.activityId)?.block) ===
              Number(s.block),
        );
        addCompetency(
          notebookCategory.competency,
          daily?.score ?? 0,
          notebookCategory.dailyMax ?? 2,
          daily?.score === null || daily?.score === undefined ? 0 : 1,
          daily?.score === null || daily?.score === undefined ? 1 : 0,
        );
      }
    for (const grade of grades.filter(
      (item) => item.category === 'notebook' && item.quickCapture && item.countedInPeriod,
    ))
      addCompetency(
        grade.competency,
        grade.score ?? 0,
        grade.maxPoints,
        grade.score === null ? 0 : 1,
        grade.score === null ? 1 : 0,
      );
    const participationCategory = p.categories.find((cat) => cat.key === 'participation');
    if (!directCategories.has('participation') && participationCategory?.competency)
      for (const s of taught.filter(
        (item) => item.status !== 'A' && item.status !== 'E' && item.status !== 'R',
      )) {
        const behavior = num(s.behavior);
        addCompetency(
          participationCategory.competency,
          behavior ?? 0,
          num(s.behavior_max) ?? participationCategory.dailyMax ?? 10,
          behavior === null ? 0 : 1,
          behavior === null ? 1 : 0,
        );
      }
    const competencies: CompetencyScore[] = COMPETENCY_GROUPS.filter((group) =>
      competencyValues.has(group.key),
    ).map((group) => {
      const value = competencyValues.get(group.key)!;
      return {
        key: group.key,
        label: group.label,
        points: round(value.points),
        possible: round(value.possible),
        observedPossible: round(value.observedPossible),
        percentage: value.possible ? round((value.points / value.possible) * 100) : null,
        observedPercentage: value.observedPossible
          ? round((value.points / value.observedPossible) * 100)
          : null,
        graded: value.graded,
        pending: value.pending,
      };
    });
    const directEvaluationMode = directEvaluation
      ? directEvaluation.columns.some((column) => Boolean(column.category))
        ? 'combined'
        : 'exclusive'
      : undefined;
    const known = categories.filter((c) => c.points !== null);
    const complete =
      p.status === 'confirmed' &&
      categories.every((c) => !c.provisional && c.points !== null && c.pending === 0);
    const notices =
      directEvaluationMode === 'exclusive'
        ? [
            'El cuadro directo determina la nota del período; las actividades y valoraciones diarias se conservan aparte y no se suman otra vez.',
            'Los vacíos permanecen pendientes. La nota directa se completa cuando hay 100 puntos distribuidos y todas las columnas tienen nota.',
            'La captura diaria conserva asistencia, participación, comportamiento y disciplina en sus registros, aunque este cuadro sea la fuente de la nota final.',
          ]
        : directEvaluationMode === 'combined'
          ? [
              'Las columnas asignadas a una categoría entran directamente en esa parte de la matriz. Las actividades de esa misma categoría se conservan como evidencia, pero no se vuelven a sumar.',
              'Participación y Comportamiento y disciplina directas sustituyen su parte diaria dentro de los 15 puntos.',
              'Las columnas de cada categoría no pueden superar sus puntos disponibles; la distribución debe completar el máximo antes de cerrar la nota.',
              'Los puntos extra se suman aparte. Los campos vacíos siguen pendientes y un cero registrado sí cuenta como cero.',
            ]
          : [
              'Solo las sesiones del horario con marcas de asistencia cuentan como impartidas. Una fecha fuera del calendario no se convierte en ausencia ni en clase no impartida.',
              'El porcentaje usa las sesiones trabajadas; las excusas quedan registradas por separado, tres tardanzas equivalen a una ausencia y R se aplica desde la fecha de retiro.',
              'Participación obtiene cero cuando hay ausencia o excusa; comportamiento y disciplina no se valoran si el estudiante no asistió.',
              'El resumen por competencia suma puntos asignados a criterios; el cálculo de nota final por categoría sigue separado.',
              'Los puntos extra se suman aparte de las cinco categorías y no cambian sus máximos.',
              'La nota final permanece pendiente mientras falten actividades, calificaciones o sesiones previstas.',
              ...(grades.some((g) => !g.included && g.score !== null)
                ? [
                    'Hay notas de libreta conservadas en fechas sin clase impartida; no se incluyen en el cálculo diario.',
                  ]
                : []),
            ];
    const parts = await readCoursePeriodParts(this.db, ownerId, courseId, p.period, studentId);
    const result: StudentReport = {
      ...(parts ? { parts } : {}),
      student: person,
      course: { id: str(c.id), code: str(c.code), name: str(c.name) },
      plan: p,
      attendance: stats,
      categories,
      competencies,
      ...(directEvaluation ? { directEvaluation, directEvaluationMode } : {}),
      bonusPoints: parts || directEvaluationMode === 'exclusive' ? 0 : bonusPoints,
      bonusPossible: parts || directEvaluationMode === 'exclusive' ? 0 : bonusPossible,
      total: parts
        ? parts.every((part) => part.points !== null)
          ? recordedPartsTotal(parts)
          : null
        : directEvaluationMode === 'exclusive'
          ? (directEvaluation?.total ?? null)
          : complete
            ? round(categories.reduce((sum, c) => sum + (c.points ?? 0), 0) + bonusPoints)
            : null,
      provisionalTotal: parts
        ? recordedPartsTotal(parts)
        : directEvaluationMode === 'exclusive'
          ? (directEvaluation?.accumulated ?? null)
          : known.length
            ? round(known.reduce((sum, c) => sum + (c.points ?? 0), 0) + bonusPoints)
            : bonusPoints
              ? bonusPoints
              : null,
      grades,
      dailyWindow,
      timeline: effectiveSessions.map((s) => ({
        inDailyWindow: inDailyWindow(str(s.date)),
        skipped: (s.skipped_dimensions as string[] | null) ?? [],
        date: str(s.date),
        block: Number(s.block),
        status: (s.status as AttendanceRow['status']) ?? null,
        behavior: s.status === 'A' || s.status === 'E' || s.status === 'R' ? null : num(s.behavior),
        discipline:
          s.status === 'A' || s.status === 'E' || s.status === 'R' ? null : num(s.discipline),
        participation:
          s.status === 'A' || s.status === 'E' ? 0 : s.status === 'R' ? null : num(s.participation),
        dailyAssessmentRequired: Boolean(s.daily_assessment_required),
        comment: str(s.comment),
        sessionStatus: sessionStatus(
          str(s.date),
          Number(s.mark_count) ? ['P'] : [],
          this.today(),
          Boolean(s.scheduled),
        ),
      })),
      notices: parts
        ? [
            ...notices,
            'La nota oficial de este curso se obtiene de cuatro partes de 25 puntos; las categorías anteriores quedan como respaldo.',
          ]
        : notices,
    };
    const evalProfile =
      closed?.profile ?? (await this.courseEvaluationProfileConfig(ownerId, courseId));
    const finalReport: StudentReport = {
      ...result,
      ...(closed?.profile ? { profileApplies: profileChangesGrade(closed.profile) } : {}),
      profileGrade: profileGrade(
        evalProfile,
        result,
        await this.specificCompetencies(ownerId, this.db, courseId),
      ),
    };
    if (options?.includeBenchmark) {
      const students = await this.roster(ownerId, courseId);
      const reader = this.forStudents(students);
      const allReports: StudentReport[] = [];
      for (const student of students) {
        if (student.id === studentId) {
          allReports.push(finalReport);
        } else {
          allReports.push(await reader.report(ownerId, courseId, student.id, p.period));
        }
      }
      finalReport.courseBenchmark = computeCourseBenchmark(
        allReports,
        profileChangesGrade(evalProfile),
      );
    }
    return finalReport;
  }

  async studentFollowups(
    ownerId: string,
    courseId: string,
    studentId: string,
  ): Promise<StudentFollowup[]> {
    await this.ensureOwner(ownerId);
    await this.requireCourse(ownerId, courseId);
    const person = (await this.roster(ownerId, courseId)).find((s) => s.id === studentId);
    if (!person) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
    const rows = (await this.db.query(followupsOfStudent, [ownerId, courseId, studentId])).rows;
    return rows.map(followupFromRow);
  }

  async saveStudentFollowup(ownerId: string, input: unknown): Promise<StudentFollowup> {
    await this.ensureOwner(ownerId);
    const parsed = parse(followupSaveSchema, input);
    await this.requireCourse(ownerId, parsed.courseId);
    const person = (await this.roster(ownerId, parsed.courseId)).find(
      (s) => s.id === parsed.studentId,
    );
    if (!person) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
    requireDate(parsed.entryDate);
    return this.db.transaction(async (tx) => {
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
        await this.log(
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
      await this.log(tx, ownerId, 'student-followup.created', inserted.id, null, inserted);
      return inserted;
    });
  }

  async deleteStudentFollowup(
    ownerId: string,
    id: unknown,
  ): Promise<{ deleted: true; id: string }> {
    await this.ensureOwner(ownerId);
    const parsedId = parse(uid, id);
    return this.db.transaction(async (tx) => {
      const removed = (
        await tx.query(
          `DELETE FROM student_followups WHERE id=$1 AND owner_id=$2 RETURNING ${followupFields}`,
          [parsedId, ownerId],
        )
      ).rows[0];
      if (!removed) {
        throw new AppError(404, 'No se encontró la anotación que intentas eliminar.', 'NOT_FOUND');
      }
      await this.log(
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

  async courseExecutiveReport(
    ownerId: string,
    courseId: string,
    requestedPeriod?: string,
  ): Promise<CourseExecutiveReport> {
    await this.ensureOwner(ownerId);
    const course = await this.requireCourse(ownerId, courseId);
    const students = await this.roster(ownerId, courseId);
    const [plans, currentPlan, evalProfile, registerSummary, followupCounts] = await Promise.all([
      this.coursePlans(ownerId, courseId),
      this.currentPlan(ownerId),
      this.courseEvaluationProfileConfig(ownerId, courseId),
      this.registerSummary(ownerId, courseId),
      this.db
        .query<{ student_id: string; count: string }>(
          `SELECT student_id, count(*)::text AS count
             FROM student_followups
             WHERE owner_id=$1 AND course_id=$2 AND visibility IN ('direccion','todos')
             GROUP BY student_id`,
          [ownerId, courseId],
        )
        .catch(() => ({ rows: [] as { student_id: string; count: string }[], rowCount: 0 })),
    ]);
    const availablePeriods = plans.map((item) => item.period);
    const selectedPeriod =
      requestedPeriod === 'ANUAL'
        ? 'ANUAL'
        : requestedPeriod && availablePeriods.includes(requestedPeriod)
          ? requestedPeriod
          : currentPlan.period;

    const useProfileGrade = profileChangesGrade(evalProfile);
    const passingScore = evalProfile.scale.passingScore;
    const dirFollowups = new Map(
      followupCounts.rows.map((row) => [str(row.student_id), Number(row.count)] as const),
    );

    // Load reports per period so longitudinal trends and P1-P4 matrix are exact.
    const reader = this.forStudents(students);
    const reportsByPeriod = new Map<string, StudentReport[]>();
    for (const p of plans) {
      const list: StudentReport[] = [];
      for (const student of students) {
        list.push(await reader.report(ownerId, courseId, student.id, p.period));
      }
      reportsByPeriod.set(p.period, list);
    }

    const avgNumbers = (values: number[]) =>
      values.length ? round(values.reduce((sum, item) => sum + item, 0) / values.length) : null;

    const periodTrends: CourseExecutiveReport['periodTrends'] = plans.map((p) => {
      const list = (reportsByPeriod.get(p.period) ?? []).filter((item) => item.student.active);
      // Solo notas cerradas: los puntos acumulados de un período abierto no son una nota.
      const scores = list
        .map((item) => closedPeriodScore(item, useProfileGrade))
        .filter((value): value is number => value !== null);
      const att = list
        .map((item) => item.attendance.percent)
        .filter((value): value is number => value !== null);
      const passing = scores.filter((value) => value >= passingScore).length;
      return {
        period: p.period,
        averageGrade: avgNumbers(scores),
        passingRate: scores.length ? round((passing / scores.length) * 100) : null,
        averageAttendance: avgNumbers(att),
      };
    });

    const selectedPeriodIndex = availablePeriods.indexOf(selectedPeriod);
    const previousPeriodKey =
      selectedPeriodIndex > 0 ? availablePeriods[selectedPeriodIndex - 1] : undefined;

    const studentRows: CourseExecutiveReport['students'] = students.map((student) => {
      const periodGrades: Record<string, number | null> = {};
      const closedGrades: Record<string, number | null> = {};
      const studentPeriodReports: StudentReport[] = [];
      for (const p of plans) {
        const rep = (reportsByPeriod.get(p.period) ?? []).find(
          (item) => item.student.id === student.id,
        );
        if (rep) {
          studentPeriodReports.push(rep);
          periodGrades[p.period] = numericPeriodScore(rep, useProfileGrade);
          closedGrades[p.period] = closedPeriodScore(rep, useProfileGrade);
        } else {
          periodGrades[p.period] = null;
          closedGrades[p.period] = null;
        }
      }
      const scoredValues = Object.values(closedGrades).filter(
        (value): value is number => value !== null,
      );
      const finalAverage = avgNumbers(scoredValues);

      if (selectedPeriod === 'ANUAL') {
        const attendanceVals = studentPeriodReports
          .map((item) => item.attendance.percent)
          .filter((value): value is number => value !== null);
        const absences = studentPeriodReports.reduce(
          (sum, item) => sum + item.attendance.absent,
          0,
        );
        const tardies = studentPeriodReports.reduce((sum, item) => sum + item.attendance.late, 0);
        const gradedActivitiesCount = studentPeriodReports.reduce(
          (sum, item) => sum + item.grades.filter((g) => g.score !== null).length,
          0,
        );
        const totalActivitiesCount = studentPeriodReports.reduce(
          (sum, item) => sum + item.grades.filter((g) => g.included).length,
          0,
        );
        const attAvg = avgNumbers(attendanceVals);
        let riskLevel: StudentRiskLevel = 'en_ruta';
        const riskReasons: string[] = [];
        if (finalAverage !== null && finalAverage < passingScore) {
          riskLevel = 'apoyo_prioritario';
          riskReasons.push(
            `Promedio anual (${finalAverage}) por debajo del mínimo (${passingScore}).`,
          );
        } else if (finalAverage !== null && finalAverage < passingScore + 5) {
          riskLevel = 'atencion';
          riskReasons.push(`Promedio anual en zona límite (${finalAverage}).`);
        }
        if (attAvg !== null && attAvg < 80) {
          riskLevel = 'apoyo_prioritario';
          riskReasons.push(`Asistencia anual crítica (${attAvg} %).`);
        } else if (attAvg !== null && attAvg < 85) {
          if (riskLevel === 'en_ruta') riskLevel = 'atencion';
          riskReasons.push(`Asistencia anual en seguimiento (${attAvg} %).`);
        }
        if (tardies >= 6) {
          if (riskLevel === 'en_ruta') riskLevel = 'atencion';
          riskReasons.push(`${tardies} tardanzas acumuladas en el año.`);
        }
        return {
          student,
          periodGrades,
          selectedGrade: finalAverage,
          selectedGradeLabel: finalAverage === null ? 'Pendiente' : `${finalAverage} / 100`,
          finalAverage,
          attendancePercent: attAvg,
          absences,
          tardies,
          gradedActivities: gradedActivitiesCount,
          totalActivities: totalActivitiesCount,
          riskLevel,
          riskReasons,
          directionFollowups: dirFollowups.get(student.id) ?? 0,
        };
      }

      const activeRep = (reportsByPeriod.get(selectedPeriod) ?? []).find(
        (item) => item.student.id === student.id,
      );
      const prevScore = previousPeriodKey ? (closedGrades[previousPeriodKey] ?? null) : null;
      const gradeSummary = activeRep ? periodGrade(activeRep, useProfileGrade) : null;
      const risk = activeRep
        ? studentRiskAssessment(activeRep, {
            passingScore,
            useProfileGrade,
            previousPeriodScore: prevScore,
          })
        : { level: 'en_ruta' as StudentRiskLevel, reasons: [] as string[] };
      return {
        student,
        periodGrades,
        selectedGrade: activeRep ? closedPeriodScore(activeRep, useProfileGrade) : null,
        selectedGradeLabel: !gradeSummary
          ? 'Pendiente'
          : gradeSummary.inProgress && gradeSummary.value !== 'Pendiente'
            ? `${gradeSummary.value} (en curso)`
            : gradeSummary.value,
        finalAverage,
        attendancePercent: activeRep?.attendance.percent ?? null,
        absences: activeRep?.attendance.absent ?? 0,
        tardies: activeRep?.attendance.late ?? 0,
        gradedActivities: activeRep ? activeRep.grades.filter((g) => g.score !== null).length : 0,
        totalActivities: activeRep ? activeRep.grades.filter((g) => g.included).length : 0,
        riskLevel: risk.level,
        riskReasons: risk.reasons,
        directionFollowups: dirFollowups.get(student.id) ?? 0,
      };
    });

    const activeRows = studentRows.filter((row) => row.student.active);
    const scoredActive = activeRows
      .map((row) => row.selectedGrade)
      .filter((value): value is number => value !== null);
    const attendanceActive = activeRows
      .map((row) => row.attendancePercent)
      .filter((value): value is number => value !== null);

    const passingCount = scoredActive.filter((value) => value >= passingScore).length;
    const failingCount = scoredActive.filter((value) => value < passingScore).length;
    const pendingCount = activeRows.length - scoredActive.length;

    const gradeDistribution: CourseExecutiveReport['gradeDistribution'] = [
      {
        bucket: `<${passingScore}`,
        label: `Menor a ${passingScore}`,
        count: scoredActive.filter((value) => value < passingScore).length,
        color: '#c9564b',
      },
      {
        bucket: `${passingScore}-79`,
        label: `${passingScore}–79`,
        count: scoredActive.filter((value) => value >= passingScore && value < 80).length,
        color: '#c68b2c',
      },
      {
        bucket: '80-89',
        label: '80–89',
        count: scoredActive.filter((value) => value >= 80 && value < 90).length,
        color: '#3977b7',
      },
      {
        bucket: '90-100',
        label: '90–100',
        count: scoredActive.filter((value) => value >= 90).length,
        color: '#17776d',
      },
    ];

    const compSourceReports =
      selectedPeriod === 'ANUAL'
        ? [...reportsByPeriod.values()].flat().filter((item) => item.student.active)
        : (reportsByPeriod.get(selectedPeriod) ?? []).filter((item) => item.student.active);
    const compStats = new Map<
      CompetencyKey,
      { label: string; values: number[]; students: Set<string> }
    >();
    for (const rep of compSourceReports) {
      for (const comp of rep.competencies) {
        const entry = compStats.get(comp.key) ?? {
          label: comp.label,
          values: [],
          students: new Set<string>(),
        };
        if (comp.percentage !== null) {
          entry.values.push(comp.percentage);
          entry.students.add(rep.student.id);
        }
        compStats.set(comp.key, entry);
      }
    }
    const competencyAverages: CourseExecutiveReport['competencyAverages'] =
      COMPETENCY_GROUPS.filter((group) => compStats.has(group.key)).map((group) => {
        const item = compStats.get(group.key)!;
        return {
          key: group.key,
          label: item.label,
          averagePercentage: avgNumbers(item.values),
          evaluatedStudents: item.students.size,
        };
      });

    return {
      course: { id: str(course.id), code: str(course.code), name: str(course.name) },
      period: selectedPeriod,
      availablePeriods,
      passingScore,
      summary: {
        totalStudents: students.length,
        activeStudents: activeRows.length,
        inactiveStudents: students.length - activeRows.length,
        averageGrade: avgNumbers(scoredActive),
        passingCount,
        failingCount,
        pendingCount,
        passingRate: scoredActive.length ? round((passingCount / scoredActive.length) * 100) : null,
        averageAttendance: avgNumbers(attendanceActive),
        taughtSessions: registerSummary.totals.taught,
        scheduledSessions: registerSummary.totals.scheduled,
        atRiskCount: activeRows.filter((row) => row.riskLevel === 'apoyo_prioritario').length,
        attentionCount: activeRows.filter((row) => row.riskLevel === 'atencion').length,
        onTrackCount: activeRows.filter(
          (row) => row.riskLevel === 'en_ruta' && riskStatus(row) !== 'Sin datos',
        ).length,
      },
      gradeDistribution,
      competencyAverages,
      periodTrends,
      students: studentRows,
      generatedAt: this.today(),
    };
  }

  /**
   * Lo que llevan los boletines de un curso, leído una sola vez para toda la lista. Con `studentId`
   * devuelve solo el de ese estudiante. El boletín es de un período; si se pide el año completo se
   * usa el período activo, porque su evolución ya incluye los demás.
   */
  async familyReports(
    ownerId: string,
    courseId: string,
    options: { period?: string; studentId?: string } = {},
  ): Promise<CourseFamilyReports> {
    await this.ensureOwner(ownerId);
    const course = await this.requireCourse(ownerId, courseId);
    const roster = await this.roster(ownerId, courseId);
    const students = options.studentId
      ? roster.filter((item) => item.id === options.studentId)
      : roster.filter((item) => item.active);
    if (options.studentId && !students.length)
      throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
    const [current, plans, teacherProfile, courseProfile] = await Promise.all([
      this.currentPlan(ownerId),
      this.coursePlans(ownerId, courseId),
      this.teacherProfile(ownerId),
      this.courseEvaluationProfileConfig(ownerId, courseId),
    ]);
    const period = options.period && options.period !== 'ANUAL' ? options.period : current.period;
    if (!plans.some((item) => item.period === period))
      throw new AppError(404, `No hay un plan guardado para ${period}.`, 'NOT_FOUND');
    // Las mismas reglas que la ficha del estudiante y el informe a dirección: las del curso.
    const useProfileGrade = profileChangesGrade(courseProfile);
    const reader = this.forStudents(students);
    const reports: CourseFamilyReports['reports'] = [];
    for (const student of students) {
      const periodEvolution = [];
      let selected: StudentReport | undefined;
      for (const item of plans) {
        const report = await reader.report(ownerId, courseId, student.id, item.period);
        if (item.period === period) selected = report;
        periodEvolution.push({
          period: item.period,
          score: numericPeriodScore(report, useProfileGrade),
          attendance: report.attendance.percent,
        });
      }
      reports.push({
        report: selected!,
        periodEvolution,
        followups: await reader.studentFollowups(ownerId, courseId, student.id),
      });
    }
    return {
      course: { id: str(course.id), code: str(course.code), name: str(course.name) },
      period,
      teacherProfile,
      useProfileGrade,
      passingScore: courseProfile.scale.passingScore,
      reports,
    };
  }

  /** Qué competencias e indicadores conviene volver a enseñar en un período, y quién lo necesita. */
  async courseInsights(ownerId: string, courseId: string, period: string) {
    const annualSummary = await this.annualRecovery(ownerId, courseId);
    const [evidence, attendance, followups, timetable, competencies, students] = await Promise.all([
      this.courseEvidence(ownerId, courseId),
      this.courseAttendance(ownerId, courseId),
      this.allFollowups(ownerId, courseId),
      this.teacherTimetable(ownerId),
      this.specificCompetencies(ownerId, this.db, courseId),
      this.roster(ownerId, courseId),
    ]);
    const range = attendance.periods.find((item) => item.period === period);
    if (!range) throw new AppError(404, `No hay un plan guardado para ${period}.`, 'NOT_FOUND');
    const inPeriod = (date: string) => date >= range.startDate && date <= range.endDate;
    return computeReteachingAnalytics({
      course: {
        ...annualSummary.course,
        educationLevel: annualSummary.course.educationLevel ?? null,
        subject: annualSummary.course.subject ?? '',
        students,
      },
      period,
      ...evidence,
      specificCompetencies: competencies,
      annualSummary,
      attendanceRecords: attendance.records.filter((item) => inPeriod(item.date)),
      followups: followups.filter((item) => inPeriod(item.entryDate)),
      blockTimes: timetable.blockTimes,
    });
  }

  /** El informe de cada estudiante del curso en esos períodos, en orden de lista. */
  async periodReports(ownerId: string, courseId: string, periods: string[]) {
    const students = await this.roster(ownerId, courseId);
    const reader = this.forStudents(students);
    const result = new Map<string, StudentReport[]>();
    for (const period of periods) {
      const reports: StudentReport[] = [];
      for (const student of students)
        reports.push(await reader.report(ownerId, courseId, student.id, period));
      result.set(period, reports);
    }
    return result;
  }

  /** Lo que lleva el cuadernillo de evidencias de un período; con ANUAL, de todos los trabajados. */
  async evidenceBooklet(
    ownerId: string,
    courseId: string,
    requested: string,
  ): Promise<EvidenceBooklet> {
    const { activities } = await this.courseEvidence(ownerId, courseId);
    const [course, plans, teacherProfile, profile, competencies, followups] = await Promise.all([
      this.db.query('SELECT code,name,subject FROM courses WHERE owner_id=$1 AND id=$2', [
        ownerId,
        courseId,
      ]),
      this.coursePlans(ownerId, courseId),
      this.teacherProfile(ownerId),
      this.courseEvaluationProfileConfig(ownerId, courseId),
      this.specificCompetencies(ownerId, this.db, courseId),
      this.allFollowups(ownerId, courseId),
    ]);
    const selected = plans.filter((plan) =>
      requested === 'ANUAL'
        ? activities.some((activity) => activity.period === plan.period)
        : plan.period === requested,
    );
    if (!selected.length)
      throw new AppError(
        404,
        requested === 'ANUAL'
          ? 'Este curso todavía no tiene actividades.'
          : `No hay un plan guardado para ${requested}.`,
        'NOT_FOUND',
      );
    const reports = await this.periodReports(
      ownerId,
      courseId,
      selected.map((plan) => plan.period),
    );
    const row = course.rows[0]!;
    return {
      course: { code: str(row.code), name: str(row.name), subject: str(row.subject) },
      schoolYear: yearForWorkspace(ownerId),
      teacherProfile,
      passingScore: profile.scale.passingScore,
      useProfileGrade: profileChangesGrade(profile),
      competencies,
      periods: selected.map(({ period, startDate, endDate }) => ({
        period,
        startDate,
        endDate,
        activities: activities.filter((activity) => activity.period === period),
        reports: reports.get(period)!,
        followups: followups.filter(
          (item) => item.entryDate >= startDate && item.entryDate <= endDate,
        ),
      })),
    };
  }

  /** Las actividades de un curso con todas sus notas, leídas de una vez. */
  async courseEvidence(ownerId: string, courseId: string): Promise<CourseEvidence> {
    await this.ensureOwner(ownerId);
    await this.requireCourse(ownerId, courseId);
    const [roster, activityRows, gradeRows, ratingRows] = await Promise.all([
      this.roster(ownerId, courseId),
      this.db.query(
        `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND course_id=$2 ORDER BY period,activity_date,title,id`,
        [ownerId, courseId],
      ),
      this.db.query(
        'SELECT activity_id,student_id,score,criterion_levels,comment FROM grades WHERE owner_id=$1 AND course_id=$2',
        [ownerId, courseId],
      ),
      this.db.query(
        `SELECT r.activity_id,r.student_id,jsonb_object_agg(r.criterion_key,r.level_position) AS levels
         FROM grade_criterion_ratings r JOIN activities a ON a.id=r.activity_id AND a.owner_id=r.owner_id
         WHERE r.owner_id=$1 AND a.course_id=$2 GROUP BY r.activity_id,r.student_id`,
        [ownerId, courseId],
      ),
    ]);
    const key = (row: Row) => `${str(row.activity_id)}:${str(row.student_id)}`;
    const saved = new Map(gradeRows.rows.map((row) => [key(row), row]));
    const levels = new Map(ratingRows.rows.map((row) => [key(row), row.levels]));
    const activities = await this.activitiesWithCriteria(ownerId, activityRows.rows);
    return {
      activities,
      gradesByActivity: Object.fromEntries(
        activities.map((item) => [
          item.id,
          roster
            .filter((person) => person.active || saved.has(`${item.id}:${person.id}`))
            .map((person): GradeRow => {
              const row = saved.get(`${item.id}:${person.id}`);
              return {
                studentId: person.id,
                number: person.number,
                name: person.name,
                score: num(row?.score),
                criterionLevels: json(
                  levels.get(`${item.id}:${person.id}`) ?? row?.criterion_levels,
                  null,
                ),
                comment: str(row?.comment),
              };
            }),
        ]),
      ),
    };
  }

  /**
   * Marcas de cada estudiante por período, en orden de fecha. El período de una clase lo dan las
   * fechas con las que se calcula ese curso.
   */
  async courseAttendance(ownerId: string, courseId: string): Promise<CourseAttendance> {
    await this.ensureOwner(ownerId);
    await this.requireCourse(ownerId, courseId);
    const [plans, marks] = await Promise.all([
      this.coursePlans(ownerId, courseId),
      this.db.query(
        `SELECT s.session_date::text AS date,s.block,a.student_id,
           CASE WHEN w.date IS NOT NULL AND s.session_date>=w.date THEN 'R' ELSE a.status END AS status,
           a.behavior,a.behavior_max,a.participation,a.participation_max,a.comment
         FROM attendance a JOIN class_sessions s ON s.id=a.session_id AND s.owner_id=a.owner_id
         LEFT JOIN (SELECT x.student_id,min(y.session_date) AS date FROM attendance x JOIN class_sessions y ON y.id=x.session_id AND y.owner_id=x.owner_id
           WHERE x.owner_id=$1 AND x.course_id=$2 AND x.status='R' GROUP BY x.student_id) w ON w.student_id=a.student_id
         WHERE a.owner_id=$1 AND a.course_id=$2 ORDER BY s.session_date,s.block,a.student_id`,
        [ownerId, courseId],
      ),
    ]);
    const records = marks.rows.map((row) => ({
      studentId: str(row.student_id),
      date: str(row.date),
      block: Number(row.block),
      status: (row.status ?? null) as AttendanceMark,
      behavior: num(row.behavior),
      behaviorMax: Number(row.behavior_max),
      participation: num(row.participation),
      participationMax: Number(row.participation_max),
      comment: str(row.comment),
    }));
    // Una clase cuenta como impartida cuando alguien tiene una marca que no sea retiro.
    const slot = (item: { date: string; block: number }) => `${item.date}:${item.block}`;
    const taught = new Set(
      records.filter((item) => item.status && item.status !== 'R').map((item) => slot(item)),
    );
    return {
      periods: plans.map(({ period, startDate, endDate }) => ({ period, startDate, endDate })),
      records: records.filter((item) => taught.has(slot(item))),
    };
  }

  /** Un estudiante en todas las listas del docente: notas por período, asistencia y bitácora. */
  async studentAcrossCourses(
    ownerId: string,
    courseId: string,
    studentId: string,
    requestedPeriod?: string,
  ): Promise<StudentAcrossCourses> {
    await this.ensureOwner(ownerId);
    await this.requireCourse(ownerId, courseId);
    const rows = (
      await this.db.query(
        `SELECT s.id,s.course_id,s.external_id,s.number,s.name,s.active,c.code,c.name AS course_name,c.subject,c.archived
         FROM students s JOIN courses c ON c.id=s.course_id AND c.owner_id=s.owner_id
         WHERE s.owner_id=$1 ORDER BY c.code,s.number,s.id`,
        [ownerId],
      )
    ).rows;
    const courses = new Map<
      string,
      StudentAcrossCourses['courses'][number]['course'] & { students: Student[] }
    >();
    for (const row of rows) {
      const id = str(row.course_id);
      if (!courses.has(id))
        courses.set(id, {
          id,
          code: str(row.code),
          name: str(row.course_name),
          subject: str(row.subject),
          archived: Boolean(row.archived),
          students: [],
        });
      courses.get(id)!.students.push(student(row));
    }
    const course = courses.get(courseId);
    const person = course?.students.find((item) => item.id === studentId);
    if (!course || !person)
      throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
    const period = requestedPeriod || (await this.currentPlan(ownerId)).period;
    const result: StudentAcrossCourses['courses'] = [];
    for (const item of [
      { course, student: person, matchedBy: 'actual' as const },
      ...otherEnrolments([...courses.values()], courseId, person),
    ]) {
      const [plans, config] = await Promise.all([
        this.coursePlans(ownerId, item.course.id),
        this.courseEvaluationProfileConfig(ownerId, item.course.id),
      ]);
      const useProfileGrade = profileChangesGrade(config);
      const reader = this.forStudents([item.student]);
      const periods: StudentAcrossCourses['courses'][number]['periods'] = [];
      let selected: { report: StudentReport; previous: number | null } | null = null;
      for (const plan of plans) {
        const report = await reader.report(ownerId, item.course.id, item.student.id, plan.period);
        const { value, inProgress } = periodGrade(report, useProfileGrade);
        if (plan.period === period)
          selected = { report, previous: periods[periods.length - 1]?.score ?? null };
        periods.push({
          period: plan.period,
          value,
          score: numericPeriodScore(report, useProfileGrade),
          inProgress,
        });
      }
      const risk =
        selected && hasEvidence(selected.report)
          ? studentRiskAssessment(selected.report, {
              passingScore: config.scale.passingScore,
              useProfileGrade,
              previousPeriodScore: selected.previous,
            })
          : null;
      const { students: _, ...details } = item.course;
      result.push({
        course: details,
        student: {
          id: item.student.id,
          number: item.student.number,
          name: item.student.name,
          active: item.student.active,
        },
        matchedBy: item.matchedBy,
        passingScore: config.scale.passingScore,
        periods,
        attendance: selected?.report.attendance ?? {
          present: 0,
          absent: 0,
          late: 0,
          excused: 0,
          pending: 0,
          sessions: 0,
          percent: null,
        },
        risk: risk && { level: risk.level, reasons: risk.reasons },
        followups: await reader.studentFollowups(ownerId, item.course.id, item.student.id),
      });
    }
    return { period, courses: result };
  }

  async competencySummary(ownerId: string, courseId: string) {
    await this.ensureOwner(ownerId);
    const course = await this.requireCourse(ownerId, courseId);
    const students = await this.roster(ownerId, courseId);
    const reader = this.forStudents(students);
    const reports: StudentReport[] = [];
    for (const student of students)
      reports.push(await reader.report(ownerId, courseId, student.id));
    const groups = COMPETENCY_GROUPS.filter((group) =>
      reports.some((report) => report.competencies.some((item) => item.key === group.key)),
    ).map(({ key, label }) => ({ key, label }));
    return {
      course: { id: str(course.id), code: str(course.code), name: str(course.name) },
      period: reports[0]?.plan.period ?? (await this.currentPlan(ownerId)).period,
      groups,
      rows: reports.map((report) => ({
        student: report.student,
        competencies: report.competencies,
        points: round(report.competencies.reduce((sum, item) => sum + item.points, 0)),
        possible: round(report.competencies.reduce((sum, item) => sum + item.possible, 0)),
      })),
      note: 'La suma por fila reúne los puntos de evidencias asignadas a competencias. Las notas de categoría siguen calculándose con los pesos del período; pendientes no se convierten en cero.',
    };
  }

  async annualRecovery(ownerId: string, courseId: string): Promise<CourseAnnualRecoverySummary> {
    await this.ensureOwner(ownerId);
    const courseRow = (
      await this.db.query(
        'SELECT id,code,name,education_level,subject FROM courses WHERE owner_id=$1 AND id=$2',
        [ownerId, courseId],
      )
    ).rows[0];
    if (!courseRow) throw new AppError(404, 'No se encontró el curso.');
    const parsedLevel = educationLevelKeySchema.safeParse(courseRow.education_level);
    const educationLevel: EducationLevelKey | null = parsedLevel.success ? parsedLevel.data : null;
    const spec = getEducationLevelSpec(educationLevel);
    const profile = await this.courseEvaluationProfileConfig(ownerId, courseId);

    const [students, plans, recRes, registerSummary] = await Promise.all([
      this.roster(ownerId, courseId),
      this.coursePlans(ownerId, courseId),
      this.db.query(
        `SELECT ${recoveryFields} FROM student_recoveries WHERE owner_id=$1 AND course_id=$2`,
        [ownerId, courseId],
      ),
      this.registerSummary(ownerId, courseId),
    ]);

    const availablePlans = new Set(plans.map((item) => item.period));
    const periodMaps = new Map<
      RecoveryPeriodKey,
      Map<
        string,
        {
          score: number | null;
          inProgress: boolean;
          competencies: { key: string; label: string; score: number | null }[];
        }
      >
    >();
    const reader = this.forStudents(students);
    for (const period of RECOVERY_PERIODS) {
      if (!availablePlans.has(period)) {
        periodMaps.set(period, new Map());
        continue;
      }
      const ledger = await reader.teacherLedger(ownerId, period, courseId);
      periodMaps.set(
        period,
        new Map(
          ledger.rows.map((row) => {
            const score = row.profileGrade?.score ?? row.weightedTotal ?? null;
            // Each competency of the period, so RP and the final grade work per competency.
            const competencies = row.profileGrade?.specificCompetencies?.length
              ? row.profileGrade.specificCompetencies.map((item) => ({
                  key: (item.code || item.label).trim().toUpperCase(),
                  label: item.code || item.label,
                  score: item.score,
                }))
              : (row.profileGrade?.competencies ?? []).map((item) => ({
                  key: item.key,
                  label: item.label,
                  score: item.score,
                }));
            // A partial sum while the period runs must not ask for RP nor lower the CF.
            return [
              row.student.id,
              {
                score,
                inProgress: score !== null && comparablePeriodScore(row) === null,
                competencies,
              },
            ];
          }),
        ),
      );
    }
    const periodOf = (period: RecoveryPeriodKey, studentId: string) =>
      periodMaps.get(period)?.get(studentId);

    const recoveryByStudent = new Map<string, StudentRecoveryRecord>(
      recRes.rows.map((row) => [str(row.student_id), recoveryFromRow(row)]),
    );

    const attendanceByStudent = new Map<string, number | null>(
      registerSummary.rows.map((row) => [row.student.id, row.attendancePercent]),
    );

    const rows = students.map((studentItem) =>
      computeAnnualStudentRow({
        student: {
          id: studentItem.id,
          number: studentItem.number,
          name: studentItem.name,
          active: studentItem.active,
        },
        periodScores: {
          P1: periodOf('P1', studentItem.id)?.score ?? null,
          P2: periodOf('P2', studentItem.id)?.score ?? null,
          P3: periodOf('P3', studentItem.id)?.score ?? null,
          P4: periodOf('P4', studentItem.id)?.score ?? null,
        },
        periodsInProgress: {
          P1: periodOf('P1', studentItem.id)?.inProgress ?? false,
          P2: periodOf('P2', studentItem.id)?.inProgress ?? false,
          P3: periodOf('P3', studentItem.id)?.inProgress ?? false,
          P4: periodOf('P4', studentItem.id)?.inProgress ?? false,
        },
        periodCompetencies: {
          P1: periodOf('P1', studentItem.id)?.competencies ?? [],
          P2: periodOf('P2', studentItem.id)?.competencies ?? [],
          P3: periodOf('P3', studentItem.id)?.competencies ?? [],
          P4: periodOf('P4', studentItem.id)?.competencies ?? [],
        },
        recovery: recoveryByStudent.get(studentItem.id) ?? emptyRecoveryRecord(studentItem.id),
        attendancePercent: attendanceByStudent.get(studentItem.id) ?? null,
        profile,
        educationLevel,
      }),
    );

    return {
      course: {
        id: str(courseRow.id),
        code: str(courseRow.code),
        name: str(courseRow.name),
        educationLevel,
        subject: str(courseRow.subject),
      },
      passingScore: profile.scale.passingScore,
      minAttendancePercent: spec?.minAttendancePercent ?? 80,
      scaleType: profile.scale.type,
      hasCompletivoExtraordinario: spec?.hasCompletivoExtraordinario ?? false,
      qualitativeOnly: spec?.qualitativeOnly ?? profile.scale.type === 'minerd_lpi',
      rows,
    };
  }

  async saveRecoveries(ownerId: string, input: unknown): Promise<CourseAnnualRecoverySummary> {
    const value = parse(saveRecoveriesSchema, input);
    await this.ensureOwner(ownerId);
    await this.requireCourse(ownerId, value.courseId);
    const studentIds = value.rows.map((row) => row.studentId);
    if (new Set(studentIds).size !== studentIds.length)
      throw new AppError(400, 'Un estudiante aparece más de una vez en la hoja de recuperación.');
    await this.db.transaction(async (tx) => {
      // También cubre a quien todavía no tiene fila de recuperación, que no se podría bloquear.
      await lockCourse(tx, ownerId, value.courseId);
      await this.assertCourseEditable(tx, ownerId, value.courseId);
      const enrolled = (
        await tx.query<{ id: string; name: string }>(
          'SELECT id,name FROM students WHERE owner_id=$1 AND course_id=$2 AND id = ANY($3::uuid[])',
          [ownerId, value.courseId, studentIds],
        )
      ).rows;
      if (enrolled.length !== studentIds.length)
        throw new AppError(404, 'Un estudiante de la hoja no pertenece a este curso.', 'NOT_FOUND');
      // Keep what each student had before, so the history shows what changed.
      const before = (
        await tx.query(
          `SELECT ${recoveryFields} FROM student_recoveries WHERE owner_id=$1 AND course_id=$2 AND student_id = ANY($3::uuid[]) FOR UPDATE`,
          [ownerId, value.courseId, studentIds],
        )
      ).rows.map(recoveryFromRow);
      const stored = new Map(before.map((row) => [row.studentId, row]));
      const changed = value.rows.find(
        (row) =>
          row.before &&
          !sameRecovery(
            row.before,
            stored.get(row.studentId) ?? emptyRecoveryRecord(row.studentId),
          ),
      );
      if (changed)
        throw new AppError(
          409,
          `La recuperación de ${enrolled.find((item) => str(item.id) === changed.studentId)!.name} cambió en otra ventana. No se guardó nada: recarga la hoja para ver lo último antes de corregirla.`,
          'REVISION_CONFLICT',
        );
      const rows = value.rows.map(({ before: _seen, ...row }) => ({
        ...row,
        notes: row.notes.trim(),
      }));
      await tx.query(
        `INSERT INTO student_recoveries(owner_id,course_id,student_id,rp1,rp2,rp3,rp4,completivo_exam,extraordinario_exam,notes,updated_at)
         SELECT $1,$2::uuid,r."studentId",r.rp1,r.rp2,r.rp3,r.rp4,r."completivoExam",r."extraordinarioExam",r.notes,now()
         FROM jsonb_to_recordset($3::jsonb) AS r("studentId" uuid,rp1 numeric,rp2 numeric,rp3 numeric,rp4 numeric,"completivoExam" numeric,"extraordinarioExam" numeric,notes text)
         ON CONFLICT(owner_id,course_id,student_id) DO UPDATE SET
           rp1=EXCLUDED.rp1, rp2=EXCLUDED.rp2, rp3=EXCLUDED.rp3, rp4=EXCLUDED.rp4,
           completivo_exam=EXCLUDED.completivo_exam, extraordinario_exam=EXCLUDED.extraordinario_exam,
           notes=EXCLUDED.notes, updated_at=now()`,
        [ownerId, value.courseId, JSON.stringify(rows)],
      );
      await this.log(
        tx,
        ownerId,
        'course.recoveries.saved',
        value.courseId,
        { rows: before },
        { rows },
      );
    });
    return this.annualRecovery(ownerId, value.courseId);
  }

  async postponeActivity(ownerId: string, input: unknown): Promise<Activity> {
    const schema = z.object({
      activityId: uid,
      newDate: z.string(),
      reason: z
        .string()
        .trim()
        .min(1, 'Escribe brevemente el motivo para postergar la actividad.')
        .max(500),
      applyToShared: z.boolean().optional().default(false),
    });
    const value = parse(schema, input);
    requireDate(value.newDate);
    await this.ensureOwner(ownerId);
    const today = this.today();
    return this.db.transaction(async (tx) => {
      const targetRow = (
        await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
          ownerId,
          value.activityId,
        ])
      ).rows[0];
      if (!targetRow) throw new AppError(404, 'No se encontró la actividad.');
      const target = activity(targetRow);
      const rowsToUpdate =
        value.applyToShared && target.sharedId
          ? (
              await tx.query(
                `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND shared_id=$2`,
                [ownerId, target.sharedId],
              )
            ).rows.map(activity)
          : [target];

      let updatedTarget: Activity = target;
      for (const item of rowsToUpdate) {
        if (item.id !== target.id && (item.gradedCount ?? 0) > 0) continue;
        const baseLog: ActivityScheduleLogEntry[] = item.scheduleLog?.length
          ? [...item.scheduleLog]
          : [
              {
                kind: 'created',
                recordedAt: item.createdAt?.slice(0, 10) || item.date,
                fromDate: null,
                toDate: item.date,
                reason: 'Actividad creada y propuesta',
              },
            ];
        const nextLog: ActivityScheduleLogEntry[] = [
          ...baseLog,
          {
            kind: 'postponed',
            recordedAt: today,
            fromDate: item.date,
            toDate: value.newDate,
            reason: value.reason,
          },
        ];
        await tx.query(
          'UPDATE activities SET activity_date=$3::date,schedule_log=$4::jsonb,revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [ownerId, item.id, value.newDate, JSON.stringify(nextLog)],
        );
        await this.log(
          tx,
          ownerId,
          'activity.postponed',
          item.id,
          { date: item.date },
          { date: value.newDate, reason: value.reason },
        );
        if (item.id === target.id) {
          const refreshed = (
            await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
              ownerId,
              item.id,
            ])
          ).rows[0];
          if (refreshed) updatedTarget = activity(refreshed);
        }
      }
      return updatedTarget;
    });
  }

  /** Bitácora de todos los cursos (o de uno) para la vista de Observaciones. */
  async allFollowups(ownerId: string, courseId?: string): Promise<StudentFollowup[]> {
    await this.ensureOwner(ownerId);
    if (courseId) await this.requireCourse(ownerId, courseId);
    const rows = (
      await this.db.query(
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

  private extrasContext(ownerId: string): ExtrasContext {
    return {
      db: this.db,
      ownerId,
      readOnly: Boolean(this.options.readOnly),
      requireCourse: async (courseId, tx) => {
        await this.requireCourse(ownerId, courseId, tx);
      },
      studentIds: async (courseId, tx) =>
        (await this.roster(ownerId, courseId, tx)).map((student) => student.id),
      log: (tx, operation, entityId, before, after) =>
        this.log(tx, ownerId, operation, entityId, before, after),
    };
  }

  async familyMessages(ownerId: string) {
    await this.ensureOwner(ownerId);
    return listFamilyMessages(this.extrasContext(ownerId));
  }

  async saveFamilyMessage(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    return saveFamilyMessage(this.extrasContext(ownerId), input);
  }

  async deleteFamilyMessage(ownerId: string, id: unknown) {
    await this.ensureOwner(ownerId);
    return deleteFamilyMessage(this.extrasContext(ownerId), id);
  }

  async teachingResources(ownerId: string) {
    await this.ensureOwner(ownerId);
    return listTeachingResources(this.extrasContext(ownerId));
  }

  async saveTeachingResource(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    return saveTeachingResource(this.extrasContext(ownerId), input);
  }

  async deleteTeachingResource(ownerId: string, id: unknown) {
    await this.ensureOwner(ownerId);
    return deleteTeachingResource(this.extrasContext(ownerId), id);
  }
  /** Fechas desde y hasta en que cuentan la participación y la conducta diarias de un período. */
  async dailyWindow(
    ownerId: string,
    courseId: string,
    period: string,
  ): Promise<{ from: string | null; to: string | null }> {
    const row = (
      await this.db.query(
        'SELECT date_from::text AS date_from,date_to::text AS date_to FROM daily_assessment_windows WHERE owner_id=$1 AND course_id=$2 AND period=$3',
        [ownerId, courseId, period],
      )
    ).rows[0];
    return { from: str(row?.date_from) || null, to: str(row?.date_to) || null };
  }
  async saveDailyWindow(ownerId: string, input: unknown) {
    if (this.options.readOnly) throw new AppError(403, 'Esta vista es de solo lectura.');
    const v = parse(
      z.object({
        courseId: uid,
        period: z.string().min(1).max(20),
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
      }),
      input,
    );
    if (v.from && v.to && v.from > v.to)
      throw new AppError(400, 'La fecha inicial debe ser anterior o igual a la final.');
    await this.ensureOwner(ownerId);
    await this.requireCourse(ownerId, v.courseId);
    const before = await this.dailyWindow(ownerId, v.courseId, v.period);
    await this.db.transaction(async (tx) => {
      if (!v.from && !v.to)
        await tx.query(
          'DELETE FROM daily_assessment_windows WHERE owner_id=$1 AND course_id=$2 AND period=$3',
          [ownerId, v.courseId, v.period],
        );
      else
        await tx.query(
          'INSERT INTO daily_assessment_windows(owner_id,course_id,period,date_from,date_to) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,course_id,period) DO UPDATE SET date_from=EXCLUDED.date_from,date_to=EXCLUDED.date_to,updated_at=now()',
          [ownerId, v.courseId, v.period, v.from, v.to],
        );
      await this.log(tx, ownerId, 'daily-window.saved', v.courseId, before, {
        from: v.from,
        to: v.to,
      });
    });
    return { from: v.from, to: v.to };
  }

  private async activeStudentCount(ownerId: string, tx: DBAdapter = this.db) {
    const row = (
      await tx.query(
        'SELECT count(*)::int AS n FROM students WHERE owner_id IN (SELECT owner_id FROM workspaces WHERE coalesce(teacher_owner,owner_id)=(SELECT coalesce(teacher_owner,owner_id) FROM workspaces WHERE owner_id=$1)) AND active',
        [ownerId],
      )
    ).rows[0];
    return Number(row?.n ?? 0);
  }

  private effectivePlan(row: Record<string, unknown> | undefined, students: number): AccountPlan {
    const paidUntil = str(row?.paid_until) || null;
    let status: AccountPlan['status'] = 'free';
    if (!this.options.enforcePlans) status = 'paid';
    else if (str(row?.status) === 'paid')
      status = paidUntil && paidUntil < this.today() ? 'expired' : 'paid';
    return {
      status,
      paidUntil,
      students,
      studentLimit: status === 'paid' ? null : FREE_STUDENT_LIMIT,
    };
  }

  /** Plan de la cuenta: gratuita (hasta 10 estudiantes), pagada o vencida. */
  async accountPlan(ownerId: string, tx: DBAdapter = this.db): Promise<AccountPlan> {
    this.validateOwner(ownerId);
    const row = (
      await tx.query(
        'SELECT status,paid_until::text AS paid_until FROM account_plans WHERE owner_id=(SELECT coalesce(teacher_owner,owner_id) FROM workspaces WHERE owner_id=$1)',
        [ownerId],
      )
    ).rows[0];
    return this.effectivePlan(row, await this.activeStudentCount(ownerId, tx));
  }

  /** Impide que una cuenta sin pago pase del límite; nunca borra lo que ya tenía. */
  private async assertStudentLimit(ownerId: string, tx: DBAdapter, before: number) {
    if (!this.options.enforcePlans) return;
    const plan = await this.accountPlan(ownerId, tx);
    if (plan.studentLimit === null || plan.students <= plan.studentLimit) return;
    if (plan.students <= before) return;
    throw new AppError(
      402,
      `La cuenta gratuita permite hasta ${plan.studentLimit} estudiantes y con este cambio tendrías ${plan.students}. Activa el plan completo para agregar más.`,
      'PLAN_LIMIT',
    );
  }

  /** Tabla de usuarios del inicio de sesión (Neon Auth), si existe en esta base. */
  private authSource?: Promise<AuthUserSource | null>;
  private authUserSource() {
    this.authSource ??= (async () => {
      try {
        const columns = (
          await this.db.query(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='neon_auth' AND table_name IN ('user','users_sync')",
          )
        ).rows;
        for (const table of ['user', 'users_sync'] as const) {
          const names = new Set(
            columns.filter((c) => str(c.table_name) === table).map((c) => str(c.column_name)),
          );
          if (!names.has('id') || !names.has('email')) continue;
          return {
            table,
            name: names.has('name') ? 'name' : null,
            created: (['createdAt', 'created_at'] as const).find((n) => names.has(n)) ?? null,
            deleted: (['deletedAt', 'deleted_at'] as const).find((n) => names.has(n)) ?? null,
          } satisfies AuthUserSource;
        }
      } catch {
        // Sin acceso al esquema de inicio de sesión: se usan solo las cuentas del registro.
      }
      return null;
    })();
    return this.authSource;
  }

  /** Usuarios registrados en el inicio de sesión, aunque nunca hayan abierto el registro. */
  private async authUsers(ownerId?: string): Promise<AuthUser[]> {
    const source = await this.authUserSource();
    if (!source) return [];
    const created = source.created ? `"${source.created}"` : null;
    const sql =
      `SELECT id::text AS id, coalesce(email,'') AS email, ` +
      `${source.name ? `coalesce("${source.name}",'')` : "''"} AS name, ` +
      `${created ? `${created}::date::text` : 'NULL'} AS created_day, ` +
      `${created ? `(extract(epoch from ${created})*1000)::float8` : 'NULL'} AS created_ms ` +
      `FROM neon_auth."${source.table}" WHERE ` +
      `${source.deleted ? `"${source.deleted}" IS NULL` : 'true'}` +
      `${ownerId ? ' AND id::text=$1' : ''} LIMIT 5000`;
    try {
      const rows = (await this.db.query(sql, ownerId ? [ownerId] : [])).rows;
      return rows.map((row) => ({
        id: str(row.id),
        email: str(row.email),
        name: str(row.name),
        createdDay: str(row.created_day) || null,
        createdMs:
          row.created_ms === null || row.created_ms === undefined ? null : Number(row.created_ms),
      }));
    } catch {
      return [];
    }
  }

  /** Quien ya estaba registrado cuando llegaron los planes conserva el acceso completo. */
  private registeredBeforePlans(user: AuthUser | undefined) {
    return Boolean(
      user?.createdMs !== null &&
      user?.createdMs !== undefined &&
      user.createdMs < PLANS_STARTED_MS,
    );
  }

  /** Guarda el correo y el nombre de la cuenta para que el administrador la reconozca. */
  async touchAccount(ownerId: string, email: string, name: string) {
    if (this.options.readOnly || !this.options.enforcePlans) return;
    await this.ensureOwner(ownerId);
    const existing = (
      await this.db.query('SELECT email,name FROM account_plans WHERE owner_id=$1', [ownerId])
    ).rows[0];
    const cleanEmail = email.slice(0, 320),
      cleanName = name.slice(0, 250);
    if (existing) {
      if (str(existing.email) !== cleanEmail || str(existing.name) !== cleanName)
        await this.db.query('UPDATE account_plans SET email=$2,name=$3 WHERE owner_id=$1', [
          ownerId,
          cleanEmail,
          cleanName,
        ]);
      return;
    }
    const [user] = await this.authUsers(ownerId);
    await this.db.query(
      'INSERT INTO account_plans(owner_id,status,email,name) VALUES($1,$2,$3,$4) ON CONFLICT(owner_id) DO NOTHING',
      [ownerId, this.registeredBeforePlans(user) ? 'paid' : 'free', cleanEmail, cleanName],
    );
  }

  /**
   * Cuentas registradas para el administrador. Por privacidad el correo sale recortado;
   * para encontrar a un cliente se escribe su correo completo y debe coincidir exacto.
   */
  async listAccounts(query = ''): Promise<AccountList> {
    const rows = (
      await this.db.query(
        "SELECT w.owner_id, w.created_at::date::text AS created_at, coalesce(a.email,'') AS email, coalesce(a.name,'') AS name, a.status, a.paid_until::text AS paid_until, (SELECT count(*)::int FROM students s WHERE s.owner_id IN (SELECT owner_id FROM workspaces WHERE owner_id=w.owner_id OR teacher_owner=w.owner_id) AND s.active) AS students FROM workspaces w LEFT JOIN account_plans a ON a.owner_id=w.owner_id WHERE w.teacher_owner IS NULL LIMIT 5000",
      )
    ).rows;
    // Todos los usuarios que se registraron en la web, hayan abierto o no el registro.
    const users = new Map((await this.authUsers()).map((user) => [user.id, user]));
    const all: { fullEmail: string; summary: AccountSummary }[] = rows.map((row) => {
      const user = users.get(str(row.owner_id));
      users.delete(str(row.owner_id));
      const email = user?.email || str(row.email);
      const plan =
        row.status === null || row.status === undefined
          ? { status: this.registeredBeforePlans(user) ? 'paid' : 'free' }
          : row;
      return {
        fullEmail: email.toLowerCase(),
        summary: {
          ownerId: str(row.owner_id),
          email: maskEmail(email),
          name: user?.name || str(row.name),
          createdAt: user?.createdDay || str(row.created_at).slice(0, 10),
          started: true,
          ...this.effectivePlan({ ...plan, paid_until: row.paid_until }, Number(row.students ?? 0)),
        },
      };
    });
    for (const user of users.values())
      all.push({
        fullEmail: user.email.toLowerCase(),
        summary: {
          ownerId: user.id,
          email: maskEmail(user.email),
          name: user.name,
          createdAt: user.createdDay ?? '',
          started: false,
          ...this.effectivePlan({ status: this.registeredBeforePlans(user) ? 'paid' : 'free' }, 0),
        },
      });
    all.sort((a, b) => b.summary.createdAt.localeCompare(a.summary.createdAt));
    const text = query.trim().toLowerCase().slice(0, 320);
    const matches = !text
      ? all
      : text.includes('@')
        ? all.filter((item) => item.fullEmail === text)
        : all.filter(
            (item) =>
              item.summary.name.toLowerCase().includes(text) ||
              item.summary.email.toLowerCase().includes(text),
          );
    const count = (status: AccountSummary['status']) =>
      all.filter((item) => item.summary.status === status).length;
    return {
      accounts: matches.map((item) => item.summary),
      totals: { paid: count('paid'), free: count('free'), expired: count('expired') },
    };
  }

  async setAccountPlan(input: unknown): Promise<AccountList> {
    const v = parse(
      z.object({
        ownerId: z.string().min(1).max(200),
        status: z.enum(['free', 'paid']),
        paidUntil: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
      }),
      input,
    );
    if (v.paidUntil) requireDate(v.paidUntil);
    const hasWorkspace = (
      await this.db.query('SELECT owner_id FROM workspaces WHERE owner_id=$1', [v.ownerId])
    ).rows[0];
    if (!hasWorkspace) {
      // Se registró en la web pero aún no abre el registro: se prepara su espacio para activarlo.
      if (!(await this.authUsers(v.ownerId)).length)
        throw new AppError(404, 'No se encontró esa cuenta.');
      await this.ensureOwner(v.ownerId);
    }
    await this.db.transaction(async (tx) => {
      const before =
        (
          await tx.query(
            'SELECT status,paid_until::text AS paid_until FROM account_plans WHERE owner_id=(SELECT coalesce(teacher_owner,owner_id) FROM workspaces WHERE owner_id=$1)',
            [v.ownerId],
          )
        ).rows[0] ?? null;
      const paidUntil = v.status === 'paid' ? v.paidUntil : null;
      await tx.query(
        'INSERT INTO account_plans(owner_id,status,paid_until) VALUES($1,$2,$3) ON CONFLICT(owner_id) DO UPDATE SET status=EXCLUDED.status,paid_until=EXCLUDED.paid_until,updated_at=now()',
        [v.ownerId, v.status, paidUntil],
      );
      await this.log(tx, v.ownerId, 'account-plan.saved', v.ownerId, before, {
        status: v.status,
        paid_until: paidUntil,
      });
    });
    return this.listAccounts();
  }
}
