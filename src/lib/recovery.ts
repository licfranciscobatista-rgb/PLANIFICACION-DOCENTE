import { csvCell } from './csv';
import { z } from 'zod';
import type { EvaluationProfileConfig } from './evaluation-profile';
import { lpiScoreFor } from './grade-capture-helpers';
import { getEducationLevelSpec, hasNoRetention, type EducationLevelKey } from './minerd';
import { scaleLabel } from './profile-grade';
import { round2 } from './rounding';

export const RECOVERY_PERIODS = ['P1', 'P2', 'P3', 'P4'] as const;
export type RecoveryPeriodKey = (typeof RECOVERY_PERIODS)[number];

/** Con qué se cierra la nota del año: promedio (CF), Completivo (CC) o Extraordinario (CE). */
export const FINAL_STAGES = ['CF', 'CC', 'CE'] as const;
export type FinalStage = (typeof FINAL_STAGES)[number];

/** Para decir en qué terminó: «terminó el Completivo con 69.5». */
export const FINAL_STAGE_LABELS: Record<FinalStage, string> = {
  CF: 'el año',
  CC: 'el Completivo',
  CE: 'el Extraordinario',
};

/** Se avisa cuando a la nota final le faltan estos puntos o menos para el mínimo. */
export const NEAR_PASSING_MARGIN = 2;

export const isNearPassing = (score: number, passingScore: number) =>
  score < passingScore && score >= passingScore - NEAR_PASSING_MARGIN;

/** Lo que decidió el docente sobre una nota final, con la nota exacta que tenía delante. */
export interface FinalDecision {
  choice: 'raised' | 'kept';
  stage: FinalStage;
  exact: number;
  decidedAt: string;
}

/**
 * Una nota final a un paso del mínimo. El programa no la cambia ni recomienda nada: avisa, y el
 * docente, que conoce al estudiante, decide si la eleva al mínimo o la deja como está.
 */
export interface NearPassing {
  stage: FinalStage;
  exact: number;
  /** `null` mientras no decida, o si la nota cambió después de decidir. */
  choice: FinalDecision['choice'] | null;
  decidedAt: string | null;
  /** Su situación si la nota se queda como está. */
  ifKept: string;
}

export interface StudentRecoveryRecord {
  studentId: string;
  rp1: number | null;
  rp2: number | null;
  rp3: number | null;
  rp4: number | null;
  completivoExam: number | null;
  extraordinarioExam: number | null;
  notes: string;
  decision: FinalDecision | null;
}

export type AnnualFinalStatus =
  | 'pendiente'
  | 'promovido'
  | 'promovido_completivo'
  | 'promovido_extraordinario'
  | 'en_recuperacion'
  | 'reprobado_asistencia'
  | 'aplazado';

/** Una competencia en un período, antes y después de aplicar la RP del período. */
export interface AnnualCompetencyCell {
  key: string;
  label: string;
  original: number | null;
  effective: number | null;
}

/** Nota final de una competencia: promedio de sus períodos efectivos (PC1–PC4 del registro). */
export interface AnnualCompetencyFinal {
  key: string;
  label: string;
  score: number | null;
}

export interface AnnualPeriodCell {
  period: RecoveryPeriodKey;
  /** Competencias del período (vacío si el perfil no califica por competencias). */
  competencies: AnnualCompetencyCell[];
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
  /** Nota final de cada competencia (vacío si el perfil no califica por competencias). */
  competencyFinals: AnnualCompetencyFinal[];
  recovery: StudentRecoveryRecord;
  /** Promedio anual (CF): promedio de las competencias, o de los períodos si no hay competencias. */
  annualAverage: number | null;
  /** True si aún faltan períodos por calificar (menos de 4). */
  annualProvisional: boolean;
  /** Calificación Completiva (50% CF + 50% Examen Completivo). */
  completivoFinal: number | null;
  /** Calificación Extraordinaria (30% CF + 70% Examen Extraordinario). */
  extraordinarioFinal: number | null;
  /** Nota final vigente del año (CE > CC > CF), ya elevada si el docente lo decidió. */
  finalScore: number | null;
  /** Presente cuando la nota final quedó a un paso del mínimo. */
  nearPassing: NearPassing | null;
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
    /** Decide, con el nivel, si en este grado se puede repetir. */
    gradeLevel?: string;
    subject: string;
  };
  passingScore: number;
  minAttendancePercent: number;
  scaleType: EvaluationProfileConfig['scale']['type'];
  hasCompletivoExtraordinario: boolean;
  qualitativeOnly: boolean;
  /** P4 ya terminó en este curso: las notas finales no deberían cambiar más. */
  yearEnded: boolean;
  rows: AnnualStudentRow[];
}

