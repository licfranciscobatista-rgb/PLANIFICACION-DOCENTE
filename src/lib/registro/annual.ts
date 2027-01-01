/** Cierre del año: recuperaciones, completivo, extraordinario y situación final. */
import { z } from 'zod';
import { lockCourse } from '../course-documents';
import { educationLevelKeySchema, getEducationLevelSpec, type EducationLevelKey } from '../minerd';
import {
  FINAL_STAGES,
  RECOVERY_PERIODS,
  computeAnnualStudentRow,
  emptyRecoveryRecord,
  isLpiRecovery,
  nearPassingStudents,
  sameRecovery,
  saveRecoveriesSchema,
  yearEnded,
  type CourseAnnualRecoverySummary,
  type FinalDecision,
  type NearPassingStudent,
  type RecoveryPeriodKey,
  type StudentRecoveryRecord,
} from '../recovery';
import { AppError } from '../model';
import {
  comparablePeriodScore,
  gradedCompetencies,
  ledgerGrade,
  ledgerProfileGrade,
} from '../profile-grade';
import { json, num, str } from '../values';
import { parse, uid } from './shared';
import type { RegistroService } from '../service';

const recoveryFields =
  'student_id,rp1,rp2,rp3,rp4,completivo_exam,extraordinario_exam,notes,final_decision';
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
    decision: json<FinalDecision | null>(row.final_decision, null),
  };
}

