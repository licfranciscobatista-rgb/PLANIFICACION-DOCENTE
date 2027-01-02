/** Informe de un estudiante en un período: asistencia, actividades, competencias y nota. */
import { perStudent } from '../batch-reader';
import { readClosedRules } from '../closed-rules';
import { readCoursePeriodParts } from '../course-period-parts';
import { round, sessionStatus } from '../engine';
import type { EvaluationProfileConfig } from '../evaluation-profile';
import { AppError, type StudentReport } from '../model';
import {
  gradedCompetencies,
  gradeSource,
  profileChangesGrade,
  profileGrade,
  scaleLabel,
} from '../profile-grade';
import { recoverPeriod, RECOVERY_PERIODS } from '../recovery';
import type { RegistroService } from '../service';
import { computeCourseBenchmark, numericPeriodScore } from '../student-profile';
import { num, str } from '../values';
import { categoryReports } from './period-categories';
import { competencyScores } from './period-competencies';
import {
  attendanceSummary,
  bonus,
  readPeriodEvidence,
  sum,
  type PeriodEvidence,
  type Session,
} from './period-evidence';
import { normalizedPlan, recordedPartsTotal } from './shared';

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

type DirectMode = StudentReport['directEvaluationMode'];
const NOTICES: Record<NonNullable<DirectMode>, string[]> = {
  exclusive: [
    'El cuadro directo determina la nota del período; las actividades y valoraciones diarias se conservan aparte y no se suman otra vez.',
    'Los vacíos permanecen pendientes. La nota directa se completa cuando hay 100 puntos distribuidos y todas las columnas tienen nota.',
    'La captura diaria conserva asistencia, participación, comportamiento y disciplina en sus registros, aunque este cuadro sea la fuente de la nota final.',
  ],
  combined: [
    'Las columnas asignadas a una categoría entran directamente en esa parte de la matriz. Las actividades de esa misma categoría se conservan como evidencia, pero no se vuelven a sumar.',
    'Participación y Comportamiento y disciplina directas sustituyen su parte diaria dentro de los 15 puntos.',
    'Las columnas de cada categoría no pueden superar sus puntos disponibles; la distribución debe completar el máximo antes de cerrar la nota.',
    'Los puntos extra se suman aparte. Los campos vacíos siguen pendientes y un cero registrado sí cuenta como cero.',
  ],
};
const DAILY_NOTICES = [
  'Solo las sesiones del horario con marcas de asistencia cuentan como impartidas. Una fecha fuera del calendario no se convierte en ausencia ni en clase no impartida.',
  'El porcentaje usa las sesiones trabajadas; las excusas quedan registradas por separado, tres tardanzas equivalen a una ausencia y R se aplica desde la fecha de retiro.',
  'Participación obtiene cero cuando hay ausencia o excusa; comportamiento y disciplina no se valoran si el estudiante no asistió.',
  'El resumen por competencia suma puntos asignados a criterios; el cálculo de nota final por categoría sigue separado.',
  'Los puntos extra se suman aparte de las cinco categorías y no cambian sus máximos.',
  'La nota final permanece pendiente mientras falten actividades, calificaciones o sesiones previstas.',
];
function notices({ grades }: PeriodEvidence, mode: DirectMode, parts: boolean) {
  const list = [...(mode ? NOTICES[mode] : DAILY_NOTICES)];
  if (!mode && grades.some((grade) => !grade.included && grade.score !== null))
    list.push(
      'Hay notas de libreta conservadas en fechas sin clase impartida; no se incluyen en el cálculo diario.',
    );
  if (parts)
    list.push(
      'La nota oficial de este curso se obtiene de cuatro partes de 25 puntos; las categorías anteriores quedan como respaldo.',
    );
  return list;
}

/** Nota del período y lo acumulado hasta ahora, según de dónde salga la nota del curso. */
function totals(
  { plan, direct }: PeriodEvidence,
  categories: StudentReport['categories'],
  parts: StudentReport['parts'] | null,
  mode: DirectMode,
  bonusPoints: number,
): Pick<StudentReport, 'total' | 'provisionalTotal'> {
  if (parts) {
    const provisionalTotal = recordedPartsTotal(parts);
    const complete = parts.every((part) => part.points !== null);
    return { total: complete ? provisionalTotal : null, provisionalTotal };
  }
  if (mode === 'exclusive')
    return { total: direct.result!.total, provisionalTotal: direct.result!.accumulated };
  const known = categories.filter((category) => category.points !== null);
  const earned = round(sum(known, (category) => category.points!) + bonusPoints);
  const complete =
    plan.status === 'confirmed' &&
    categories.every((category) => !category.provisional && category.points !== null);
  return {
    total: complete ? earned : null,
    provisionalTotal: known.length || bonusPoints ? earned : null,
  };
}

