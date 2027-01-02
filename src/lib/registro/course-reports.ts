/** Informes de un curso completo, leídos una vez para toda la lista. */
import { yearForWorkspace } from '../school-years';
import {
  AppError,
  type CompetencyKey,
  COMPETENCY_GROUPS,
  type CourseExecutiveReport,
  type CourseEvidence,
  type CourseFamilyReports,
  type StudentAcrossCourses,
  type GradeRow,
  type Student,
  type StudentReport,
  type StudentRiskLevel,
} from '../model';
import { round } from '../engine';
import { hasNoRetention } from '../minerd';
import { LEVEL_NAMES, levelCode, profileChangesGrade } from '../profile-grade';
import {
  closedPeriodScore,
  hasEvidence,
  riskStatus,
  numericPeriodScore,
  settledGrade,
  studentRiskAssessment,
} from '../student-profile';
import { raisedFrom, yearEnded, yearOutcome } from '../recovery';
import { otherEnrolments } from '../student-identity';
import { computeReteachingAnalytics } from '../classroom-analytics';
import type { EvidenceBooklet } from '../evidence-booklet';
import { json, num, str, type Row } from '../values';
import { activityFields, courseHeading, student } from './shared';
import type { RegistroService } from '../service';

export async function courseExecutiveReport(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  requestedPeriod?: string,
): Promise<CourseExecutiveReport> {
  await service.ensureOwner(ownerId);
  const course = await service.requireCourse(ownerId, courseId);
  const students = await service.roster(ownerId, courseId);
  const reader = service.forStudents(students);
  const [plans, currentPlan, evalProfile, registerSummary, followupCounts] = await Promise.all([
    reader.coursePlans(ownerId, courseId),
    reader.currentPlan(ownerId),
    reader.courseEvaluationProfileConfig(ownerId, courseId),
    reader.registerSummary(ownerId, courseId),
    service.db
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
  const heading = courseHeading(course);
  const noRetention = hasNoRetention(heading.educationLevel, str(course.grade_level));
  const dirFollowups = new Map(
    followupCounts.rows.map((row) => [str(row.student_id), Number(row.count)] as const),
  );

  // Load reports per period so longitudinal trends and P1-P4 matrix are exact.
  const reportsByPeriod = new Map<string, StudentReport[]>();
  for (const p of plans) {
    const list: StudentReport[] = [];
    for (const student of students) {
      list.push(await reader.report(ownerId, courseId, student.id, p.period));
    }
    reportsByPeriod.set(p.period, list);
  }
  const finals = new Map(
    (await reader.annualRecovery(ownerId, courseId)).rows.map((row) => [row.student.id, row]),
  );

  const register = new Map(registerSummary.rows.map((row) => [row.student.id, row]));

  const avgNumbers = (values: number[]) =>
    values.length ? round(values.reduce((sum, item) => sum + item, 0) / values.length) : null;

  // Solo notas cerradas: los puntos acumulados de un período abierto no son una nota. Una
  // recuperación ya es una evaluación terminada, y así la cuentan la ficha, la sábana y el acta.
  const settledScore = (item: StudentReport) =>
    item.recovery?.score ?? closedPeriodScore(item, useProfileGrade);
  const periodTrends: CourseExecutiveReport['periodTrends'] = plans.map((p) => {
    const list = (reportsByPeriod.get(p.period) ?? []).filter((item) => item.student.active);
    const scores = list.map(settledScore).filter((value): value is number => value !== null);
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
    const beforeRecovery: Record<string, number> = {};
    const closedGrades: Record<string, number | null> = {};
    const studentPeriodReports: StudentReport[] = [];
    for (const p of plans) {
      const rep = (reportsByPeriod.get(p.period) ?? []).find(
        (item) => item.student.id === student.id,
      );
      if (rep) {
        studentPeriodReports.push(rep);
        const score = numericPeriodScore(rep, useProfileGrade);
        periodGrades[p.period] = rep.recovery?.score ?? score;
        if (rep.recovery && score !== null) beforeRecovery[p.period] = score;
        closedGrades[p.period] = settledScore(rep);
      } else {
        periodGrades[p.period] = null;
        closedGrades[p.period] = null;
      }
    }
    // La nota del año es la de la sábana anual: cuenta la recuperación, el Completivo, el
    // Extraordinario y lo que decidió el docente si quedó a un paso del mínimo. Antes de tener los
    // cuatro períodos también, para que los dos documentos digan lo mismo.
    const final = finals.get(student.id)!;
    const finalAverage = final.finalScore;
    const year = {
      periodGrades,
      beforeRecovery,
      openPeriods: final.periods.filter((item) => item.inProgress).map((item) => item.period),
      finalAverage,
      finalProvisional: final.annualProvisional,
    };
    const raised = raisedFrom(final);

    if (selectedPeriod === 'ANUAL') {
      // La del registro oficial, que es la que decide el 80 % en la sábana. Promediar los
      // porcentajes de cada período daba otra cifra, y dejaba fuera los que tienen marcas pendientes.
      const marks = register.get(student.id);
      const attendance = marks?.attendancePercent ?? null;
      const tardies = marks?.late ?? 0;
      const gradedActivitiesCount = studentPeriodReports.reduce(
        (sum, item) => sum + item.grades.filter((g) => g.score !== null).length,
        0,
      );
      const totalActivitiesCount = studentPeriodReports.reduce(
        (sum, item) => sum + item.grades.filter((g) => g.included).length,
        0,
      );
      let riskLevel: StudentRiskLevel = 'en_ruta';
      const riskReasons: string[] = [];
      if (noRetention) {
        // Donde nadie repite no hay mínimo que alcanzar: se dice en qué nivel va, no cuánto le falta.
        const level = finalAverage === null ? 'L' : levelCode(finalAverage);
        if (level !== 'L') {
          riskLevel = level === 'I' ? 'apoyo_prioritario' : 'atencion';
          riskReasons.push(
            `${final.annualProvisional ? 'Lleva' : 'Cerró'} el año en «${level} · ${LEVEL_NAMES[level]}».`,
          );
        }
      } else if (finalAverage !== null && finalAverage < passingScore) {
        riskLevel = 'apoyo_prioritario';
        riskReasons.push(
          `Promedio anual (${finalAverage}) por debajo del mínimo (${passingScore}).`,
        );
      } else if (raised !== null) {
        riskLevel = 'atencion';
        riskReasons.push(`Nota elevada de ${raised} a ${finalAverage} por decisión del docente.`);
      } else if (finalAverage !== null && finalAverage < passingScore + 5) {
        riskLevel = 'atencion';
        riskReasons.push(`Promedio anual en zona límite (${finalAverage}).`);
      }
      if (attendance !== null && attendance < 80) {
        riskLevel = 'apoyo_prioritario';
        riskReasons.push(`Asistencia anual crítica (${attendance} %).`);
      } else if (attendance !== null && attendance < 85) {
        if (riskLevel === 'en_ruta') riskLevel = 'atencion';
        riskReasons.push(`Asistencia anual en seguimiento (${attendance} %).`);
      }
      if (tardies >= 6) {
        if (riskLevel === 'en_ruta') riskLevel = 'atencion';
        riskReasons.push(`${tardies} tardanzas acumuladas en el año.`);
      }
      return {
        student,
        ...year,
        selectedGrade: finalAverage,
        selectedGradeLabel: finalAverage === null ? 'Pendiente' : `${finalAverage} / 100`,
        raisedFrom: raised,
        attendancePercent: attendance,
        absences: marks?.absent ?? 0,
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
    const gradeSummary = activeRep ? settledGrade(activeRep, useProfileGrade) : null;
    const risk = activeRep
      ? studentRiskAssessment(activeRep, {
          passingScore,
          useProfileGrade,
          previousPeriodScore: prevScore,
        })
      : { level: 'en_ruta' as StudentRiskLevel, reasons: [] as string[] };
    return {
      student,
      ...year,
      selectedGrade: activeRep ? settledScore(activeRep) : null,
      selectedGradeLabel: !gradeSummary
        ? 'Pendiente'
        : gradeSummary.inProgress && gradeSummary.value !== 'Pendiente'
          ? `${gradeSummary.value} (en curso)`
          : gradeSummary.value,
      raisedFrom: raised,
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

  const everyonePasses = noRetention && selectedPeriod === 'ANUAL';
  const passingCount = scoredActive.filter(
    (value) => everyonePasses || value >= passingScore,
  ).length;
  const failingCount = scoredActive.length - passingCount;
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
  // Una competencia que nadie ha evaluado todavía no es un logro de cero: no se incluye.
  const competencyAverages: CourseExecutiveReport['competencyAverages'] = COMPETENCY_GROUPS.filter(
    (group) => compStats.get(group.key)?.values.length,
  ).map((group) => {
    const item = compStats.get(group.key)!;
    return {
      key: group.key,
      label: item.label,
      averagePercentage: avgNumbers(item.values),
      evaluatedStudents: item.students.size,
    };
  });

  return {
    course: heading,
    period: selectedPeriod,
    availablePeriods,
    passingScore,
    noRetention,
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
    generatedAt: service.today(),
  };
}

/**
 * Lo que llevan los boletines de un curso, leído una sola vez para toda la lista. Con `studentId`
 * devuelve solo el de ese estudiante. El boletín es de un período; si se pide el año completo se
 * usa el período activo, porque su evolución ya incluye los demás.
 */
export async function familyReports(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  options: { period?: string; studentId?: string } = {},
): Promise<CourseFamilyReports> {
  await service.ensureOwner(ownerId);
  const course = await service.requireCourse(ownerId, courseId);
  const roster = await service.roster(ownerId, courseId);
  const students = options.studentId
    ? roster.filter((item) => item.id === options.studentId)
    : roster.filter((item) => item.active);
  if (options.studentId && !students.length)
    throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
  const [current, plans, teacherProfile, courseProfile] = await Promise.all([
    service.currentPlan(ownerId),
    service.coursePlans(ownerId, courseId),
    service.teacherProfile(ownerId),
    service.courseEvaluationProfileConfig(ownerId, courseId),
  ]);
  const period = options.period && options.period !== 'ANUAL' ? options.period : current.period;
  if (!plans.some((item) => item.period === period))
    throw new AppError(404, `No hay un plan guardado para ${period}.`, 'NOT_FOUND');
  // Las mismas reglas que la ficha del estudiante y el informe a dirección: las del curso.
  const useProfileGrade = profileChangesGrade(courseProfile);
  const reader = service.forStudents(students);
  // La situación final solo existe con el año terminado; antes no se calcula la sábana del curso.
  const annual = yearEnded(course.closed_periods as string[], plans, service.today())
    ? await reader.annualRecovery(ownerId, courseId)
    : null;
  const reports: CourseFamilyReports['reports'] = [];
  for (const student of students) {
    const periodEvolution = [];
    let selected: StudentReport | undefined;
    for (const item of plans) {
      const report = await reader.report(ownerId, courseId, student.id, item.period);
      if (item.period === period) selected = report;
      periodEvolution.push({
        period: item.period,
        score: report.recovery?.score ?? numericPeriodScore(report, useProfileGrade),
        recovered: Boolean(report.recovery),
        attendance: report.attendance.percent,
      });
    }
    reports.push({
      report: selected!,
      periodEvolution,
      outcome: annual && yearOutcome(annual, student.id),
      followups: await reader.studentFollowups(ownerId, courseId, student.id),
    });
  }
  return {
    course: courseHeading(course),
    period,
    teacherProfile,
    useProfileGrade,
    passingScore: courseProfile.scale.passingScore,
    reports,
  };
}

/** Qué competencias e indicadores conviene volver a enseñar en un período, y quién lo necesita. */
export async function courseInsights(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  period: string,
) {
  const annualSummary = await service.annualRecovery(ownerId, courseId);
  const [evidence, attendance, followups, timetable, competencies, students] = await Promise.all([
    service.courseEvidence(ownerId, courseId),
    service.courseAttendance(ownerId, courseId),
    service.allFollowups(ownerId, courseId),
    service.teacherTimetable(ownerId),
    service.specificCompetencies(ownerId, service.db, courseId),
    service.roster(ownerId, courseId),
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
export async function periodReports(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  periods: string[],
) {
  const students = await service.roster(ownerId, courseId);
  const reader = service.forStudents(students);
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
export async function evidenceBooklet(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  requested: string,
): Promise<EvidenceBooklet> {
  const { activities } = await service.courseEvidence(ownerId, courseId);
  const [course, plans, teacherProfile, profile, competencies, followups] = await Promise.all([
    service.db.query('SELECT code,name,subject FROM courses WHERE owner_id=$1 AND id=$2', [
      ownerId,
      courseId,
    ]),
    service.coursePlans(ownerId, courseId),
    service.teacherProfile(ownerId),
    service.courseEvaluationProfileConfig(ownerId, courseId),
    service.specificCompetencies(ownerId, service.db, courseId),
    service.allFollowups(ownerId, courseId),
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
  const reports = await service.periodReports(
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
export async function courseEvidence(
  service: RegistroService,
  ownerId: string,
  courseId: string,
): Promise<CourseEvidence> {
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, courseId);
  const [roster, activityRows, gradeRows, ratingRows] = await Promise.all([
    service.roster(ownerId, courseId),
    service.db.query(
      `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND course_id=$2 ORDER BY period,activity_date,title,id`,
      [ownerId, courseId],
    ),
    service.db.query(
      'SELECT activity_id,student_id,score,criterion_levels,comment FROM grades WHERE owner_id=$1 AND course_id=$2',
      [ownerId, courseId],
    ),
    service.db.query(
      `SELECT r.activity_id,r.student_id,jsonb_object_agg(r.criterion_key,r.level_position) AS levels
       FROM grade_criterion_ratings r JOIN activities a ON a.id=r.activity_id AND a.owner_id=r.owner_id
       WHERE r.owner_id=$1 AND a.course_id=$2 GROUP BY r.activity_id,r.student_id`,
      [ownerId, courseId],
    ),
  ]);
  const key = (row: Row) => `${str(row.activity_id)}:${str(row.student_id)}`;
  const saved = new Map(gradeRows.rows.map((row) => [key(row), row]));
  const levels = new Map(ratingRows.rows.map((row) => [key(row), row.levels]));
  const activities = await service.activitiesWithCriteria(ownerId, activityRows.rows);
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

/** Un estudiante en todas las listas del docente: notas por período, asistencia y bitácora. */
export async function studentAcrossCourses(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  studentId: string,
  requestedPeriod?: string,
): Promise<StudentAcrossCourses> {
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, courseId);
  const rows = (
    await service.db.query(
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
  const period = requestedPeriod || (await service.currentPlan(ownerId)).period;
  const result: StudentAcrossCourses['courses'] = [];
  for (const item of [
    { course, student: person, matchedBy: 'actual' as const },
    ...otherEnrolments([...courses.values()], courseId, person),
  ]) {
    const [plans, config] = await Promise.all([
      service.coursePlans(ownerId, item.course.id),
      service.courseEvaluationProfileConfig(ownerId, item.course.id),
    ]);
    const useProfileGrade = profileChangesGrade(config);
    const reader = service.forStudents([item.student]);
    const periods: StudentAcrossCourses['courses'][number]['periods'] = [];
    let selected: { report: StudentReport; previous: number | null } | null = null;
    for (const plan of plans) {
      const report = await reader.report(ownerId, item.course.id, item.student.id, plan.period);
      const { value, inProgress } = settledGrade(report, useProfileGrade);
      if (plan.period === period)
        selected = { report, previous: periods[periods.length - 1]?.score ?? null };
      periods.push({
        period: plan.period,
        value,
        score: report.recovery?.score ?? numericPeriodScore(report, useProfileGrade),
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

export async function competencySummary(
  service: RegistroService,
  ownerId: string,
  courseId: string,
) {
  await service.ensureOwner(ownerId);
  const course = await service.requireCourse(ownerId, courseId);
  const students = await service.roster(ownerId, courseId);
  const reader = service.forStudents(students);
  const reports: StudentReport[] = [];
  for (const student of students) reports.push(await reader.report(ownerId, courseId, student.id));
  const groups = COMPETENCY_GROUPS.filter((group) =>
    reports.some((report) => report.competencies.some((item) => item.key === group.key)),
  ).map(({ key, label }) => ({ key, label }));
  return {
    course: { id: str(course.id), code: str(course.code), name: str(course.name) },
    period: reports[0]?.plan.period ?? (await service.currentPlan(ownerId)).period,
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
