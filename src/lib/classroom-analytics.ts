import { getEducationLevelSpec } from './minerd';
import type {
  Activity,
  AttendanceMark,
  Course,
  GradeRow,
  SpecificCompetency,
  TeacherTimetableBlockTime,
} from './model';
import type { CourseAnnualRecoverySummary } from './recovery';
import {
  DEFAULT_SCHOOL_TIMEZONE,
  formatReportTimestamp,
  formatSchoolTimeShort,
} from './school-clock';
import { plural } from './plural';

export type ReteachingPriority = 'urgente' | 'moderada' | 'estable';

export interface CompetencyReteachingGap {
  key: string;
  code: string;
  label: string;
  evaluatedStudents: number;
  belowPassingCount: number;
  belowPassingPercent: number;
  averageScore: number | null;
  priority: ReteachingPriority;
  recommendation: string;
}

export interface IndicatorReteachingGap {
  indicatorKey: string;
  code: string;
  label: string;
  sourceActivities: string[];
  evaluatedStudents: number;
  belowPassingCount: number;
  belowPassingPercent: number;
  averagePercent: number | null;
  priority: ReteachingPriority;
  suggestedAction: string;
}

export interface WeekdayBlockAbsenceStat {
  weekday: number;
  weekdayLabel: string;
  block: number;
  timeRange: string;
  totalMarks: number;
  absences: number;
  tardies: number;
  absenceRatePercent: number;
}

export interface DualRiskStudentSummary {
  studentId: string;
  number: number;
  name: string;
  attendancePercent: number;
  averageScore: number;
  unresolvedIncidents: number;
}

export interface ClassroomIncidentItem {
  id: string;
  studentId: string;
  studentName: string;
  date: string;
  block: number | null;
  blockTimeRange: string;
  category: 'asistencia_conducta' | 'seguimiento';
  summary: string;
  resolved: boolean;
}

export interface AttendanceGradeCorrelation {
  avgScoreGoodAttendance: number | null;
  avgScoreLowAttendance: number | null;
  scoreGapPoints: number | null;
  byWeekdayAndBlock: WeekdayBlockAbsenceStat[];
  hotspot: WeekdayBlockAbsenceStat | null;
  dualRiskStudents: DualRiskStudentSummary[];
}

export interface ClassroomAnalyticsInput {
  course: Pick<Course, 'id' | 'code' | 'name' | 'educationLevel' | 'subject' | 'students'>;
  period: string;
  passingScore?: number;
  activities: Activity[];
  gradesByActivity: Record<string, GradeRow[]>;
  specificCompetencies?: SpecificCompetency[];
  annualSummary?: CourseAnnualRecoverySummary | null;
  attendanceRecords?: {
    studentId: string;
    date: string;
    block: number;
    status: AttendanceMark;
    behavior?: number | null;
    discipline?: number | null;
    comment?: string;
  }[];
  followups?: {
    id: string;
    studentId: string;
    entryDate: string;
    kind: string;
    title: string;
    notes: string;
    resolved: boolean;
  }[];
  blockTimes?: TeacherTimetableBlockTime[];
  now?: Date;
  timeZone?: string;
}

export interface ClassroomAnalyticsReport {
  courseId: string;
  courseCode: string;
  courseName: string;
  period: string;
  passingScore: number;
  activeStudentsCount: number;
  emittedTimestamp: string;
  emittedShortTime: string;
  competencyGaps: CompetencyReteachingGap[];
  indicatorGaps: IndicatorReteachingGap[];
  attendanceCorrelation: AttendanceGradeCorrelation;
  incidents: ClassroomIncidentItem[];
  incidentMarkdown: string;
}

const WEEKDAY_LABELS: Record<number, string> = {
  1: 'Lunes',
  2: 'Martes',
  3: 'Miércoles',
  4: 'Jueves',
  5: 'Viernes',
  6: 'Sábado',
  7: 'Domingo',
};

const round1 = (value: number) => Math.round((value + Number.EPSILON) * 10) / 10;

function classifyPriority(belowPercent: number): ReteachingPriority {
  if (belowPercent >= 35) return 'urgente';
  if (belowPercent >= 15) return 'moderada';
  return 'estable';
}