/** Lo que necesita ver el docente para decidir sobre una nota final a un paso del mínimo. */
export interface NearPassingStudent extends NearPassing {
  courseId: string;
  courseCode: string;
  studentId: string;
  number: number;
  name: string;
  passingScore: number;
  periods: { period: RecoveryPeriodKey; score: number | null }[];
  attendancePercent: number | null;
  yearEnded: boolean;
}
export const nearPassingStudents = (summary: CourseAnnualRecoverySummary): NearPassingStudent[] =>
  summary.rows.flatMap((row) =>
    row.nearPassing
      ? [
          {
            ...row.nearPassing,
            courseId: summary.course.id,
            courseCode: summary.course.code,
            studentId: row.student.id,
            number: row.student.number,
            name: row.student.name,
            passingScore: summary.passingScore,
            periods: row.periods.map((cell) => ({ period: cell.period, score: cell.effective })),
            attendancePercent: row.attendancePercent,
            yearEnded: summary.yearEnded,
          },
        ]
      : [],
  );

/** La nota exacta de quien fue elevado al mínimo; `null` si su nota final no se tocó. */
export const raisedFrom = (row: Pick<AnnualStudentRow, 'nearPassing'>) =>
  row.nearPassing?.choice === 'raised' ? row.nearPassing.exact : null;

/**
 * Lo que llevan las columnas CF, Completivo y Extraordinario de un documento: la nota exacta de cada
 * etapa, salvo la que el docente elevó, que sale ya elevada en la etapa con que cerró el año.
 */
export const stageScores = (
  row: Pick<
    AnnualStudentRow,
    'annualAverage' | 'completivoFinal' | 'extraordinarioFinal' | 'finalScore' | 'nearPassing'
  >,
): Record<FinalStage, number | null> => {
  const scores = { CF: row.annualAverage, CC: row.completivoFinal, CE: row.extraordinarioFinal };
  return raisedFrom(row) === null
    ? scores
    : { ...scores, [row.nearPassing!.stage]: row.finalScore };
};

/** Cómo terminó el año un estudiante, tal como se le puede decir a su familia. */
export interface YearOutcome {
  score: number;
  label: string;
  statusLabel: string;
  promoted: boolean;
  /** El examen con el que todavía puede aprobar. */
  nextExam: 'Completivo' | 'Extraordinario' | null;
}

/**
 * La situación final de un estudiante, o `null` mientras no la haya: si el año no terminó, si falta un
 * período por calificar o si se retiró. Tampoco la hay cuando la nota quedó a un paso del mínimo y el
 * docente no ha decidido: anunciarla sería decidir por él.
 */
export function yearOutcome(
  summary: CourseAnnualRecoverySummary,
  studentId: string,
): YearOutcome | null {
  const row = summary.yearEnded && summary.rows.find((item) => item.student.id === studentId);
  if (!row || !row.student.active || row.annualProvisional || row.finalScore === null) return null;
  if (row.nearPassing?.choice === null) return null;
  return {
    score: row.finalScore,
    label: row.finalLabel,
    statusLabel: row.statusLabel,
    promoted: row.status.startsWith('promovido'),
    nextExam:
      row.status !== 'en_recuperacion' || !summary.hasCompletivoExtraordinario
        ? null
        : row.completivoFinal === null
          ? 'Completivo'
          : 'Extraordinario',
  };
}