/** Una clase en la línea de tiempo: sin asistencia no hay conducta que mostrar. */
const timelineOf =
  (inDailyWindow: PeriodEvidence['inDailyWindow'], today: string) =>
  ({ status, scores, ...session }: Session): StudentReport['timeline'][number] => {
    const away = status === 'A' || status === 'E';
    const observed = away || status === 'R' ? null : scores;
    return {
      inDailyWindow: inDailyWindow(session.date),
      skipped: session.skipped,
      date: session.date,
      block: session.block,
      status,
      behavior: observed?.behavior ?? null,
      discipline: observed?.discipline ?? null,
      participation: away ? 0 : (observed?.participation ?? null),
      dailyAssessmentRequired: session.assessmentRequired,
      comment: session.comment,
      sessionStatus: sessionStatus(
        session.date,
        session.taught ? ['P'] : [],
        today,
        session.scheduled,
      ),
    };
  };

export async function report(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  studentId: string,
  requestedPeriod?: string,
  options?: { includeBenchmark?: boolean },
): Promise<StudentReport> {
  await service.ensureOwner(ownerId);
  const course = await service.requireCourse(ownerId, courseId);
  const student = (await service.roster(ownerId, courseId)).find((item) => item.id === studentId);
  if (!student) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
  const livePlan = requestedPeriod
    ? await service.planForPeriod(ownerId, requestedPeriod)
    : await service.currentPlan(ownerId);
  // Un período cerrado se calcula siempre con las reglas de su cierre.
  const closed = (await readClosedRules(service.db, ownerId, courseId)).get(livePlan.period);
  const plan = closed?.plan ? normalizedPlan(closed.plan) : livePlan;
  const { evidence, dailyWindow } = await readPeriodEvidence(
    service,
    ownerId,
    courseId,
    student,
    plan,
    closed,
  );
  const parts = await readCoursePeriodParts(service.db, ownerId, courseId, plan.period, studentId);
  const directEvaluation = evidence.direct.result;
  const mode: DirectMode =
    directEvaluation &&
    (directEvaluation.columns.some((column) => Boolean(column.category))
      ? 'combined'
      : 'exclusive');
  const categories = categoryReports(evidence);
  const extra = parts || mode === 'exclusive' ? { points: 0, possible: 0 } : bonus(evidence);
  const result: StudentReport = {
    ...(parts ? { parts } : {}),
    student,
    course: { id: str(course.id), code: str(course.code), name: str(course.name) },
    plan,
    attendance: attendanceSummary(evidence.taught),
    categories,
    competencies: competencyScores(evidence),
    ...(directEvaluation ? { directEvaluation, directEvaluationMode: mode } : {}),
    bonusPoints: extra.points,
    bonusPossible: extra.possible,
    ...totals(evidence, categories, parts, mode, extra.points),
    grades: evidence.grades,
    dailyWindow,
    timeline: evidence.sessions.map(timelineOf(evidence.inDailyWindow, service.today())),
    notices: notices(evidence, mode, Boolean(parts)),
  };
  const profile =
    closed?.profile ?? (await service.courseEvaluationProfileConfig(ownerId, courseId));
  const useProfileGrade = profileChangesGrade(profile);
  const competencies = await service.specificCompetencies(ownerId, service.db, courseId);
  const finalReport: StudentReport = {
    ...result,
    ...(closed?.profile ? { profileApplies: useProfileGrade } : {}),
    profileGrade: profileGrade(profile, result, competencies),
  };
  const recovery = await periodRecovery(service, ownerId, finalReport, profile);
  if (recovery) finalReport.recovery = recovery;
  if (options?.includeBenchmark) {
    const students = await service.roster(ownerId, courseId);
    const reader = service.forStudents(students);
    const reports: StudentReport[] = [];
    for (const { id } of students)
      reports.push(
        id === studentId ? finalReport : await reader.report(ownerId, courseId, id, plan.period),
      );
    finalReport.courseBenchmark = computeCourseBenchmark(reports, useProfileGrade);
  }
  return finalReport;
}