export async function annualRecovery(
  service: RegistroService,
  ownerId: string,
  courseId: string,
): Promise<CourseAnnualRecoverySummary> {
  await service.ensureOwner(ownerId);
  const courseRow = (
    await service.db.query(
      'SELECT id,code,name,education_level,grade_level,subject,closed_periods FROM courses WHERE owner_id=$1 AND id=$2',
      [ownerId, courseId],
    )
  ).rows[0];
  if (!courseRow) throw new AppError(404, 'No se encontró el curso.');
  const parsedLevel = educationLevelKeySchema.safeParse(courseRow.education_level);
  const educationLevel: EducationLevelKey | null = parsedLevel.success ? parsedLevel.data : null;
  const spec = getEducationLevelSpec(educationLevel);
  const profile = await service.courseEvaluationProfileConfig(ownerId, courseId);

  const [students, plans, recRes, registerSummary] = await Promise.all([
    service.roster(ownerId, courseId),
    service.coursePlans(ownerId, courseId),
    service.db.query(
      `SELECT ${recoveryFields} FROM student_recoveries WHERE owner_id=$1 AND course_id=$2`,
      [ownerId, courseId],
    ),
    service.registerSummary(ownerId, courseId),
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
  const reader = service.forStudents(students);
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
          const { score } = ledgerGrade(row);
          // A partial sum while the period runs must not ask for RP nor lower the CF.
          return [
            row.student.id,
            {
              score,
              // Con notas que todavía no forman la del período, está en curso y no «sin notas».
              inProgress:
                comparablePeriodScore(row) === null &&
                (score !== null || row.weightedTotal !== null),
              // Each competency of the period, so RP and the final grade work per competency.
              competencies: gradedCompetencies(ledgerProfileGrade(row)),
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
      gradeLevel: str(courseRow.grade_level),
    }),
  );

  return {
    course: {
      id: str(courseRow.id),
      code: str(courseRow.code),
      name: str(courseRow.name),
      educationLevel,
      gradeLevel: str(courseRow.grade_level),
      subject: str(courseRow.subject),
    },
    passingScore: profile.scale.passingScore,
    minAttendancePercent: spec?.minAttendancePercent ?? 80,
    scaleType: profile.scale.type,
    hasCompletivoExtraordinario: spec?.hasCompletivoExtraordinario ?? false,
    qualitativeOnly: spec?.qualitativeOnly ?? profile.scale.type === 'minerd_lpi',
    yearEnded: yearEnded(courseRow.closed_periods as string[], plans, service.today()),
    rows,
  };
}

/**
 * Notas finales a un paso del mínimo que esperan la decisión del docente, en todos sus cursos
 * abiertos cuyo año ya terminó. Mientras dure el año no calcula nada.
 */
export async function pendingFinalDecisions(
  service: RegistroService,
  ownerId: string,
): Promise<NearPassingStudent[]> {
  await service.ensureOwner(ownerId);
  const courses = (
    await service.db.query<{ id: string }>(
      `SELECT c.id FROM courses c
       WHERE c.owner_id=$1 AND NOT c.archived AND NOT 'ANUAL'=ANY(c.closed_periods)
         AND ('P4'=ANY(c.closed_periods) OR EXISTS(
           SELECT 1 FROM evaluation_plans e
           WHERE e.owner_id=$1 AND e.period='P4' AND e.config->>'endDate'<$2))
       ORDER BY c.code`,
      [ownerId, service.today()],
    )
  ).rows;
  const pending: NearPassingStudent[] = [];
  // De uno en uno: cada sábana lee cuatro períodos completos.
  for (const { id } of courses)
    for (const item of nearPassingStudents(await service.annualRecovery(ownerId, id)))
      if (item.choice === null) pending.push(item);
  return pending;
}

const decideFinalGradeSchema = z.object({
  courseId: uid,
  studentId: uid,
  stage: z.enum(FINAL_STAGES),
  /** La nota que el docente tenía en pantalla. */
  exact: z.number().finite(),
  choice: z.enum(['raised', 'kept']),
});

/**
 * Guarda lo que el docente decidió sobre una nota final a un paso del mínimo. Vale para esa nota
 * exacta; si cambió desde que la vio, no se guarda nada y se le pide revisarla.
 */
export async function decideFinalGrade(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<NearPassingStudent> {
  const value = parse(decideFinalGradeSchema, input);
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, value.courseId);
  return service.db.transaction(async (tx) => {
    // Espera a las notas que se estén guardando: se decide sobre la última.
    await lockCourse(tx, ownerId, value.courseId);
    await service.assertCourseEditable(tx, ownerId, value.courseId, 'ANUAL');
    const summary = await service.within(tx).annualRecovery(ownerId, value.courseId);
    const row = summary.rows.find((item) => item.student.id === value.studentId);
    if (!row) throw new AppError(404, 'El estudiante no pertenece a este curso.', 'NOT_FOUND');
    const near = row.nearPassing;
    if (near?.stage !== value.stage || near.exact !== value.exact)
      throw new AppError(
        409,
        `La nota final de ${row.student.name} cambió desde que la viste. Ahora: ${near?.exact ?? row.finalScore ?? 'pendiente'}, ${row.statusLabel}. Revísala antes de decidir.`,
        'FINAL_GRADE_CHANGED',
      );
    const student = nearPassingStudents(summary).find(
      (item) => item.studentId === value.studentId,
    )!;
    if (near.choice === value.choice) return student;
    const decision: FinalDecision = {
      choice: value.choice,
      stage: near.stage,
      exact: near.exact,
      decidedAt: new Date().toISOString(),
    };
    await tx.query(
      `INSERT INTO student_recoveries(owner_id,course_id,student_id,final_decision) VALUES($1,$2,$3,$4::jsonb)
       ON CONFLICT(owner_id,course_id,student_id) DO UPDATE SET final_decision=EXCLUDED.final_decision,updated_at=now()`,
      [ownerId, value.courseId, value.studentId, JSON.stringify(decision)],
    );
    await service.log(
      tx,
      ownerId,
      'student.final-grade.decided',
      value.studentId,
      { decision: row.recovery.decision },
      {
        student: row.student.name,
        course: summary.course.code,
        decision,
        finalScore: decision.choice === 'raised' ? summary.passingScore : near.exact,
      },
    );
    return { ...student, choice: decision.choice, decidedAt: decision.decidedAt };
  });
}

export async function saveRecoveries(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<CourseAnnualRecoverySummary> {
  const value = parse(saveRecoveriesSchema, input);
  await service.ensureOwner(ownerId);
  await service.requireCourse(ownerId, value.courseId);
  const studentIds = value.rows.map((row) => row.studentId);
  if (new Set(studentIds).size !== studentIds.length)
    throw new AppError(400, 'Un estudiante aparece más de una vez en la hoja de recuperación.');
  await service.db.transaction(async (tx) => {
    // También cubre a quien todavía no tiene fila de recuperación, que no se podría bloquear.
    const course = await lockCourse(tx, ownerId, value.courseId);
    const level = educationLevelKeySchema.safeParse(course.education_level);
    const spec = level.success ? getEducationLevelSpec(level.data) : null;
    await service.assertCourseEditable(tx, ownerId, value.courseId);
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
        !sameRecovery(row.before, stored.get(row.studentId) ?? emptyRecoveryRecord(row.studentId)),
    );
    if (changed)
      throw new AppError(
        409,
        `La recuperación de ${enrolled.find((item) => str(item.id) === changed.studentId)!.name} cambió en otra ventana. No se guardó nada: recarga la hoja para ver lo último antes de corregirla.`,
        'REVISION_CONFLICT',
      );
    // En un nivel sin nota numérica no hay exámenes y la RP es una letra; el cierre lo exige. Solo se
    // mira lo que cambia: lo que guardó una versión anterior se puede corregir poco a poco.
    if (spec?.qualitativeOnly)
      for (const row of value.rows) {
        const saved = stored.get(row.studentId) ?? emptyRecoveryRecord(row.studentId);
        const name = enrolled.find((item) => str(item.id) === row.studentId)!.name;
        const exams = ['completivoExam', 'extraordinarioExam'] as const;
        if (exams.some((field) => row[field] !== null && row[field] !== saved[field]))
          throw new AppError(
            400,
            `${spec.label} no tiene Completivo ni Extraordinario. Quita esa nota de ${name}.`,
          );
        const periods = ['rp1', 'rp2', 'rp3', 'rp4'] as const;
        if (periods.some((field) => row[field] !== saved[field] && !isLpiRecovery(row[field])))
          throw new AppError(
            400,
            `En ${spec.label} la recuperación se registra con L, P o I, no con números. Revisa la de ${name}.`,
          );
      }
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
    await service.log(
      tx,
      ownerId,
      'course.recoveries.saved',
      value.courseId,
      { rows: before },
      { rows },
    );
  });
  return service.annualRecovery(ownerId, value.courseId);
}