function isoWeekday(dateIso: string): number {
  const clean = dateIso.slice(0, 10);
  const parsed = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return 1;
  const day = parsed.getUTCDay();
  return day === 0 ? 7 : day;
}

function resolveBlockTime(block: number | null, blockTimes: TeacherTimetableBlockTime[]): string {
  if (block === null) return 'Fuera de bloque';
  const found = blockTimes.find((b) => b.block === block);
  if (found && found.startTime && found.endTime) {
    return `Bloque ${block} (${found.startTime}–${found.endTime})`;
  }
  return `Bloque ${block}`;
}

/**
 * Calcula en memoria (cero consultas adicionales a Neon) las brechas de competencias
 * e indicadores para reenseñanza, el cruce ausentismo × bajas notas por día/bloque
 * y el acta de incidencias con sello horario escolar (`America/Santo_Domingo`).
 */
export function computeReteachingAnalytics(
  input: ClassroomAnalyticsInput,
): ClassroomAnalyticsReport {
  const {
    course,
    period,
    activities,
    gradesByActivity,
    specificCompetencies = [],
    annualSummary = null,
    attendanceRecords = [],
    followups = [],
    blockTimes = [],
    now = new Date(),
    timeZone = DEFAULT_SCHOOL_TIMEZONE,
  } = input;

  const spec = getEducationLevelSpec(course.educationLevel);
  const passingScore =
    input.passingScore ??
    annualSummary?.passingScore ??
    spec?.defaultProfile.scale.passingScore ??
    70;

  const activeStudents = course.students.filter((s) => s.active);
  const activeMap = new Map(activeStudents.map((s) => [s.id, s]));
  const compById = new Map(specificCompetencies.map((c) => [c.id, c]));

  const periodActivities = activities.filter(
    (a) =>
      a.courseId === course.id && (!period || a.period === period) && a.activeForGrading !== false,
  );

  // 1. Acumulador por estudiante para nota promedio porcentual del período
  const studentPercentages = new Map<string, number[]>();

  // 2. Acumuladores por Competencia Específica y por Indicador de Logro
  const compStudentScores = new Map<
    string,
    { code: string; label: string; byStudent: Map<string, number[]> }
  >();
  const indicatorStudentScores = new Map<
    string,
    { code: string; label: string; activities: Set<string>; byStudent: Map<string, number[]> }
  >();

  // Si tenemos annualSummary con competencias ya calculadas en el período, incluirlas primero
  if (annualSummary) {
    for (const row of annualSummary.rows) {
      if (!activeMap.has(row.student.id)) continue;
      const pCell = row.periods.find((p) => p.period === period);
      if (pCell?.effective !== null && pCell?.effective !== undefined && !pCell.inProgress) {
        studentPercentages.set(row.student.id, [pCell.effective]);
      }
      for (const comp of pCell?.competencies ?? []) {
        const val = comp.effective ?? comp.original;
        if (val === null) continue;
        const key = comp.key;
        let bucket = compStudentScores.get(key);
        if (!bucket) {
          bucket = { code: comp.key.toUpperCase(), label: comp.label, byStudent: new Map() };
          compStudentScores.set(key, bucket);
        }
        const arr = bucket.byStudent.get(row.student.id) ?? [];
        arr.push(val);
        bucket.byStudent.set(row.student.id, arr);
      }
    }
  }

  for (const act of periodActivities) {
    if (act.maxPoints <= 0) continue;
    const rows = gradesByActivity[act.id] ?? [];
    const linkedComp = act.specificCompetencyId ? compById.get(act.specificCompetencyId) : null;
    const compKey = linkedComp?.id ?? act.competency ?? 'general';
    const compCode =
      linkedComp?.code ?? (act.competency ? act.competency.toUpperCase().slice(0, 6) : 'GEN');
    const compLabel = linkedComp?.label ?? (act.competency || 'Competencia general del área');

    const indicators =
      act.indicatorPoints.length > 0
        ? act.indicatorPoints.map((ip) => ({
            key: ip.indicatorId || ip.code || ip.label,
            code: ip.code || ip.indicatorId.slice(0, 8),
            label: ip.label,
          }))
        : [
            {
              key: act.indicator.trim() || `act:${act.id}`,
              code: act.sequenceCode.trim() || 'IND',
              label: act.indicator.trim() || act.title,
            },
          ];

    for (const g of rows) {
      if (!activeMap.has(g.studentId) || g.score === null) continue;
      const pct = Math.max(0, Math.min(100, (g.score / act.maxPoints) * 100));

      if (!annualSummary) {
        const sArr = studentPercentages.get(g.studentId) ?? [];
        sArr.push(pct);
        studentPercentages.set(g.studentId, sArr);
      }

      if (!annualSummary || compStudentScores.size === 0 || linkedComp) {
        let cBucket = compStudentScores.get(compKey);
        if (!cBucket) {
          cBucket = { code: compCode, label: compLabel, byStudent: new Map() };
          compStudentScores.set(compKey, cBucket);
        }
        const cArr = cBucket.byStudent.get(g.studentId) ?? [];
        cArr.push(pct);
        cBucket.byStudent.set(g.studentId, cArr);
      }

      for (const ind of indicators) {
        let iBucket = indicatorStudentScores.get(ind.key);
        if (!iBucket) {
          iBucket = {
            code: ind.code,
            label: ind.label,
            activities: new Set(),
            byStudent: new Map(),
          };
          indicatorStudentScores.set(ind.key, iBucket);
        }
        iBucket.activities.add(act.title);
        const iArr = iBucket.byStudent.get(g.studentId) ?? [];
        iArr.push(pct);
        iBucket.byStudent.set(g.studentId, iArr);
      }
    }
  }

  const competencyGaps: CompetencyReteachingGap[] = [...compStudentScores.entries()]
    .map(([key, bucket]) => {
      const avgs: number[] = [];
      for (const scores of bucket.byStudent.values()) {
        if (scores.length) {
          avgs.push(scores.reduce((a, b) => a + b, 0) / scores.length);
        }
      }
      const evaluated = avgs.length;
      const belowCount = avgs.filter((v) => v < passingScore).length;
      const belowPct = evaluated > 0 ? round1((belowCount / evaluated) * 100) : 0;
      const avgScore = evaluated > 0 ? round1(avgs.reduce((a, b) => a + b, 0) / evaluated) : null;
      const priority = classifyPriority(belowPct);
      const recommendation =
        priority === 'urgente'
          ? `Programar sesión colectiva de reenseñanza y RP focalizada en ${bucket.code} (${belowCount}/${evaluated} estudiantes bajo ${passingScore}).`
          : priority === 'moderada'
            ? `Reforzar con práctica guiada o tutoría entre pares en ${bucket.code} (${plural(belowCount, 'estudiante')} en Iniciado).`
            : `Mantener seguimiento regular en ${bucket.code}.`;
      return {
        key,
        code: bucket.code,
        label: bucket.label,
        evaluatedStudents: evaluated,
        belowPassingCount: belowCount,
        belowPassingPercent: belowPct,
        averageScore: avgScore,
        priority,
        recommendation,
      };
    })
    .sort(
      (a, b) =>
        b.belowPassingPercent - a.belowPassingPercent ||
        (a.averageScore ?? 100) - (b.averageScore ?? 100),
    );

  const indicatorGaps: IndicatorReteachingGap[] = [...indicatorStudentScores.entries()]
    .map(([indicatorKey, bucket]) => {
      const avgs: number[] = [];
      for (const scores of bucket.byStudent.values()) {
        if (scores.length) avgs.push(scores.reduce((a, b) => a + b, 0) / scores.length);
      }
      const evaluated = avgs.length;
      const belowCount = avgs.filter((v) => v < passingScore).length;
      const belowPct = evaluated > 0 ? round1((belowCount / evaluated) * 100) : 0;
      const avgPct = evaluated > 0 ? round1(avgs.reduce((a, b) => a + b, 0) / evaluated) : null;
      const priority = classifyPriority(belowPct);
      const suggestedAction =
        priority === 'urgente'
          ? `Reenseñar indicador con nueva evidencia formativa antes del cierre del período.`
          : priority === 'moderada'
            ? `Asignar guía de recuperación puntual ${belowCount === 1 ? 'al estudiante' : `a los ${belowCount} estudiantes`} bajo el logro.`
            : `Logro consolidado en la mayoría del grupo.`;
      return {
        indicatorKey,
        code: bucket.code,
        label: bucket.label,
        sourceActivities: [...bucket.activities],
        evaluatedStudents: evaluated,
        belowPassingCount: belowCount,
        belowPassingPercent: belowPct,
        averagePercent: avgPct,
        priority,
        suggestedAction,
      };
    })
    .sort(
      (a, b) =>
        b.belowPassingPercent - a.belowPassingPercent ||
        (a.averagePercent ?? 100) - (b.averagePercent ?? 100),
    );

  // 3. Cruce Ausentismo por Día/Bloque × Bajas Calificaciones
  const slotMap = new Map<
    string,
    { weekday: number; block: number; total: number; absences: number; tardies: number }
  >();
  const studentAttCounts = new Map<string, { total: number; present: number; tardies: number }>();

  for (const rec of attendanceRecords) {
    if (!activeMap.has(rec.studentId) || !rec.status || rec.status === 'R') continue;
    const weekday = isoWeekday(rec.date);
    const key = `${weekday}:${rec.block}`;
    const slot = slotMap.get(key) ?? {
      weekday,
      block: rec.block,
      total: 0,
      absences: 0,
      tardies: 0,
    };
    slot.total += 1;
    if (rec.status === 'A') slot.absences += 1;
    if (rec.status === 'T') slot.tardies += 1;
    slotMap.set(key, slot);

    const stCount = studentAttCounts.get(rec.studentId) ?? { total: 0, present: 0, tardies: 0 };
    stCount.total += 1;
    if (rec.status === 'P') stCount.present += 1;
    if (rec.status === 'T') stCount.tardies += 1;
    studentAttCounts.set(rec.studentId, stCount);
  }

  const byWeekdayAndBlock: WeekdayBlockAbsenceStat[] = [...slotMap.values()]
    .map((slot) => {
      // Tres tardanzas valen una ausencia para un mismo estudiante, no entre varios.
      const rate = slot.total > 0 ? round1((slot.absences / slot.total) * 100) : 0;
      return {
        weekday: slot.weekday,
        weekdayLabel: WEEKDAY_LABELS[slot.weekday] ?? `Día ${slot.weekday}`,
        block: slot.block,
        timeRange: resolveBlockTime(slot.block, blockTimes),
        totalMarks: slot.total,
        absences: slot.absences,
        tardies: slot.tardies,
        absenceRatePercent: rate,
      };
    })
    .sort((a, b) => b.absenceRatePercent - a.absenceRatePercent || b.absences - a.absences);

  const hotspot = byWeekdayAndBlock.find((item) => item.absences > 0 || item.tardies >= 3) ?? null;

  // Calcular asistencia y nota por estudiante activo para el cruce
  const goodAttGrades: number[] = [];
  const lowAttGrades: number[] = [];
  const dualRiskStudents: DualRiskStudentSummary[] = [];

  const unresolvedByStudent = new Map<string, number>();
  for (const f of followups) {
    if (!f.resolved) {
      unresolvedByStudent.set(f.studentId, (unresolvedByStudent.get(f.studentId) ?? 0) + 1);
    }
  }

  for (const st of activeStudents) {
    const summaryRow = annualSummary?.rows.find((r) => r.student.id === st.id);
    let attPct: number | null = summaryRow?.attendancePercent ?? null;
    if (attPct === null) {
      const counts = studentAttCounts.get(st.id);
      if (counts && counts.total > 0) {
        // Igual que el registro: una excusa no cuenta como asistencia.
        const credited = counts.present + counts.tardies - Math.floor(counts.tardies / 3);
        attPct = round1((credited / counts.total) * 100);
      }
    }

    const pScores = studentPercentages.get(st.id) ?? [];
    const avgGrade =
      pScores.length > 0
        ? round1(pScores.reduce((a, b) => a + b, 0) / pScores.length)
        : (summaryRow?.annualAverage ?? null);

    if (attPct !== null && avgGrade !== null) {
      if (attPct < 80) {
        lowAttGrades.push(avgGrade);
        if (avgGrade < passingScore) {
          dualRiskStudents.push({
            studentId: st.id,
            number: st.number,
            name: st.name,
            attendancePercent: attPct,
            averageScore: avgGrade,
            unresolvedIncidents: unresolvedByStudent.get(st.id) ?? 0,
          });
        }
      } else {
        goodAttGrades.push(avgGrade);
      }
    }
  }

  dualRiskStudents.sort(
    (a, b) => a.averageScore - b.averageScore || a.attendancePercent - b.attendancePercent,
  );

  const avgGood =
    goodAttGrades.length > 0
      ? round1(goodAttGrades.reduce((a, b) => a + b, 0) / goodAttGrades.length)
      : null;
  const avgLow =
    lowAttGrades.length > 0
      ? round1(lowAttGrades.reduce((a, b) => a + b, 0) / lowAttGrades.length)
      : null;

  // 4. Incidencias con sello de hora escolar oficial
  const incidents: ClassroomIncidentItem[] = [];
  for (const rec of attendanceRecords) {
    const st = activeMap.get(rec.studentId);
    if (!st) continue;
    const lowConduct =
      (rec.behavior !== null && rec.behavior !== undefined && rec.behavior <= 4) ||
      (rec.discipline !== null && rec.discipline !== undefined && rec.discipline <= 4);
    if (rec.comment?.trim() || lowConduct) {
      incidents.push({
        id: `att-${rec.studentId}-${rec.date}-${rec.block}`,
        studentId: st.id,
        studentName: st.name,
        date: rec.date.slice(0, 10),
        block: rec.block,
        blockTimeRange: resolveBlockTime(rec.block, blockTimes),
        category: 'asistencia_conducta',
        summary:
          rec.comment?.trim() ||
          `Valoración baja de conducta/disciplina en clase (${rec.behavior ?? '—'}/${rec.discipline ?? '—'}).`,
        resolved: false,
      });
    }
  }

  for (const f of followups) {
    const st = activeMap.get(f.studentId);
    if (!st) continue;
    incidents.push({
      id: f.id,
      studentId: st.id,
      studentName: st.name,
      date: f.entryDate.slice(0, 10),
      block: null,
      blockTimeRange: resolveBlockTime(null, blockTimes),
      category: 'seguimiento',
      summary: `${f.title}${f.notes ? ` — ${f.notes}` : ''}`,
      resolved: f.resolved,
    });
  }

  incidents.sort((a, b) => b.date.localeCompare(a.date));

  const emittedTimestamp = formatReportTimestamp(now, timeZone);
  const emittedShortTime = formatSchoolTimeShort(now, timeZone);

  const mdLines = [
    `# Diagnóstico de Reenseñanza e Incidencias · ${course.code} — ${course.name}`,
    `- Período: ${period} · Emitido: ${emittedTimestamp}`,
    `- Estudiantes activos: ${activeStudents.length} · En doble riesgo (asistencia <80% y nota <${passingScore}): ${dualRiskStudents.length}`,
    '',
    '## Prioridades de Reenseñanza por Competencia',
    ...(competencyGaps.length
      ? competencyGaps.map(
          (c) =>
            `- **${c.code}** (${c.label}): ${c.belowPassingPercent}% bajo el mínimo (${c.belowPassingCount}/${c.evaluatedStudents}) · Promedio: ${c.averageScore ?? '—'} · [${c.priority.toUpperCase()}]`,
        )
      : ['- Sin calificaciones por competencia registradas en este período.']),
    '',
    '## Incidencias Registradas con Bloque y Fecha Escolar',
    ...(incidents.length
      ? incidents.map(
          (inc) =>
            `- ${inc.date} · ${inc.blockTimeRange} · **${inc.studentName}**: ${inc.summary} (${inc.resolved ? 'Resuelta' : 'Pendiente'})`,
        )
      : ['- Sin incidencias registradas.']),
  ];

  return {
    courseId: course.id,
    courseCode: course.code,
    courseName: course.name,
    period,
    passingScore,
    activeStudentsCount: activeStudents.length,
    emittedTimestamp,
    emittedShortTime,
    competencyGaps,
    indicatorGaps,
    attendanceCorrelation: {
      avgScoreGoodAttendance: avgGood,
      avgScoreLowAttendance: avgLow,
      scoreGapPoints: avgGood !== null && avgLow !== null ? round1(avgGood - avgLow) : null,
      byWeekdayAndBlock,
      hotspot,
      dualRiskStudents,
    },
    incidents,
    incidentMarkdown: mdLines.join('\n'),
  };
}
