import { getEducationLevelSpec, type EducationLevelKey } from './minerd';
import type { Activity, Course, GradeRow, SpecificCompetency } from './model';
import {
  type AnnualStudentRow,
  type CourseAnnualRecoverySummary,
  isLpiRecovery,
  isNearPassing,
  recoveredScore,
} from './recovery';

export type ComplianceSeverity = 'error' | 'warning' | 'info';

export type ComplianceIssueCode =
  | 'EMPTY_ROSTER'
  | 'ALL_STUDENTS_WITHDRAWN'
  | 'QUALITATIVE_NUMERIC_SCALE'
  | 'QUALITATIVE_HAS_RECOVERY_OR_EXAM'
  | 'QUALITATIVE_INVALID_STATUS'
  | 'PRIMARIA_C2_COMPLETIVO_FORBIDDEN'
  | 'RP_DECREASED_SCORE'
  | 'RP_APPLIED_ABOVE_PASSING'
  | 'IN_PROGRESS_PENALIZED'
  | 'COMPLETIVO_FORMULA_MISMATCH'
  | 'EXTRAORDINARIO_FORMULA_MISMATCH'
  | 'EXTRAORDINARIO_WITHOUT_COMPLETIVO'
  | 'BORDERLINE_FINAL_SCORE'
  | 'BORDERLINE_PERIOD_SCORE'
  | 'ATTENDANCE_BELOW_80_PROMOTED'
  | 'PENDING_PERIOD_GRADES'
  | 'PARTIAL_RUBRIC_RATINGS'
  | 'TECH_MISSING_RA_CODES';

export interface MinerdComplianceIssue {
  code: ComplianceIssueCode;
  severity: ComplianceSeverity;
  studentId?: string;
  studentName?: string;
  period?: string;
  message: string;
}

export interface OfficialAttendanceCalculation {
  totalSessions: number;
  present: number;
  absent: number;
  late: number;
  excused: number;
  tardyConvertedAbsences: number;
  effectiveAbsences: number;
  percent: number | null;
  minRequired: number;
  belowMinimum: boolean;
}

export interface MinerdCourseAuditInput {
  course?: Pick<Course, 'id' | 'code' | 'name' | 'educationLevel' | 'students'> | null;
  annualSummary: CourseAnnualRecoverySummary;
  specificCompetencies?: SpecificCompetency[];
  activities?: Activity[];
  gradesByActivity?: Record<string, GradeRow[]>;
}

