/** Informe de un estudiante en un período: asistencia, actividades, competencias y nota. */
import { perStudent } from '../batch-reader';
import { readClosedRules } from '../closed-rules';
import {
  type Activity,
  AppError,
  type AttendanceRow,
  type CategoryReport,
  type CompetencyKey,
  type CompetencyScore,
  COMPETENCY_GROUPS,
  type StudentReport,
} from '../model';
import { round, sessionStatus } from '../engine';
import { studentPeriodSheet } from '../period-sheet';
import { readCoursePeriodParts } from '../course-period-parts';
import {
  gradedCompetencies,
  gradeSource,
  profileChangesGrade,
  profileGrade,
  scaleLabel,
} from '../profile-grade';
import { recoverPeriod, RECOVERY_PERIODS } from '../recovery';
import { computeCourseBenchmark, numericPeriodScore } from '../student-profile';
import type { EvaluationProfileConfig } from '../evaluation-profile';
import { json, num, str, type Row } from '../values';
import {
  normalizedPlan,
  periodSheetWeights,
  defaultForCategory,
  indicatorRubricRatio,
  recordedPartsTotal,
} from './shared';
import type { RegistroService } from '../service';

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

const studentRecovery = perStudent(
  'SELECT rp1,rp2,rp3,rp4 FROM student_recoveries WHERE owner_id=$1 AND course_id=$2 AND student_id=$3',
  3,
);

/** Cómo quedó el período con su RP: la misma cuenta de la sábana anual sobre la nota del informe. */
async function periodRecovery(
  service: RegistroService,
  ownerId: string,
  report: StudentReport,
  profile: EvaluationProfileConfig,
): Promise<StudentReport['recovery']> {
  const column = RECOVERY_PERIODS.findIndex((period) => period === report.plan.period) + 1;
  const useProfileGrade = profileChangesGrade(profile);
  const score = numericPeriodScore(report, useProfileGrade);
  if (!column || score === null) return undefined;
  const { rows } = await service.db.query(studentRecovery, [
    ownerId,
    report.course.id,
    report.student.id,
  ]);
  const rp = num(rows[0]?.[`rp${column}`]);
  if (rp === null) return undefined;
  const { scale } = profile;
  // Con el cuadro directo o las cuatro partes, la nota no sale de las competencias.
  const competencies =
    gradeSource(report, useProfileGrade) === 'profile'
      ? gradedCompetencies(report.profileGrade)
      : [];
  const { effective } = recoverPeriod(score, competencies, rp, scale.passingScore);
  return effective === null || effective === score
    ? undefined
    : { rp, score: effective, label: scaleLabel(scale, effective).label };
}

