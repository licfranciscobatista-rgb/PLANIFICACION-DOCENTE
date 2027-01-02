export const PERIOD_START = '2026-10-01';
export const PERIOD_END = '2027-01-20';
export const COURSE_SIZES = { '5A': 21, '5B': 19, '5C': 21 } as const;
export const CATEGORY_KEYS = ['exam', 'participation', 'notebook', 'sequence', 'homework'] as const;
export type CategoryKey = (typeof CATEGORY_KEYS)[number];
export type ActivityCategoryKey = CategoryKey | 'extra';
export const COMPETENCY_GROUPS = [
  { key: 'comunicativa', label: 'Competencia comunicativa' },
  { key: 'logico_matematica', label: 'Competencia lógico-matemática' },
  { key: 'resolucion', label: 'Resolución de problemas' },
  { key: 'etica_ciudadana', label: 'Ética y ciudadanía' },
  { key: 'cientifica_tecnologica', label: 'Científica y tecnológica' },
  { key: 'ambiental_salud', label: 'Ambiental y de la salud' },
  { key: 'desarrollo_personal', label: 'Desarrollo personal y espiritual' },
] as const;
export type CompetencyKey = (typeof COMPETENCY_GROUPS)[number]['key'];
/** «Competencia comunicativa» → «Comunicativa», donde el título ya dice que son competencias. */
export function shortCompetency(label: string) {
  const name = label.replace(/^Competencia\s+/i, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
}
export type AttendanceMark = 'P' | 'A' | 'T' | 'E' | 'R' | null;
export type LessonType =
  'teoria' | 'practica' | 'ejercicios' | 'repaso' | 'correcciones' | 'actividad_escolar';
export type ClassLessonType = LessonType | 'importada';
export type EvaluationPurpose = 'diagnostica' | 'formativa' | 'sumativa' | 'formativa_sumativa';
export type SessionStatus = 'programada' | 'no_impartida' | 'impartida' | 'no_programada';
export type ScoringMethod = 'points' | 'rubric' | 'checklist' | 'scale';
export interface Student {
  id: string;
  courseId: string;
  externalId: string;
  number: number;
  name: string;
  active: boolean;
}
export type PeriodSheetCaptureKey = 'participation' | 'discipline' | 'exam' | 'notebook';
export interface PeriodSheetColumn {
  id: string;
  label: string;
  maxPoints: number;
  date: string | null;
  category?: ActivityCategoryKey | null;
  group?: string | null;
  competency?: CompetencyKey | null;
  captureKey?: PeriodSheetCaptureKey;
}
export interface PeriodSheetPlan {
  period: string;
  revision: number;
  enabled: boolean;
  columns: PeriodSheetColumn[];
}
export interface PeriodSheetCategoryResult {
  category: ActivityCategoryKey;
  earned: number;
  possible: number;
  weight: number | null;
  points: number | null;
  pending: number;
  complete: boolean;
}
export interface PeriodSheetResult {
  columns: PeriodSheetColumn[];
  scores: Record<string, number | null>;
  plannedPoints: number;
  pending: number;
  accumulated: number | null;
  total: number | null;
  categories?: PeriodSheetCategoryResult[];
}
export interface PeriodSheetView {
  plan: PeriodSheetPlan;
  courseId: string;
  categories: {
    key: ActivityCategoryKey;
    label: string;
    weight: number;
    dailyMax: number | null;
    competency: CompetencyKey | null;
    group?: string;
    dailyWeights?: DailyWeights | null;
  }[];
  rows: { student: Student; result: PeriodSheetResult }[];
}
/** Un renglón de la captura directa. */
export interface QuickGradeColumn {
  id: string;
  label: string;
  maxPoints: number;
  activityId: string | null;
  activityTitle: string | null;
  /** Una actividad de puntos directos incluida en las calificaciones se corrige también aquí. */
  activityEditable: boolean;
  title: string | null;
  category: string | null;
  partNumber: number | null;
  partLinked: boolean;
}
export interface QuickGradeBatch {
  id: string;
  title: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  columns: QuickGradeColumn[];
  /** Por estudiante y renglón. */
  scores: Record<string, Record<string, number | null>>;
}
/** Capturas directas de un curso en un período. */
export interface QuickGradeSheet {
  course: { id: string; code: string; name: string };
  period: string;
  periodDates: { start: string; end: string };
  categories: { key: string; label: string }[];
  students: { id: string; number: number; name: string }[];
  activities: {
    id: string;
    title: string;
    category: string;
    maxPoints: number;
    graded: number;
    linked: boolean;
  }[];
  linkedPartCount: number;
  batches: QuickGradeBatch[];
}
export interface Course {
  id: string;
  code: string;
  name: string;
  educationLevel?: import('./minerd').EducationLevelKey | null;
  gradeLevel?: string;
  section?: string;
  subject?: string;
  shift?: import('./minerd').SchoolShiftKey | null;
  evaluationProfile?: import('./evaluation-profile').EvaluationProfileConfig | null;
  archived?: boolean;
  schoolYear?: string;
  closedPeriods?: string[];
  /** Fechas que protege cada período cerrado: las que tenía al cerrarse. */
  closedRanges?: { period: string; startDate: string; endDate: string }[];
  archivedAt?: string | null;
  lastActivityDate?: string | null;
  inactiveDays?: number;
  isInactive?: boolean;
  students: Student[];
}
/** El curso tal como encabeza sus documentos. */
export type CourseHeading = Pick<Course, 'id' | 'code' | 'name' | 'subject' | 'educationLevel'>;
export interface RecyclableCourse {
  id: string;
  code: string;
  name: string;
  educationLevel?: import('./minerd').EducationLevelKey | null;
  gradeLevel?: string;
  section?: string;
  subject?: string;
  shift?: import('./minerd').SchoolShiftKey | null;
  schoolYear: string;
  archived: boolean;
  students: Pick<Student, 'id' | 'externalId' | 'number' | 'name' | 'active'>[];
}
export type ClosingMetadata = Omit<CourseClosingArchive, 'markdownContent' | 'summary'>;
/** Resultado de comparar un acta recibida con la que emitió el sistema. */
export interface DocumentVerification {
  /**
   * `unknown`: no coincide con ninguna acta que la cuenta pueda consultar. `damaged`: el original
   * guardado no supera su propia comprobación. `unverifiable`: falta la clave del servidor.
   * `restored`: coincide con una copia que volvió de un respaldo y no se puede certificar.
   */
  status: 'authentic' | 'altered' | 'unknown' | 'damaged' | 'unverifiable' | 'restored';
  /** Coincide, aunque un programa cambió los saltos de línea o la codificación. */
  reformatted: boolean;
  document: {
    id: string;
    courseCode: string;
    courseName: string;
    period: string;
    schoolYear: string;
    version: number;
    closedAt: string;
    studentCount: number;
    sha256: string;
    signed: boolean;
  } | null;
  /** Versión más reciente del mismo cierre, si se rectificó después. */
  supersededBy: { version: number; closedAt: string } | null;
  changes: { line: number; original: string | null; received: string | null }[];
  changeCount: number;
}
export interface CourseClosingArchive {
  id: string;
  courseId: string | null;
  courseCode: string;
  courseName: string;
  period: string;
  educationLevel: string | null;
  studentCount: number;
  schoolYear: string;
  archiveType: 'legacy' | 'period' | 'annual' | 'backup' | 'handover';
  version: number;
  previousArchiveId: string | null;
  sourceRevision: string | null;
  createdBy: string | null;
  integritySignature: string | null;
  summary?: unknown;
  markdownContent: string;
  sha256: string;
  closedAt: string;
}
/** A specific competency of the subject a course studies (CE1, CE2…), as the official report card lists them. */
export interface SpecificCompetency {
  id: string;
  courseId: string;
  position: number;
  code: string;
  label: string;
}
export interface TeacherTimetableEntry {
  id: string;
  weekday: number;
  startTime: string;
  endTime: string;
  courseId: string;
  block: number;
}
export interface TeacherTimetableBlockTime {
  block: number;
  startTime: string;
  endTime: string;
}
export interface TeacherTimetable {
  revision: number;
  blockTimes: TeacherTimetableBlockTime[];
  entries: TeacherTimetableEntry[];
}
export interface HomePlannedClass {
  sequenceActivityId: string;
  source: 'secuencia' | 'evaluacion';
  sequenceCode: string;
  title: string;
  startDate: string;
  endDate: string;
  assessmentPeriod: EvaluationPeriodKey | null;
  evaluationTitle: string | null;
}
export interface HomeLastClass {
  date: string;
  block: number;
  lessonType: ClassLessonType;
  topic: string;
}
export interface HomeCourseOverview {
  courseId: string;
  plannedClasses: HomePlannedClass[];
  lastClass: HomeLastClass | null;
}
export interface HomeScheduleOverview {
  date: string;
  courses: HomeCourseOverview[];
}
export interface TeacherTimetableInput {
  revision: number;
  blockTimes?: TeacherTimetableBlockTime[];
  entries: TeacherTimetableEntry[];
}
export interface TeacherProfileFields {
  fullName: string;
  schoolName: string;
  subject: string;
  educationLevel: string;
  regional?: string;
  district?: string;
  schoolCode?: string;
  shift?: string;
}
export interface TeacherProfile extends TeacherProfileFields {
  revision: number;
  schoolYear: string;
  updatedAt: string | null;
}
export interface DailyWeights {
  participation: number;
  behavior: number;
  discipline: number;
}
export interface Category {
  key: CategoryKey;
  label: string;
  group?: string;
  weight: number;
  expectedRaw: number | null;
  dailyMax: number | null;
  targetSessions: number | null;
  competency: CompetencyKey | null;
  dailyWeights?: DailyWeights | null;
}
export interface SequenceIndicator {
  id: string;
  code: string;
  label: string;
  competency: CompetencyKey | null;
}
export interface SourceAssessmentInstrument {
  annexNumber: number;
  title: string;
  kind: 'checklist' | 'rubric' | 'scale' | 'exam_guide';
  criteria: string[];
  levels: RubricLevel[];
  maxPoints: number | null;
  scoringNote: string;
  scored: boolean;
  relatedIndicatorText?: string;
  relatedCompetencyText?: string;
}
export interface SequenceFinalAssessment {
  title: string;
  period: string;
  internalMaxPoints: number | null;
  periodPoints: number | null;
  instrument: SourceAssessmentInstrument;
}
export interface SequenceActivity {
  id: string;
  code: string;
  theme: string;
  title: string;
  lessonType: LessonType | null;
  description: string;
  evidence: string;
  indicatorIds: string[];
  period?: string;
  evaluationPurpose?: EvaluationPurpose | null;
  plannedPoints?: number | null;
  plannedPercent?: number | null;
  instrument?: string;
  evaluationCriteria?: string[];
  feedback?: string;
  assessmentInstrument?: SourceAssessmentInstrument;
}
export interface SequencePeriodAssignment {
  activityId: string;
  period: 'P1' | 'P2' | 'P3' | 'P4';
}
export interface SequencePlan {
  source: 'manual' | 'uploaded';
  sourceName: string;
  sourceText: string;
  reviewed: boolean;
  planningMode?: 'sequence' | 'manual';
  activePlanningPeriod?: 'P1' | 'P2' | 'P3' | 'P4' | null;
  periodAssignments?: SequencePeriodAssignment[];
  activities: SequenceActivity[];
  indicators: SequenceIndicator[];
  finalAssessment?: SequenceFinalAssessment;
}
export type EvaluationPeriodKey = 'P1' | 'P2' | 'P3' | 'P4';
export type CourseAssessmentCategory = 'exam' | 'sequence' | 'homework' | 'extra';
export interface CourseSequencePlan {
  id: string;
  courseId: string;
  sequenceActivityId: string;
  startDate: string;
  endDate: string;
  assessmentPeriod: EvaluationPeriodKey | null;
  assessmentCategory: CourseAssessmentCategory | null;
  assessmentMethod: 'pending' | ScoringMethod;
  assessmentFormat: string;
  activityId: string | null;
  revision: number;
  active: boolean;
  createdAt: string | null;
}
export interface CourseSequencePlanView extends CourseSequencePlan {
  sequenceCode: string;
  sequenceTitle: string;
  activityTitle: string | null;
  activityReady: boolean;
  scheduledSessions: number;
  taughtSessions: number;
  missedSessions: number;
  schoolActivitySessions: number;
  nextSessionDate: string | null;
}
export interface CourseSequencePlanInput {
  requestId: string;
  id?: string;
  revision?: number;
  courseId: string;
  sequenceActivityId: string;
  startDate: string;
  endDate: string;
  assessmentPeriod: EvaluationPeriodKey | null;
  assessmentCategory: CourseAssessmentCategory | null;
  assessmentMethod: 'pending' | ScoringMethod;
  assessmentFormat: string;
}
export interface EvaluationPlan {
  period: string;
  startDate: string;
  endDate: string;
  status: 'provisional' | 'confirmed';
  categories: Category[];
  note: string;
  sequence?: SequencePlan;
}
export interface AttendanceRow {
  studentId: string;
  number: number;
  name: string;
  status: AttendanceMark;
  behavior: number | null;
  discipline: number | null;
  participation: number | null;
  participationMax: number | null;
  dailyAssessmentRequired: boolean;
  comment: string;
}
export interface ClassSession {
  id: string | null;
  courseId: string;
  date: string;
  block: number;
  lessonType: ClassLessonType;
  topic: string;
  notes: string;
  revision: number;
  assessmentRevision: number;
  skippedDimensions?: ('participation' | 'behavior' | 'discipline')[];
  scheduled: boolean;
  calendarThrough: string;
  status: SessionStatus;
}
export interface AttendanceView {
  session: ClassSession;
  rows: AttendanceRow[];
  /** Lista armada en este equipo sin internet: no se sabe si la clase ya tenía marcas. */
  unverified?: true;
}
export interface CourseRegisterSummary {
  course: CourseHeading;
  calendarThrough: string;
  totals: {
    sessions: number;
    taught: number;
    notTaught: number;
    scheduled: number;
    notScheduled: number;
  };
  sessions: {
    date: string;
    block: number;
    lessonType: ClassLessonType;
    topic: string;
    status: SessionStatus;
    scheduled: boolean;
    present: number;
    absent: number;
    late: number;
    excused: number;
    marked: number;
    behaviorRecorded: number;
  }[];
  months: {
    key: string;
    label: string;
    startDate: string;
    endDate: string;
    taught: number;
    notTaught: number;
    slots: { date: string; block: number | null }[];
    rows: {
      student: Student;
      marks: AttendanceMark[];
      present: number;
      absent: number;
      late: number;
      excused: number;
      withdrawn: number;
      pending: number;
      attended: number;
      totalAttendance: number;
      absenceEquivalent: number;
      attendancePercent: number | null;
    }[];
  }[];
  weeks: {
    startDate: string;
    endDate: string;
    taught: number;
    notTaught: number;
    slots: { date: string; block: number }[];
    rows: {
      student: Student;
      marks: AttendanceMark[];
      present: number;
      absent: number;
      late: number;
      excused: number;
      withdrawn: number;
      pending: number;
      attended: number;
      totalAttendance: number;
      attendancePercent: number | null;
    }[];
  }[];
  rows: {
    student: Student;
    present: number;
    absent: number;
    late: number;
    excused: number;
    withdrawn: number;
    pending: number;
    sessions: number;
    attendancePercent: number | null;
    behaviorAverage: number | null;
    behaviorPercent: number | null;
    behaviorCount: number;
    behaviorComments: number;
  }[];
}
export interface AttendanceInput {
  requestId: string;
  courseId: string;
  date: string;
  block: number;
  revision: number;
  lessonType: ClassLessonType;
  topic?: string;
  notes?: string;
  rows: {
    studentId: string;
    status: AttendanceMark;
    behavior?: number | null;
    discipline?: number | null;
    participation?: number | null;
    dailyAssessmentRequired?: boolean;
    comment?: string;
  }[];
}
export interface AttendanceImportRecord {
  courseId: string;
  date: string;
  block: number;
  studentId: string;
  status: Exclude<AttendanceMark, null>;
  sourceSheet: string;
  sourceRow: number;
  sourceStudentName: string;
  sourceStudentNumber: number | null;
}
export interface AttendanceImportEntry extends AttendanceImportRecord {
  courseCode: string;
  studentName: string;
  studentNumber: number;
  existingStatus: AttendanceMark;
  outcome: 'new' | 'same' | 'conflict';
  revision: number;
  key: string;
}
export interface AttendanceImportPreview {
  previewId: string;
  fileName: string;
  summary: {
    sourceRows: number;
    mappedRows: number;
    newRows: number;
    sameRows: number;
    conflictingRows: number;
    sessions: number;
  };
  entries: AttendanceImportEntry[];
}
export interface AttendanceImportReceipt extends SaveReceipt {
  batchId: string;
  imported: number;
  replaced: number;
  unchanged: number;
  conflictsKept: number;
  withdrawalsSkipped: number;
  sessions: number;
}
export interface DailyAssessmentInput {
  requestId: string;
  courseId: string;
  date: string;
  block: number;
  revision: number;
  assessmentRevision: number;
  rows: {
    studentId: string;
    participation: number | null;
    behavior: number | null;
    discipline: number | null;
    comment?: string;
  }[];
  skip?: ('participation' | 'behavior' | 'discipline')[];
}
export interface RubricLevel {
  label: string;
  points: number;
  description?: string;
}
export interface RubricCriterion {
  id: string;
  label: string;
  levels: RubricLevel[];
  competency?: CompetencyKey | null;
  indicator?: string;
  indicatorId?: string;
  weight?: number;
}
export interface ActivityIndicatorPoint {
  indicatorId: string;
  code: string;
  label: string;
  competency: CompetencyKey;
  points: number;
}
export interface IndicatorUsageRecord {
  indicatorId: string;
  code: string;
  label: string;
  competency: CompetencyKey;
  assignmentId: string;
  activityId: string;
  courseId: string;
  courseCode: string;
  period: string;
  title: string;
  maxPoints: number;
  points: number;
  studentsWithData: number;
  gradedStudents: number;
  studentsInCourse: number;
}
export interface EvaluationCriterion {
  id: string;
  label: string;
  levels: RubricLevel[];
  active: boolean;
}
export interface ActivityScheduleLogEntry {
  kind: 'created' | 'postponed';
  recordedAt: string;
  fromDate: string | null;
  toDate: string;
  reason: string;
}
export interface Activity {
  id: string;
  courseId: string;
  sharedId: string | null;
  period: string;
  category: ActivityCategoryKey;
  title: string;
  date: string;
  createdAt: string | null;
  block: number;
  maxPoints: number;
  scoringMode: ScoringMethod;
  rubric: RubricCriterion[];
  indicatorPoints: ActivityIndicatorPoint[];
  description: string;
  sequenceCode: string;
  sequenceActivityId?: string | null;
  sequencePlannedPeriod?: string | null;
  evidence: string;
  instrument: string;
  purpose: string;
  competency: CompetencyKey | null;
  indicator: string;
  activeForGrading?: boolean;
  quickCapture?: boolean;
  evaluationConfigured?: boolean;
  gradingStarted?: boolean;
  specificCompetencyId?: string | null;
  gradedCount?: number;
  scheduleLog?: ActivityScheduleLogEntry[];
  revision: number;
}
export interface ActivityInput {
  courseId: string;
  period?: EvaluationPeriodKey;
  coursePlanId?: string;
  category: ActivityCategoryKey;
  title: string;
  date: string;
  block?: number;
  maxPoints: number;
  scoringMode?: ScoringMethod;
  rubric?: RubricCriterion[];
  description?: string;
  sequenceCode?: string;
  sequenceActivityId?: string;
  evidence?: string;
  instrument?: string;
  purpose?: string;
  competency?: CompetencyKey | null;
  indicator?: string;
  activeForGrading?: boolean;
  requestId?: string;
}
export interface SharedActivityInput {
  courseIds: string[];
  activity: Omit<ActivityInput, 'courseId'>;
}
export interface GradeRow {
  studentId: string;
  number: number;
  name: string;
  score: number | null;
  criterionLevels: Record<string, number> | null;
  comment: string;
}
export interface GradesView {
  activity: Activity;
  rows: GradeRow[];
}
export interface GradesInput {
  requestId: string;
  activityId: string;
  revision: number;
  rows: {
    studentId: string;
    score: number | null;
    criterionLevels?: Record<string, number> | null;
    comment?: string;
  }[];
}
export interface SaveReceipt {
  requestId: string;
  operationId: string;
  savedRows: number;
  revision: number;
  entityId: string;
  replayed: boolean;
  savedAt: string;
  status?: SessionStatus;
}
export interface RosterRow {
  externalId: string;
  number: number;
  name: string;
}
export interface AuditEntry {
  id: string;
  operation: string;
  entityId: string;
  createdAt: string;
  before: unknown;
  after: unknown;
}
export interface Bootstrap {
  account?: AccountPlan;
  isAdmin?: boolean;
  courses: Course[];
  archivedCourses?: Course[];
  closingArchives?: ClosingMetadata[];
  schoolYears?: string[];
  activities: Activity[];
  plan: EvaluationPlan;
  plans: EvaluationPlan[];
  curriculumSequence: SequencePlan | null;
  criteriaCatalog: EvaluationCriterion[];
  evaluationProfile: import('./evaluation-profile').EvaluationProfile;
  teacherProfile: TeacherProfile;
  specificCompetencies: SpecificCompetency[];
  today: string;
  demo: boolean;
  demoNote?: string;
  ownerId: string;
}
export interface DailyComponentReport {
  percentage: number;
  rawEarned: number;
  rawPossible: number;
  points: number;
}
export interface CategoryReport {
  key: CategoryKey;
  label: string;
  group?: string;
  weight: number;
  rawEarned: number;
  rawPossible: number;
  expectedRaw: number | null;
  graded: number;
  pending: number;
  denominator: number | null;
  points: number | null;
  observedDenominator: number;
  observedPercent: number | null;
  planIncomplete: boolean;
  provisional: boolean;
  dailyBreakdown?: {
    participation: DailyComponentReport;
    behavior: DailyComponentReport;
    discipline: DailyComponentReport;
  };
  /** Porcentaje logrado en las clases que el docente valoró; `null` si no valoró ninguna. */
  dailyObserved?: { participation: number | null; behavior: number | null };
}
export interface CompetencyScore {
  key: CompetencyKey;
  label: string;
  points: number;
  possible: number;
  /** Logro sobre lo ya evaluado; `null` si no se ha evaluado nada. Lo pendiente no es un cero. */
  percentage: number | null;
  graded: number;
  pending: number;
}
export interface CourseCompetencySummary {
  course: { id: string; code: string; name: string };
  period: string;
  groups: { key: CompetencyKey; label: string }[];
  rows: { student: Student; competencies: CompetencyScore[]; points: number; possible: number }[];
  note: string;
}
export interface TeacherLedgerColumn {
  key: string;
  label: string;
  category: ActivityCategoryKey | 'behavior' | 'discipline';
  categoryLabel: string;
  competency: CompetencyKey | null;
  group?: string;
  kind: 'activity' | 'criterion' | 'behavior' | 'discipline' | 'participation' | 'period-score';
  date: string | null;
  maxPoints: number;
  courseIds: string[];
}
export interface TeacherLedgerScore {
  key: string;
  points: number | null;
  possible: number;
  state: 'graded' | 'pending' | 'excluded' | 'not_applicable' | 'not_counted';
  pending: number;
  comment?: string;
}
export type PeriodPartSummary = {
  number: number;
  label: string;
  maxPoints: 25;
  points: number | null;
  rawPoints: number;
  gradedColumns: number;
  columnCount: number;
};
export interface TeacherLedgerSummary {
  directPlan?: PeriodSheetPlan;
  period: string;
  availablePeriods: string[];
  categories: Pick<CategoryReport, 'key' | 'label' | 'group' | 'weight' | 'expectedRaw'>[];
  groups: { key: string; label: string; columns: TeacherLedgerColumn[] }[];
  rows: {
    course: Pick<Course, 'id' | 'code' | 'name'>;
    student: Student;
    categories: CategoryReport[];
    scores: TeacherLedgerScore[];
    parts?: PeriodPartSummary[];
    rawTotal: number;
    rawPossible: number;
    bonusPoints: number;
    bonusPossible: number;
    weightedTotal: number | null;
    finalized: boolean;
    observations: string[];
    profileGrade?: import('./profile-grade').ProfileGrade;
  }[];
  note: string;
}
export interface StudentReport {
  dailyWindow?: { from: string | null; to: string | null };
  directEvaluation?: PeriodSheetResult;
  directEvaluationMode?: 'exclusive' | 'combined';
  student: Student;
  course: { id: string; code: string; name: string };
  plan: EvaluationPlan;
  attendance: {
    present: number;
    absent: number;
    late: number;
    excused: number;
    pending: number;
    sessions: number;
    percent: number | null;
  };
  categories: CategoryReport[];
  competencies: CompetencyScore[];
  bonusPoints: number;
  bonusPossible: number;
  total: number | null;
  provisionalTotal: number | null;
  grades: (GradeRow & {
    activityId: string;
    title: string;
    date: string;
    category: ActivityCategoryKey;
    maxPoints: number;
    included: boolean;
    countedInPeriod?: boolean;
    /** Si algún estudiante del curso ya tiene nota. Si no, lo pendiente es calificarla. */
    gradedInCourse?: boolean;
    quickCapture?: boolean;
    rubric: RubricCriterion[];
    indicatorPoints: ActivityIndicatorPoint[];
    scoringMode: ScoringMethod;
    competency: CompetencyKey | null;
    specificCompetencyId?: string | null;
    sequenceCode: string;
    sequenceActivityId?: string | null;
    sequencePlannedPeriod?: string | null;
    evidence: string;
    instrument: string;
    purpose: string;
  })[];
  timeline: {
    inDailyWindow?: boolean;
    skipped?: string[];
    date: string;
    block: number;
    status: AttendanceMark;
    behavior: number | null;
    discipline: number | null;
    participation: number | null;
    dailyAssessmentRequired: boolean;
    comment: string;
    sessionStatus: SessionStatus;
  }[];
  notices: string[];
}
export interface ServiceOptions {
  demo?: boolean;
  seedDemoRoster?: boolean;
  today?: () => string;
  demoNote?: string;
  readOnly?: boolean;
  /** Aplica los límites de la cuenta gratuita (solo en el servidor real). */
  enforcePlans?: boolean;
}
export const FREE_STUDENT_LIMIT = 10;
export interface AccountList {
  accounts: AccountSummary[];
  totals: { paid: number; free: number; expired: number };
}
/** Oculta parte del correo: conserva el inicio y el dominio. */
export function maskEmail(email: string) {
  const at = email.lastIndexOf('@');
  if (at < 1) return email ? email.slice(0, 1) + '***' : '';
  const local = email.slice(0, at);
  const keep = Math.min(3, Math.max(1, Math.floor(local.length / 3)));
  return local.slice(0, keep) + '***' + email.slice(at);
}
export interface AccountPlan {
  /** paid: acceso completo; free: hasta 10 estudiantes; expired: el pago venció. */
  status: 'free' | 'paid' | 'expired';
  paidUntil: string | null;
  students: number;
  studentLimit: number | null;
}
export interface AccountSummary extends AccountPlan {
  ownerId: string;
  /** Solo una parte del correo (por ejemplo fra***@gmail.com); el completo no sale del servidor. */
  email: string;
  name: string;
  createdAt: string;
  /** false: se registró pero todavía no ha abierto el registro. */
  started: boolean;
}
export type FollowupKind =
  'nota_docente' | 'reunion_padres' | 'acuerdo' | 'plan_refuerzo' | 'orientacion';
export type FollowupVisibility = 'docente' | 'padres' | 'direccion' | 'todos';
export interface StudentFollowup {
  id: string;
  courseId: string;
  studentId: string;
  period: string;
  entryDate: string;
  kind: FollowupKind;
  visibility: FollowupVisibility;
  title: string;
  notes: string;
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface StudentFollowupInput {
  id?: string;
  courseId: string;
  studentId: string;
  period: string;
  entryDate: string;
  kind: FollowupKind;
  visibility: FollowupVisibility;
  title: string;
  notes?: string;
  resolved?: boolean;
}
export interface StudentCourseBenchmark {
  studentCount: number;
  averageGrade: number | null;
  averageAttendance: number | null;
  averageParticipation: number | null;
  averageBehavior: number | null;
  averageDiscipline: number | null;
  averageCompletion: number | null;
  competencies: { key: CompetencyKey; label: string; averagePercentage: number | null }[];
  categories: { key: CategoryKey; label: string; averagePoints: number | null; weight: number }[];
}
export type StudentRiskLevel = 'en_ruta' | 'atencion' | 'apoyo_prioritario';
/** Datos de los boletines para las familias, de un curso completo o de un estudiante. */
export interface PeriodEvolution {
  period: string;
  /** Como quedó el período: con la recuperación, si la hubo. */
  score: number | null;
  recovered?: boolean;
  attendance: number | null;
}
export interface CourseFamilyReports {
  course: CourseHeading;
  period: string;
  teacherProfile: TeacherProfile;
  useProfileGrade: boolean;
  passingScore: number;
  reports: {
    report: StudentReport;
    periodEvolution: PeriodEvolution[];
    /** Cómo terminó el año, si ya se le puede decir a la familia. */
    outcome: import('./recovery').YearOutcome | null;
    followups: StudentFollowup[];
  }[];
}
/** Actividades de un curso y, por cada una, la nota de cada estudiante. */
export interface CourseEvidence {
  activities: Activity[];
  gradesByActivity: Record<string, GradeRow[]>;
}
export interface CourseAttendance {
  periods: { period: string; startDate: string; endDate: string }[];
  /** Solo clases impartidas. Desde la fecha de retiro, la marca es R. */
  records: {
    studentId: string;
    date: string;
    block: number;
    status: AttendanceMark;
    behavior: number | null;
    behaviorMax: number;
    participation: number | null;
    participationMax: number;
    comment: string;
  }[];
}
export interface HandoverCreated {
  id: string;
  /** Solo se muestra una vez; la base guarda su huella. */
  code: string;
  expiresAt: string;
  archiveId: string;
}
export interface CourseHandovers {
  outgoing: {
    id: string;
    courseId: string;
    courseCode: string;
    courseName: string;
    recipientEmail: string;
    createdAt: string;
    expiresAt: string;
    acceptedAt: string | null;
    archiveId: string;
    /** Observaciones privadas que se quedaron en esta cuenta. */
    privateNotes: number;
    status: 'esperando' | 'vencido' | 'entregado';
  }[];
  received: {
    id: string;
    courseId: string;
    courseCode: string;
    courseName: string;
    fromLabel: string;
    acceptedAt: string;
    archiveId: string;
    /** Períodos abiertos que siguen las reglas del docente anterior. */
    inheritedPeriods: string[];
  }[];
}
export interface HandoverPreview {
  courseCode: string;
  courseName: string;
  subject: string;
  gradeLevel: string;
  section: string;
  schoolYear: string;
  fromLabel: string;
  expiresAt: string;
  closedPeriods: string[];
  counts: Record<string, number>;
  codeTaken: boolean;
  /** Por qué esta cuenta todavía no puede recibirlo. */
  blocked: string | null;
}
/** Un estudiante en cada lista del docente donde aparece. */
export interface StudentAcrossCourses {
  period: string;
  courses: {
    course: { id: string; code: string; name: string; subject: string; archived: boolean };
    student: { id: string; number: number; name: string; active: boolean };
    /** `actual`: el curso desde el que se consultó. */
    matchedBy: 'actual' | 'matricula' | 'nombre';
    passingScore: number;
    periods: { period: string; value: string; score: number | null; inProgress: boolean }[];
    attendance: StudentReport['attendance'];
    risk: { level: StudentRiskLevel; reasons: string[] } | null;
    followups: StudentFollowup[];
  }[];
}
export interface CourseExecutiveReport {
  course: CourseHeading;
  period: string;
  availablePeriods: string[];
  passingScore: number;
  /** Inicial, 1.º y 2.º de Primaria: el corte anual no reprueba a nadie. */
  noRetention: boolean;
  summary: {
    totalStudents: number;
    activeStudents: number;
    inactiveStudents: number;
    averageGrade: number | null;
    passingCount: number;
    failingCount: number;
    pendingCount: number;
    passingRate: number | null;
    averageAttendance: number | null;
    taughtSessions: number;
    scheduledSessions: number;
    atRiskCount: number;
    attentionCount: number;
    onTrackCount: number;
  };
  gradeDistribution: { bucket: string; label: string; count: number; color: string }[];
  competencyAverages: {
    key: CompetencyKey;
    label: string;
    averagePercentage: number | null;
    evaluatedStudents: number;
  }[];
  periodTrends: {
    period: string;
    averageGrade: number | null;
    passingRate: number | null;
    averageAttendance: number | null;
  }[];
  students: {
    student: Student;
    /** Cada período como quedó: con la recuperación, si la hubo. */
    periodGrades: Record<string, number | null>;
    /** La nota de antes, solo en los períodos que se recuperaron. */
    beforeRecovery: Record<string, number>;
    /** Los que la sábana muestra «En curso»: su cifra es lo acumulado, todavía no es una nota. */
    openPeriods: string[];
    selectedGrade: number | null;
    selectedGradeLabel: string;
    /** Nota final del año según la sábana anual; mientras falten períodos, lo que lleva. */
    finalAverage: number | null;
    finalProvisional: boolean;
    /** Nota exacta de quien el docente elevó al mínimo. */
    raisedFrom: number | null;
    attendancePercent: number | null;
    absences: number;
    tardies: number;
    gradedActivities: number;
    totalActivities: number;
    riskLevel: StudentRiskLevel;
    riskReasons: string[];
    directionFollowups: number;
  }[];
  generatedAt: string;
}
export interface StudentReport {
  parts?: PeriodPartSummary[];
  /** Solo en un período cerrado: si su nota es la del perfil con que se cerró. */
  profileApplies?: boolean;
  profileGrade?: import('./profile-grade').ProfileGrade;
  /** La nota del período después de su Recuperación Pedagógica. Falta si la RP no la cambió. */
  recovery?: { rp: number; score: number; label: string };
  courseBenchmark?: StudentCourseBenchmark;
}
export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = 'VALIDATION',
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/* Comunicación con familias y biblioteca de recursos */
export const FAMILY_MESSAGE_CATEGORIES = [
  { id: 'aviso', label: 'Aviso general' },
  { id: 'asistencia', label: 'Asistencia' },
  { id: 'rendimiento', label: 'Rendimiento' },
  { id: 'conducta', label: 'Conducta' },
  { id: 'reunion', label: 'Citación a reunión' },
  { id: 'felicitacion', label: 'Felicitación' },
] as const;
export type FamilyMessageCategory = (typeof FAMILY_MESSAGE_CATEGORIES)[number]['id'];
export interface FamilyMessage {
  id: string;
  courseId: string;
  /** Sin estudiante, el mensaje es para todas las familias del curso. */
  studentId: string | null;
  category: FamilyMessageCategory;
  subject: string;
  body: string;
  status: 'borrador' | 'enviado';
  channel: string;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface FamilyMessageInput {
  id?: string;
  courseId: string;
  studentId: string | null;
  category: FamilyMessageCategory;
  subject: string;
  body: string;
  status: 'borrador' | 'enviado';
  channel: string;
}
export const RESOURCE_KINDS = [
  { id: 'documento', label: 'Documento' },
  { id: 'presentacion', label: 'Presentación' },
  { id: 'hoja', label: 'Hoja de cálculo' },
  { id: 'video', label: 'Video' },
  { id: 'imagen', label: 'Imagen' },
  { id: 'enlace', label: 'Enlace' },
] as const;
export type TeachingResourceKind = (typeof RESOURCE_KINDS)[number]['id'];
export interface TeachingResource {
  id: string;
  courseId: string | null;
  title: string;
  url: string;
  kind: TeachingResourceKind;
  folder: string;
  tags: string[];
  notes: string;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface TeachingResourceInput {
  id?: string;
  courseId: string | null;
  title: string;
  url: string;
  kind: TeachingResourceKind;
  folder: string;
  tags: string[];
  notes: string;
  favorite: boolean;
}
