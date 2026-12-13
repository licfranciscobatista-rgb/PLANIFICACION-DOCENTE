import { z } from 'zod';
import type { EvaluationProfileConfig } from './evaluation-profile';
import { getEducationLevelSpec, type EducationLevelKey } from './minerd';
import { scaleLabel } from './profile-grade';

export const RECOVERY_PERIODS = ['P1', 'P2', 'P3', 'P4'] as const;
export type RecoveryPeriodKey = (typeof RECOVERY_PERIODS)[number];

export interface StudentRecoveryRecord {
  studentId: string;
  rp1: number | null;
  rp2: number | null;
  rp3: number | null;
  rp4: number | null;
  completivoExam: number | null;
  extraordinarioExam: number | null;
  notes: string;
}

export type AnnualFinalStatus =
  | 'pendiente'
  | 'promovido'
  | 'promovido_completivo'
  | 'promovido_extraordinario'
  | 'en_recuperacion'
  | 'reprobado_asistencia'
  | 'aplazado';

export interface AnnualPeriodCell {
  period: RecoveryPeriodKey;
  original: number | null;
  recovery: number | null;
  effective: number | null;
  label: string;
  needsRecovery: boolean;
  /** El período sigue abierto y su nota es una suma parcial, haya o no RP. */
  partial: boolean;
  /** Suma parcial sin RP: no se compara con el mínimo ni entra en la CF. */
  inProgress: boolean;
}

export interface AnnualStudentRow {
  student: { id: string; number: number; name: string; active: boolean };
  periods: AnnualPeriodCell[];
  recovery: StudentRecoveryRecord;
  /** Promedio anual (CF) sobre 100 de los períodos efectivos. */
  annualAverage: number | null;
  /** True si aún faltan períodos por calificar (menos de 4). */
  annualProvisional: boolean;
  /** Calificación Completiva (50% CF + 50% Examen Completivo). */
  completivoFinal: number | null;
  /** Calificación Extraordinaria (30% CF + 70% Examen Extraordinario). */
  extraordinarioFinal: number | null;
  /** Nota final vigente del año (CE > CC > CF). */
  finalScore: number | null;
  finalLabel: string;
  attendancePercent: number | null;
  attendanceWarning: boolean;
  status: AnnualFinalStatus;
  statusLabel: string;
  needsAttention: boolean;
}

export interface CourseAnnualRecoverySummary {
  course: {
    id: string;
    code: string;
    name: string;
    educationLevel: EducationLevelKey | null;
    subject: string;
  };
  passingScore: number;
  minAttendancePercent: number;
  scaleType: EvaluationProfileConfig['scale']['type'];
  hasCompletivoExtraordinario: boolean;
  qualitativeOnly: boolean;
  rows: AnnualStudentRow[];
}

export const saveRecoveriesSchema = z.object({
  courseId: z.string().uuid(),
  rows: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        rp1: z.number().finite().min(0).max(100).nullable(),
        rp2: z.number().finite().min(0).max(100).nullable(),
        rp3: z.number().finite().min(0).max(100).nullable(),
        rp4: z.number().finite().min(0).max(100).nullable(),
        completivoExam: z.number().finite().min(0).max(100).nullable(),
        extraordinarioExam: z.number().finite().min(0).max(100).nullable(),
        notes: z.string().max(500).optional().default(''),
      }),
    )
    .max(200),
});

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function emptyRecoveryRecord(studentId: string): StudentRecoveryRecord {
  return {
    studentId,
    rp1: null,
    rp2: null,
    rp3: null,
    rp4: null,
    completivoExam: null,
    extraordinarioExam: null,
    notes: '',
  };
}

/**
 * Calcula la situación anual de un estudiante según la Ordenanza 04-2023 del MINERD:
 * - Cada período efectivo toma el mayor entre la nota original y su Recuperación Pedagógica (RP).
 * - CF = promedio de los 4 períodos efectivos (provisional si faltan períodos).
 * - En Secundaria: Completivo = 50% CF + 50% Examen Completivo; Extraordinario = 30% CF + 70% Examen Extraordinario.
 * - Asistencia mínima requerida: 80 %.
 * - Un período en curso (suma parcial) no pide RP ni entra en la CF hasta completarse.
 */
