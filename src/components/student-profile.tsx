'use client';
import { yearUrl } from '@/lib/client';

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
import { apiGet, useRemote } from '@/lib/client';
import type {
  Course,
  EvaluationPlan,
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
  dailyDimensionPercentages,
  familyRiskLabel,
  filterFollowupsForAudience,
  gradedInWords,
  hasEvidence,
  isGeneratedStudentId,
  neighbours,
  numericPeriodScore,
  settledGrade,
  studentRiskAssessment,
} from '@/lib/student-profile';
import {
  nearPassingStudents,
  yearEnded,
  yearOutcome,
  type CourseAnnualRecoverySummary,
} from '@/lib/recovery';
import { otherEnrolments } from '@/lib/student-identity';
import { documentHeading } from '@/lib/teacher-config';
import { useEvaluationProfile } from './evaluation-profile-context';
import NearPassingPanel from './near-passing';
import ScreenBoundary from './screen-boundary';
import StudentOtherCourses from './student-other-courses';
import type { PeriodEvolutionPoint } from './student-profile-charts';
import { plural } from '@/lib/plural';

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
  courses,
  studentId,
  plans,
  today,
  activePeriod,
  teacherProfile,
  onBack,
  onSelectStudent,
  onOpenInCourse,
  onOpenReport,
  onOpenExecutiveReport,
}: {
  course: Course;
  /** Todas las listas del docente, para reconocer al mismo estudiante en otras materias. */
  courses: Course[];
  studentId: string;
  plans: EvaluationPlan[];
  today: string;
  activePeriod?: string;
  teacherProfile?: TeacherProfile;
  onBack: () => void;
  onSelectStudent: (studentId: string) => void;
  onOpenInCourse: (courseId: string, studentId: string) => void;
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
      courses={courses}
      student={student}
      plans={plans}
      today={today}
      activePeriod={activePeriod}
      teacherProfile={teacherProfile}
      onBack={onBack}
      onSelectStudent={onSelectStudent}
      onOpenInCourse={onOpenInCourse}
      onOpenReport={onOpenReport}
      onOpenExecutiveReport={onOpenExecutiveReport}
    />
  );
}