/** El año de un curso termina al cerrar P4 o al pasar su última fecha. */
export const yearEnded = (
  closedPeriods: readonly string[],
  plans: readonly { period: string; endDate: string }[],
  today: string,
) =>
  closedPeriods.includes('P4') ||
  plans.some((plan) => plan.period === 'P4' && plan.endDate < today);

const recoveryScore = z.number().finite().min(0).max(100).nullable();
const recoveryValues = {
  rp1: recoveryScore,
  rp2: recoveryScore,
  rp3: recoveryScore,
  rp4: recoveryScore,
  completivoExam: recoveryScore,
  extraordinarioExam: recoveryScore,
  notes: z.string().max(500).optional().default(''),
};
export const saveRecoveriesSchema = z.object({
  courseId: z.string().uuid(),
  rows: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        ...recoveryValues,
        /** Lo que la persona veía al editar. Si ya no es lo guardado, el servidor no lo reemplaza. */
        before: z.object(recoveryValues).optional(),
      }),
    )
    .max(200),
});

/** En los niveles sin nota numérica la RP se guarda con el valor de su letra: L, P o I. */
export const isLpiRecovery = (value: number | null) =>
  value === null || (['L', 'P', 'I'] as const).some((code) => lpiScoreFor(code, 100) === value);

type RecoveryValues = Omit<StudentRecoveryRecord, 'studentId' | 'decision'>;
export function sameRecovery(a: RecoveryValues, b: RecoveryValues) {
  return (
    a.rp1 === b.rp1 &&
    a.rp2 === b.rp2 &&
    a.rp3 === b.rp3 &&
    a.rp4 === b.rp4 &&
    a.completivoExam === b.completivoExam &&
    a.extraordinarioExam === b.extraordinarioExam &&
    a.notes.trim() === b.notes.trim()
  );
}

/**
 * Nota con Recuperación Pedagógica, como en el registro de Excel: si la nota está por debajo del
 * mínimo, la RP (0–100) recupera ese porcentaje de lo que faltaba para 100.
 * Ejemplo: 60 con RP 50 → 60 + 50 × 40 / 100 = 80.
 */
export function recoveredScore(
  score: number | null,
  recovery: number | null,
  passingScore: number,
): number | null {
  if (score === null) return null;
  if (score >= passingScore || recovery === null) return round2(score);
  return round2(score + (recovery * (100 - score)) / 100);
}

const average = (values: number[]) =>
  values.length ? round2(values.reduce((sum, value) => sum + value, 0) / values.length) : null;

/**
 * Un período con su Recuperación Pedagógica. Como en el Excel, la RP se aplica a cada competencia que
 * quedó bajo el mínimo y la nota las promedia; sin competencias, se aplica a la nota del período.
 */
export function recoverPeriod(
  score: number | null,
  graded: { key: string; label: string; score: number | null }[],
  recovery: number | null,
  passingScore: number,
): { competencies: AnnualCompetencyCell[]; effective: number | null } {
  const competencies = graded.map((item) => ({
    key: item.key,
    label: item.label,
    original: item.score,
    effective: recoveredScore(item.score, recovery, passingScore),
  }));
  const scored = competencies.flatMap((item) => item.effective ?? []);
  return {
    competencies,
    effective: scored.length ? average(scored) : recoveredScore(score, recovery, passingScore),
  };
}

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
    decision: null,
  };
}

/** La situación de una nota final que no llegó al mínimo. */
const belowMinimum = (stage: FinalStage, hasCompExtra: boolean) =>
  stage === 'CE'
    ? 'Aplazado'
    : stage === 'CC'
      ? 'Pasa a Extraordinario'
      : hasCompExtra
        ? 'Pasa a Completivo'
        : 'En recuperación / Aplazado';

