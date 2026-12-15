'use client';

import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Info,
  LoaderCircle,
  Printer,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-react';
import { apiGet, apiPost, errorText, useRemote } from '@/lib/client';
import type {
  Course,
  EvaluationPlan,
  FollowupKind,
  FollowupVisibility,
  StudentFollowup,
  StudentReport,
  TeacherProfile,
} from '@/lib/model';
import { profileChangesGrade } from '@/lib/profile-grade';
import {
  ATTENDANCE_STATUS_LABELS,
  FOLLOWUP_KIND_LABELS,
  FOLLOWUP_VISIBILITY_LABELS,
  attendanceEvents,
  filterFollowupsForAudience,
  gradedActivities,
  isGeneratedStudentId,
  neighbours,
  numericPeriodScore,
  pendingActivities,
  periodGrade,
  studentRiskAssessment,
} from '@/lib/student-profile';
import { useEvaluationProfile } from './evaluation-profile-context';
import type { PeriodEvolutionPoint } from './student-profile-charts';

const StudentProfileCharts = dynamic(() => import('./student-profile-charts'), {
  loading: () => (
    <div className="loading-state">
      <LoaderCircle className="spin" size={18} /> Cargando gráficos del perfil…
    </div>
  ),
});

const numberFormat = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const formatNumber = (value: number | null) =>
  value === null ? 'Pendiente' : numberFormat.format(value);
