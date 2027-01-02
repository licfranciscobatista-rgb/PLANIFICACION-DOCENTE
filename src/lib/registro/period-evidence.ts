/** Lo que un docente registró de un estudiante en un período, listo para calcular su informe. */
import { perStudent } from '../batch-reader';
import type { ClosedRules } from '../closed-rules';
import { round } from '../engine';
import type {
  Activity,
  AttendanceMark,
  CompetencyKey,
  EvaluationPlan,
  PeriodSheetResult,
  Student,
  StudentReport,
} from '../model';
import { studentPeriodSheet } from '../period-sheet';
import type { RegistroService } from '../service';
import { json, num, str, type Row } from '../values';
import { defaultForCategory, periodSheetWeights } from './shared';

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
  `SELECT a.id AS activity_id,a.title,a.activity_date::text AS date,a.block,a.category,a.max_points,a.scoring_mode,a.rubric,a.indicator_points,a.competency,a.specific_competency_id,a.indicator,a.sequence_code,a.sequence_activity_id,a.sequence_planned_period,a.evidence,a.instrument,a.activity_purpose,a.quick_capture,g.score,g.criterion_levels,g.comment,EXISTS(SELECT 1 FROM grades done WHERE done.activity_id=a.id AND done.owner_id=a.owner_id AND done.score IS NOT NULL) AS graded_in_course FROM activities a LEFT JOIN grades g ON g.activity_id=a.id AND g.student_id=$3 AND g.owner_id=a.owner_id WHERE a.owner_id=$1 AND a.course_id=$2 AND a.period=$4 AND a.active_for_grading=true ORDER BY a.activity_date,a.title`,
  3,
);

export type DailyAspect = 'participation' | 'behavior' | 'discipline';
/** Una clase del período, con la valoración del estudiante si la tuvo. */
export interface Session {
  date: string;
  block: number;
  /** `R` desde el día en que el estudiante se retiró, aunque esa clase no lo diga. */
  status: AttendanceMark;
  /** Alguien del curso tiene marca: la clase se impartió. */
  taught: boolean;
  scheduled: boolean;
  /** Aspectos que el docente decidió no valorar ese día. */
  skipped: string[];
  scores: Record<DailyAspect, number | null>;
  maximums: Record<DailyAspect, number | null>;
  assessmentRequired: boolean;
  comment: string;
}
export type PeriodGrade = StudentReport['grades'][number];
type DirectColumn = PeriodSheetResult['columns'][number];

export interface PeriodEvidence {
  plan: EvaluationPlan;
  sessions: Session[];
  /** Las clases impartidas. */
  taught: Session[];
  /** Si la fecha entra en el rango que el docente eligió para participación y conducta. */
  inDailyWindow: (date: string) => boolean;
  grades: PeriodGrade[];
  /** Nota de la libreta revisada en una clase; `null` si no hubo revisión o falta la nota. */
  notebookOf: (session: Session) => number | null;
  /** La libreta se calificó con la captura directa: las revisiones diarias no se suman. */
  quickNotebook: boolean;
  direct: {
    result: PeriodSheetResult | undefined;
    /** Categorías completas cuya nota sale del cuadro directo. */
    categories: Set<string>;
    /** Columnas que sustituyen solo una parte de la valoración diaria. */
    participation: DirectColumn[];
    discipline: DirectColumn[];
    score: (column: DirectColumn) => number | null;
  };
  /** El período todavía no termina: pueden faltar clases por valorar. */
  open: boolean;
}

export const sum = <T>(items: readonly T[], value: (item: T) => number) =>
  items.reduce((total, item) => total + value(item), 0);
/** `captureKey` de las columnas que sustituyen una parte de la valoración diaria. */
export const isDailyPart = ({ captureKey }: { captureKey?: string }) =>
  captureKey === 'participation' || captureKey === 'discipline';

function readSession(row: Row, withdrawnFrom: string | null): Session {
  const date = str(row.date);
  return {
    date,
    block: Number(row.block),
    status: withdrawnFrom && date >= withdrawnFrom ? 'R' : ((row.status as AttendanceMark) ?? null),
    taught: Number(row.mark_count) > 0,
    scheduled: Boolean(row.scheduled),
    skipped: (row.skipped_dimensions as string[] | null) ?? [],
    scores: {
      participation: num(row.participation),
      behavior: num(row.behavior),
      discipline: num(row.discipline),
    },
    maximums: {
      participation: num(row.participation_max),
      behavior: num(row.behavior_max),
      discipline: num(row.discipline_max),
    },
    assessmentRequired: Boolean(row.daily_assessment_required),
    comment: str(row.comment),
  };
}