function nearPassingOf(input: {
  stage: FinalStage;
  exact: number | null;
  passingScore: number;
  hasCompExtra: boolean;
  decision: FinalDecision | null;
  ask: boolean;
}): NearPassing | null {
  const { stage, exact } = input;
  if (exact === null || !isNearPassing(exact, input.passingScore)) return null;
  // La decisión fue sobre una nota concreta: si después cambió, hay que preguntar otra vez.
  const decision =
    input.decision?.stage === stage && input.decision.exact === exact ? input.decision : null;
  if (!decision && !input.ask) return null;
  return {
    stage,
    exact,
    choice: decision?.choice ?? null,
    decidedAt: decision?.decidedAt ?? null,
    ifKept: belowMinimum(stage, input.hasCompExtra),
  };
}

/**
 * Calcula la situación anual de un estudiante según la Ordenanza 04-2023 del MINERD:
 * - Como en el registro de Excel, la RP del período (0–100) se aplica a cada competencia bajo el
 *   mínimo: nota + RP × (100 − nota) / 100.
 * - Cada competencia tiene su nota final (promedio de sus períodos) y la CF promedia las
 *   competencias; sin competencias, la CF promedia los períodos (provisional si faltan).
 * - En Secundaria: Completivo = 50% CF + 50% Examen Completivo; Extraordinario = 30% CF + 70% Examen Extraordinario.
 * - Asistencia mínima requerida: 80 %.
 * - En Inicial y en 1.º y 2.º de Primaria nadie repite: el año termina siempre en promoción.
 * - Un período en curso (suma parcial) no pide RP ni entra en la CF hasta completarse.
 * - La nota nunca se redondea para aprobar: si queda a un paso del mínimo, decide el docente.
 */