export async function report(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  studentId: string,
  requestedPeriod?: string,
  options?: { includeBenchmark?: boolean },
): Promise<StudentReport> {
  await service.ensureOwner(ownerId);
  const c = await service.requireCourse(ownerId, courseId);
  const person = (await service.roster(ownerId, courseId)).find((s) => s.id === studentId);
  if (!person) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
  const livePlan = requestedPeriod
    ? await service.planForPeriod(ownerId, requestedPeriod)
    : await service.currentPlan(ownerId);
  // Un período cerrado se calcula siempre con las reglas de su cierre.
  const closed = (await readClosedRules(service.db, ownerId, courseId)).get(livePlan.period);
  const p = closed?.plan ? normalizedPlan(closed.plan) : livePlan;
  const sessions = (
    await service.db.query(studentSessions, [ownerId, courseId, studentId, p.startDate, p.endDate])
  ).rows;
  const withdrawal = await service.db.query(studentWithdrawal, [ownerId, courseId, studentId]);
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
  const dailyWindow = await service.dailyWindow(ownerId, courseId, p.period);
  const inDailyWindow = (date: string) =>
    (!dailyWindow.from || date >= dailyWindow.from) && (!dailyWindow.to || date <= dailyWindow.to);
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
    await service.db.query(studentGrades, [ownerId, courseId, studentId, p.period])
  ).rows;
  const sessionKeys = new Set(taught.map((s) => `${str(s.date)}:${Number(s.block)}`));
  const directEvaluation = await studentPeriodSheet(
    service.db,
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
    gradedInCourse: Boolean(r.graded_in_course),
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
  const directExtraPossible = directExtraColumns.reduce((sum, column) => sum + column.maxPoints, 0);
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
        directColumns.reduce((sum, column) => sum + (directEvaluation?.scores[column.id] ?? 0), 0),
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
            return [{ score: 0, max: num(session.participation_max) ?? maximum, absent: true }];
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
          return [{ score, max, absent: false }];
        });
        return {
          earned: round(entries.reduce((sum, entry) => sum + (entry.score ?? 0), 0)),
          possible: round(entries.reduce((sum, entry) => sum + entry.max, 0)),
          observed: round(
            entries.reduce((sum, entry) => sum + (entry.score === null ? 0 : entry.max), 0),
          ),
          graded: entries.filter((entry) => entry.score !== null).length,
          pending: entries.filter((entry) => entry.score === null).length,
          // Lo que valoró el docente: el cero de una ausencia no es una valoración.
          assessed: entries.filter((entry) => entry.score !== null && !entry.absent).length,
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
          assessed: gradedColumns.length,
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
          activities.reduce((sum, grade) => sum + (grade.score === null ? 0 : grade.maxPoints), 0),
      );
      participation.graded += activities.filter((grade) => grade.score !== null).length;
      participation.assessed += activities.filter((grade) => grade.score !== null).length;
      participation.pending += activities.filter((grade) => grade.score === null).length;
      const shares = cat.dailyWeights;
      const sharePoints = {
        participation: (cat.weight * shares.participation) / 100,
        behavior: (cat.weight * shares.behavior) / 100,
        discipline: (cat.weight * shares.discipline) / 100,
      };
      const conduct = directDiscipline.length
        ? discipline
        : {
            earned: round(behavior.earned + discipline.earned),
            possible: round(behavior.possible + discipline.possible),
            observed: round(behavior.observed + discipline.observed),
            assessed: behavior.assessed + discipline.assessed,
          };
      const observedShare = (item: Pick<typeof conduct, 'earned' | 'observed' | 'assessed'>) =>
        item.assessed && item.observed ? round((item.earned / item.observed) * 100) : null;
      const pointFor = (earned: number, possible: number, share: number) =>
        possible ? round((share * earned) / possible) : 0;
      const dailyBreakdown = {
        participation: {
          percentage: shares.participation,
          rawEarned: participation.earned,
          rawPossible: participation.possible,
          points: pointFor(participation.earned, participation.possible, sharePoints.participation),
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
      const periodOpen = p.endDate >= service.today();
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
        dailyObserved: {
          participation: observedShare(participation),
          behavior: observedShare(conduct),
        },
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
      observedPercent: observedDenominator ? round((rawEarned / observedDenominator) * 100) : null,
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
          Number.isInteger(levelIndex) && levelIndex! >= 0 && levelIndex! < criterion.levels.length;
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
        const participationPlan = p.categories.find((category) => category.key === 'participation');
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
      percentage: value.observedPossible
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
  const parts = await readCoursePeriodParts(service.db, ownerId, courseId, p.period, studentId);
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
        service.today(),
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
    closed?.profile ?? (await service.courseEvaluationProfileConfig(ownerId, courseId));
  const useProfileGrade = profileChangesGrade(evalProfile);
  const finalReport: StudentReport = {
    ...result,
    ...(closed?.profile ? { profileApplies: useProfileGrade } : {}),
    profileGrade: profileGrade(
      evalProfile,
      result,
      await service.specificCompetencies(ownerId, service.db, courseId),
    ),
  };
  const recovery = await periodRecovery(service, ownerId, finalReport, evalProfile);
  if (recovery) finalReport.recovery = recovery;
  if (options?.includeBenchmark) {
    const students = await service.roster(ownerId, courseId);
    const reader = service.forStudents(students);
    const allReports: StudentReport[] = [];
    for (const student of students) {
      if (student.id === studentId) {
        allReports.push(finalReport);
      } else {
        allReports.push(await reader.report(ownerId, courseId, student.id, p.period));
      }
    }
    finalReport.courseBenchmark = computeCourseBenchmark(allReports, useProfileGrade);
  }
  return finalReport;
}