export async function readPeriodEvidence(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  student: Student,
  plan: EvaluationPlan,
  closed: ClosedRules | undefined,
) {
  const { db } = service;
  const withdrawal = await db.query(studentWithdrawal, [ownerId, courseId, student.id]);
  const withdrawnFrom = str(withdrawal.rows[0]?.date) || null;
  const sessions = (
    await db.query(studentSessions, [ownerId, courseId, student.id, plan.startDate, plan.endDate])
  ).rows.map((row) => readSession(row, withdrawnFrom));
  const taught = sessions.filter((session) => session.taught);
  // Rango de fechas que el docente eligió para la participación y la conducta del período.
  const dailyWindow = await service.dailyWindow(ownerId, courseId, plan.period);
  const records = (await db.query(studentGrades, [ownerId, courseId, student.id, plan.period]))
    .rows;
  const result = await studentPeriodSheet(
    db,
    ownerId,
    plan.period,
    student.id,
    periodSheetWeights(plan.categories),
    closed?.sheet,
  );
  const columns = result?.columns ?? [];
  const dailyColumns = (key: string) =>
    columns.filter((column) => column.category === 'participation' && column.captureKey === key);
  const direct: PeriodEvidence['direct'] = {
    result,
    categories: new Set(
      columns.flatMap((column) =>
        column.category && !isDailyPart(column) ? [column.category] : [],
      ),
    ),
    participation: dailyColumns('participation'),
    discipline: dailyColumns('discipline'),
    score: (column) => result?.scores[column.id] ?? null,
  };
  const quickNotebook = records.some((row) => row.category === 'notebook' && row.quick_capture);

  const classKey = (date: string, block: number) => `${date}:${block}`;
  const classes = new Set(taught.map((session) => classKey(session.date, session.block)));
  const notebooks = new Map<string, number | null>();
  const grades = records.map((row): PeriodGrade => {
    const category = row.category as Activity['category'];
    const date = str(row.date);
    const key = classKey(date, Number(row.block));
    const quickCapture = Boolean(row.quick_capture);
    const daily = category === 'notebook' && !quickCapture;
    if (daily && !notebooks.has(key)) notebooks.set(key, num(row.score));
    // Una revisión de libreta cuenta si esa clase se impartió antes de que el estudiante se retirara.
    const included = !daily || (classes.has(key) && !(withdrawnFrom && date >= withdrawnFrom));
    return {
      studentId: student.id,
      number: student.number,
      name: student.name,
      score: num(row.score),
      criterionLevels: json(row.criterion_levels, null),
      comment: str(row.comment),
      activityId: str(row.activity_id),
      title: str(row.title),
      date,
      category,
      maxPoints: Number(row.max_points),
      included,
      countedInPeriod:
        included &&
        !(quickNotebook && daily) &&
        !direct.categories.has(category) &&
        !(category === 'participation' && direct.participation.length > 0),
      gradedInCourse: Boolean(row.graded_in_course),
      quickCapture,
      rubric: json(row.rubric, []),
      indicatorPoints: json(row.indicator_points, []),
      scoringMode: row.scoring_mode as Activity['scoringMode'],
      competency:
        (str(row.competency) as CompetencyKey) ||
        (plan.categories.find((item) => item.key === category)?.competency ??
          (category === 'extra' ? defaultForCategory('extra') : null)),
      specificCompetencyId: str(row.specific_competency_id) || null,
      sequenceCode: str(row.sequence_code),
      sequenceActivityId: str(row.sequence_activity_id) || null,
      sequencePlannedPeriod: str(row.sequence_planned_period) || null,
      evidence: str(row.evidence),
      instrument: str(row.instrument),
      purpose: str(row.activity_purpose),
    };
  });
  const evidence: PeriodEvidence = {
    plan,
    sessions,
    taught,
    inDailyWindow: (date) =>
      (!dailyWindow.from || date >= dailyWindow.from) &&
      (!dailyWindow.to || date <= dailyWindow.to),
    grades,
    notebookOf: ({ date, block }) => notebooks.get(classKey(date, block)) ?? null,
    quickNotebook,
    direct,
    open: plan.endDate >= service.today(),
  };
  return { evidence, dailyWindow };
}

/** Asistencia del período: tres tardanzas equivalen a una ausencia. */
export function attendanceSummary(taught: readonly Session[]): StudentReport['attendance'] {
  const counted = taught.filter((session) => session.status !== 'R');
  const count = (mark: AttendanceMark) =>
    counted.filter((session) => session.status === mark).length;
  const [present, absent, late, excused] = [count('P'), count('A'), count('T'), count('E')];
  const sessions = counted.length;
  const pending = sessions - present - absent - late - excused;
  const credited = present + late - Math.floor(late / 3);
  return {
    present,
    absent,
    late,
    excused,
    pending,
    sessions,
    percent: sessions && !pending ? round((credited / sessions) * 100) : null,
  };
}

/** Puntos extra, aparte de las categorías. */
export function bonus({ grades, direct }: PeriodEvidence) {
  if (direct.categories.has('extra')) {
    const columns = direct.result!.columns.filter((column) => column.category === 'extra');
    return {
      points: round(sum(columns, (column) => direct.score(column) ?? 0)),
      possible: round(sum(columns, (column) => column.maxPoints)),
    };
  }
  const activities = grades.filter((grade) => grade.category === 'extra');
  return {
    points: round(sum(activities, (grade) => grade.score ?? 0)),
    possible: round(sum(activities, (grade) => grade.maxPoints)),
  };
}