export function computeAnnualStudentRow(input: {
  student: { id: string; number: number; name: string; active: boolean };
  periodScores: Record<RecoveryPeriodKey, number | null>;
  recovery: StudentRecoveryRecord;
  attendancePercent: number | null;
  profile: EvaluationProfileConfig;
  educationLevel: EducationLevelKey | null;
  gradeLevel?: string | null;
  /** Períodos cuya nota todavía es una suma parcial. */
  periodsInProgress?: Partial<Record<RecoveryPeriodKey, boolean>>;
  /** Notas de cada competencia por período (C1–C4 o CE), si el perfil las usa. */
  periodCompetencies?: Partial<
    Record<RecoveryPeriodKey, { key: string; label: string; score: number | null }[]>
  >;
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
    const { competencies, effective } = recoverPeriod(
      original,
      input.periodCompetencies?.[period] ?? [],
      rec,
      passingScore,
    );
    const scoredCompetencies = competencies.filter((item) => item.effective !== null);
    const formatted = scaleLabel(profile.scale, effective);
    // Una RP ya es una evaluación terminada; sin ella, una suma parcial aún no es una nota baja.
    const partial = Boolean(input.periodsInProgress?.[period]);
    const inProgress = partial && rec === null;
    const below = scoredCompetencies.length
      ? scoredCompetencies.some((item) => item.original! < passingScore)
      : original !== null && original < passingScore;
    return {
      period,
      competencies,
      original,
      recovery: rec,
      effective,
      label: inProgress ? 'En curso' : formatted.label,
      needsRecovery: !inProgress && below && rec === null,
      partial,
      inProgress,
    };
  });

  const graded = periods.filter((item) => item.effective !== null && !item.inProgress);
  // PC1–PC4: cada competencia promedia sus períodos efectivos; la CF promedia las competencias. Un
  // período calificado con las cuatro partes o con el cuadro directo no tiene competencias: entonces
  // no hay PC completa y la CF promedia los períodos, para no dejar ninguno fuera.
  const byCompetency = graded.every((item) =>
    item.competencies.some((cell) => cell.effective !== null),
  );
  const competencyKeys = new Map<string, string>();
  for (const item of graded)
    for (const cell of item.competencies)
      if (!competencyKeys.has(cell.key)) competencyKeys.set(cell.key, cell.label);
  const competencyFinals: AnnualCompetencyFinal[] = [...competencyKeys].map(([key, label]) => ({
    key,
    label,
    score: byCompetency
      ? average(
          graded.flatMap((item) =>
            item.competencies
              .filter((cell) => cell.key === key && cell.effective !== null)
              .map((cell) => cell.effective!),
          ),
        )
      : null,
  }));
  const scoredFinals = competencyFinals.filter((item) => item.score !== null);
  const annualAverage = scoredFinals.length
    ? average(scoredFinals.map((item) => item.score!))
    : average(graded.map((item) => item.effective!));
  const annualProvisional = graded.length < 4;

  const completivoFinal =
    hasCompExtra && annualAverage !== null && recovery.completivoExam !== null
      ? round2(annualAverage * 0.5 + recovery.completivoExam * 0.5)
      : null;

  const extraordinarioFinal =
    hasCompExtra && annualAverage !== null && recovery.extraordinarioExam !== null
      ? round2(annualAverage * 0.3 + recovery.extraordinarioExam * 0.7)
      : null;

  const attendanceWarning = attendancePercent !== null && attendancePercent < minAttendance;
  const qualitative = spec?.qualitativeOnly ?? profile.scale.type === 'minerd_lpi';
  const nearPassing =
    annualProvisional || qualitative
      ? null
      : nearPassingOf({
          stage: extraordinarioFinal !== null ? 'CE' : completivoFinal !== null ? 'CC' : 'CF',
          exact: extraordinarioFinal ?? completivoFinal ?? annualAverage,
          passingScore,
          hasCompExtra,
          decision: recovery.decision,
          // Con la asistencia bajo el mínimo, la nota no es lo que decide su situación.
          ask: student.active && !attendanceWarning,
        });
  const raised = nearPassing?.choice === 'raised';
  const finalScore = raised
    ? passingScore
    : (extraordinarioFinal ?? completivoFinal ?? annualAverage);
  const finalLabel = scaleLabel(profile.scale, finalScore).label;
  const passes = finalScore !== null && finalScore >= passingScore;
  // Quien lea el registro debe saber que la nota se elevó y cuál era.
  const promoted = (label: string) =>
    raised ? `${label}, elevada de ${nearPassing.exact} a ${passingScore}` : label;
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
    if (passes) {
      status = 'promovido_extraordinario';
      statusLabel = promoted('Promovido (Extraordinario)');
    } else {
      status = 'aplazado';
      statusLabel = belowMinimum('CE', hasCompExtra);
    }
  } else if (completivoFinal !== null) {
    if (passes) {
      status = 'promovido_completivo';
      statusLabel = promoted('Promovido (Completivo)');
    } else {
      status = 'en_recuperacion';
      statusLabel = belowMinimum('CC', hasCompExtra);
    }
  } else if (annualProvisional) {
    if (anyPeriodNeedsRecovery || annualAverage < passingScore) {
      status = 'en_recuperacion';
      statusLabel = 'Requiere RP';
    } else {
      status = 'pendiente';
      statusLabel = 'En progreso';
    }
  } else if (passes || hasNoRetention(educationLevel, input.gradeLevel)) {
    status = 'promovido';
    statusLabel = promoted('Promovido');
  } else {
    status = hasCompExtra ? 'en_recuperacion' : 'aplazado';
    statusLabel = belowMinimum('CF', hasCompExtra);
  }

  const needsAttention =
    anyPeriodNeedsRecovery ||
    attendanceWarning ||
    // Promovido sin llegar a lo esperado: pasa de grado, pero necesita acompañamiento.
    (status === 'promovido' && !passes) ||
    status === 'en_recuperacion' ||
    status === 'aplazado' ||
    status === 'reprobado_asistencia';

  return {
    student,
    periods,
    competencyFinals,
    recovery,
    annualAverage,
    annualProvisional,
    completivoFinal,
    extraordinarioFinal,
    finalScore,
    nearPassing,
    finalLabel,
    attendancePercent,
    attendanceWarning,
    status,
    statusLabel,
    needsAttention,
  };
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