function StudentProfileContent({
  course,
  courses,
  student,
  plans,
  today,
  activePeriod,
  teacherProfile,
  onBack,
  onSelectStudent,
  onOpenInCourse,
  onOpenReport,
  onOpenExecutiveReport,
}: {
  course: Course;
  courses: Course[];
  student: Course['students'][number];
  plans: EvaluationPlan[];
  today: string;
  activePeriod?: string;
  teacherProfile?: TeacherProfile;
  onBack: () => void;
  onSelectStudent: (studentId: string) => void;
  onOpenInCourse: (courseId: string, studentId: string) => void;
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
  const [profileSection, setProfileSection] = useState<
    'progress' | 'attendance' | 'observations' | 'courses'
  >('progress');
  const elsewhere = useMemo(
    () => otherEnrolments(courses, course.id, student).length,
    [courses, course.id, student],
  );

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

  // La nota final del año sale de la sábana anual, cuando el año ya terminó. La decisión sobre una
  // nota a un paso del mínimo es del docente: solo aparece en su vista.
  const closed = course.closedPeriods ?? [];
  const annual = useRemote<CourseAnnualRecoverySummary>(
    'annual-recovery',
    { courseId: course.id },
    audience === 'direccion' || yearEnded(closed, plans, today),
    undefined,
    true,
  );
  const annualRow = annual.data?.rows.find((row) => row.student.id === student.id);
  const outcome = annual.data ? yearOutcome(annual.data, student.id) : null;

  const followupParams = useMemo(
    () => ({ courseId: course.id, studentId: student.id }),
    [course.id, student.id],
  );
  const followupsRemote = useRemote<StudentFollowup[]>('student-followups', followupParams);

  const [periodReports, setPeriodReports] = useState<Record<string, StudentReport>>({});
  useEffect(() => {
    setProfileSection('progress');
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
          score: rep?.recovery?.score ?? (rep ? numericPeriodScore(rep, useProfileGrade) : null),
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
    return (
      prevRep?.recovery?.score ?? (prevRep ? numericPeriodScore(prevRep, useProfileGrade) : null)
    );
  }, [orderedPlans, effectivePeriodReports, report, useProfileGrade]);

  const { previous, next, position, total } = neighbours(course.students, student.id);
  const heading = documentHeading(course, teacherProfile);

  const events = report ? attendanceEvents(report.timeline) : [];
  const forFamily = audience === 'padres';
  const grade = report ? settledGrade(report, useProfileGrade, { words: forFamily }) : null;
  // Ante la familia, un nivel sin nota numérica se dice con palabras.
  const words = Boolean(forFamily && report && gradedInWords(report, useProfileGrade));
  const behaviorPercentage = report ? dailyDimensionPercentages(report).behavior : null;
  const risk = report
    ? studentRiskAssessment(report, {
        passingScore,
        useProfileGrade,
        previousPeriodScore,
        outcome,
      })
    : null;
  const hasAssessmentEvidence = Boolean(report && hasEvidence(report));
  const categoryLabels = new Map<string, string>([
    ...(report?.plan.categories ?? []).map((category) => [category.key, category.label] as const),
    ['extra', 'Puntos extra'] as const,
  ]);

  const allFollowups = followupsRemote.data ?? [];
  const visibleFollowups = filterFollowupsForAudience(allFollowups, audience);

  const familyPdfUrl = report
    ? yearUrl(
        `/api/registro?${new URLSearchParams({
          action: 'student-family-pdf',
          courseId: course.id,
          studentId: student.id,
          period: report.plan.period,
        }).toString()}`,
      )
    : '';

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
            <p className="eyebrow">Perfil 360° del estudiante de {course.code}</p>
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
                ? 'Informe visual de progreso para padres y tutores'
                : audience === 'direccion'
                  ? 'Expediente individual para dirección y supervisión'
                  : 'Ficha de seguimiento docente'}
            </p>
            <h2>{teacherProfile?.schoolName || 'Centro Educativo'}</h2>
            <p className="muted">
              Docente: <strong>{teacherProfile?.fullName || 'Docente titular'}</strong>
              {heading.subject ? ` · Asignatura: ${heading.subject}` : ''}
              {heading.level ? ` · ${heading.level}` : ''}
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

      {report && grade && !loading && (
        <section className="panel student-profile-summary" aria-label="Resumen del estudiante">
          <div className="student-profile-summary-heading no-print">
            <div>
              <p className="eyebrow">RESUMEN · {report.plan.period}</p>
              <strong>{course.name}</strong>
              <small>
                {course.code} · N.º {student.number}
              </small>
            </div>
          </div>
          <div className="student-profile-summary-metrics">
            {audience === 'direccion' ? (
              <div>
                <span>
                  {annualRow?.annualProvisional === false ? 'Nota final' : 'Promedio anual'}
                </span>
                <strong>
                  {annual.loading
                    ? 'Calculando…'
                    : annual.error
                      ? 'No disponible'
                      : annual.data?.qualitativeOnly
                        ? (annualRow?.finalLabel ?? 'Pendiente')
                        : formatNumber(annualRow?.finalScore ?? null)}
                </strong>
                <small>
                  {annualRow?.annualProvisional === false
                    ? annualRow.statusLabel
                    : 'Provisional: faltan períodos por calificar'}
                </small>
              </div>
            ) : (
              <div>
                <span>{words ? 'Valoración del período' : 'Promedio del período'}</span>
                <strong>{grade.value}</strong>
                <small>{grade.detail}</small>
              </div>
            )}
            <div>
              <span>Asistencia</span>
              <strong>
                {report.attendance.percent === null
                  ? 'Sin datos'
                  : `${formatNumber(report.attendance.percent)}%`}
              </strong>
              <small>
                {plural(report.attendance.present, 'presente')} ·{' '}
                {plural(report.attendance.sessions, 'clase')}
              </small>
            </div>
            <div>
              <span>Comportamiento</span>
              <strong>
                {behaviorPercentage === null ? 'Sin datos' : `${formatNumber(behaviorPercentage)}%`}
              </strong>
              <small>Valoraciones registradas en el período</small>
            </div>
          </div>
        </section>
      )}

      {annual.data && audience === 'docente' && !closed.includes('ANUAL') && !course.archived && (
        <div className="no-print">
          <NearPassingPanel
            students={nearPassingStudents(annual.data).filter(
              (item) => item.studentId === student.id,
            )}
            onDecided={() => annual.refresh()}
          />
        </div>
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
          <div
            className="student-profile-section-tabs no-print"
            role="tablist"
            aria-label="Secciones del perfil del estudiante"
          >
            <button
              type="button"
              role="tab"
              aria-selected={profileSection === 'progress'}
              className={profileSection === 'progress' ? 'active' : ''}
              onClick={() => setProfileSection('progress')}
            >
              Progreso y competencias
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={profileSection === 'attendance'}
              className={profileSection === 'attendance' ? 'active' : ''}
              onClick={() => setProfileSection('attendance')}
            >
              Asistencia <span>{events.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={profileSection === 'observations'}
              className={profileSection === 'observations' ? 'active' : ''}
              onClick={() => setProfileSection('observations')}
            >
              Observaciones <span>{visibleFollowups.length}</span>
            </button>
            {courses.length > 1 && (
              <button
                type="button"
                role="tab"
                aria-selected={profileSection === 'courses'}
                className={profileSection === 'courses' ? 'active' : ''}
                onClick={() => setProfileSection('courses')}
              >
                {audience === 'docente' ? 'Otros cursos' : 'Otras materias'}{' '}
                <span>{elsewhere}</span>
              </button>
            )}
          </div>

          {profileSection === 'progress' && (
            <>
              <ScreenBoundary>
                <StudentProfileCharts
                  report={report}
                  periodPoints={periodEvolution}
                  selectedPeriods={comparisonPeriods}
                  availablePeriods={orderedPlans.map((item) => item.period)}
                  periodReports={effectivePeriodReports}
                  onTogglePeriod={toggleComparisonPeriod}
                  passingScore={passingScore}
                  mode={audience}
                  words={words}
                />
              </ScreenBoundary>
              {/* No interpretamos un período vacío como buen o mal rendimiento. */}
              {annual.loading ? (
                <div className="loading-state" role="status">
                  Calculando la situación final…
                </div>
              ) : hasAssessmentEvidence ? (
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
                      <strong>{forFamily ? familyRiskLabel(risk) : risk.label}</strong>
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
                  Aún no hay registros suficientes para estimar el progreso de este período. La
                  falta de datos no se interpreta como rendimiento alto ni bajo.
                </div>
              )}
            </>
          )}

          {profileSection === 'attendance' && (
            <StudentRecordList
              kind="attendance"
              report={report}
              events={events}
              categoryLabels={categoryLabels}
              onBack={() => setProfileSection('progress')}
            />
          )}

          {profileSection === 'observations' && (
            <StudentPedagogicalLog
              report={report}
              followups={visibleFollowups}
              loading={followupsRemote.loading}
              error={followupsRemote.error}
            />
          )}
          {profileSection === 'courses' && (
            <StudentOtherCourses
              courseId={course.id}
              student={student}
              period={report.plan.period}
              audience={audience}
              onOpen={onOpenInCourse}
            />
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

          {audience === 'docente' && profileSection === 'progress' && (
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
            {report.plan.period}, {report.course.code}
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
};

function StudentPedagogicalLog({
  report,
  followups,
  loading,
  error,
}: {
  report: StudentReport;
  followups: StudentFollowup[];
  loading: boolean;
  error: string;
}) {
  const [expanded, setExpanded] = useState(false);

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
      detail: [item.notes.trim(), FOLLOWUP_VISIBILITY_LABELS[item.visibility]]
        .filter(Boolean)
        .join(' · '),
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
            Recopila registros de asistencia, valoración diaria, calificaciones y notas previas.
            Esta vista no crea ni modifica datos.
          </p>
        </div>
      </div>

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
            <li key={entry.id} className="followup-item">
              <div className="followup-item-top">
                <div className="followup-badges">
                  <span className="pill">{entry.source}</span>
                  <span className="muted">
                    {formatDate(entry.date)} · {entry.period}
                  </span>
                </div>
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