export interface MinerdCourseAuditReport {
  courseId: string;
  courseCode: string;
  educationLevel: EducationLevelKey | null;
  qualitativeOnly: boolean;
  /** Nunca bloquea el cierre libre del docente; informa estado para cierre oficial. */
  canFreeClose: true;
  readyForOfficialClosure: boolean;
  activeStudents: number;
  withdrawnStudents: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  issues: MinerdComplianceIssue[];
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * Calcula el porcentaje oficial de asistencia según normativa MINERD:
 * - Cada 3 tardanzas (T) equivalen a 1 ausencia (A).
 * - Las excusas (E) cuentan como sesiones válidas sin penalizar como inasistencia,
 *   salvo política distinta; el umbral oficial de promoción es 80 %.
 */
export function computeOfficialAttendancePercent(input: {
  present: number;
  absent: number;
  late: number;
  excused?: number;
  minRequired?: number;
}): OfficialAttendanceCalculation {
  const present = Math.max(0, Math.trunc(input.present));
  const absent = Math.max(0, Math.trunc(input.absent));
  const late = Math.max(0, Math.trunc(input.late));
  const excused = Math.max(0, Math.trunc(input.excused ?? 0));
  const minRequired = input.minRequired ?? 80;

  const totalSessions = present + absent + late + excused;
  const tardyConvertedAbsences = Math.floor(late / 3);
  const effectiveAbsences = Math.min(totalSessions, absent + tardyConvertedAbsences);

  if (totalSessions === 0) {
    return {
      totalSessions: 0,
      present,
      absent,
      late,
      excused,
      tardyConvertedAbsences: 0,
      effectiveAbsences: 0,
      percent: null,
      minRequired,
      belowMinimum: false,
    };
  }

  const attendedEquivalent = Math.max(0, totalSessions - effectiveAbsences);
  const percent = round2((attendedEquivalent / totalSessions) * 100);
  return {
    totalSessions,
    present,
    absent,
    late,
    excused,
    tardyConvertedAbsences,
    effectiveAbsences,
    percent,
    minRequired,
    belowMinimum: percent < minRequired,
  };
}

function auditStudentRow(
  row: AnnualStudentRow,
  summary: CourseAnnualRecoverySummary,
  level: EducationLevelKey | null,
  issues: MinerdComplianceIssue[],
) {
  const isQualitativeLevel =
    level === 'inicial' || level === 'primaria_c1' || summary.qualitativeOnly;
  const isPrimariaC2 = level === 'primaria_c2';
  const spec = getEducationLevelSpec(level);
  const hasCompExtra = spec
    ? spec.hasCompletivoExtraordinario
    : summary.hasCompletivoExtraordinario;

  // Estudiantes retirados (R / !active): no deben penalizarse ni auditarse como pendientes activos
  if (!row.student.active) {
    return;
  }

  // 1. Reglas para Inicial y Primaria 1.er Ciclo (estrictamente cualitativo)
  if (isQualitativeLevel) {
    const rec = row.recovery;
    // La recuperación de estos niveles se registra con L, P o I, como en la hoja de recuperación.
    const numeric = [rec.rp1, rec.rp2, rec.rp3, rec.rp4].some((value) => !isLpiRecovery(value));
    if (numeric || rec.completivoExam !== null || rec.extraordinarioExam !== null) {
      issues.push({
        code: 'QUALITATIVE_HAS_RECOVERY_OR_EXAM',
        severity: 'error',
        studentId: row.student.id,
        studentName: row.student.name,
        message: `${row.student.name}: Nivel cualitativo (${level ?? 'I/P/L'}) no admite RP numérica ni exámenes Completivo/Extraordinario.`,
      });
    }
    if (row.status === 'promovido_completivo' || row.status === 'promovido_extraordinario') {
      issues.push({
        code: 'QUALITATIVE_INVALID_STATUS',
        severity: 'error',
        studentId: row.student.id,
        studentName: row.student.name,
        message: `${row.student.name}: Estado "${row.status}" improcedente en evaluación cualitativa.`,
      });
    }
    return;
  }

  // 2. Regla Primaria 2.º Ciclo: admite RP por período, pero NO Completivo ni Extraordinario
  if (isPrimariaC2 || !hasCompExtra) {
    if (row.recovery.completivoExam !== null || row.recovery.extraordinarioExam !== null) {
      issues.push({
        code: 'PRIMARIA_C2_COMPLETIVO_FORBIDDEN',
        severity: 'error',
        studentId: row.student.id,
        studentName: row.student.name,
        message: `${row.student.name}: El nivel ${level ?? 'actual'} no contempla pruebas Completivas ni Extraordinarias.`,
      });
    }
  }

  // 3. Invariantes por período (monotonicidad de RP y períodos en curso)
  for (const p of row.periods) {
    if (p.original !== null && p.effective !== null) {
      if (p.effective + 1e-9 < p.original) {
        issues.push({
          code: 'RP_DECREASED_SCORE',
          severity: 'error',
          studentId: row.student.id,
          studentName: row.student.name,
          period: p.period,
          message: `${row.student.name} (${p.period}): La nota efectiva (${p.effective}) no puede ser menor que la original (${p.original}).`,
        });
      }
      if (
        p.competencies.length === 0 &&
        p.original >= summary.passingScore &&
        p.recovery !== null &&
        Math.abs(p.effective - round2(p.original)) > 0.01
      ) {
        issues.push({
          code: 'RP_APPLIED_ABOVE_PASSING',
          severity: 'error',
          studentId: row.student.id,
          studentName: row.student.name,
          period: p.period,
          message: `${row.student.name} (${p.period}): Una nota ya aprobada (${p.original}) no debe alterarse por RP.`,
        });
      }
    }

    for (const comp of p.competencies) {
      if (comp.original !== null && comp.effective !== null) {
        const expected = recoveredScore(comp.original, p.recovery, summary.passingScore);
        if (comp.effective + 1e-9 < comp.original) {
          issues.push({
            code: 'RP_DECREASED_SCORE',
            severity: 'error',
            studentId: row.student.id,
            studentName: row.student.name,
            period: p.period,
            message: `${row.student.name} (${p.period} · ${comp.key}): La RP redujo el puntaje de la competencia.`,
          });
        } else if (
          comp.original >= summary.passingScore &&
          expected !== null &&
          Math.abs(comp.effective - expected) > 0.01
        ) {
          issues.push({
            code: 'RP_APPLIED_ABOVE_PASSING',
            severity: 'error',
            studentId: row.student.id,
            studentName: row.student.name,
            period: p.period,
            message: `${row.student.name} (${p.period} · ${comp.key}): Competencia aprobada fue modificada por RP.`,
          });
        }
      }
    }

    if (p.inProgress && p.needsRecovery) {
      issues.push({
        code: 'IN_PROGRESS_PENALIZED',
        severity: 'error',
        studentId: row.student.id,
        studentName: row.student.name,
        period: p.period,
        message: `${row.student.name} (${p.period}): Un período en curso no debe exigir RP antes de concluir.`,
      });
    }
  }

  // 4. Verificación exacta de Completivo (50/50) y Extraordinario (30/70) en Secundaria
  if (hasCompExtra && row.annualAverage !== null) {
    if (row.recovery.completivoExam !== null && row.completivoFinal !== null) {
      const expectedComp = round2(row.annualAverage * 0.5 + row.recovery.completivoExam * 0.5);
      if (Math.abs(row.completivoFinal - expectedComp) > 0.01) {
        issues.push({
          code: 'COMPLETIVO_FORMULA_MISMATCH',
          severity: 'error',
          studentId: row.student.id,
          studentName: row.student.name,
          message: `${row.student.name}: Calificación Completiva (${row.completivoFinal}) no coincide con 50% CF + 50% Examen (${expectedComp}).`,
        });
      }
    }

    if (row.recovery.extraordinarioExam !== null) {
      if (row.recovery.completivoExam === null) {
        issues.push({
          code: 'EXTRAORDINARIO_WITHOUT_COMPLETIVO',
          severity: 'warning',
          studentId: row.student.id,
          studentName: row.student.name,
          message: `${row.student.name}: Tiene examen Extraordinario registrado sin nota previa de Completivo.`,
        });
      }
      if (row.extraordinarioFinal !== null) {
        const expectedExtra = round2(
          row.annualAverage * 0.3 + row.recovery.extraordinarioExam * 0.7,
        );
        if (Math.abs(row.extraordinarioFinal - expectedExtra) > 0.01) {
          issues.push({
            code: 'EXTRAORDINARIO_FORMULA_MISMATCH',
            severity: 'error',
            studentId: row.student.id,
            studentName: row.student.name,
            message: `${row.student.name}: Calificación Extraordinaria (${row.extraordinarioFinal}) no coincide con 30% CF + 70% Examen (${expectedExtra}).`,
          });
        }
      }
    }
  }

  // 5. A un paso del mínimo (ej. 68.00 .. 69.99): el programa avisa y el docente decide
  if (row.nearPassing && row.nearPassing.choice === null) {
    issues.push({
      code: 'BORDERLINE_FINAL_SCORE',
      severity: 'warning',
      studentId: row.student.id,
      studentName: row.student.name,
      message: `${row.student.name} terminó con ${row.nearPassing.exact} y el mínimo es ${summary.passingScore}. Falta que decidas si la elevas o la dejas así.`,
    });
  }
  for (const p of row.periods) {
    if (p.effective === null || p.inProgress || !isNearPassing(p.effective, summary.passingScore))
      continue;
    issues.push({
      code: 'BORDERLINE_PERIOD_SCORE',
      severity: 'warning',
      studentId: row.student.id,
      studentName: row.student.name,
      period: p.period,
      message: `${row.student.name} terminó ${p.period} con ${p.effective} y el mínimo es ${summary.passingScore}.`,
    });
  }

  // 6. Coherencia de asistencia mínima 80 % frente a promoción directa
  if (
    row.attendancePercent !== null &&
    row.attendancePercent < summary.minAttendancePercent &&
    (row.status === 'promovido' ||
      row.status === 'promovido_completivo' ||
      row.status === 'promovido_extraordinario')
  ) {
    issues.push({
      code: 'ATTENDANCE_BELOW_80_PROMOTED',
      severity: 'error',
      studentId: row.student.id,
      studentName: row.student.name,
      message: `${row.student.name}: Figura como promovido con asistencia (${row.attendancePercent}%) inferior al mínimo (${summary.minAttendancePercent}%).`,
    });
  }

  // 7. Períodos aún pendientes (`null` real, distinguiendo nota `0` que SÍ es nota calificada)
  const missingPeriods = row.periods
    .filter((p) => p.original === null && p.effective === null && !p.inProgress)
    .map((p) => p.period);
  if (missingPeriods.length > 0) {
    issues.push({
      code: 'PENDING_PERIOD_GRADES',
      severity: 'warning',
      studentId: row.student.id,
      studentName: row.student.name,
      message: `${row.student.name}: Períodos sin calificación registrada (${missingPeriods.join(', ')}).`,
    });
  }
}

/**
 * Audita matemáticamente y normativamente un curso según las Ordenanzas MINERD
 * (02-2016, 22-2017 y 04-2023). Nunca bloquea el cierre libre (`canFreeClose: true`).
 */
export function auditCourseMinerdCompliance(
  input: MinerdCourseAuditInput,
): MinerdCourseAuditReport {
  const {
    course = null,
    annualSummary,
    specificCompetencies = [],
    activities = [],
    gradesByActivity = {},
  } = input;

  const courseId = course?.id || annualSummary.course.id;
  const courseCode = course?.code || annualSummary.course.code;
  const level = (course?.educationLevel ??
    annualSummary.course.educationLevel ??
    null) as EducationLevelKey | null;
  const isQualitative =
    level === 'inicial' || level === 'primaria_c1' || annualSummary.qualitativeOnly;

  const issues: MinerdComplianceIssue[] = [];

  if ((level === 'inicial' || level === 'primaria_c1') && !annualSummary.qualitativeOnly) {
    issues.push({
      code: 'QUALITATIVE_NUMERIC_SCALE',
      severity: 'error',
      message: `El nivel ${level} debe evaluarse con escala cualitativa descriptiva (Ordenanza 02-2016 / 04-2023), no con escala numérica.`,
    });
  }

  if (level === 'secundaria_c2_tecnico' && specificCompetencies.length > 0) {
    const hasRa = specificCompetencies.some((c) => /^RA\d*/i.test(c.code.trim()));
    if (!hasRa) {
      issues.push({
        code: 'TECH_MISSING_RA_CODES',
        severity: 'warning',
        message:
          'Secundaria Técnico-Profesional suele organizar los módulos formativos por Resultados de Aprendizaje (RA1, RA2...). Ninguna competencia usa prefijo RA.',
      });
    }
  }

  const totalRows = annualSummary.rows.length;
  const activeRows = annualSummary.rows.filter((r) => r.student.active);
  const withdrawnCount = totalRows - activeRows.length;

  if (totalRows === 0) {
    issues.push({
      code: 'EMPTY_ROSTER',
      severity: 'info',
      message: 'El curso no tiene estudiantes inscritos en su nómina.',
    });
  } else if (activeRows.length === 0) {
    issues.push({
      code: 'ALL_STUDENTS_WITHDRAWN',
      severity: 'info',
      message: 'Todos los estudiantes de la nómina figuran como retirados (R) o inactivos.',
    });
  }

  for (const row of annualSummary.rows) {
    auditStudentRow(row, annualSummary, level, issues);
  }

  // Verificar actividades con rúbricas/listas/escalas parcialmente seleccionadas (sin score consolidado)
  const activeIds = new Set(activeRows.map((r) => r.student.id));
  for (const act of activities) {
    if (act.scoringMode === 'points' || act.rubric.length === 0) continue;
    const gRows = gradesByActivity[act.id] ?? [];
    for (const g of gRows) {
      if (!activeIds.has(g.studentId)) continue;
      if (g.criterionLevels && Object.keys(g.criterionLevels).length > 0) {
        const selectedCount = Object.keys(g.criterionLevels).length;
        if (selectedCount < act.rubric.length && g.score === null) {
          issues.push({
            code: 'PARTIAL_RUBRIC_RATINGS',
            severity: 'warning',
            studentId: g.studentId,
            studentName: g.name,
            period: act.period,
            message: `${g.name}: Rúbrica incompleta en "${act.title}" (${selectedCount}/${act.rubric.length} criterios marcados).`,
          });
        }
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;

  return {
    courseId,
    courseCode,
    educationLevel: level,
    qualitativeOnly: isQualitative,
    canFreeClose: true,
    readyForOfficialClosure: errorCount === 0 && warningCount === 0 && activeRows.length > 0,
    activeStudents: activeRows.length,
    withdrawnStudents: withdrawnCount,
    errorCount,
    warningCount,
    infoCount,
    issues,
  };
}
