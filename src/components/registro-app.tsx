'use client';
import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import dynamic from 'next/dynamic';
import { createAuthClient } from '@neon/auth/next';
import {
  Activity as ActivityIcon,
  ArrowRight,
  BookOpenCheck,
  CalendarCheck2,
  Clock3,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  GraduationCap,
  History,
  House,
  LoaderCircle,
  LogOut,
  Search,
  Settings2,
  ShieldCheck,
  Table2,
  UsersRound,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import { COMPETENCY_GROUPS, PERIOD_START } from '@/lib/model';
import type {
  AuditEntry,
  Bootstrap,
  Category,
  CategoryKey,
  CompetencyKey,
  Course,
  EvaluationPlan,
  HomeScheduleOverview,
  TeacherFollowupReminder,
  TeacherTimetable,
} from '@/lib/model';
import { apiPost, errorText, formatDate, useRemote } from '@/lib/client';
import { AttendancePanel, AttendanceSummaryPanel, GradesPanel } from './captures';
import TeacherLedgerPanel from './ledger';
import StudentPanel, { RosterWorkbookImportPanel } from './students';
import { ActivityWorkspace } from './activity-workspace';
import { isActivityEvaluationReady } from '@/lib/evaluation-readiness';
import { defaultEvaluationProfile, quickCaptureEnabled } from '@/lib/evaluation-profile';
import { defaultProfileForLevel, getEducationLevelSpec } from '@/lib/minerd';
import { EvaluationProfileContext } from './evaluation-profile-context';
import { EvaluationProfilePanel } from './evaluation-profile-panel';
import { SpecificCompetenciesPanel } from './specific-competencies-panel';
import CoursesPanel from './courses';
import CourseConfigurationPanel from './course-configuration';
import TeacherTimetablePanel from './teacher-timetable';
import TeacherProfilePanel from './teacher-profile';
import AccountSettings from './account-settings';
import StudentProfilePanel from './student-profile';
import RecoveryPanel from './recovery-panel';
import { isGeneratedStudentId } from '@/lib/student-profile';

// El informe trae la librería de gráficos: se descarga solo al abrir la sección.
const ReportPanel = dynamic(() => import('./reports'), {
  loading: () => (
    <div className="loading-state">
      <LoaderCircle className="spin" /> Cargando informe…
    </div>
  ),
});
const ExecutiveReportPanel = dynamic(() => import('./executive-report'), {
  loading: () => (
    <div className="loading-state">
      <LoaderCircle className="spin" /> Cargando reporte final…
    </div>
  ),
});

type View =
  | 'home'
  | 'general'
  | 'courses'
  | 'course-config'
  | 'timetable'
  | 'teacher-profile'
  | 'students-general'
  | 'student-profile'
  | 'attendance'
  | 'behavior'
  | 'attendance-summary'
  | 'attendance-weekly'
  | 'grades'
  | 'quick-grades'
  | 'recovery'
  | 'activities'
  | 'students'
  | 'reports'
  | 'executive-report'
  | 'history'
  | 'settings'
  | 'account';
const nav: { id: View; label: string; icon: LucideIcon }[] = [
  { id: 'home', label: 'Inicio', icon: House },
  { id: 'general', label: 'Libro de calificaciones', icon: Table2 },
  { id: 'courses', label: 'Cursos', icon: UsersRound },
  { id: 'attendance', label: 'Registro diario', icon: CalendarCheck2 },
  { id: 'attendance-summary', label: 'Registro oficial mensual', icon: CalendarCheck2 },
  { id: 'attendance-weekly', label: 'Resumen semanal', icon: CalendarCheck2 },
  { id: 'grades', label: 'Calificar', icon: ClipboardList },
  { id: 'activities', label: 'Actividades', icon: BookOpenCheck },
  { id: 'students', label: 'Lista del curso', icon: UsersRound },
  { id: 'students-general', label: 'Lista general', icon: UsersRound },
  { id: 'reports', label: 'Informe por estudiante', icon: ChartNoAxesCombined },
  { id: 'history', label: 'Historial y respaldo', icon: History },
  { id: 'settings', label: 'Plan de evaluación', icon: Settings2 },
];
const viewValues = new Set<View>([
  'home',
  'general',
  'courses',
  'course-config',
  'timetable',
  'teacher-profile',
  'students-general',
  'student-profile',
  'attendance',
  'behavior',
  'attendance-summary',
  'attendance-weekly',
  'grades',
  'quick-grades',
  'recovery',
  'activities',
  'students',
  'reports',
  'executive-report',
  'history',
  'settings',
  'account',
]);
const studentProfileReturnViews = new Set<View>(['home', 'students', 'students-general']);
const quickNavigationPages: { view: View; label: string; detail: string }[] = [
  { view: 'home', label: 'Inicio', detail: 'Jornada y cursos' },
  { view: 'courses', label: 'Administrar cursos', detail: 'Cursos y listas' },
  { view: 'students-general', label: 'Lista general', detail: 'Estudiantes' },
  { view: 'teacher-profile', label: 'Perfil docente', detail: 'Datos del docente' },
  { view: 'timetable', label: 'Mi jornada', detail: 'Horario de clases' },
  { view: 'activities', label: 'Actividades', detail: 'Secuencias y evaluaciones' },
  { view: 'attendance', label: 'Registro diario', detail: 'Asistencia y participación' },
  {
    view: 'attendance-summary',
    label: 'Registro oficial mensual',
    detail: 'Asistencia del mes',
  },
  { view: 'attendance-weekly', label: 'Resumen semanal', detail: 'Asistencia por estudiante' },
  { view: 'grades', label: 'Calificar', detail: 'Captura por actividad' },
  { view: 'quick-grades', label: 'Captura directa', detail: 'Calificación rápida' },
  { view: 'general', label: 'Libro de calificaciones', detail: 'Resumen del período' },
  { view: 'recovery', label: 'Recuperación y cierre anual', detail: 'Recuperación pedagógica' },
  { view: 'reports', label: 'Informe por estudiante', detail: 'Progreso individual' },
  { view: 'executive-report', label: 'Reporte a Dirección', detail: 'Informe final' },
  { view: 'settings', label: 'Plan de evaluación', detail: 'Períodos y ponderaciones' },
  { view: 'history', label: 'Historial y respaldo', detail: 'Cambios y exportaciones' },
];
export default function RegistroApp({
  demo,
  teacherName = 'Docente de prueba',
  teacherEmail = '',
  initialView = 'home',
}: {
  demo: boolean;
  teacherName?: string;
  teacherEmail?: string;
  initialView?: View;
}) {
  const boot = useRemote<Bootstrap>('bootstrap');
  const [view, setView] = useState<View>(initialView === 'behavior' ? 'attendance' : initialView);
  const [courseId, setCourseId] = useState('');
  const [profileStudentId, setProfileStudentId] = useState('');
  const [profileReturnView, setProfileReturnView] = useState<View>('students-general');
  const [reportStudentId, setReportStudentId] = useState('');
  const [gradeActivityId, setGradeActivityId] = useState('');
  const [configureActivityId, setConfigureActivityId] = useState<string | null>(null);
  const [activityCourseScopeId, setActivityCourseScopeId] = useState<string | null>(null);
  const [periodBusy, setPeriodBusy] = useState(false);
  const [periodError, setPeriodError] = useState('');
  const [quickNavOpen, setQuickNavOpen] = useState(false);
  const [quickNavQuery, setQuickNavQuery] = useState('');
  const [quickNavIndex, setQuickNavIndex] = useState(0);
  const quickNavInput = useRef<HTMLInputElement>(null);
  const quickNavDialog = useRef<HTMLElement>(null);
  const closeQuickNav = useCallback(() => {
    setQuickNavOpen(false);
    setQuickNavQuery('');
  }, []);
  const [coursesOpen, setCoursesOpen] = useState(
    ['courses', 'course-config'].includes(initialView),
  );
  const [teacherOpen, setTeacherOpen] = useState(
    ['teacher-profile', 'timetable'].includes(initialView),
  );
  const [attendanceOpen, setAttendanceOpen] = useState(
    ['attendance', 'attendance-summary', 'attendance-weekly'].includes(initialView),
  );
  const [studentsOpen, setStudentsOpen] = useState(
    ['students-general', 'students', 'student-profile'].includes(initialView),
  );
  const [activitiesOpen, setActivitiesOpen] = useState(initialView === 'activities');
  const [gradesOpen, setGradesOpen] = useState(
    ['settings', 'grades', 'quick-grades', 'general', 'recovery'].includes(initialView),
  );
  const [navPopoverTop, setNavPopoverTop] = useState(120);
  const [activityPeriod, setActivityPeriod] = useState('P2');
  const [activitySection, setActivitySection] = useState<
    'all' | 'criteria' | 'indicators' | 'sequence'
  >('all');
  const [activityEntryInitialized, setActivityEntryInitialized] = useState(
    initialView !== 'activities',
  );
  const [planTargetPeriod, setPlanTargetPeriod] = useState('');
  const [registerDate, setRegisterDate] = useState('');
  const [registerBlock, setRegisterBlock] = useState(1);
  useEffect(() => {
    const applyLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const requestedView = params.get('view');
      if (requestedView && viewValues.has(requestedView as View)) {
        const nextView = requestedView === 'behavior' ? 'attendance' : (requestedView as View);
        setView(nextView);
        setCoursesOpen(['courses', 'course-config'].includes(nextView));
        setTeacherOpen(['teacher-profile', 'timetable'].includes(nextView));
        setStudentsOpen(['students-general', 'students', 'student-profile'].includes(nextView));
        setAttendanceOpen(
          ['attendance', 'attendance-summary', 'attendance-weekly'].includes(nextView),
        );
        setActivitiesOpen(nextView === 'activities');
        setGradesOpen(
          ['settings', 'grades', 'quick-grades', 'general', 'recovery'].includes(nextView),
        );
      } else {
        setView(initialView);
      }
      const requestedCourse = params.get('course');
      if (requestedCourse) setCourseId(requestedCourse);
      else setCourseId('');
      const requestedStudent = params.get('student');
      if (requestedStudent) setProfileStudentId(requestedStudent);
      else setProfileStudentId('');
      const requestedReturnView = params.get('returnView');
      setProfileReturnView(
        studentProfileReturnViews.has(requestedReturnView as View)
          ? (requestedReturnView as View)
          : 'students-general',
      );
      const requestedReportStudent = params.get('reportStudent');
      if (requestedReportStudent) setReportStudentId(requestedReportStudent);
      else setReportStudentId('');
      const requestedPeriod = params.get('period');
      if (requestedPeriod) setActivityPeriod(requestedPeriod);
    };
    applyLocation();
    window.addEventListener('popstate', applyLocation);
    return () => window.removeEventListener('popstate', applyLocation);
  }, [initialView]);
  const data = boot.data;
  const quickNavOptions: {
    view: View;
    label: string;
    detail: string;
    courseId?: string;
  }[] = [
    ...quickNavigationPages,
    ...(data?.courses ?? []).map((item) => ({
      view: 'courses' as View,
      label: `Curso ${item.code}`,
      detail: item.name,
      courseId: item.id,
    })),
  ];
  const normalizedQuickNavQuery = quickNavQuery
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const quickNavMatches = quickNavOptions.filter((option) =>
    `${option.label} ${option.detail}`
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .includes(normalizedQuickNavQuery),
  );
  const activeQuickNavIndex = Math.min(quickNavIndex, quickNavMatches.length - 1);
  const course = data?.courses.find((c) => c.id === courseId) || data?.courses[0];
  function selectCourse(nextCourseId: string) {
    setCourseId(nextCourseId);
    const url = new URL(window.location.href);
    url.searchParams.set('course', nextCourseId);
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  }
  const globalView =
    view === 'home' ||
    view === 'activities' ||
    view === 'general' ||
    view === 'courses' ||
    view === 'course-config' ||
    view === 'timetable' ||
    view === 'teacher-profile' ||
    view === 'students-general' ||
    view === 'student-profile' ||
    view === 'executive-report' ||
    view === 'account';
  // The active grading period only matters where grades are set up, captured or reported.
  const showsPeriod = [
    'general',
    'grades',
    'quick-grades',
    'settings',
    'reports',
    'executive-report',
  ].includes(view);
  const effectiveTeacherName = data?.teacherProfile.fullName || teacherName;
  const viewLabel: Record<View, string> = {
    home: 'Inicio',
    general: 'Libro de calificaciones',
    courses: 'Cursos',
    'course-config': 'Configurar cursos',
    timetable: 'Mi jornada',
    'teacher-profile': 'Perfil docente',
    'students-general': 'Lista general',
    'student-profile': 'Perfil del estudiante',
    attendance: 'Registro diario',
    behavior: 'Registro diario',
    'attendance-summary': 'Registro oficial mensual',
    'attendance-weekly': 'Resumen semanal',
    grades: 'Calificar · actividad preparada',
    'quick-grades': 'Calificar · captura directa',
    recovery: 'Recuperación y cierre anual',
    activities: 'Actividades',
    students: 'Lista del curso',
    reports: 'Informe por estudiante',
    'executive-report': 'Reporte final a Dirección',
    history: 'Historial y respaldo',
    settings: 'Plan de evaluación',
    account: 'Cuenta',
  };
  const hasNoCourses = Boolean(data && data.courses.length === 0);
  useEffect(() => {
    if (hasNoCourses && view !== 'account' && view !== 'teacher-profile') {
      if (view !== 'courses') setView('courses');
      setCoursesOpen(!window.matchMedia('(max-width: 800px)').matches);
      setTeacherOpen(false);
      setStudentsOpen(false);
      setAttendanceOpen(false);
      setActivitiesOpen(false);
      setGradesOpen(false);
    }
  }, [hasNoCourses, view]);
  useEffect(() => {
    if (view !== 'activities' || !data || activityEntryInitialized) return;
    setActivitySection('all');
    setActivityEntryInitialized(true);
  }, [view, data, activityEntryInitialized]);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 800px)');
    const collapse = () => {
      if (query.matches) {
        setCoursesOpen(false);
        setTeacherOpen(false);
        setStudentsOpen(false);
        setAttendanceOpen(false);
        setActivitiesOpen(false);
        setGradesOpen(false);
      }
    };
    collapse();
    query.addEventListener('change', collapse);
    return () => query.removeEventListener('change', collapse);
  }, []);
  useEffect(() => {
    if (quickNavOpen) quickNavInput.current?.focus();
  }, [quickNavOpen]);
  useEffect(() => {
    if (!quickNavOpen) return;
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const focusable =
        quickNavDialog.current?.querySelectorAll<HTMLElement>(
          'input:not([disabled]), button:not([disabled])',
        ) ?? [];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        event.preventDefault();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', trapFocus);
    return () => document.removeEventListener('keydown', trapFocus);
  }, [quickNavOpen]);
  useEffect(() => {
    const closeMenus = () => {
      setCoursesOpen(false);
      setTeacherOpen(false);
      setStudentsOpen(false);
      setAttendanceOpen(false);
      setActivitiesOpen(false);
      setGradesOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setQuickNavOpen(true);
      }
      if (event.key === 'Escape') {
        closeMenus();
        closeQuickNav();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (window.matchMedia('(max-width: 800px)').matches) {
        const target = event.target as Element;
        if (!target.closest('.nav-group') && !target.closest('.brand-button')) closeMenus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [closeQuickNav]);
  function go(
    v: View,
    id?: string,
    context?: {
      studentId?: string;
      reportStudentId?: string;
      period?: string;
      returnView?: View;
    },
  ) {
    if (id) setCourseId(id);
    if (context?.studentId !== undefined) setProfileStudentId(context.studentId);
    if (context?.reportStudentId !== undefined) setReportStudentId(context.reportStudentId);
    if (context?.reportStudentId === undefined) setReportStudentId('');
    if (context?.period) setActivityPeriod(context.period);
    setView(v);
    const url = new URL(window.location.href);
    url.searchParams.set('view', v);
    const nextCourseId = id || courseId;
    if (nextCourseId) url.searchParams.set('course', nextCourseId);
    else url.searchParams.delete('course');
    if (context?.studentId) url.searchParams.set('student', context.studentId);
    else url.searchParams.delete('student');
    if (context?.reportStudentId) url.searchParams.set('reportStudent', context.reportStudentId);
    else url.searchParams.delete('reportStudent');
    if (
      v === 'student-profile' &&
      context?.returnView &&
      studentProfileReturnViews.has(context.returnView)
    )
      url.searchParams.set('returnView', context.returnView);
    else url.searchParams.delete('returnView');
    if (context?.period) url.searchParams.set('period', context.period);
    else url.searchParams.delete('period');
    if (url.href !== window.location.href) window.history.pushState({}, '', url);
    const compact = window.matchMedia('(max-width: 800px)').matches;
    setCoursesOpen(!compact && ['courses', 'course-config'].includes(v));
    setTeacherOpen(!compact && ['teacher-profile', 'timetable'].includes(v));
    setStudentsOpen(!compact && ['students-general', 'students', 'student-profile'].includes(v));
    setAttendanceOpen(
      !compact && ['attendance', 'attendance-summary', 'attendance-weekly'].includes(v),
    );
    setActivitiesOpen(!compact && v === 'activities');
    setGradesOpen(
      !compact && ['settings', 'grades', 'quick-grades', 'general', 'recovery'].includes(v),
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function openStudentProfile(
    targetCourseId: string,
    studentId: string,
    returnView: View = view === 'students' ? 'students' : 'students-general',
  ) {
    setProfileReturnView(returnView);
    go('student-profile', targetCourseId, { studentId, returnView });
  }
  function toggleNavGroup(
    group: 'courses' | 'teacher' | 'students' | 'attendance' | 'activities' | 'grades',
    trigger: HTMLButtonElement,
  ) {
    if (window.matchMedia('(max-width: 800px)').matches) {
      const buttonTop = trigger.getBoundingClientRect().top;
      setNavPopoverTop(Math.max(8, Math.min(buttonTop, window.innerHeight - 110)));
    }
    const nextOpen =
      group === 'courses'
        ? !coursesOpen
        : group === 'teacher'
          ? !teacherOpen
          : group === 'students'
            ? !studentsOpen
            : group === 'attendance'
              ? !attendanceOpen
              : group === 'activities'
                ? !activitiesOpen
                : !gradesOpen;
    setCoursesOpen(group === 'courses' && nextOpen);
    setTeacherOpen(group === 'teacher' && nextOpen);
    setStudentsOpen(group === 'students' && nextOpen);
    setAttendanceOpen(group === 'attendance' && nextOpen);
    setActivitiesOpen(group === 'activities' && nextOpen);
    setGradesOpen(group === 'grades' && nextOpen);
  }
  function openActivityGrades(activityId: string, id: string) {
    setGradeActivityId(activityId);
    go('grades', id);
  }
  function openActivityEvaluation(activityId: string, id: string) {
    const target = data?.activities.find((item) => item.id === activityId);
    if (!target) return;
    setConfigureActivityId(activityId);
    setActivityCourseScopeId(id);
    setActivityPeriod(target.period);
    setActivitySection('all');
    setActivityEntryInitialized(true);
    go('activities', id);
  }
  async function activatePeriod(period: string) {
    setPeriodBusy(true);
    setPeriodError('');
    try {
      await apiPost<EvaluationPlan>('activate-plan', { period });
      boot.reload();
    } catch (e) {
      setPeriodError(errorText(e));
    } finally {
      setPeriodBusy(false);
    }
  }
  function selectActivityPeriod(period: string) {
    setActivityPeriod(period);
    setActivitySection('all');
  }
  function configureActivityPeriod(period: string) {
    setPlanTargetPeriod(period);
    go('settings');
  }
  function openCourseConfiguration(id?: string) {
    if (id) setCourseId(id);
    go('course-config', id);
  }
  function openActivities(courseScope?: string) {
    setActivityCourseScopeId(courseScope ?? null);
    setActivityPeriod(data?.plan.period ?? 'P2');
    setActivitySection('all');
    setActivityEntryInitialized(true);
    setActivitiesOpen(true);
    go('activities', courseScope);
  }
  function openActivitySection(section: 'all' | 'criteria' | 'indicators' | 'sequence') {
    setActivityCourseScopeId(null);
    setActivitySection(section);
    setActivityEntryInitialized(true);
    setActivitiesOpen(true);
    go('activities');
  }
  const globalProfileConfig = data?.evaluationProfile?.config ?? defaultEvaluationProfile().config;
  const profileConfig =
    view !== 'settings' && course
      ? (course.evaluationProfile ??
        (course.educationLevel ? defaultProfileForLevel(course.educationLevel) : null) ??
        globalProfileConfig)
      : globalProfileConfig;
  return (
    <EvaluationProfileContext.Provider value={profileConfig}>
      <div className="app-shell">
        {quickNavOpen && (
          <div
            className="quick-nav-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                closeQuickNav();
              }
            }}
          >
            <section
              ref={quickNavDialog}
              className="quick-nav-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="quick-nav-title"
            >
              <h2 id="quick-nav-title" className="sr-only">
                Ir rápido a una sección
              </h2>
              <div className="quick-nav-search">
                <Search size={19} aria-hidden="true" />
                <input
                  ref={quickNavInput}
                  type="search"
                  value={quickNavQuery}
                  placeholder="Buscar secciones o cursos…"
                  aria-label="Buscar secciones o cursos"
                  aria-controls="quick-nav-options"
                  aria-activedescendant={
                    activeQuickNavIndex >= 0 ? `quick-nav-option-${activeQuickNavIndex}` : undefined
                  }
                  onChange={(event) => {
                    setQuickNavQuery(event.target.value);
                    setQuickNavIndex(0);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      setQuickNavIndex((index) => Math.min(index + 1, quickNavMatches.length - 1));
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault();
                      setQuickNavIndex((index) => Math.max(index - 1, 0));
                    } else if (event.key === 'Enter' && activeQuickNavIndex >= 0) {
                      event.preventDefault();
                      const option = quickNavMatches[activeQuickNavIndex];
                      closeQuickNav();
                      go(option.view, option.courseId);
                    }
                  }}
                />
                <kbd>ESC</kbd>
              </div>
              <div
                className="quick-nav-options"
                id="quick-nav-options"
                role="listbox"
                aria-label="Secciones disponibles"
              >
                {quickNavMatches.length ? (
                  quickNavMatches.map((option, index) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected={index === activeQuickNavIndex}
                      id={`quick-nav-option-${index}`}
                      key={`${option.view}-${option.courseId ?? ''}`}
                      className="quick-nav-option"
                      onMouseEnter={() => setQuickNavIndex(index)}
                      onClick={() => {
                        closeQuickNav();
                        go(option.view, option.courseId);
                      }}
                    >
                      <span>
                        <strong>{option.label}</strong>
                        <small>{option.detail}</small>
                      </span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </button>
                  ))
                ) : (
                  <p className="quick-nav-empty">No se encontraron secciones ni cursos.</p>
                )}
              </div>
              <p className="quick-nav-hint">
                <span>
                  <kbd>↑</kbd> <kbd>↓</kbd> para moverte
                </span>
                <span>
                  <kbd>ENTER</kbd> para abrir
                </span>
                <span>
                  <kbd>CTRL</kbd> <kbd>K</kbd> para buscar
                </span>
              </p>
            </section>
          </div>
        )}
        <aside className="sidebar">
          <button
            type="button"
            className="brand brand-button"
            title="Ir a Inicio"
            onClick={() => go('home')}
          >
            <span className="brand-icon" aria-hidden="true">
              <GraduationCap size={25} />
            </span>
            <span>
              Registro <span className="brand-light">docente</span>
            </span>
            <span className="sr-only"> · Ir a Inicio</span>
          </button>
          <div className="sidebar-section-label">MENÚ PRINCIPAL</div>
          <nav aria-label="Secciones del registro">
            <button
              type="button"
              aria-label="Inicio"
              title="Inicio"
              className={'nav-item' + (view === 'home' ? ' active' : '')}
              onClick={() => go('home')}
            >
              <House size={19} />
              <span>Inicio</span>
              {view === 'home' && <span className="active-dot" />}
            </button>
            <div className="nav-divider-label nav-workflow-label">CURSOS Y ESTUDIANTES</div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Cursos"
                title="Cursos"
                className={
                  'nav-item nav-group-button' +
                  (['courses', 'course-config'].includes(view) ? ' active' : '')
                }
                aria-expanded={coursesOpen}
                aria-controls="courses-nav-submenu"
                onClick={(event) => toggleNavGroup('courses', event.currentTarget)}
              >
                <UsersRound size={19} />
                <span>Cursos</span>
                <small className="nav-phase" aria-hidden="true" data-phase="01"></small>
                <ChevronDown
                  size={15}
                  className={coursesOpen ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>
              {coursesOpen && (
                <div
                  id="courses-nav-submenu"
                  className="nav-submenu"
                  style={{ '--nav-popover-top': `${navPopoverTop}px` } as CSSProperties}
                >
                  <button
                    type="button"
                    aria-current={view === 'courses' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'courses' ? ' active' : '')}
                    onClick={() => go('courses')}
                  >
                    Administrar cursos
                  </button>
                  <button
                    type="button"
                    aria-current={view === 'course-config' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'course-config' ? ' active' : '')}
                    onClick={() => go('course-config')}
                  >
                    Configurar cursos
                  </button>
                </div>
              )}
            </div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Estudiantes"
                title="Estudiantes"
                className={
                  'nav-item nav-group-button' +
                  (['students-general', 'students', 'student-profile'].includes(view)
                    ? ' active'
                    : '')
                }
                aria-expanded={studentsOpen}
                aria-controls="students-nav-submenu"
                onClick={(event) => toggleNavGroup('students', event.currentTarget)}
              >
                <UsersRound size={19} />
                <span>Estudiantes</span>
                <ChevronDown
                  size={15}
                  className={studentsOpen ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>
              {studentsOpen && (
                <div
                  id="students-nav-submenu"
                  className="nav-submenu"
                  style={{ '--nav-popover-top': `${navPopoverTop}px` } as CSSProperties}
                >
                  <button
                    type="button"
                    aria-current={view === 'students-general' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'students-general' ? ' active' : '')}
                    onClick={() => go('students-general')}
                  >
                    Lista general
                  </button>
                </div>
              )}
            </div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Docente"
                title="Docente"
                className={
                  'nav-item nav-group-button' +
                  (['teacher-profile', 'timetable'].includes(view) ? ' active' : '')
                }
                aria-expanded={teacherOpen}
                aria-controls="teacher-nav-submenu"
                onClick={(event) => toggleNavGroup('teacher', event.currentTarget)}
              >
                <UserRound size={19} />
                <span>Docente</span>
                <ChevronDown
                  size={15}
                  className={teacherOpen ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>
              {teacherOpen && (
                <div
                  id="teacher-nav-submenu"
                  className="nav-submenu"
                  style={{ '--nav-popover-top': `${navPopoverTop}px` } as CSSProperties}
                >
                  <button
                    type="button"
                    aria-current={view === 'teacher-profile' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'teacher-profile' ? ' active' : '')}
                    onClick={() => go('teacher-profile')}
                  >
                    Perfil docente
                  </button>
                  <button
                    type="button"
                    aria-current={view === 'timetable' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'timetable' ? ' active' : '')}
                    onClick={() => go('timetable')}
                  >
                    Mi jornada
                  </button>
                </div>
              )}
            </div>
            <div className="nav-divider-label">PLANIFICACIÓN</div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Actividades"
                title="Actividades"
                className={'nav-item nav-group-button' + (view === 'activities' ? ' active' : '')}
                aria-expanded={activitiesOpen}
                aria-controls="activities-nav-submenu"
                onClick={(event) => toggleNavGroup('activities', event.currentTarget)}
              >
                <BookOpenCheck size={19} />
                <span>Actividades</span>
                <small className="nav-phase" aria-hidden="true" data-phase="02"></small>
                <ChevronDown
                  size={15}
                  className={activitiesOpen ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>
              {activitiesOpen && (
                <div
                  id="activities-nav-submenu"
                  className="nav-submenu"
                  style={{ '--nav-popover-top': `${navPopoverTop}px` } as CSSProperties}
                >
                  <button
                    type="button"
                    aria-current={
                      view === 'activities' && activitySection === 'all' ? 'page' : undefined
                    }
                    className={
                      'nav-subitem' +
                      (view === 'activities' && activitySection === 'all' ? ' active' : '')
                    }
                    onClick={() => openActivitySection('all')}
                  >
                    Períodos<small>P1–P4</small>
                  </button>
                  <button
                    type="button"
                    aria-current={
                      view === 'activities' && activitySection === 'sequence' ? 'page' : undefined
                    }
                    className={
                      'nav-subitem' +
                      (view === 'activities' && activitySection === 'sequence' ? ' active' : '')
                    }
                    onClick={() => openActivitySection('sequence')}
                  >
                    Secuencia y revisión
                  </button>
                  {profileConfig.grading.methods.includes('rubric') && (
                    <>
                      <button
                        type="button"
                        aria-current={
                          view === 'activities' && activitySection === 'indicators'
                            ? 'page'
                            : undefined
                        }
                        className={
                          'nav-subitem' +
                          (view === 'activities' && activitySection === 'indicators'
                            ? ' active'
                            : '')
                        }
                        onClick={() => openActivitySection('indicators')}
                      >
                        Indicadores de logro
                      </button>
                      <button
                        type="button"
                        aria-current={
                          view === 'activities' && activitySection === 'criteria'
                            ? 'page'
                            : undefined
                        }
                        className={
                          'nav-subitem' +
                          (view === 'activities' && activitySection === 'criteria' ? ' active' : '')
                        }
                        onClick={() => openActivitySection('criteria')}
                      >
                        Plantillas opcionales
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="nav-divider-label">REGISTRO</div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Asistencia"
                title="Asistencia"
                className={
                  'nav-item nav-group-button' +
                  (['attendance', 'attendance-summary', 'attendance-weekly'].includes(view)
                    ? ' active'
                    : '')
                }
                aria-expanded={attendanceOpen}
                aria-controls="attendance-nav-submenu"
                onClick={(event) => toggleNavGroup('attendance', event.currentTarget)}
              >
                <CalendarCheck2 size={19} />
                <span>Asistencia</span>
                <ChevronDown
                  size={15}
                  className={attendanceOpen ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>
              {attendanceOpen && (
                <div
                  id="attendance-nav-submenu"
                  className="nav-submenu"
                  style={{ '--nav-popover-top': `${navPopoverTop}px` } as CSSProperties}
                >
                  {(
                    [
                      ['attendance', 'Registro diario'],
                      ['attendance-summary', 'Registro oficial mensual'],
                      ['attendance-weekly', 'Resumen semanal'],
                    ] as [View, string][]
                  ).map(([id, label]) => (
                    <button
                      type="button"
                      key={id}
                      className={'nav-subitem' + (view === id ? ' active' : '')}
                      onClick={() => go(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Calificaciones"
                title="Calificaciones"
                className={
                  'nav-item nav-group-button' +
                  (['settings', 'grades', 'quick-grades', 'general', 'recovery'].includes(view)
                    ? ' active'
                    : '')
                }
                aria-expanded={gradesOpen}
                aria-controls="grades-nav-submenu"
                onClick={(event) => toggleNavGroup('grades', event.currentTarget)}
              >
                <ClipboardList size={19} />
                <span>Calificaciones</span>
                <ChevronDown
                  size={15}
                  className={gradesOpen ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>
              {gradesOpen && (
                <div
                  id="grades-nav-submenu"
                  className="nav-submenu"
                  style={{ '--nav-popover-top': `${navPopoverTop}px` } as CSSProperties}
                >
                  {(
                    [
                      ['settings', 'Plan de evaluación'],
                      ['grades', 'Calificar'],
                      ['general', 'Libro de calificaciones'],
                      ['recovery', 'Recuperación y cierre anual'],
                    ] as [View, string][]
                  ).map(([id, label]) => (
                    <button
                      type="button"
                      key={id}
                      className={
                        'nav-subitem' +
                        (view === id || (id === 'grades' && view === 'quick-grades')
                          ? ' active'
                          : '')
                      }
                      onClick={() => go(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="nav-divider-label">INFORMES</div>
            <button
              type="button"
              aria-label="Informe por estudiante"
              title="Informe por estudiante"
              className={'nav-item' + (view === 'reports' ? ' active' : '')}
              onClick={() => go('reports')}
            >
              <ChartNoAxesCombined size={19} />
              <span>Informe por estudiante</span>
              {view === 'reports' && <span className="active-dot" />}
            </button>
            <button
              type="button"
              title="Reporte final a Dirección"
              className={'nav-item' + (view === 'executive-report' ? ' active' : '')}
              onClick={() => go('executive-report')}
            >
              <ShieldCheck size={19} />
              <span>Reporte a Dirección</span>
              {view === 'executive-report' && <span className="active-dot" />}
            </button>
            <div className="nav-divider-label">HERRAMIENTAS</div>
            {nav
              .filter((item) => item.id === 'history')
              .map((item) => (
                <button
                  key={item.id}
                  aria-label={item.label}
                  title={item.label}
                  className={'nav-item' + (view === item.id ? ' active' : '')}
                  onClick={() => go(item.id)}
                >
                  <item.icon size={19} />
                  <span>{item.label}</span>
                  {view === item.id && <span className="active-dot" />}
                </button>
              ))}
          </nav>
          <div className="sidebar-bottom">
            <div className="subject-icon">
              <ActivityIcon size={19} />
            </div>
            <div>
              <strong>Registro docente</strong>
              <small>Espacio privado</small>
            </div>
          </div>
          <div className="teacher">
            <button
              type="button"
              className={'teacher-account' + (view === 'account' ? ' active' : '')}
              onClick={() => !demo && go('account')}
              disabled={demo}
              aria-current={view === 'account' ? 'page' : undefined}
              title={
                demo ? 'La cuenta no está disponible en la vista de prueba' : 'Cuenta y contraseña'
              }
            >
              <span className="avatar" aria-hidden="true">
                {effectiveTeacherName
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((part) => part[0])
                  .join('')
                  .toUpperCase() || 'D'}
              </span>
              <span className="teacher-account-text">
                <strong>{effectiveTeacherName}</strong>
                <small>Docente · Cuenta</small>
              </span>
            </button>
            {!demo && (
              <button
                aria-label="Cerrar sesión"
                title="Cerrar sesión"
                className="icon-button"
                onClick={async () => {
                  await createAuthClient().signOut();
                  window.location.assign('/auth/sign-in');
                }}
              >
                <LogOut size={17} />
              </button>
            )}
          </div>
        </aside>
        <div className="app-main">
          <header className="topbar">
            <div className="breadcrumb">
              Mi registro <ChevronRight size={14} />
              <strong>{viewLabel[view]}</strong>
            </div>
            <button
              type="button"
              className="quick-nav-trigger"
              aria-label="Ir rápido… Ctrl K"
              aria-haspopup="dialog"
              aria-expanded={quickNavOpen}
              onClick={() => setQuickNavOpen(true)}
            >
              <Search size={15} aria-hidden="true" />
              <span className="quick-nav-trigger-label">Ir rápido…</span>
              <kbd>Ctrl K</kbd>
            </button>
            <div className="topbar-right">
              <span className="year-pill">
                {(
                  data?.teacherProfile.schoolYear ??
                  data?.evaluationProfile.schoolYear ??
                  '2026-2027'
                ).replace('-', '–')}
              </span>
              <span className="connection">
                <span /> {demo ? 'Base local de prueba' : 'Espacio privado'}
              </span>
            </div>
          </header>
          <main className="workspace">
            {demo && (
              <div className="demo-banner">
                <ShieldCheck size={17} />
                <span>
                  <strong>Vista de prueba.</strong>{' '}
                  {data?.demoNote ??
                    'Los nombres, las calificaciones y las fechas son ficticios. Tus archivos originales están separados.'}
                </span>
              </div>
            )}
            {data && course && view !== 'account' && (!globalView || showsPeriod) && (
              <div className="context-bar">
                {!globalView && (
                  <label className="course-context-label">
                    <span>Curso activo</span>
                    <select
                      aria-label="Seleccionar curso"
                      value={course.id}
                      onChange={(event) => selectCourse(event.target.value)}
                    >
                      {data.courses.map((item) => {
                        const level = item.educationLevel
                          ? getEducationLevelSpec(item.educationLevel)?.shortLabel
                          : null;
                        const identity = [
                          item.code,
                          item.name,
                          level && item.gradeLevel
                            ? `${level} · ${item.gradeLevel}${item.section ? ` ${item.section}` : ''}`
                            : null,
                          item.subject,
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return (
                          <option key={item.id} value={item.id}>
                            {identity} · {item.students.length} estudiantes
                          </option>
                        );
                      })}
                    </select>
                  </label>
                )}
                {showsPeriod && (
                  <label className="period-label">
                    <span className="period-dot" />
                    <span className="sr-only">Período activo</span>
                    {data.plans.length > 1 ? (
                      <select
                        aria-label="Período activo"
                        value={data.plan.period}
                        disabled={periodBusy}
                        onChange={(e) => void activatePeriod(e.target.value)}
                      >
                        {data.plans.map((plan) => (
                          <option key={plan.period} value={plan.period}>
                            {plan.period}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <strong>{data.plan.period}</strong>
                    )}
                    <span className="muted">· desde {formatDate(data.plan.startDate)}</span>
                  </label>
                )}
                {periodError && (
                  <span className="notice warning" role="alert">
                    {periodError}
                  </span>
                )}
              </div>
            )}
            {view === 'account' && !demo ? (
              <div className="view-transition">
                <AccountSettings email={teacherEmail} />
              </div>
            ) : boot.loading ? (
              <div className="skeleton-page">
                <div />
                <div />
                <div />
              </div>
            ) : boot.error ? (
              <div className="empty-state">
                <h1>No se pudo cargar el registro</h1>
                <p>{boot.error}</p>
                <button className="button primary" onClick={boot.reload}>
                  Reintentar
                </button>
              </div>
            ) : data &&
              (course ||
                [
                  'courses',
                  'course-config',
                  'timetable',
                  'teacher-profile',
                  'students-general',
                ].includes(view)) ? (
              <div
                key={view + (globalView ? '' : (course?.id ?? 'none'))}
                className="view-transition"
              >
                {view === 'courses' && (
                  <CoursesPanel
                    courses={data.courses}
                    teacherProfile={data.teacherProfile}
                    onCreated={(created) => {
                      selectCourse(created.id);
                      boot.reload();
                    }}
                    onConfigureCourse={openCourseConfiguration}
                    onOpenRoster={(id) => go('students', id)}
                  />
                )}
                {view === 'course-config' && (
                  <CourseConfigurationPanel
                    courses={data.courses}
                    initialCourseId={courseId}
                    onSelectCourse={selectCourse}
                    onChange={boot.reload}
                  />
                )}
                {view === 'timetable' && <TeacherTimetablePanel courses={data.courses} />}
                {view === 'teacher-profile' && (
                  <TeacherProfilePanel
                    profile={data.teacherProfile}
                    fallbackName={teacherName}
                    onChange={boot.reload}
                  />
                )}
                {view === 'students-general' && (
                  <>
                    <StudentDirectory
                      courses={data.courses}
                      onOpenCourse={(id) => go('students', id)}
                      onOpenProfile={openStudentProfile}
                    />
                    <RosterWorkbookImportPanel courses={data.courses} onChange={boot.reload} />
                  </>
                )}
                {view === 'home' && course && (
                  <Home
                    data={data}
                    course={course}
                    go={go}
                    onOpenStudentProfile={(courseId, studentId) =>
                      openStudentProfile(courseId, studentId, 'home')
                    }
                    onGradeActivity={openActivityGrades}
                    onReload={boot.reload}
                  />
                )}
                {view === 'general' && (
                  <TeacherLedgerPanel onOpenCapture={(id) => go('quick-grades', id)} />
                )}
                {view === 'recovery' && course && <RecoveryPanel course={course} />}
                {view === 'attendance' && course && (
                  <AttendancePanel
                    course={course}
                    today={data.today}
                    date={registerDate || data.today}
                    onDateChange={setRegisterDate}
                    block={registerBlock}
                    onBlockChange={setRegisterBlock}
                  />
                )}
                {view === 'attendance-summary' && course && (
                  <AttendanceSummaryPanel
                    course={course}
                    courses={data.courses}
                    section="month"
                    demo={demo}
                    teacherProfile={data.teacherProfile}
                  />
                )}
                {view === 'attendance-weekly' && course && (
                  <AttendanceSummaryPanel
                    course={course}
                    courses={data.courses}
                    section="week"
                    demo={demo}
                    teacherProfile={data.teacherProfile}
                  />
                )}
                {(view === 'grades' || view === 'quick-grades') && course && (
                  <div
                    className="period-tabs grade-mode-tabs"
                    role="tablist"
                    aria-label="Cómo quieres calificar"
                  >
                    {(
                      [
                        [
                          'grades',
                          'Actividad preparada',
                          (() => {
                            const readyCount = data.activities.filter(
                              (a) =>
                                a.courseId === course.id &&
                                a.period === data.plan.period &&
                                (a.activeForGrading ?? true) &&
                                isActivityEvaluationReady(a),
                            ).length;
                            return `${readyCount} ${readyCount === 1 ? 'lista' : 'listas'} en ${course.code}`;
                          })(),
                        ],
                        ['quick-grades', 'Captura directa', 'Sin preparar la actividad'],
                      ] as [View, string, string][]
                    )
                      .filter(
                        ([id]) =>
                          id !== 'quick-grades' ||
                          quickCaptureEnabled(profileConfig) ||
                          view === 'quick-grades',
                      )
                      .map(([id, label, hint]) => (
                        <button
                          type="button"
                          role="tab"
                          key={id}
                          aria-selected={view === id}
                          className={view === id ? 'selected' : ''}
                          onClick={() => go(id)}
                        >
                          <strong>{label}</strong>
                          <small>{hint}</small>
                        </button>
                      ))}
                  </div>
                )}
                {view === 'grades' && course && (
                  <GradesPanel
                    mode="activities"
                    course={course}
                    activities={data.activities.filter((a) => a.period === data.plan.period)}
                    period={data.plan.period}
                    selectedActivityId={gradeActivityId}
                    onOpenActivities={openActivities}
                    onConfigureActivity={openActivityEvaluation}
                    onOpenPlan={() => go('settings')}
                    onChange={boot.reload}
                  />
                )}
                {view === 'quick-grades' && course && (
                  <GradesPanel
                    mode="quick"
                    course={course}
                    activities={[]}
                    period={data.plan.period}
                    onOpenActivities={openActivities}
                    onConfigureActivity={openActivityEvaluation}
                    onOpenPlan={() => go('settings')}
                  />
                )}
                {view === 'activities' && (
                  <ActivityWorkspace
                    courses={data.courses}
                    activities={data.activities}
                    plan={data.plan}
                    plans={data.plans}
                    curriculumSequence={data.curriculumSequence}
                    criteriaCatalog={data.criteriaCatalog}
                    specificCompetencies={data.specificCompetencies ?? []}
                    period={activityPeriod}
                    section={activitySection}
                    today={data.today}
                    configureActivityId={configureActivityId}
                    courseScopeId={activityCourseScopeId}
                    onConsumeConfigureActivity={() => setConfigureActivityId(null)}
                    onPeriod={selectActivityPeriod}
                    onSection={setActivitySection}
                    onConfigure={configureActivityPeriod}
                    onChange={boot.reload}
                    onGrade={openActivityGrades}
                  />
                )}
                {view === 'students' && course && (
                  <StudentPanel
                    course={course}
                    onChange={boot.reload}
                    onOpenAttendance={() => go('attendance', course.id)}
                    onOpenProfile={(studentId) => openStudentProfile(course.id, studentId)}
                  />
                )}
                {view === 'student-profile' && course && (
                  <StudentProfilePanel
                    course={course}
                    studentId={profileStudentId}
                    plans={data.plans}
                    activePeriod={data.plan.period}
                    teacherProfile={data.teacherProfile}
                    onBack={() => go(profileReturnView)}
                    onSelectStudent={(studentId) => {
                      setProfileStudentId(studentId);
                      const url = new URL(window.location.href);
                      url.searchParams.set('student', studentId);
                      window.history.pushState({}, '', url);
                    }}
                    onOpenReport={() => {
                      go('reports', course.id, { reportStudentId: profileStudentId });
                    }}
                    onOpenExecutiveReport={() => go('executive-report', course.id)}
                  />
                )}
                {view === 'reports' && course && (
                  <ReportPanel
                    key={`${course.id}:${reportStudentId}`}
                    course={course}
                    plan={data.plan}
                    initialStudentId={reportStudentId}
                  />
                )}
                {view === 'executive-report' && course && (
                  <ExecutiveReportPanel
                    key={course.id}
                    courses={data.courses}
                    course={course}
                    activePeriod={data.plan.period}
                    teacherProfile={data.teacherProfile}
                    onSelectCourse={selectCourse}
                    onOpenStudentProfile={openStudentProfile}
                  />
                )}
                {view === 'history' && <HistoryPanel />}
                {view === 'settings' && (
                  <EvaluationProfilePanel
                    key={data.evaluationProfile.version}
                    profile={data.evaluationProfile}
                    onSaved={boot.reload}
                  />
                )}
                {view === 'settings' && profileConfig.periodGrade === 'specific_competencies' && (
                  <SpecificCompetenciesPanel
                    courses={data.courses}
                    activities={data.activities}
                    plans={data.plans}
                    currentPeriod={data.plan.period}
                    competencies={data.specificCompetencies ?? []}
                    onSaved={boot.refresh}
                  />
                )}
                {view === 'settings' && (
                  <PlanPanel
                    key={
                      data.plan.period + data.plan.startDate + data.plan.status + planTargetPeriod
                    }
                    plan={data.plan}
                    targetPeriod={planTargetPeriod || undefined}
                    onChange={() => {
                      const target = planTargetPeriod;
                      setPlanTargetPeriod('');
                      boot.reload();
                      if (target) {
                        setActivityPeriod(target);
                        go('activities');
                      }
                    }}
                  />
                )}
              </div>
            ) : null}
          </main>
          <footer className="app-footer">
            <span>Registro docente</span>
            <span>Los guardados se confirman con un comprobante.</span>
          </footer>
        </div>
      </div>
    </EvaluationProfileContext.Provider>
  );
}
function Home({
  data,
  course,
  go,
  onOpenStudentProfile,
  onGradeActivity,
  onReload,
}: {
  data: Bootstrap;
  course: Course;
  go: (v: View, id?: string) => void;
  onOpenStudentProfile: (courseId: string, studentId: string) => void;
  onGradeActivity: (activityId: string, courseId: string) => void;
  onReload: () => void;
}) {
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');
  const overview = useRemote<HomeScheduleOverview>('home-schedule-overview');
  const followupReminders = useRemote<TeacherFollowupReminder[]>('teacher-followup-reminders');
  const [schoolClock, setSchoolClock] = useState<{ date: string; time: string } | null>(null);
  useEffect(() => {
    const updateClock = () => {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Santo_Domingo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(new Date());
      const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
      setSchoolClock({
        date: `${value('year')}-${value('month')}-${value('day')}`,
        time: `${value('hour')}:${value('minute')}`,
      });
    };
    updateClock();
    const timer = window.setInterval(updateClock, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const scheduleDate = schoolClock?.date ?? data.today;
  const weekday = new Date(`${scheduleDate}T12:00:00Z`).getUTCDay() || 7;
  const dayEntries = (timetable.data?.entries ?? [])
    .filter((entry) => entry.weekday === weekday)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  const time = schoolClock?.time;
  // The first block that has not started yet; entries are already sorted by start time.
  const nextEntryId = time
    ? (dayEntries.find((entry) => entry.startTime > time)?.id ?? null)
    : null;
  const todaySchedule = dayEntries.map((entry) => {
    let status: 'current' | 'next' | 'later' | 'past' = 'later';
    if (time && entry.startTime <= time && time < entry.endTime) status = 'current';
    else if (entry.id === nextEntryId) status = 'next';
    else if (time && entry.startTime <= time) status = 'past';
    return { entry, status };
  });
  const scheduleConfigured = Boolean(timetable.data?.entries.length);
  const featuredSlot =
    todaySchedule.find((item) => item.status === 'current') ??
    todaySchedule.find((item) => item.status === 'next') ??
    todaySchedule.find((item) => item.status === 'later') ??
    todaySchedule[todaySchedule.length - 1];
  const featuredCourse =
    data.courses.find((item) => item.id === featuredSlot?.entry.courseId) ?? course;
  const weekdayLabel = new Intl.DateTimeFormat('es-DO', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${scheduleDate}T12:00:00Z`));
  const total = data.courses.reduce((n, c) => n + c.students.length, 0);
  const preparedActivities = new Set(
    data.activities.map((activity) => activity.sharedId ?? activity.id),
  ).size;
  const courseOverview = overview.data?.courses.find((item) => item.courseId === featuredCourse.id);
  const plannedClass = courseOverview?.plannedClasses[0];
  const lessonTypeLabel: Record<string, string> = {
    teoria: 'Teórica',
    practica: 'Práctica',
    ejercicios: 'Ejercicios',
    repaso: 'Repaso',
    correcciones: 'Correcciones',
    actividad_escolar: 'Actividad escolar',
    importada: 'Clase importada',
  };
  const heroHeading = !scheduleConfigured
    ? 'Tu clase comienza aquí.'
    : featuredSlot
      ? featuredSlot.status === 'current'
        ? `Ahora vas a ${featuredCourse.code}.`
        : featuredSlot.status === 'next'
          ? `Tu próximo curso es ${featuredCourse.code}.`
          : featuredSlot.status === 'later'
            ? `Más tarde vas a ${featuredCourse.code}.`
            : `Hoy tenías clase en ${featuredCourse.code}.`
      : 'Hoy no tienes clases asignadas.';
  return (
    <>
      <section className="home-hero">
        <div>
          <p className="eyebrow">
            {scheduleConfigured ? `MI JORNADA · ${weekdayLabel}` : 'UN NUEVO DÍA, TODO EN SU LUGAR'}
          </p>
          <h1>{heroHeading}</h1>
          {scheduleConfigured && featuredSlot ? (
            <p>
              Bloque {featuredSlot.entry.block} · {featuredSlot.entry.startTime}–
              {featuredSlot.entry.endTime}
              {featuredCourse.subject ? ` · ${featuredCourse.subject}` : ''}
            </p>
          ) : (
            <p>
              {scheduleConfigured
                ? 'Revisa tu horario o cambia un bloque si hoy hubo algún ajuste.'
                : 'Registra la asistencia del día y captura las calificaciones de cada actividad desde la lista correcta.'}
            </p>
          )}
          {scheduleConfigured && featuredSlot && (
            <div className="home-hero-context">
              <div>
                <span>Clase preparada</span>
                <strong>
                  {overview.loading
                    ? 'Consultando planificación…'
                    : overview.error
                      ? 'No se pudo cargar la planificación'
                      : (plannedClass?.title ?? 'Sin planificación asignada para hoy')}
                </strong>
                {plannedClass?.assessmentPeriod && (
                  <small>
                    {plannedClass.assessmentPeriod}
                    {plannedClass.evaluationTitle ? ` · ${plannedClass.evaluationTitle}` : ''}
                  </small>
                )}
              </div>
              <div>
                <span>Última clase registrada en {featuredCourse.code}</span>
                <strong>
                  {overview.loading
                    ? 'Consultando historial…'
                    : courseOverview?.lastClass
                      ? `${lessonTypeLabel[courseOverview.lastClass.lessonType] ?? 'Clase'} · ${formatDate(courseOverview.lastClass.date)}`
                      : 'Aún no hay clases registradas'}
                </strong>
                {courseOverview?.lastClass?.topic && (
                  <small>{courseOverview.lastClass.topic}</small>
                )}
              </div>
            </div>
          )}
          {timetable.error && (
            <div className="home-hero-error" role="status">
              No pude leer tu horario.{' '}
              <button type="button" className="text-button" onClick={timetable.reload}>
                Reintentar
              </button>
            </div>
          )}
          <div className="hero-actions">
            {scheduleConfigured && featuredSlot ? (
              <>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => go('attendance', featuredCourse.id)}
                >
                  <CalendarCheck2 size={18} /> Registrar {featuredCourse.code}
                  <ArrowRight size={17} />
                </button>
                <button
                  type="button"
                  className="button hero-secondary"
                  onClick={() => go('grades', featuredCourse.id)}
                >
                  Calificar {featuredCourse.code}
                </button>
              </>
            ) : scheduleConfigured ? (
              <button type="button" className="button primary" onClick={() => go('timetable')}>
                <Clock3 size={17} /> Ver mi horario
              </button>
            ) : (
              <>
                <button className="button primary" onClick={() => go('attendance')}>
                  <CalendarCheck2 size={18} /> Registrar {course.code}
                  <ArrowRight size={17} />
                </button>
                <button className="button hero-secondary" onClick={() => go('grades')}>
                  Calificar
                </button>
              </>
            )}
          </div>
        </div>
        <div className="hero-date">
          <span>
            {new Intl.DateTimeFormat('es-DO', {
              weekday: 'long',
              timeZone: 'America/Santo_Domingo',
            }).format(new Date(`${scheduleDate}T12:00:00Z`))}
          </span>
          <strong>{Number(scheduleDate.slice(8, 10))}</strong>
          <span>
            {new Intl.DateTimeFormat('es-DO', {
              month: 'long',
              year: 'numeric',
              timeZone: 'America/Santo_Domingo',
            }).format(new Date(`${scheduleDate}T12:00:00Z`))}
          </span>
        </div>
      </section>
      <OverdueActivitiesPanel data={data} onGradeActivity={onGradeActivity} onReload={onReload} />
      <TeacherFollowupRemindersPanel
        today={data.today}
        reminders={followupReminders.data ?? []}
        loading={followupReminders.loading}
        error={followupReminders.error}
        onReload={followupReminders.reload}
        onOpenStudentProfile={onOpenStudentProfile}
      />
      <div className="metrics home-metrics">
        <div className="metric">
          <span>
            <UsersRound size={17} /> Estudiantes en lista
          </span>
          <strong>{total}</strong>
          <small>Identidad estable por matrícula</small>
        </div>
        <div className="metric">
          <span>
            <GraduationCap size={17} /> Cursos
          </span>
          <strong>{data.courses.length}</strong>
          <small>Una captura independiente por curso</small>
        </div>
        <div className="metric">
          <span>
            <BookOpenCheck size={17} /> Actividades preparadas
          </span>
          <strong>{preparedActivities}</strong>
          <small>Plan común para los tres cursos</small>
        </div>
        <div className="metric">
          <span>
            <ShieldCheck size={17} /> Período
          </span>
          <strong>{data.plan.period}</strong>
          <small>Plan de evaluación provisional</small>
        </div>
      </div>
      <div className="subheading">
        <h2>Captura por curso</h2>
        <span className="muted">La lista seleccionada queda vinculada a cada guardado</span>
      </div>
      <div className="course-grid">
        {data.courses.map((c, i) => (
          <article key={c.id} className={'course-card course-tone-' + i}>
            <div className="course-card-top">
              <span className="course-emblem">{c.code}</span>
              <span className="course-student-count">{c.students.length} estudiantes</span>
            </div>
            <h3>{c.name}</h3>
            <p>Asistencia diaria y notas por actividad.</p>
            <div className="course-card-capture-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => go('attendance', c.id)}
              >
                <CalendarCheck2 size={15} /> Asistencia
              </button>
              <button type="button" className="button primary" onClick={() => go('grades', c.id)}>
                <ClipboardList size={15} /> Calificaciones
              </button>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}

function TeacherFollowupRemindersPanel({
  today,
  reminders,
  loading,
  error,
  onReload,
  onOpenStudentProfile,
}: {
  today: string;
  reminders: TeacherFollowupReminder[];
  loading: boolean;
  error: string;
  onReload: () => void;
  onOpenStudentProfile: (courseId: string, studentId: string) => void;
}) {
  const overdueCount = reminders.filter((item) => item.reviewDate < today).length;
  return (
    <section className="panel home-followups-panel" aria-labelledby="home-followups-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">ACOMPAÑAMIENTO · REVISIONES PENDIENTES</p>
          <h2 id="home-followups-title">Seguimiento pedagógico</h2>
          <p className="muted">Revisiones vencidas y próximas en los siguientes 14 días.</p>
        </div>
        {!loading && !error && reminders.length > 0 && (
          <div className="home-followups-counts" aria-label="Resumen de revisiones">
            {overdueCount > 0 && (
              <span className="home-followups-overdue">
                {overdueCount} vencida{overdueCount === 1 ? '' : 's'}
              </span>
            )}
            <span>
              {reminders.length - overdueCount} próxima
              {reminders.length - overdueCount === 1 ? '' : 's'}
            </span>
          </div>
        )}
      </div>
      {error ? (
        <div className="notice warning" role="alert">
          No se pudieron cargar las revisiones.{' '}
          <button type="button" className="text-button" onClick={onReload}>
            Reintentar
          </button>
        </div>
      ) : loading ? (
        <div className="loading-state" role="status">
          <LoaderCircle className="spin" size={18} /> Consultando seguimientos…
        </div>
      ) : reminders.length === 0 ? (
        <p className="home-followups-empty">
          No hay revisiones vencidas ni previstas para los próximos 14 días.
        </p>
      ) : (
        <>
          <div className="home-followups-list">
            {reminders.map((item) => {
              const overdue = item.reviewDate < today;
              const dueToday = item.reviewDate === today;
              return (
                <article
                  className={
                    'home-followup-item' +
                    (overdue ? ' is-overdue' : dueToday ? ' is-due-today' : '')
                  }
                  key={item.id}
                >
                  <div className="home-followup-date">
                    <strong>{formatDate(item.reviewDate)}</strong>
                    <span>{overdue ? 'Vencida' : dueToday ? 'Hoy' : 'Próxima'}</span>
                  </div>
                  <div className="home-followup-content">
                    <strong>{item.title}</strong>
                    <span>
                      {item.studentName} · {item.courseCode} · {item.period}
                    </span>
                    <small>{item.action || item.goal}</small>
                  </div>
                  <button
                    type="button"
                    className="button secondary"
                    aria-label={`Abrir seguimiento de ${item.studentName}`}
                    onClick={() => onOpenStudentProfile(item.courseId, item.studentId)}
                  >
                    Revisar
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </article>
              );
            })}
          </div>
          {reminders.length === 100 && (
            <p className="home-followups-limit">
              Se muestran hasta 100 seguimientos, priorizados desde el más vencido.
            </p>
          )}
        </>
      )}
    </section>
  );
}

const POSTPONE_QUICK_REASONS = [
  'Faltó tiempo en el bloque',
  'Se repasó el tema antes de evaluar',
  'Actividad o reunión del centro',
  'Ajuste de calendario de aula',
];

function OverdueActivitiesPanel({
  data,
  onGradeActivity,
  onReload,
}: {
  data: Bootstrap;
  onGradeActivity: (activityId: string, courseId: string) => void;
  onReload: () => void;
}) {
  const [postponingId, setPostponingId] = useState<string | null>(null);
  const [newDate, setNewDate] = useState(data.today);
  const [reason, setReason] = useState('');
  const [applyToShared, setApplyToShared] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const courseById = new Map(data.courses.map((item) => [item.id, item]));
  const overdue = data.activities
    .filter((activity) => {
      if (activity.activeForGrading === false || activity.quickCapture) return false;
      if (!isActivityEvaluationReady(activity)) return false;
      if (activity.period !== data.plan.period) return false;
      if (!activity.date || activity.date >= data.today) return false;
      const targetCourse = courseById.get(activity.courseId);
      const activeStudents = targetCourse
        ? targetCourse.students.filter((s) => s.active).length
        : 0;
      const graded = activity.gradedCount ?? 0;
      return activeStudents > 0 ? graded < activeStudents : graded === 0;
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!overdue.length) return null;

  async function submitPostpone(activityId: string) {
    setBusy(true);
    setError('');
    try {
      await apiPost('postpone-activity', {
        activityId,
        newDate,
        reason,
        applyToShared,
      });
      setPostponingId(null);
      setReason('');
      onReload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel home-overdue-panel" aria-labelledby="home-overdue-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">BITÁCORA DE AULA · FECHA PROPUESTA CUMPLIDA</p>
          <h2 id="home-overdue-title">
            Te faltan {overdue.length}{' '}
            {overdue.length === 1 ? 'actividad por calificar' : 'actividades por calificar'}
          </h2>
          <p className="muted">
            Pasó su fecha propuesta y aún tienen estudiantes sin calificar. Puedes calificarlas
            ahora o postergarlas para otro día dejando constancia del motivo.
          </p>
        </div>
      </div>
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      <div className="overdue-activity-list">
        {overdue.map((item) => {
          const itemCourse = courseById.get(item.courseId);
          const totalStudents = itemCourse ? itemCourse.students.filter((s) => s.active).length : 0;
          const graded = item.gradedCount ?? 0;
          const createdDate = item.createdAt ? item.createdAt.slice(0, 10) : item.date;
          const log = item.scheduleLog?.length
            ? item.scheduleLog
            : [
                {
                  kind: 'created' as const,
                  recordedAt: createdDate,
                  fromDate: null,
                  toDate: item.date,
                  reason: 'Actividad creada y propuesta',
                },
              ];
          const isOpen = postponingId === item.id;
          return (
            <article className="overdue-activity-card" key={item.id}>
              <div className="overdue-activity-head">
                <div>
                  <span className="pill">{itemCourse?.code ?? 'Curso'}</span>{' '}
                  {item.sequenceCode && <span className="pill">Sec. {item.sequenceCode}</span>}{' '}
                  <strong>{item.title}</strong>
                  <p className="muted">
                    Creada el <strong>{formatDate(createdDate)}</strong> · Propuesta para el{' '}
                    <strong>{formatDate(item.date)}</strong> · {graded} / {totalStudents}{' '}
                    calificados
                  </p>
                </div>
                <div className="toolbar">
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => onGradeActivity(item.id, item.courseId)}
                  >
                    <ClipboardList size={15} /> Calificar ahora
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    aria-expanded={isOpen}
                    onClick={() => {
                      setError('');
                      if (isOpen) {
                        setPostponingId(null);
                      } else {
                        setPostponingId(item.id);
                        setNewDate(data.today);
                        setReason('');
                        setApplyToShared(true);
                      }
                    }}
                  >
                    <CalendarCheck2 size={15} /> {isOpen ? 'Cancelar' : 'Postergar para otro día'}
                  </button>
                </div>
              </div>
              {isOpen && (
                <div className="overdue-postpone-form">
                  <div className="form-grid">
                    <label>
                      Nueva fecha propuesta
                      <input
                        type="date"
                        required
                        min={data.today}
                        value={newDate}
                        onChange={(event) => setNewDate(event.target.value)}
                      />
                    </label>
                    <label>
                      Motivo / descripción para tu bitácora
                      <input
                        required
                        maxLength={500}
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder="Ej.: Faltó tiempo en el bloque, se repasó el tema…"
                      />
                    </label>
                  </div>
                  <div className="rubric-pill-group" role="group" aria-label="Motivos frecuentes">
                    {POSTPONE_QUICK_REASONS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={'rubric-level-pill' + (reason === preset ? ' selected' : '')}
                        onClick={() => setReason(preset)}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  {item.sharedId && (
                    <label className="check-label">
                      <input
                        type="checkbox"
                        checked={applyToShared}
                        onChange={(event) => setApplyToShared(event.target.checked)}
                      />
                      Postergar también en los demás cursos donde esta actividad aún no tiene notas
                    </label>
                  )}
                  <div className="toolbar">
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy || !newDate || !reason.trim()}
                      onClick={() => void submitPostpone(item.id)}
                    >
                      {busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{' '}
                      Confirmar nueva fecha
                    </button>
                  </div>
                </div>
              )}
              <details className="overdue-bitacora">
                <summary>Ver bitácora de fechas ({log.length})</summary>
                <ul>
                  {log.map((entry, idx) => (
                    <li key={idx}>
                      <strong>{formatDate(entry.recordedAt)}:</strong>{' '}
                      {entry.kind === 'created'
                        ? `Actividad creada · propuesta para el ${formatDate(entry.toDate)}.`
                        : `Postergada del ${entry.fromDate ? formatDate(entry.fromDate) : '—'} al ${formatDate(entry.toDate)} — ${entry.reason}`}
                    </li>
                  ))}
                </ul>
              </details>
            </article>
          );
        })}
      </div>
    </section>
  );
}
function StudentDirectory({
  courses,
  onOpenCourse,
  onOpenProfile,
}: {
  courses: Course[];
  onOpenCourse: (courseId: string) => void;
  onOpenProfile: (courseId: string, studentId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [courseFilter, setCourseFilter] = useState('all');
  const rows = courses
    .flatMap((course) => course.students.map((student) => ({ course, student })))
    .filter(({ course }) => courseFilter === 'all' || course.id === courseFilter)
    .filter(({ course, student }) =>
      `${student.name} ${student.number} ${student.externalId} ${course.code}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
    )
    .sort(
      (a, b) =>
        a.course.code.localeCompare(b.course.code) ||
        a.student.number - b.student.number ||
        a.student.name.localeCompare(b.student.name),
    );
  const total = courses.reduce(
    (sum, course) => sum + course.students.filter((student) => student.active).length,
    0,
  );
  const listed = courses.reduce((sum, course) => sum + course.students.length, 0);
  const emptyCourses = courses.filter((course) => course.students.length === 0).length;
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">ESTUDIANTES · LISTA GENERAL</p>
          <h1>Estudiantes</h1>
          <p className="muted">
            Una identidad por curso. Desde aquí puedes revisar la matrícula y abrir la lista que
            alimenta asistencia, conducta y calificaciones.
          </p>
        </div>
        <span className="pill">{total} activos</span>
      </div>
      <div className="metrics compact student-directory-summary">
        <div className="metric">
          <span>Cursos configurados</span>
          <strong>{courses.length}</strong>
        </div>
        <div className="metric">
          <span>Estudiantes cargados</span>
          <strong>{listed}</strong>
          <small>{total} activos</small>
        </div>
        <div className="metric">
          <span>Listas pendientes</span>
          <strong>{emptyCourses}</strong>
          <small>{emptyCourses ? 'Cursos sin estudiantes' : 'Todos los cursos tienen lista'}</small>
        </div>
      </div>
      <section className="panel">
        <div className="table-toolbar">
          <div>
            <h2>Buscar en todas las listas</h2>
            <p className="muted">Cada fila indica a qué curso pertenece el estudiante.</p>
          </div>
          <div className="toolbar">
            <label className="search-field">
              <span className="sr-only">Buscar estudiante</span>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nombre, número o ID"
              />
            </label>
            <label className="course-filter-label">
              Curso
              <select
                aria-label="Filtrar lista general por curso"
                value={courseFilter}
                onChange={(event) => setCourseFilter(event.target.value)}
              >
                <option value="all">Todos</option>
                {courses.map((course) => (
                  <option value={course.id} key={course.id}>
                    {course.code}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Curso</th>
                <th>No.</th>
                <th>Estudiante</th>
                <th>ID de origen</th>
                <th>Estado</th>
                <th>Lista</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ course, student }) => (
                <tr key={`${course.id}:${student.id}`}>
                  <td>
                    <strong>{course.code}</strong>
                  </td>
                  <td>{student.number}</td>
                  <td>
                    <button
                      type="button"
                      className="text-button student-profile-link"
                      onClick={() => onOpenProfile(course.id, student.id)}
                      title={`Ver el perfil de ${student.name}`}
                    >
                      {student.name}
                    </button>
                  </td>
                  <td className="mono">
                    {isGeneratedStudentId(student.externalId) ? (
                      <span
                        className="muted"
                        title="Identificador creado al importar la lista desde Excel"
                      >
                        Automático
                      </span>
                    ) : (
                      student.externalId
                    )}
                  </td>
                  <td>
                    <span className={'pill ' + (student.active ? '' : 'provisional')}>
                      {student.active ? 'Activo' : 'Inactivo'}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => onOpenCourse(course.id)}
                    >
                      Abrir {course.code}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && (
            <div className="empty-state compact">
              {query
                ? 'No hay coincidencias para esa búsqueda.'
                : 'Aún no hay estudiantes. Entra en Cursos, crea un curso y agrega su lista.'}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
function HistoryPanel() {
  const remote = useRemote<AuditEntry[]>('audit');
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">TRAZABILIDAD</p>
          <h1>Historial y respaldo</h1>
          <p className="muted">
            Consulta las operaciones confirmadas y conserva una copia de los datos.
          </p>
        </div>
        <a className="button primary" href="/api/registro?action=export" download>
          <Download size={18} /> Descargar respaldo
        </a>
      </div>
      <section className="panel">
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Operación</th>
                <th>Fecha y hora</th>
                <th>Comprobante</th>
                <th>Detalle</th>
              </tr>
            </thead>
            <tbody>
              {remote.data?.map((a) => (
                <tr key={a.id}>
                  <td>
                    <span className="pill">
                      {(
                        {
                          attendance: 'Asistencia y conducta',
                          grades: 'Calificaciones',
                          activity: 'Actividad',
                          roster: 'Lista de estudiantes',
                          'student-followup.created': 'Anotación de seguimiento',
                          'student-followup.updated': 'Anotación de seguimiento editada',
                          'student-followup.deleted': 'Anotación de seguimiento eliminada',
                          'course.recoveries.saved': 'Recuperación y completivos',
                          'course.academic-configuration-updated': 'Datos del curso',
                        } as Record<string, string>
                      )[a.operation] || a.operation}
                    </span>
                  </td>
                  <td>{new Date(a.createdAt).toLocaleString('es-DO')}</td>
                  <td className="mono">{a.id.slice(0, 8)}</td>
                  <td>
                    <details>
                      <summary>Ver cambio</summary>
                      <pre className="audit-detail">
                        {JSON.stringify({ antes: a.before, despues: a.after }, null, 2)}
                      </pre>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {remote.loading ? (
          <div className="loading-state">
            <LoaderCircle className="spin" /> Cargando historial…
          </div>
        ) : remote.error ? (
          <div className="notice warning">{remote.error}</div>
        ) : (
          !remote.data?.length && (
            <div className="empty-state">
              Las operaciones aparecerán aquí después del primer guardado.
            </div>
          )
        )}
      </section>
    </>
  );
}
function PlanPanel({
  plan,
  targetPeriod,
  onChange,
}: {
  plan: EvaluationPlan;
  targetPeriod?: string;
  onChange: () => void;
}) {
  const [draft, setDraft] = useState<EvaluationPlan>(() =>
    targetPeriod
      ? {
          ...structuredClone(plan),
          period: targetPeriod,
          status: 'provisional',
          sequence: undefined,
          note: `Copia provisional de ${plan.period}. Define las fechas y revisa los pesos antes de guardar.`,
        }
      : structuredClone(plan),
  );
  const [editing, setEditing] = useState(Boolean(targetPeriod));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const total = draft.categories.reduce((n, c) => n + c.weight, 0);
  const dailyCategory = draft.categories.find((category) => category.key === 'participation');
  const dailyWeights = dailyCategory?.dailyWeights ?? null;
  const dailyShareTotal = dailyWeights
    ? dailyWeights.participation + dailyWeights.behavior + dailyWeights.discipline
    : 0;
  const dailyWeightsValid = Boolean(
    dailyWeights &&
    Math.round(dailyShareTotal * 100) / 100 === 100 &&
    dailyWeights.behavior > dailyWeights.discipline,
  );
  function update(key: CategoryKey, patch: Partial<Category>) {
    setDraft((d) => ({
      ...d,
      categories: d.categories.map((c) => (c.key === key ? { ...c, ...patch } : c)),
    }));
    setSaved('');
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved('');
    try {
      const stored = await apiPost<EvaluationPlan>('plan', draft);
      setDraft(stored);
      setEditing(false);
      setSaved('Plan guardado. Los informes se calcularán con estas reglas.');
      onChange();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  function startEditing() {
    setSaved('');
    setError('');
    setEditing(true);
  }
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">REGLAS DE CÁLCULO</p>
          <h1>Plan de evaluación · {draft.period}</h1>
          <p className="muted">Período, categorías, escalas y criterios del resumen.</p>
        </div>
        <span className={'pill ' + (draft.status === 'confirmed' ? '' : 'provisional')}>
          {draft.status === 'confirmed' ? 'Plan confirmado' : 'Plan provisional'}
        </span>
      </div>
      {draft.note && <div className="notice warning">{draft.note}</div>}
      {draft.period === 'P1' && (
        <div className="notice warning">
          El archivo fuente no coincide en P1: Config_evaluacion distribuye 35/15/20/20/10, mientras
          la fórmula de Notas suma 90 puntos de actividades y agrega el examen escalado sobre 10.
          Confirma cuál regla corresponde antes de cerrar ese período.
        </div>
      )}
      {saved && (
        <div className="notice success">
          <Check size={16} />
          {saved}
        </div>
      )}
      {editing ? (
        <form onSubmit={save} className="panel plan-editor">
          <div className="plan-editor-top">
            <div>
              <p className="eyebrow">CONFIGURACIÓN EDITABLE</p>
              <h2>Reglas del período</h2>
              <p className="muted">
                Guardar con otro nombre copia estas reglas y fechas; revísalas antes de cargar
                notas. El período anterior queda guardado.
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Cancelar edición"
              onClick={() => {
                setDraft(structuredClone(plan));
                setEditing(false);
                setError('');
              }}
            >
              <X size={18} />
            </button>
          </div>
          <div className="form-grid period-fields">
            <label>
              Nombre del período
              <input
                maxLength={80}
                required
                value={draft.period}
                onChange={(e) => setDraft((d) => ({ ...d, period: e.target.value }))}
              />
            </label>
            <label>
              Inicio
              <input
                type="date"
                required
                min={PERIOD_START}
                value={draft.startDate}
                onChange={(e) => setDraft((d) => ({ ...d, startDate: e.target.value }))}
              />
            </label>
            <label>
              Cierre
              <input
                type="date"
                required
                min={draft.startDate}
                value={draft.endDate}
                onChange={(e) => setDraft((d) => ({ ...d, endDate: e.target.value }))}
              />
            </label>
            <label>
              Estado de las reglas
              <select
                value={draft.status}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, status: e.target.value as EvaluationPlan['status'] }))
                }
              >
                <option value="provisional">Provisional</option>
                <option value="confirmed">Confirmado</option>
              </select>
            </label>
          </div>
          <div className="table-wrap plan-edit-scroll">
            <table className="data-table plan-edit-table">
              <thead>
                <tr>
                  <th>Categoría</th>
                  <th>Peso / 100</th>
                  <th>Máximo bruto previsto</th>
                  <th>Máximo por clase</th>
                  <th>Base del cálculo</th>
                  <th>Competencia del resumen</th>
                </tr>
              </thead>
              <tbody>
                {draft.categories.map((c) => (
                  <Fragment key={c.key}>
                    <tr>
                      <td>
                        <strong>{c.label}</strong>
                        {c.group && <small className="muted">Se resume en: {c.group}</small>}
                      </td>
                      <td>
                        <input
                          aria-label={'Peso ' + c.label}
                          className="score-input"
                          type="number"
                          min={0}
                          max={100}
                          step={0.5}
                          value={c.weight}
                          onChange={(e) => update(c.key, { weight: Number(e.target.value) })}
                        />
                      </td>
                      <td>
                        {c.dailyMax !== null ? (
                          <span className="muted">Se calcula por clases</span>
                        ) : (
                          <input
                            aria-label={'Máximo bruto ' + c.label}
                            className="score-input"
                            type="number"
                            min={0.5}
                            step={0.5}
                            value={c.expectedRaw ?? ''}
                            onChange={(e) =>
                              update(c.key, {
                                expectedRaw: e.target.value === '' ? null : Number(e.target.value),
                              })
                            }
                          />
                        )}
                      </td>
                      <td>
                        {c.dailyMax === null ? (
                          <span className="muted">Actividad</span>
                        ) : (
                          <input
                            aria-label={'Escala diaria ' + c.label}
                            className="score-input"
                            type="number"
                            min={0.5}
                            max={100}
                            step={0.5}
                            value={c.dailyMax}
                            onChange={(e) => update(c.key, { dailyMax: Number(e.target.value) })}
                          />
                        )}
                      </td>
                      <td>
                        {c.dailyMax === null ? (
                          <span className="muted">Máximo declarado</span>
                        ) : (
                          <span className="muted">Sesiones impartidas</span>
                        )}
                      </td>
                      <td>
                        <select
                          aria-label={'Competencia de ' + c.label}
                          value={c.competency ?? ''}
                          onChange={(e) =>
                            update(c.key, { competency: e.target.value as CompetencyKey })
                          }
                        >
                          {COMPETENCY_GROUPS.map((g) => (
                            <option key={g.key} value={g.key}>
                              {g.label}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                    {c.key === 'participation' && (
                      <tr className="daily-allocation-row">
                        <td colSpan={6}>
                          <div className="daily-allocation-card">
                            <div>
                              <strong>Reparte los {c.weight} puntos de todo el período</strong>
                              <p>
                                Define porcentajes internos. La suma debe ser 100%; comportamiento
                                debe tener más peso que disciplina. La plataforma suma el aporte de
                                las clases impartidas.
                              </p>
                            </div>
                            <div className="daily-allocation-fields">
                              {(
                                [
                                  ['participation', 'Participación'],
                                  ['behavior', 'Comportamiento'],
                                  ['discipline', 'Disciplina'],
                                ] as const
                              ).map(([key, label]) => {
                                const values = c.dailyWeights ?? {
                                  participation: 0,
                                  behavior: 0,
                                  discipline: 0,
                                };
                                const pct = values[key];
                                return (
                                  <label key={key}>
                                    {label}
                                    <span className="daily-allocation-input">
                                      <input
                                        aria-label={label + ' porcentaje interno'}
                                        type="number"
                                        min={0}
                                        max={100}
                                        step={1}
                                        value={c.dailyWeights ? pct : ''}
                                        placeholder="%"
                                        onChange={(event) =>
                                          update(c.key, {
                                            dailyWeights: {
                                              ...values,
                                              [key]:
                                                event.target.value === ''
                                                  ? 0
                                                  : Number(event.target.value),
                                            },
                                          })
                                        }
                                      />
                                      <b>%</b>
                                    </span>
                                    <small>
                                      {((c.weight * pct) / 100).toFixed(2)} puntos del período
                                    </small>
                                  </label>
                                );
                              })}
                            </div>
                            <div
                              className={
                                'daily-allocation-total ' +
                                (dailyWeightsValid ? 'balanced' : 'unbalanced')
                              }
                            >
                              Total: {dailyWeights ? dailyShareTotal : 0}% / 100%
                              {dailyWeights && dailyWeights.behavior <= dailyWeights.discipline && (
                                <small>Comportamiento debe superar a disciplina.</small>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className={Math.round(total * 100) / 100 === 100 ? 'balanced' : 'unbalanced'}>
                    {Math.round(total * 100) / 100} / 100
                  </td>
                  <td colSpan={4}>
                    Las categorías diarias se calculan sobre las sesiones impartidas.
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="muted">
            Las ausencias suman cero en participación; comportamiento y disciplina no se evalúan.
            Las clases no impartidas no entran al cálculo.
          </p>
          <label className="plan-note-label">
            Nota para recordar el criterio
            <textarea
              maxLength={4000}
              rows={3}
              value={draft.note}
              onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
            />
          </label>
          {draft.status === 'confirmed' &&
            (Math.round(total * 100) / 100 !== 100 ||
              draft.categories.some((c) => c.dailyMax === null && c.expectedRaw === null) ||
              !dailyWeightsValid) && (
              <div className="notice warning">
                Para confirmar, las categorías deben sumar 100 puntos, las actividades deben tener
                su máximo bruto y la distribución diaria debe sumar 100% con comportamiento por
                encima de disciplina.
              </div>
            )}
          {error && (
            <div className="notice warning" role="alert">
              {error}
            </div>
          )}
          <div className="plan-edit-actions">
            <button
              type="button"
              className="button secondary"
              disabled={saving}
              onClick={() => {
                setDraft(structuredClone(plan));
                setEditing(false);
              }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={
                saving ||
                Math.round(total * 100) / 100 !== 100 ||
                (draft.status === 'confirmed' &&
                  (draft.categories.some((c) => c.dailyMax === null && c.expectedRaw === null) ||
                    !dailyWeightsValid))
              }
            >
              {saving ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{' '}
              {saving ? 'Guardando…' : 'Guardar plan'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="plan-actions">
            <div>
              <p>
                Puedes ajustar los pesos y las escalas del período. El plan conserva versiones
                anteriores en el historial.
              </p>
              <p className="muted">
                Los máximos y sesiones pendientes no se rellenan automáticamente; el total permanece
                provisional hasta confirmar las reglas.
              </p>
            </div>
            <button className="button secondary" onClick={startEditing}>
              <Settings2 size={16} /> Editar plan
            </button>
          </div>
          <section className="panel">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Categoría</th>
                    <th>Valor del período</th>
                    <th>Cómo se captura</th>
                    <th>Base para calcular</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.categories.map((c) => (
                    <tr key={c.key}>
                      <td>
                        <strong>{c.label}</strong>
                        {c.group && <small className="muted">Se resume en: {c.group}</small>}
                      </td>
                      <td>
                        {c.weight} puntos
                        {c.key === 'participation' && c.dailyWeights && (
                          <small>
                            {c.dailyWeights.participation}% participación ·{' '}
                            {c.dailyWeights.behavior}% comportamiento · {c.dailyWeights.discipline}%
                            disciplina
                          </small>
                        )}
                      </td>
                      <td>
                        {c.dailyMax !== null
                          ? 'De 0 a ' + c.dailyMax + ' por clase'
                          : 'Puntos o rúbrica por actividad'}
                      </td>
                      <td>
                        {c.dailyMax !== null
                          ? 'Sesiones realmente impartidas'
                          : c.expectedRaw !== null
                            ? c.expectedRaw + ' puntos brutos previstos'
                            : 'Máximo por confirmar'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total del plan</td>
                    <td>
                      <strong
                        className={
                          Math.round(total * 100) / 100 === 100 ? 'balanced' : 'unbalanced'
                        }
                      >
                        {Math.round(total * 100) / 100} puntos
                      </strong>
                    </td>
                    <td colSpan={2}>Los pendientes siguen separados del cero.</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        </>
      )}
      <div className="panel calculation-note">
        <ShieldCheck size={25} />
        <div>
          <h2>Un resultado que se puede explicar</h2>
          <p>
            El informe conserva el puntaje original, su máximo y la regla usada. La nota final
            permanece provisional mientras falten actividades, calificaciones o sesiones previstas.
          </p>
          <p className="muted">
            El comportamiento se registra con lo que observas. Una ausencia no genera una valoración
            de conducta.
          </p>
        </div>
      </div>
    </>
  );
}