const formatDate = (value: string) => {
  const [year, month, day] = value.split('-');
  return day && month && year ? `${day}/${month}/${year}` : value;
};
const schoolToday = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santo_Domingo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
};
const shortDate = new Intl.DateTimeFormat('es-DO', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const formatShortDate = (value: string) => {
  const [year, month, day] = value.split('-').map(Number);
  return year && month && day
    ? shortDate.format(new Date(Date.UTC(year, month - 1, day))).replace('.', '')
    : value;
};
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase() || 'E';

type ProfileAudience = 'docente' | 'padres' | 'direccion';

export default function StudentProfilePanel({
  course,
  studentId,
  plans,
  activePeriod,
  teacherProfile,
  onBack,
  onSelectStudent,
  onOpenReport,
  onOpenExecutiveReport,
}: {
  course: Course;
  studentId: string;
  plans: EvaluationPlan[];
  activePeriod?: string;
  teacherProfile?: TeacherProfile;
  onBack: () => void;
  onSelectStudent: (studentId: string) => void;
  onOpenReport: () => void;
  onOpenExecutiveReport?: () => void;
}) {
  const student = course.students.find((item) => item.id === studentId);
  if (!student) {
    return (
      <section className="panel empty-state">
        <h1>Perfil del estudiante</h1>
        <p>Este estudiante ya no figura en la lista de {course.code}.</p>
        <button className="button secondary" type="button" onClick={onBack}>
          <ArrowLeft size={16} /> Volver a la lista
        </button>
      </section>
    );
  }
  return (
    <StudentProfileContent
      key={`${course.id}:${student.id}`}
      course={course}
      student={student}
      plans={plans}
      activePeriod={activePeriod}
      teacherProfile={teacherProfile}
      onBack={onBack}
      onSelectStudent={onSelectStudent}
      onOpenReport={onOpenReport}
      onOpenExecutiveReport={onOpenExecutiveReport}
    />
  );
}

function StudentProfileContent({
  course,
  student,
  plans,
  activePeriod,
  teacherProfile,
  onBack,
  onSelectStudent,
  onOpenReport,
  onOpenExecutiveReport,
}: {
  course: Course;
  student: Course['students'][number];
  plans: EvaluationPlan[];
  activePeriod?: string;
  teacherProfile?: TeacherProfile;
  onBack: () => void;
  onSelectStudent: (studentId: string) => void;
  onOpenReport: () => void;
  onOpenExecutiveReport?: () => void;
}) {
  const evalProfile = useEvaluationProfile();
  const useProfileGrade = profileChangesGrade(evalProfile);
  const passingScore = evalProfile.scale.passingScore;
  const orderedPlans = useMemo(
    () => [...plans].sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [plans],
  );

  const [audience, setAudience] = useState<ProfileAudience>('docente');
  const [selectedPeriod, setSelectedPeriod] = useState<string>(activePeriod ?? '');
  const [comparisonPeriods, setComparisonPeriods] = useState<string[]>(() => {
    const initial = orderedPlans.some((plan) => plan.period === activePeriod)
      ? activePeriod
      : orderedPlans[0]?.period;
    return initial ? [initial] : [];
  });
  const [recordList, setRecordList] = useState<'attendance' | 'activities' | null>(null);

  const reportParams = useMemo(() => {
    const base: Record<string, string | number> = {
      courseId: course.id,
      studentId: student.id,
      includeBenchmark: 1,
    };
    if (selectedPeriod) base.period = selectedPeriod;
    return base;
  }, [course.id, student.id, selectedPeriod]);

  const { data: report, error, loading } = useRemote<StudentReport>('report', reportParams);

  const followupParams = useMemo(
    () => ({ courseId: course.id, studentId: student.id }),
    [course.id, student.id],
  );
  const followupsRemote = useRemote<StudentFollowup[]>('student-followups', followupParams);

  const [periodReports, setPeriodReports] = useState<Record<string, StudentReport>>({});
  useEffect(() => {
    setRecordList(null);
    setPeriodReports({});
  }, [course.id, student.id]);

  useEffect(() => {
    const plansToLoad = orderedPlans.filter(
      (plan) =>
        comparisonPeriods.includes(plan.period) &&
        plan.period !== selectedPeriod &&
        !periodReports[plan.period],
    );
    if (!plansToLoad.length) return;
    const controller = new AbortController();
    Promise.all(
      plansToLoad.map(async (plan) => {
        try {
          const rep = await apiGet<StudentReport>(
            'report',
            { courseId: course.id, studentId: student.id, period: plan.period },
            controller.signal,
          );
          return [plan.period, rep] as const;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (controller.signal.aborted) return;
      const next: Record<string, StudentReport> = {};
      for (const entry of entries) {
        if (entry) next[entry[0]] = entry[1];
      }
      if (Object.keys(next).length) setPeriodReports((current) => ({ ...current, ...next }));
    });
    return () => controller.abort();
  }, [course.id, student.id, orderedPlans, comparisonPeriods, selectedPeriod, periodReports]);

  const effectivePeriodReports = useMemo(() => {
    if (!report) return periodReports;
    return { ...periodReports, [report.plan.period]: report };
  }, [periodReports, report]);

  const periodEvolution: PeriodEvolutionPoint[] = useMemo(
    () =>
      orderedPlans.map((plan) => {
        const rep = effectivePeriodReports[plan.period];
        return {
          period: plan.period,
          score: rep ? numericPeriodScore(rep, useProfileGrade) : null,
          attendance: rep?.attendance.percent ?? null,
        };
      }),
    [orderedPlans, effectivePeriodReports, useProfileGrade],
  );

  const previousPeriodScore = useMemo(() => {
    if (!report) return null;
    const idx = orderedPlans.findIndex((item) => item.period === report.plan.period);
    if (idx <= 0) return null;
    const prevPlan = orderedPlans[idx - 1];
    const prevRep = prevPlan ? effectivePeriodReports[prevPlan.period] : undefined;
    return prevRep ? numericPeriodScore(prevRep, useProfileGrade) : null;
  }, [orderedPlans, effectivePeriodReports, report, useProfileGrade]);

  const { previous, next, position, total } = neighbours(course.students, student.id);

  const events = report ? attendanceEvents(report.timeline) : [];
  const graded = report ? gradedActivities(report.grades) : [];
  const pending = report ? pendingActivities(report.grades) : [];
  const grade = report ? periodGrade(report, useProfileGrade) : null;
  const risk = report
    ? studentRiskAssessment(report, {
        passingScore,
        useProfileGrade,
        previousPeriodScore,
      })
    : null;
  const hasAssessmentEvidence = Boolean(
    report &&
    (report.attendance.percent !== null ||
      report.grades.some((item) => item.score !== null) ||
      report.competencies.some((item) => item.graded > 0) ||
      report.categories.some((item) => item.graded > 0)),
  );
  const categoryLabels = new Map<string, string>([
    ...(report?.plan.categories ?? []).map((category) => [category.key, category.label] as const),
    ['extra', 'Puntos extra'] as const,
  ]);

  const allFollowups = followupsRemote.data ?? [];
  const visibleFollowups = filterFollowupsForAudience(allFollowups, audience);

  const familyPdfUrl = report
    ? `/api/registro?${new URLSearchParams({
        action: 'student-family-pdf',
        courseId: course.id,
        studentId: student.id,
        period: report.plan.period,
      }).toString()}`
    : '';

  const annualAverage = useMemo(() => {
    const annualPeriods = ['P1', 'P2', 'P3', 'P4'];
    if (!annualPeriods.every((period) => orderedPlans.some((plan) => plan.period === period))) {
      return null;
    }
    const scores = new Map(periodEvolution.map((item) => [item.period, item.score]));
    const scored = annualPeriods.map((period) => scores.get(period));
    const completed = scored.filter((value): value is number => typeof value === 'number');
    if (completed.length !== annualPeriods.length) return null;
    return (
      Math.round((completed.reduce((sum, value) => sum + value, 0) / completed.length) * 100) / 100
    );
  }, [orderedPlans, periodEvolution]);

  function toggleComparisonPeriod(period: string) {
    setComparisonPeriods((current) => {
      if (current.includes(period)) {
        return current.length > 1 ? current.filter((item) => item !== period) : current;
      }
      return [...current, period];
    });
  }

  return (
    <section
      className={`student-profile student-profile-mode-${audience}`}
      aria-labelledby="student-profile-title"
    >
      <div className="section-heading student-profile-heading no-print">
        <div className="student-profile-identity">
          <span className="student-profile-avatar" aria-hidden="true">
            {initials(student.name)}
          </span>
          <div>
            <p className="eyebrow">ESTUDIANTES · PERFIL 360° · {course.code}</p>
            <h1 id="student-profile-title">{student.name}</h1>
            <p className="muted">
              N.º {student.number}
              {isGeneratedStudentId(student.externalId) ? '' : ` · ID ${student.externalId}`} ·{' '}
              {course.name}
            </p>
          </div>
          <span className={'pill ' + (student.active ? '' : 'provisional')}>
            {student.active ? 'Activo' : 'Inactivo'}
          </span>
        </div>
        <div className="toolbar student-profile-toolbar">
          <button className="button secondary" type="button" onClick={onBack}>
            <ArrowLeft size={16} /> Volver a la lista
          </button>
          <button
            className="button secondary"
            type="button"
            disabled={!previous}
            onClick={() => previous && onSelectStudent(previous.id)}
            title={previous ? `Ver a ${previous.name}` : undefined}
          >
            <ChevronLeft size={16} /> Anterior
          </button>
          <span className="muted student-profile-position">
            {position} de {total}
          </span>
          <button
            className="button secondary"
            type="button"
            disabled={!next}
            onClick={() => next && onSelectStudent(next.id)}
            title={next ? `Ver a ${next.name}` : undefined}
          >
            Siguiente <ChevronRight size={16} />
          </button>
        </div>
      </div>

      {/* Selector de ámbito (3 vistas) + selector de período + acciones de salida */}
      <div className="panel student-audience-bar no-print">
        <div
          className="audience-tabs"
          role="tablist"
          aria-label="Ámbito del reporte del estudiante"
        >
          <button
            type="button"
            role="tab"
            aria-selected={audience === 'docente'}
            className={'audience-tab' + (audience === 'docente' ? ' active' : '')}
            onClick={() => setAudience('docente')}
          >
            <UserCheck size={16} />
            <span>
              <strong>Mi vista docente</strong>
              <small>Diagnóstico 360°, curso y notas privadas</small>
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={audience === 'padres'}
            className={'audience-tab' + (audience === 'padres' ? ' active' : '')}
            onClick={() => setAudience('padres')}
          >
            <Users size={16} />
            <span>
              <strong>Para padres / tutores</strong>
              <small>Presentación amigable y PDF familiar</small>
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={audience === 'direccion'}
            className={'audience-tab' + (audience === 'direccion' ? ' active' : '')}
            onClick={() => setAudience('direccion')}
          >
            <Building2 size={16} />
            <span>
              <strong>Dirección / Supervisión</strong>
              <small>Expediente oficial y cierre del curso</small>
            </span>
          </button>
        </div>

        <div className="audience-actions">
          <label className="audience-period-picker">
            <span>Período</span>
            <select
              value={selectedPeriod || report?.plan.period || ''}
              onChange={(event) => setSelectedPeriod(event.target.value)}
            >
              {orderedPlans.map((plan) => (
                <option key={plan.period} value={plan.period}>
                  {plan.period} ({formatShortDate(plan.startDate)} – {formatShortDate(plan.endDate)}
                  )
                </option>
              ))}
            </select>
          </label>
          {audience === 'padres' && familyPdfUrl && (
            <a className="button primary" href={familyPdfUrl} download>
              <Download size={16} /> Descargar PDF para padres
            </a>
          )}
          {audience === 'direccion' && onOpenExecutiveReport && (
            <button className="button primary" type="button" onClick={onOpenExecutiveReport}>
              <ShieldCheck size={16} /> Reporte final del curso
            </button>
          )}
          <button
            className="button secondary"
            type="button"
            disabled={!report}
            onClick={() => window.print()}
          >
            <Printer size={16} /> Imprimir
          </button>
        </div>
      </div>

      {/* Membrete institucional visible en modo Padres, Dirección y al imprimir */}
      {report && (
        <header
          className={'profile-formal-header' + (audience === 'docente' ? ' print-only-block' : '')}
        >
          <div>
            <p className="eyebrow">
              {audience === 'padres'
                ? 'INFORME VISUAL DE PROGRESO PARA PADRES Y TUTORES'
                : audience === 'direccion'
                  ? 'EXPEDIENTE INDIVIDUAL PARA DIRECCIÓN Y SUPERVISIÓN'
                  : 'FICHA DE SEGUIMIENTO DOCENTE'}
            </p>
            <h2>{teacherProfile?.schoolName || 'Centro Educativo'}</h2>
            <p className="muted">
              Docente: <strong>{teacherProfile?.fullName || 'Docente titular'}</strong>
              {teacherProfile?.subject ? ` · Asignatura: ${teacherProfile.subject}` : ''}
              {teacherProfile?.educationLevel ? ` · ${teacherProfile.educationLevel}` : ''}
              {teacherProfile?.schoolYear ? ` · Año escolar ${teacherProfile.schoolYear}` : ''}
            </p>
          </div>
          <div className="profile-formal-student">
            <strong>{student.name}</strong>
            <span>
              Curso {course.code} ({course.name}) · N.º {student.number}
              {isGeneratedStudentId(student.externalId) ? '' : ` · ID ${student.externalId}`}
            </span>
            <span>
              Período {report.plan.period} ({formatDate(report.plan.startDate)} al{' '}
              {formatDate(report.plan.endDate)})
            </span>
          </div>
        </header>
      )}

      {error && (
        <div className="notice error" role="alert">
          {String(error)}
        </div>
      )}
      {loading && (
        <div className="loading-state" role="status">
          Cargando el perfil del estudiante…
        </div>
      )}

      {report && grade && risk && !loading && (
        <>
          {/* No interpretamos un período vacío como buen o mal rendimiento. */}
          {hasAssessmentEvidence ? (
            <section
              className={`panel risk-banner risk-${risk.level}`}
              aria-label="Estado de seguimiento del estudiante"
            >
              <div className="risk-banner-main">
                <div className="risk-badge">
                  {risk.level === 'en_ruta' ? (
                    <CheckCircle2 size={19} aria-hidden="true" />
                  ) : risk.level === 'atencion' ? (
                    <Info size={19} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={19} aria-hidden="true" />
                  )}
                  <strong>
                    {audience === 'padres' && risk.level === 'apoyo_prioritario'
                      ? 'Requiere apoyo conjunto'
                      : risk.label}
                  </strong>
                </div>
                <p>{risk.summary}</p>
                {risk.reasons.length > 0 && (
                  <ul className="risk-reasons">
                    {risk.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="risk-insights-grid">
                <div className="risk-insight-box strengths">
                  <h3>
                    <Sparkles size={15} aria-hidden="true" />{' '}
                    {audience === 'padres' ? 'Logros destacados' : 'Fortalezas'}
                  </h3>
                  {risk.strengths.length > 0 ? (
                    <ul>
                      {risk.strengths.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">Se destacarán a medida que avance el período.</p>
                  )}
                </div>
                <div className="risk-insight-box focus">
                  <h3>
                    <AlertTriangle size={15} aria-hidden="true" />{' '}
                    {audience === 'padres' ? 'Áreas para reforzar en casa' : 'Focos de mejora'}
                  </h3>
                  {risk.focusAreas.length > 0 ? (
                    <ul>
                      {risk.focusAreas.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">Sin alertas pendientes en este momento.</p>
                  )}
                </div>
              </div>
            </section>
          ) : (
            <div className="notice warning" role="status">
              Aún no hay registros suficientes para estimar el progreso de este período. La falta de
              datos no se interpreta como rendimiento alto ni bajo.
            </div>
          )}

          {/* Tarjetas KPI */}
          <div className="metrics compact student-profile-metrics">
            <div className="metric">
              <span>Nota del período · {report.plan.period}</span>
              <strong>{grade.value}</strong>
              <small>
                {grade.detail}
                {audience !== 'padres' &&
                report.courseBenchmark?.averageGrade !== null &&
                report.courseBenchmark?.averageGrade !== undefined
                  ? ` · Media curso: ${formatNumber(report.courseBenchmark.averageGrade)}`
                  : ''}
              </small>
            </div>
            <div className="metric">
              <span>Asistencia</span>
              <strong>
                {report.attendance.percent === null
                  ? 'Sin registros'
                  : `${formatNumber(report.attendance.percent)} %`}
              </strong>
              <small>
                {report.attendance.sessions === 0
                  ? 'Todavía no hay clases registradas'
                  : `${report.attendance.present} presentes de ${report.attendance.sessions} clases`}
                {audience !== 'padres' &&
                report.courseBenchmark?.averageAttendance !== null &&
                report.courseBenchmark?.averageAttendance !== undefined
                  ? ` · Curso: ${formatNumber(report.courseBenchmark.averageAttendance)} %`
                  : ''}
              </small>
            </div>
            <div className="metric">
              <span>Ausencias</span>
              <strong>{report.attendance.absent}</strong>
              <small>{report.attendance.excused} con excusa</small>
            </div>
            <div className="metric">
              <span>Tardanzas</span>
              <strong>{report.attendance.late}</strong>
              <small>
                {report.attendance.sessions === 0
                  ? 'Sin clases registradas'
                  : report.attendance.pending
                    ? `${report.attendance.pending} clases sin marcar`
                    : 'Todas las clases marcadas'}
              </small>
            </div>
            <div className="metric">
              <span>
                {audience === 'direccion' ? 'Promedio anual (P1–P4)' : 'Actividades calificadas'}
              </span>
              <strong>
                {audience === 'direccion'
                  ? annualAverage === null
                    ? 'Pendiente'
                    : `${formatNumber(annualAverage)} / 100`
                  : `${graded.length} / ${report.grades.length}`}
              </strong>
              <small>
                {audience === 'direccion'
                  ? `${graded.length} de ${report.grades.length} actividades en ${report.plan.period}`
                  : report.grades.length === 0
                    ? `Sin actividades cargadas en ${report.plan.period}`
                    : pending.length > 0
                      ? `${pending.length} pendiente(s) en ${report.plan.period}`
                      : `Todas calificadas en ${report.plan.period}`}
              </small>
            </div>
          </div>

          <div className="student-profile-shortcuts no-print" aria-label="Listados del estudiante">
            <button
              type="button"
              className={'student-shortcut' + (recordList === 'attendance' ? ' active' : '')}
              aria-pressed={recordList === 'attendance'}
              onClick={() =>
                setRecordList((current) => (current === 'attendance' ? null : 'attendance'))
              }
            >
              <span>
                <strong>Registro diario</strong>
                <small>Ausencias, tardanzas y observaciones</small>
              </span>
              <b>{events.length}</b>
            </button>
            <button
              type="button"
              className={'student-shortcut' + (recordList === 'activities' ? ' active' : '')}
              aria-pressed={recordList === 'activities'}
              onClick={() =>
                setRecordList((current) => (current === 'activities' ? null : 'activities'))
              }
            >
              <span>
                <strong>Resultados</strong>
                <small>Notas y actividades del período</small>
              </span>
              <b>
                {graded.length} / {report.grades.length}
              </b>
            </button>
          </div>

          {recordList ? (
            <StudentRecordList
              kind={recordList}
              report={report}
              events={events}
              categoryLabels={categoryLabels}
              onBack={() => setRecordList(null)}
            />
          ) : (
            <>
              <StudentProfileCharts
                report={report}
                periodPoints={periodEvolution}
                selectedPeriods={comparisonPeriods}
                availablePeriods={orderedPlans.map((item) => item.period)}
                periodReports={effectivePeriodReports}
                onTogglePeriod={toggleComparisonPeriod}
                useProfileGrade={useProfileGrade}
                passingScore={passingScore}
                mode={audience}
              />

              {audience !== 'padres' && (
                <StudentPedagogicalLog
                  report={report}
                  courseId={course.id}
                  studentId={student.id}
                  followups={visibleFollowups}
                  loading={followupsRemote.loading}
                  error={followupsRemote.error}
                  canManage={audience === 'docente'}
                  onReload={followupsRemote.reload}
                />
              )}
            </>
          )}
          {/* Bloque de firmas para Padres o Dirección */}
          {audience !== 'docente' && (
            <section className="panel profile-signatures" aria-label="Espacio de firmas">
              <div className="signature-line">
                <span />
                <strong>{teacherProfile?.fullName || 'Docente titular'}</strong>
                <small>Firma del docente</small>
              </div>
              {audience === 'padres' ? (
                <div className="signature-line">
                  <span />
                  <strong>Padre, madre o tutor</strong>
                  <small>Firma y fecha de recibido</small>
                </div>
              ) : (
                <>
                  <div className="signature-line">
                    <span />
                    <strong>Coordinación pedagógica</strong>
                    <small>Revisión y sello</small>
                  </div>
                  <div className="signature-line">
                    <span />
                    <strong>Dirección del centro</strong>
                    <small>Visto bueno</small>
                  </div>
                </>
              )}
            </section>
          )}

          {audience === 'docente' && (
            <div className="notice student-profile-report-link no-print">
              <FileText size={16} aria-hidden="true" />
              <span>
                ¿Buscas el desglose completo por rúbricas y tablas diarias?{' '}
                <button className="text-button" type="button" onClick={onOpenReport}>
                  Abrir el informe detallado de {student.name}
                </button>
                {onOpenExecutiveReport && (
                  <>
                    {' · '}
                    <button className="text-button" type="button" onClick={onOpenExecutiveReport}>
                      Ir al Reporte Final del curso para Dirección
                    </button>
                  </>
                )}
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function StudentRecordList({
  kind,
  report,
  events,
  categoryLabels,
  onBack,
}: {
  kind: 'attendance' | 'activities';
  report: StudentReport;
  events: ReturnType<typeof attendanceEvents>;
  categoryLabels: Map<string, string>;
  onBack: () => void;
}) {
  const attendanceMode = kind === 'attendance';
  const activities = report.grades
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'es'));

  return (
    <section className="panel student-record-list" aria-labelledby="student-record-list-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">
            {report.plan.period} · {report.course.code}
          </p>
          <h2 id="student-record-list-title">
            {attendanceMode ? 'Registro diario' : 'Resultados del período'}
          </h2>
          <p className="muted">
            {attendanceMode
              ? 'Solo se muestran faltas, tardanzas y clases con observaciones.'
              : 'Notas registradas y pendientes del estudiante.'}
          </p>
        </div>
        <button type="button" className="button secondary no-print" onClick={onBack}>
          <ArrowLeft size={16} /> Volver al resumen
        </button>
      </div>

      {attendanceMode ? (
        events.length ? (
          <div
            className="table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Registro diario del estudiante"
          >
            <table className="data-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Bloque</th>
                  <th>Asistencia</th>
                  <th>Observación</th>
                </tr>
              </thead>
              <tbody>
                {events.map((entry) => (
                  <tr key={`${entry.date}:${entry.block}`}>
                    <td>{formatDate(entry.date)}</td>
                    <td>B{entry.block}</td>
                    <td>{entry.statusLabel ?? 'Sin marcar'}</td>
                    <td>{entry.comment.trim() || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">
            {report.attendance.sessions === 0
              ? 'No hay clases registradas para este período.'
              : 'No hay ausencias, tardanzas u observaciones registradas para este período.'}
          </p>
        )
      ) : activities.length ? (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Notas del estudiante">
          <table className="data-table">
            <thead>
              <tr>
                <th>Actividad / concepto</th>
                <th>Fecha</th>
                <th>Categoría</th>
                <th>Resultado</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {activities.map((activity) => (
                <tr key={activity.activityId}>
                  <td>
                    <strong>{activity.title}</strong>
                  </td>
                  <td>{formatDate(activity.date)}</td>
                  <td>{categoryLabels.get(activity.category) ?? activity.category}</td>
                  <td>
                    {activity.score === null
                      ? '—'
                      : `${formatNumber(activity.score)} / ${formatNumber(activity.maxPoints)}`}
                  </td>
                  <td>
                    {activity.score === null
                      ? activity.included
                        ? 'Pendiente'
                        : 'Sin calificar'
                      : activity.countedInPeriod === false
                        ? 'Registrada · fuera del cálculo actual'
                        : 'Calificada'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">Todavía no hay resultados registrados en este período.</p>
      )}
    </section>
  );
}

type PedagogicalLogEntry = {
  id: string;
  date: string;
  period: string;
  source: string;
  title: string;
  detail: string;
  followup?: StudentFollowup;
};

function StudentPedagogicalLog({
  report,
  courseId,
  studentId,
  followups,
  loading,
  error,
  canManage,
  onReload,
}: {
  report: StudentReport;
  courseId: string;
  studentId: string;
  followups: StudentFollowup[];
  loading: boolean;
  error: string;
  canManage: boolean;
  onReload: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [entryDate, setEntryDate] = useState(schoolToday);
  const [kind, setKind] = useState<FollowupKind>('nota_docente');
  const [visibility, setVisibility] = useState<FollowupVisibility>('docente');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [goal, setGoal] = useState('');
  const [plannedAction, setPlannedAction] = useState('');
  const [reviewDate, setReviewDate] = useState('');
  const [outcome, setOutcome] = useState('');
  const [resolved, setResolved] = useState(false);
  const [closeOnSave, setCloseOnSave] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState('');
  const [saveMessage, setSaveMessage] = useState('');

  async function saveFollowup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setSaveError('Escribe un título para la anotación.');
      return;
    }
    if (kind === 'plan_refuerzo' && (!goal.trim() || !plannedAction.trim() || !reviewDate)) {
      setSaveError('Un plan de refuerzo necesita un objetivo, una acción y una fecha de revisión.');
      return;
    }
    if (reviewDate && reviewDate < entryDate) {
      setSaveError('La fecha de revisión no puede ser anterior al seguimiento.');
      return;
    }
    const willResolve = resolved || closeOnSave;
    if (willResolve && !outcome.trim()) {
      setSaveError('Registra el resultado antes de cerrar el seguimiento.');
      return;
    }

    setSaving(true);
    setSaveError('');
    setSaveMessage('');
    const successMessage = closeOnSave
      ? 'Seguimiento cerrado con resultado.'
      : editingId
        ? 'Seguimiento actualizado.'
        : 'Seguimiento guardado.';
    try {
      await apiPost<StudentFollowup>('save-student-followup', {
        ...(editingId ? { id: editingId } : {}),
        courseId,
        studentId,
        period: report.plan.period,
        entryDate,
        kind,
        visibility,
        title: cleanTitle,
        notes: notes.trim(),
        goal: goal.trim(),
        action: plannedAction.trim(),
        reviewDate: reviewDate || null,
        outcome: outcome.trim(),
        resolved: willResolve,
      });
      setEditingId(null);
      setTitle('');
      setNotes('');
      setGoal('');
      setPlannedAction('');
      setReviewDate('');
      setOutcome('');
      setResolved(false);
      setCloseOnSave(false);
      setFormOpen(false);
      setSaveMessage(successMessage);
      onReload();
    } catch (cause) {
      setSaveError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  function editFollowup(followup: StudentFollowup, close = false) {
    setEditingId(followup.id);
    setEntryDate(followup.entryDate);
    setKind(followup.kind);
    setVisibility(followup.visibility);
    setTitle(followup.title);
    setNotes(followup.notes);
    setGoal(followup.goal);
    setPlannedAction(followup.action);
    setReviewDate(followup.reviewDate ?? '');
    setOutcome(followup.outcome);
    setResolved(followup.resolved || close);
    setCloseOnSave(close);
    setFormOpen(true);
    setSaveError('');
    setSaveMessage(close ? 'Añade el resultado de la revisión para cerrar este seguimiento.' : '');
  }

  function startNewFollowup() {
    setEditingId(null);
    setEntryDate(schoolToday());
    setKind('nota_docente');
    setVisibility('docente');
    setTitle('');
    setNotes('');
    setGoal('');
    setPlannedAction('');
    setReviewDate('');
    setOutcome('');
    setResolved(false);
    setCloseOnSave(false);
    setSaveError('');
    setSaveMessage('');
    setFormOpen(true);
  }

  async function toggleResolved(followup: StudentFollowup) {
    if (!followup.resolved) {
      editFollowup(followup, true);
      return;
    }
    setResolvingId(followup.id);
    setSaveError('');
    setSaveMessage('');
    try {
      await apiPost<StudentFollowup>('save-student-followup', {
        id: followup.id,
        courseId: followup.courseId,
        studentId: followup.studentId,
        period: followup.period,
        entryDate: followup.entryDate,
        kind: followup.kind,
        visibility: followup.visibility,
        title: followup.title,
        notes: followup.notes,
        goal: followup.goal,
        action: followup.action,
        reviewDate: followup.reviewDate,
        outcome: followup.outcome,
        resolved: false,
      });
      setSaveMessage('Seguimiento reabierto.');
      onReload();
    } catch (cause) {
      setSaveError(errorText(cause));
    } finally {
      setResolvingId(null);
    }
  }

  const entries = useMemo<PedagogicalLogEntry[]>(() => {
    const categories = new Map([
      ...report.plan.categories.map((item) => [item.key, item.label] as const),
      ['extra', 'Puntos extra'] as const,
    ]);
    const daily = report.timeline
      .filter(
        (entry) =>
          entry.sessionStatus === 'impartida' &&
          (entry.status !== 'P' ||
            entry.comment.trim() !== '' ||
            entry.participation !== null ||
            entry.behavior !== null ||
            entry.discipline !== null),
      )
      .map((entry) => {
        const details = [
          entry.status ? ATTENDANCE_STATUS_LABELS[entry.status] : 'Asistencia pendiente',
          entry.participation !== null ? `Participación ${formatNumber(entry.participation)}` : '',
          entry.behavior !== null ? `Comportamiento ${formatNumber(entry.behavior)}` : '',
          entry.discipline !== null ? `Disciplina ${formatNumber(entry.discipline)}` : '',
          entry.comment.trim() ? `Observación: ${entry.comment.trim()}` : '',
        ].filter(Boolean);
        return {
          id: `daily:${entry.date}:${entry.block}`,
          date: entry.date,
          period: report.plan.period,
          source: 'Asistencia y valoración diaria',
          title: `${formatDate(entry.date)} · Bloque ${entry.block}`,
          detail: details.join(' · '),
        };
      });

    const grades = report.grades
      .filter((item) => item.score !== null || item.comment.trim() !== '')
      .map((item) => ({
        id: `grade:${item.activityId}`,
        date: item.date,
        period: report.plan.period,
        source: 'Calificación',
        title: item.title,
        detail: [
          `${categories.get(item.category) ?? item.category}: ${item.score === null ? 'Pendiente' : `${formatNumber(item.score)} / ${formatNumber(item.maxPoints)}`}`,
          item.comment.trim() ? `Comentario: ${item.comment.trim()}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }));

    const legacyNotes = followups.map((item) => ({
      id: `followup:${item.id}`,
      date: item.entryDate,
      period: item.period,
      source: FOLLOWUP_KIND_LABELS[item.kind],
      title: item.title,
      detail: [
        item.goal.trim() ? `Objetivo: ${item.goal.trim()}` : '',
        item.action.trim() ? `Acción: ${item.action.trim()}` : '',
        item.reviewDate ? `Revisión: ${formatDate(item.reviewDate)}` : '',
        item.outcome.trim() ? `Resultado: ${item.outcome.trim()}` : '',
        item.notes.trim(),
        FOLLOWUP_VISIBILITY_LABELS[item.visibility],
      ]
        .filter(Boolean)
        .join(' · '),
      followup: item,
    }));

    return [...daily, ...grades, ...legacyNotes].sort(
      (a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'es'),
    );
  }, [followups, report]);

  const shownEntries = expanded ? entries : entries.slice(0, 5);

  return (
    <section className="panel student-followups-panel" aria-labelledby="student-followups-title">
      <div className="student-followups-header">
        <div>
          <h2 id="student-followups-title">Bitácora de seguimiento pedagógico</h2>
          <p className="muted">
            Recopila registros de asistencia, valoración diaria, calificaciones y notas previas. Las
            anotaciones se mantienen separadas de las calificaciones oficiales.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            className="button secondary"
            aria-expanded={formOpen}
            onClick={() => (formOpen && !editingId ? setFormOpen(false) : startNewFollowup())}
          >
            {formOpen && !editingId ? 'Cancelar' : 'Añadir seguimiento'}
          </button>
        )}
      </div>

      {canManage && formOpen && (
        <form className="followup-form" onSubmit={(event) => void saveFollowup(event)}>
          <h3>{editingId ? 'Editar seguimiento' : 'Nuevo seguimiento'}</h3>
          <div className="form-grid followup-form-grid">
            <label>
              Fecha
              <input
                type="date"
                required
                value={entryDate}
                onChange={(event) => setEntryDate(event.target.value)}
              />
            </label>
            <label>
              Tipo de seguimiento
              <select
                value={kind}
                onChange={(event) => setKind(event.target.value as FollowupKind)}
              >
                {Object.entries(FOLLOWUP_KIND_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Visibilidad
              <select
                value={visibility}
                onChange={(event) => setVisibility(event.target.value as FollowupVisibility)}
              >
                {Object.entries(FOLLOWUP_VISIBILITY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Título
            <input
              required
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Ej.: Acordar apoyo para completar las actividades"
            />
          </label>
          <label>
            Observación o acuerdo
            <textarea
              maxLength={4000}
              rows={3}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Describe el contexto, el acuerdo o el apoyo realizado."
            />
          </label>
          <label>
            Objetivo
            <textarea
              maxLength={1000}
              rows={2}
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              placeholder="¿Qué progreso se espera observar?"
              required={kind === 'plan_refuerzo'}
            />
          </label>
          <label>
            Acción o apoyo acordado
            <textarea
              maxLength={2000}
              rows={2}
              value={plannedAction}
              onChange={(event) => setPlannedAction(event.target.value)}
              placeholder="¿Qué hará el docente, el estudiante o la familia?"
              required={kind === 'plan_refuerzo'}
            />
          </label>
          <label>
            Fecha de revisión
            <input
              type="date"
              min={entryDate}
              value={reviewDate}
              onChange={(event) => setReviewDate(event.target.value)}
              required={kind === 'plan_refuerzo'}
            />
          </label>
          <label>
            Resultado de revisión
            <textarea
              maxLength={4000}
              rows={2}
              value={outcome}
              onChange={(event) => setOutcome(event.target.value)}
              placeholder="Registra qué cambió al revisar el objetivo."
              required={resolved || closeOnSave}
            />
          </label>
          {(resolved || closeOnSave) && (
            <p className="muted">Este seguimiento se cerrará al guardar el resultado.</p>
          )}
          <p className="muted">
            La visibilidad define si la anotación aparece en informes para la familia o Dirección.
            Por defecto, queda privada para el docente.
          </p>
          <div className="toolbar">
            <button type="submit" className="button primary" disabled={saving || !title.trim()}>
              {saving ? 'Guardando…' : editingId ? 'Guardar cambios' : 'Guardar seguimiento'}
            </button>
            {editingId && (
              <button
                type="button"
                className="button secondary"
                disabled={saving}
                onClick={() => {
                  setFormOpen(false);
                  setEditingId(null);
                  setResolved(false);
                  setCloseOnSave(false);
                }}
              >
                Cancelar edición
              </button>
            )}
            <span className="muted">Período {report.plan.period}</span>
          </div>
        </form>
      )}

      {saveError && (
        <div className="notice error" role="alert">
          {saveError}
        </div>
      )}
      {saveMessage && (
        <div className="notice success" role="status">
          {saveMessage}
        </div>
      )}

      {error && (
        <div className="notice warning" role="status">
          No se pudieron cargar algunas notas previas de seguimiento. La información que sí aparece
          viene de los registros de asistencia y calificaciones.
        </div>
      )}
      {loading && <p className="muted">Cargando bitácora…</p>}

      {!loading && shownEntries.length > 0 && (
        <ul className="followup-list">
          {shownEntries.map((entry) => (
            <li
              key={entry.id}
              className={'followup-item' + (entry.followup?.resolved ? ' is-resolved' : '')}
            >
              <div className="followup-item-top">
                <div className="followup-badges">
                  <span className="pill">{entry.source}</span>
                  <span className="muted">
                    {formatDate(entry.date)} · {entry.period}
                  </span>
                  {entry.followup && (
                    <span className="pill">
                      {entry.followup.resolved ? 'Resuelto' : 'Pendiente'}
                    </span>
                  )}
                  {entry.followup?.reviewDate &&
                    !entry.followup.resolved &&
                    entry.followup.reviewDate < schoolToday() && (
                      <span className="pill">Revisión vencida</span>
                    )}
                </div>
                {canManage && entry.followup && (
                  <div className="followup-actions">
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`Editar seguimiento: ${entry.title}`}
                      onClick={() => editFollowup(entry.followup!)}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`${entry.followup.resolved ? 'Reabrir' : 'Cerrar con resultado'}: ${entry.title}`}
                      disabled={resolvingId === entry.followup.id}
                      onClick={() => void toggleResolved(entry.followup!)}
                    >
                      {resolvingId === entry.followup.id
                        ? 'Guardando…'
                        : entry.followup.resolved
                          ? 'Reabrir'
                          : 'Cerrar con resultado'}
                    </button>
                  </div>
                )}
              </div>
              <h3>{entry.title}</h3>
              {entry.detail && <p>{entry.detail}</p>}
            </li>
          ))}
        </ul>
      )}

      {!loading && entries.length === 0 && (
        <p className="muted">
          Todavía no hay registros de asistencia, valoraciones ni calificaciones para reunir en la
          bitácora.
        </p>
      )}
      {!loading && entries.length > 5 && (
        <button
          className="text-button no-print"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Mostrar menos' : `Ver los ${entries.length} registros`}
        </button>
      )}
    </section>
  );
}