export function computeAnnualStudentRow(input: {
  student: { id: string; number: number; name: string; active: boolean };
  periodScores: Record<RecoveryPeriodKey, number | null>;
  recovery: StudentRecoveryRecord;
  attendancePercent: number | null;
  profile: EvaluationProfileConfig;
  educationLevel: EducationLevelKey | null;
  /** Períodos cuya nota todavía es una suma parcial. */
  periodsInProgress?: Partial<Record<RecoveryPeriodKey, boolean>>;
}): AnnualStudentRow {
  const { student, periodScores, recovery, attendancePercent, profile, educationLevel } = input;
  const spec = getEducationLevelSpec(educationLevel);
  const passingScore = profile.scale.passingScore;
  const minAttendance = spec?.minAttendancePercent ?? 80;
  const hasCompExtra = spec?.hasCompletivoExtraordinario ?? false;

  const rpByPeriod: Record<RecoveryPeriodKey, number | null> = {
    P1: recovery.rp1,
    P2: recovery.rp2,
    P3: recovery.rp3,
    P4: recovery.rp4,
  };

  const periods: AnnualPeriodCell[] = RECOVERY_PERIODS.map((period) => {
    const original = periodScores[period];
    const rec = rpByPeriod[period];
    const effective =
      rec !== null ? (original !== null ? round2(Math.max(original, rec)) : round2(rec)) : original;
    const formatted = scaleLabel(profile.scale, effective);
    // Una RP ya es una evaluación terminada; sin ella, una suma parcial aún no es una nota baja.
    const partial = Boolean(input.periodsInProgress?.[period]) && original !== null;
    const inProgress = partial && rec === null;
    return {
      period,
      original,
      recovery: rec,
      effective,
      label: inProgress ? 'En curso' : formatted.label,
      needsRecovery: !inProgress && effective !== null && effective < passingScore,
      partial,
      inProgress,
    };
  });

  const graded = periods.filter((item) => item.effective !== null && !item.inProgress);
  const annualAverage = graded.length
    ? round2(graded.reduce((sum, item) => sum + item.effective!, 0) / graded.length)
    : null;
  const annualProvisional = graded.length < 4;

  const completivoFinal =
    hasCompExtra && annualAverage !== null && recovery.completivoExam !== null
      ? round2(annualAverage * 0.5 + recovery.completivoExam * 0.5)
      : null;

  const extraordinarioFinal =
    hasCompExtra && annualAverage !== null && recovery.extraordinarioExam !== null
      ? round2(annualAverage * 0.3 + recovery.extraordinarioExam * 0.7)
      : null;

  const finalScore = extraordinarioFinal ?? completivoFinal ?? annualAverage;
  const finalLabel = scaleLabel(profile.scale, finalScore).label;
  const attendanceWarning = attendancePercent !== null && attendancePercent < minAttendance;
  const anyPeriodNeedsRecovery = periods.some((item) => item.needsRecovery);

  let status: AnnualFinalStatus;
  let statusLabel: string;

  if (annualAverage === null) {
    status = 'pendiente';
    statusLabel = periods.some((item) => item.inProgress) ? 'En progreso' : 'Sin notas';
  } else if (attendanceWarning && !annualProvisional) {
    status = 'reprobado_asistencia';
    statusLabel = `Asistencia < ${minAttendance}%`;
  } else if (extraordinarioFinal !== null) {
    if (extraordinarioFinal >= passingScore) {
      status = 'promovido_extraordinario';
      statusLabel = 'Promovido (Extraordinario)';
    } else {
      status = 'aplazado';
      statusLabel = 'Aplazado';
    }
  } else if (completivoFinal !== null) {
    if (completivoFinal >= passingScore) {
      status = 'promovido_completivo';
      statusLabel = 'Promovido (Completivo)';
    } else {
      status = 'en_recuperacion';
      statusLabel = 'Pasa a Extraordinario';
    }
  } else if (annualProvisional) {
    if (anyPeriodNeedsRecovery || annualAverage < passingScore) {
      status = 'en_recuperacion';
      statusLabel = 'Requiere RP';
    } else {
      status = 'pendiente';
      statusLabel = 'En progreso';
    }
  } else if (annualAverage >= passingScore) {
    status = 'promovido';
    statusLabel = 'Promovido';
  } else {
    status = hasCompExtra ? 'en_recuperacion' : 'aplazado';
    statusLabel = hasCompExtra ? 'Pasa a Completivo' : 'En recuperación / Aplazado';
  }

  const needsAttention =
    anyPeriodNeedsRecovery ||
    attendanceWarning ||
    status === 'en_recuperacion' ||
    status === 'aplazado' ||
    status === 'reprobado_asistencia';

  return {
    student,
    periods,
    recovery,
    annualAverage,
    annualProvisional,
    completivoFinal,
    extraordinarioFinal,
    finalScore,
    finalLabel,
    attendancePercent,
    attendanceWarning,
    status,
    statusLabel,
    needsAttention,
  };
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\r\n;]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Genera la Sábana Anual (P1–P4, RP1–RP4, CF, Completivo/Extraordinario, Asistencia y Situación) en CSV para Excel. */
export function buildAnnualRecoveryCsv(summary: CourseAnnualRecoverySummary): string {
  const headers = [
    'Curso',
    'N.º',
    'Estudiante',
    'P1',
    'RP1',
    'P2',
    'RP2',
    'P3',
    'RP3',
    'P4',
    'RP4',
    'CF (Promedio)',
    ...(summary.hasCompletivoExtraordinario
      ? ['Ex. Completivo', 'Calif. Completiva', 'Ex. Extraordinario', 'Calif. Extraordinaria']
      : []),
    'Nota Final',
    'Asistencia %',
    'Situación',
    'Observaciones',
  ];
  const lines = [headers.map(csvCell).join(',')];
  for (const row of summary.rows) {
    const periodCols = row.periods.flatMap((cell) => [cell.original ?? '', cell.recovery ?? '']);
    const line = [
      summary.course.code,
      row.student.number,
      row.student.name,
      ...periodCols,
      row.annualAverage ?? '',
      ...(summary.hasCompletivoExtraordinario
        ? [
            row.recovery.completivoExam ?? '',
            row.completivoFinal ?? '',
            row.recovery.extraordinarioExam ?? '',
            row.extraordinarioFinal ?? '',
          ]
        : []),
      row.finalLabel,
      row.attendancePercent ?? '',
      row.statusLabel,
      row.recovery.notes,
    ];
    lines.push(line.map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}
