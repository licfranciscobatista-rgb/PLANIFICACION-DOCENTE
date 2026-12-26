'use client';
import { yearUrl } from '@/lib/client';
import { Fragment, useEffect, useState, type CSSProperties } from 'react';
import dynamic from 'next/dynamic';
import { createAuthClient } from '@neon/auth/next';
import {
  Activity as ActivityIcon,
  ArrowRight,
  BookOpenCheck,
  CalendarCheck2,
  ChartColumn,
  Clock3,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  FileUp,
  GraduationCap,
  History,
  House,
  LoaderCircle,
  LogOut,
  MessagesSquare,
  NotebookPen,
  Search,
  Settings,
  Settings2,
  ShieldCheck,
  Table2,
  BadgeCheck,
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
  TeacherTimetable,
} from '@/lib/model';
import { apiPost, errorText, formatDate, useRemote } from '@/lib/client';
import { forgetLocalWork, pendingBeforeSignOut, startOutbox } from '@/lib/capture-queue';
import { AttendancePanel, AttendanceSummaryPanel, GradesPanel } from './captures';
import TeacherLedgerPanel from './ledger';
import StudentPanel, { RosterWorkbookImportPanel } from './students';
import { ActivityWorkspace } from './activity-workspace';
import { isActivityEvaluationReady } from '@/lib/evaluation-readiness';
import { defaultEvaluationProfile, quickCaptureEnabled } from '@/lib/evaluation-profile';
import { defaultProfileForLevel, getEducationLevelSpec } from '@/lib/minerd';
import {
  activeSchoolBlock,
  DEFAULT_SCHOOL_TIMEZONE,
  formatReportTimestamp,
  formatSchoolDateShort,
  formatSchoolTime,
  formatSchoolTimeShort,
  schoolDateIso,
} from '@/lib/school-clock';
import { EvaluationProfileContext } from './evaluation-profile-context';
import { EvaluationProfilePanel } from './evaluation-profile-panel';
import { SpecificCompetenciesPanel } from './specific-competencies-panel';
import CoursesPanel from './courses';
import CoursesAdvancedPanel from './courses-advanced';
import CourseConfigurationPanel from './course-configuration';
import TeacherTimetablePanel from './teacher-timetable';
import TeacherProfilePanel from './teacher-profile';
import AccountSettings from './account-settings';
import PreferencesPanel from './preferences';
import StudentProfilePanel from './student-profile';
import RecoveryPanel from './recovery-panel';
import CalendarPanel from './calendar-view';
import ActivityBoard from './activity-board';
import ObservationsPanel from './observations';
import FamilyMessagesPanel from './family-messages';
import AccountsAdmin from './accounts-admin';
import AttendanceRiskPanel from './attendance-risk';
import ResourceLibrary from './resource-library';
import ImportWizard from './import-wizard';
import ParticipationCards from './participation-cards';
import SyncStatus from './sync-status';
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
const StatisticsPanel = dynamic(() => import('./statistics'), {
  loading: () => (
    <div className="loading-state">
      <LoaderCircle className="spin" /> Cargando estadísticas…
    </div>
  ),
});

type View =
  | 'home'
  | 'general'
  | 'courses'
  | 'course-config'
  | 'course-advanced'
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
  | 'account'
  | 'preferences'
  | 'statistics'
  | 'calendar'
  | 'activity-board'
  | 'observations'
  | 'family-messages'
  | 'resources'
  | 'imports'
  | 'participation'
  | 'accounts';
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
  { id: 'preferences', label: 'Configuración', icon: Settings },
  { id: 'imports', label: 'Importación de datos', icon: FileUp },
  { id: 'settings', label: 'Plan de evaluación', icon: Settings2 },
];
export default function RegistroApp({
  demo,
  teacherName = 'Docente de prueba',
  teacherEmail = '',
  accountId = '',
  initialView = 'home',
}: {
  demo: boolean;
  teacherName?: string;
  teacherEmail?: string;
  accountId?: string;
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
  const [activitiesOpen, setActivitiesOpen] = useState<boolean>(initialView === 'activities');
  const [planningOpen, setPlanningOpen] = useState<boolean>(false);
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
  const data = boot.data;
  const course = data?.courses.find((c) => c.id === courseId) || data?.courses[0];
  // Pone al día los datos sin desmontar la pantalla: siguen a la vista el aviso de lo guardado, el
  // lugar de la página y lo que esté abierto.
  const refresh = () => boot.refresh().catch(() => boot.reload());
  useEffect(() => startOutbox(accountId || 'demo'), [accountId]);
  async function signOut() {
    const pending = await pendingBeforeSignOut();
    if (
      pending &&
      !window.confirm(
        `${pending === 1 ? 'Queda 1 guardado' : `Quedan ${pending} guardados`} sin enviar por falta de conexión. Si cierras sesión se perderá lo que escribiste. ¿Cerrar sesión de todos modos?`,
      )
    )
      return;
    await createAuthClient().signOut();
    forgetLocalWork();
    window.location.assign('/auth/sign-in');
  }
  const globalView =
    view === 'home' ||
    view === 'accounts' ||
    view === 'activities' ||
    view === 'general' ||
    view === 'courses' ||
    view === 'course-config' ||
    view === 'course-advanced' ||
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
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const [quickJumpQuery, setQuickJumpQuery] = useState('');
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setQuickJumpOpen((current) => !current);
        setQuickJumpQuery('');
      } else if (event.key === 'Escape') {
        setQuickJumpOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const effectiveTeacherName = data?.teacherProfile.fullName || teacherName;
  const viewLabel: Record<View, string> = {
    home: 'Inicio',
    general: 'Libro de calificaciones',
    courses: 'Cursos',
    'course-config': 'Configurar cursos',
    'course-advanced': 'Ajustes avanzados de cursos',
    timetable: 'Mi jornada',
    'teacher-profile': 'Perfil docente',
    'students-general': 'Lista general',
    'student-profile': 'Perfil del estudiante',
    attendance: 'Registro diario',
    behavior: 'Registro diario',
    'attendance-summary': 'Registro oficial mensual',
    'attendance-weekly': 'Resumen semanal',
    grades: 'Calificar, actividad preparada',
    'quick-grades': 'Calificar, captura directa',
    recovery: 'Recuperación y cierre anual',
    activities: 'Actividades',
    students: 'Lista del curso',
    reports: 'Informe por estudiante',
    'executive-report': 'Reporte final a Dirección',
    history: 'Historial y respaldo',
    settings: 'Plan de evaluación',
    account: 'Cuenta',
    preferences: 'Configuración',
    statistics: 'Estadísticas',
    calendar: 'Calendario',
    'activity-board': 'Tablero de actividades',
    observations: 'Observaciones',
    'family-messages': 'Comunicación con familias',
    resources: 'Biblioteca de recursos',
    imports: 'Importación de datos',
    participation: 'Participación en tarjetas',
    accounts: 'Cuentas y pagos',
  };
  useEffect(() => {
    if (
      data &&
      data.courses.length === 0 &&
      view !== 'account' &&
      view !== 'teacher-profile' &&
      view !== 'preferences' &&
      view !== 'course-advanced'
    ) {
      if (view !== 'courses') setView('courses');
      setCoursesOpen(!window.matchMedia('(max-width: 800px)').matches);
      setTeacherOpen(false);
      setStudentsOpen(false);
      setAttendanceOpen(false);
      setActivitiesOpen(false);
      setPlanningOpen(false);
      setGradesOpen(false);
    }
  }, [data?.courses.length, view]);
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
        setPlanningOpen(false);
        setGradesOpen(false);
      }
    };
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest('.sidebar nav')) collapse();
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !query.matches) return;
      const trigger = document.querySelector<HTMLButtonElement>('.nav-group-button[aria-expanded="true"]');
      if (trigger) {
        collapse();
        trigger.focus();
      }
    };
    collapse();
    query.addEventListener('change', collapse);
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      query.removeEventListener('change', collapse);
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, []);
  function go(v: View, id?: string) {
    if (id) setCourseId(id);
    setReportStudentId('');
    setView(v);
    const compact = window.matchMedia('(max-width: 800px)').matches;
    setCoursesOpen(!compact && ['courses', 'course-config', 'course-advanced'].includes(v));
    setTeacherOpen(!compact && ['teacher-profile', 'timetable'].includes(v));
    setStudentsOpen(!compact && ['students-general', 'students', 'student-profile'].includes(v));
    setAttendanceOpen(
      !compact &&
        ['attendance', 'attendance-summary', 'attendance-weekly', 'participation'].includes(v),
    );
    setActivitiesOpen(
      !compact &&
        (v === 'activity-board' ||
          (v === 'activities' && (activitySection === 'all' || activitySection === 'criteria'))),
    );
    setPlanningOpen(
      !compact &&
        (v === 'settings' ||
          v === 'calendar' ||
          v === 'resources' ||
          (v === 'activities' &&
            (activitySection === 'sequence' || activitySection === 'indicators'))),
    );
    setGradesOpen(!compact && ['grades', 'quick-grades', 'general', 'recovery'].includes(v));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function openStudentProfile(targetCourseId: string, studentId: string) {
    setProfileReturnView(view === 'students' ? 'students' : 'students-general');
    setProfileStudentId(studentId);
    go('student-profile', targetCourseId);
  }
  function toggleNavGroup(
    group: 'courses' | 'teacher' | 'students' | 'attendance' | 'planning' | 'activities' | 'grades',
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
              : group === 'planning'
                ? !planningOpen
                : group === 'activities'
                  ? !activitiesOpen
                  : !gradesOpen;
    setCoursesOpen(group === 'courses' && nextOpen);
    setTeacherOpen(group === 'teacher' && nextOpen);
    setStudentsOpen(group === 'students' && nextOpen);
    setAttendanceOpen(group === 'attendance' && nextOpen);
    setPlanningOpen(group === 'planning' && nextOpen);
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
      await refresh();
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
    const isPlanning = section === 'sequence' || section === 'indicators';
    setView('activities');
    setReportStudentId('');
    const compact = window.matchMedia('(max-width: 800px)').matches;
    setCoursesOpen(false);
    setTeacherOpen(false);
    setStudentsOpen(false);
    setAttendanceOpen(false);
    setPlanningOpen(!compact && isPlanning);
    setActivitiesOpen(!compact && !isPlanning);
    setGradesOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
            <span className="sr-only">Ir a Inicio</span>
          </button>
          <div className="sidebar-section-label">Menú principal</div>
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
            <div className="nav-divider-label nav-workflow-label">Cursos y estudiantes</div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Cursos"
                title="Cursos"
                className={
                  'nav-item nav-group-button' +
                  (['courses', 'course-config', 'course-advanced'].includes(view) ? ' active' : '')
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
                  <button
                    type="button"
                    aria-current={view === 'course-advanced' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'course-advanced' ? ' active' : '')}
                    onClick={() => go('course-advanced')}
                  >
                    Ajustes avanzados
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
            <div className="nav-divider-label">Planificación</div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Actividades"
                title="Actividades"
                className={
                  'nav-item nav-group-button' +
                  ((view === 'activities' &&
                    (activitySection === 'all' || activitySection === 'criteria')) ||
                  view === 'activity-board'
                    ? ' active'
                    : '')
                }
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
                    Mis actividades
                  </button>
                  <button
                    type="button"
                    aria-current={view === 'activity-board' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'activity-board' ? ' active' : '')}
                    onClick={() => go('activity-board')}
                  >
                    Tablero y entregas
                  </button>
                  {profileConfig.grading.methods.includes('rubric') && (
                    <button
                      type="button"
                      aria-current={
                        view === 'activities' && activitySection === 'criteria' ? 'page' : undefined
                      }
                      className={
                        'nav-subitem' +
                        (view === 'activities' && activitySection === 'criteria' ? ' active' : '')
                      }
                      onClick={() => openActivitySection('criteria')}
                    >
                      Plantillas de criterios
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Planificación por período"
                title="Planificación por período"
                className={
                  'nav-item nav-group-button' +
                  ((view === 'activities' &&
                    (activitySection === 'sequence' || activitySection === 'indicators')) ||
                  view === 'settings' ||
                  view === 'calendar' ||
                  view === 'resources'
                    ? ' active'
                    : '')
                }
                aria-expanded={planningOpen}
                aria-controls="planning-nav-submenu"
                onClick={(event) => toggleNavGroup('planning', event.currentTarget)}
              >
                <CalendarCheck2 size={19} />
                <span>Planificación por período</span>
                <ChevronDown
                  size={15}
                  className={planningOpen ? 'nav-chevron open' : 'nav-chevron'}
                />
              </button>
              {planningOpen && (
                <div
                  id="planning-nav-submenu"
                  className="nav-submenu"
                  style={{ '--nav-popover-top': `${navPopoverTop}px` } as CSSProperties}
                >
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
                    Secuencia didáctica
                  </button>
                  <button
                    type="button"
                    aria-current={
                      view === 'activities' && activitySection === 'indicators' ? 'page' : undefined
                    }
                    className={
                      'nav-subitem' +
                      (view === 'activities' && activitySection === 'indicators' ? ' active' : '')
                    }
                    onClick={() => openActivitySection('indicators')}
                  >
                    Indicadores de logro
                  </button>
                  <button
                    type="button"
                    aria-current={view === 'settings' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'settings' ? ' active' : '')}
                    onClick={() => go('settings')}
                  >
                    Configurar períodos (P1–P4)
                  </button>
                  <button
                    type="button"
                    aria-current={view === 'calendar' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'calendar' ? ' active' : '')}
                    onClick={() => go('calendar')}
                  >
                    Calendario
                  </button>
                  <button
                    type="button"
                    aria-current={view === 'resources' ? 'page' : undefined}
                    className={'nav-subitem' + (view === 'resources' ? ' active' : '')}
                    onClick={() => go('resources')}
                  >
                    Biblioteca de recursos
                  </button>
                </div>
              )}
            </div>
            <div className="nav-divider-label">Registro</div>
            <div className="nav-group">
              <button
                type="button"
                aria-label="Asistencia"
                title="Asistencia"
                className={
                  'nav-item nav-group-button' +
                  (['attendance', 'attendance-summary', 'attendance-weekly', 'participation'].includes(
                    view,
                  )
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
                      ['participation', 'Participación en tarjetas'],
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
                  (['grades', 'quick-grades', 'general', 'recovery'].includes(view)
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
            <div className="nav-divider-label">Informes</div>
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
              aria-label="Reporte final a Dirección"
              className={'nav-item' + (view === 'executive-report' ? ' active' : '')}
              onClick={() => go('executive-report')}
            >
              <ShieldCheck size={19} />
              <span>Reporte a Dirección</span>
              {view === 'executive-report' && <span className="active-dot" />}
            </button>
            {(
              [
                ['statistics', 'Estadísticas', ChartColumn],
                ['observations', 'Observaciones', NotebookPen],
                ['family-messages', 'Comunicación con familias', MessagesSquare],
              ] as [View, string, LucideIcon][]
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                aria-label={label}
                title={label}
                className={'nav-item' + (view === id ? ' active' : '')}
                onClick={() => go(id)}
              >
                <Icon size={19} />
                <span>{label}</span>
                {view === id && <span className="active-dot" />}
              </button>
            ))}
            <div className="nav-divider-label">Herramientas</div>
            {nav
              .filter(
                (item) =>
                  item.id === 'history' || item.id === 'imports' || item.id === 'preferences',
              )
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
            {data?.isAdmin && (
              <button
                aria-label="Cuentas y pagos"
                title="Cuentas y pagos"
                className={'nav-item' + (view === 'accounts' ? ' active' : '')}
                onClick={() => go('accounts')}
              >
                <BadgeCheck size={19} />
                <span>Cuentas y pagos</span>
                {view === 'accounts' && <span className="active-dot" />}
              </button>
            )}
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
                <small>Cuenta del docente</small>
              </span>
            </button>
            {!demo && (
              <button
                aria-label="Cerrar sesión"
                title="Cerrar sesión"
                className="icon-button"
                onClick={() => void signOut()}
              >
                <LogOut size={17} />
              </button>
            )}
          </div>
        </aside>
        <div className="app-main">
          <header className="topbar">
            <div className="breadcrumb">
              <button
                type="button"
                className="breadcrumb-home-link"
                onClick={() => go('home')}
                title="Volver a Inicio"
              >
                Mi registro
              </button>{' '}
              <ChevronRight size={14} />
              <strong>
                {view === 'activities'
                  ? activitySection === 'sequence'
                    ? 'Planificación por período › Secuencia'
                    : activitySection === 'indicators'
                      ? 'Planificación por período › Indicadores'
                      : activitySection === 'criteria'
                        ? 'Actividades › Plantillas de criterios'
                        : 'Mis actividades'
                  : view === 'settings'
                    ? 'Planificación por período › Configurar períodos (P1–P4)'
                    : viewLabel[view]}
              </strong>
            </div>
            <div className="topbar-right">
              <SchoolClockPill
                courses={data?.courses ?? []}
                activeCourseId={course?.id ?? ''}
                activePeriod={data?.plan.period ?? 'P1'}
                onOpenTimetable={() => go('timetable')}
                onOpenAttendance={(cid) => go('attendance', cid)}
              />
              <button
                type="button"
                className="quick-jump-trigger"
                onClick={() => {
                  setQuickJumpOpen(true);
                  setQuickJumpQuery('');
                }}
                title="Salto rápido a cualquier módulo o curso (Ctrl+K)"
              >
                <Search size={14} />
                <span>Ir rápido…</span>
                <kbd>Ctrl+K</kbd>
              </button>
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
            {data?.account && data.account.status !== 'paid' && (
              <div className="plan-banner" role="note">
                <BadgeCheck size={17} />
                <span>
                  <strong>
                    {data.account.status === 'expired'
                      ? 'Tu plan completo venció.'
                      : 'Cuenta gratuita.'}
                  </strong>{' '}
                  Tienes {data.account.students} de {data.account.studentLimit} estudiantes. Tus
                  datos se conservan; para agregar más estudiantes, activa el plan completo.
                </span>
              </div>
            )}
            {data && course && view !== 'account' && (!globalView || showsPeriod) && (
              <div className="context-bar">
                {!globalView && (
                  <div className="course-tabs" aria-label="Seleccionar curso">
                    {data.courses.map((c) => (
                      <button
                        aria-pressed={course.id === c.id}
                        className={course.id === c.id ? 'selected' : ''}
                        onClick={() => setCourseId(c.id)}
                        key={c.id}
                      >
                        {c.code}
                        <span>{c.students.length}</span>
                      </button>
                    ))}
                  </div>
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
                    <span className="muted">desde {formatDate(data.plan.startDate)}</span>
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
                <AccountSettings email={teacherEmail} accountId={accountId} />
              </div>
            ) : boot.loading ? (
              <div className="skeleton-page" role="status" aria-label="Cargando el registro">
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
                    archivedCourses={data.archivedCourses ?? []}
                    closingArchives={data.closingArchives ?? []}
                    schoolYears={data.schoolYears}
                    activePeriod={data.plan.period}
                    teacherProfile={data.teacherProfile}
                    onCreated={(created) => {
                      setCourseId(created.id);
                      void refresh();
                    }}
                    onConfigureCourse={openCourseConfiguration}
                    onOpenRoster={(id) => go('students', id)}
                    onOpenAdvanced={() => go('course-advanced')}
                    onReload={refresh}
                  />
                )}
                {view === 'course-advanced' && (
                  <CoursesAdvancedPanel
                    courses={data.courses}
                    archivedCourses={data.archivedCourses ?? []}
                    closingArchives={data.closingArchives ?? []}
                    activePeriod={data.plan.period}
                    startDate={data.plan.startDate}
                    endDate={data.plan.endDate}
                    year={data.teacherProfile.schoolYear}
                    schoolYears={data.schoolYears ?? []}
                    onReload={refresh}
                    onBackToSimple={() => go('courses')}
                  />
                )}
                {view === 'course-config' && (
                  <CourseConfigurationPanel
                    courses={data.courses}
                    initialCourseId={courseId}
                    onChange={refresh}
                    onBackToCourses={() => go('courses', courseId)}
                  />
                )}
                {view === 'timetable' && <TeacherTimetablePanel courses={data.courses} />}
                {view === 'teacher-profile' && (
                  <TeacherProfilePanel
                    profile={data.teacherProfile}
                    fallbackName={teacherName}
                    onChange={refresh}
                  />
                )}
                {view === 'students-general' && (
                  <>
                    <StudentDirectory
                      courses={data.courses}
                      onOpenCourse={(id) => go('students', id)}
                      onOpenProfile={openStudentProfile}
                      onReload={refresh}
                    />
                    <div id="roster-workbook-import-anchor">
                      <RosterWorkbookImportPanel courses={data.courses} onChange={refresh} />
                    </div>
                  </>
                )}
                {view === 'home' && course && (
                  <Home
                    data={data}
                    course={course}
                    go={go}
                    onGradeActivity={openActivityGrades}
                    onReload={refresh}
                  />
                )}
                {view === 'general' && (
                  <TeacherLedgerPanel onOpenCapture={(id) => go('quick-grades', id)} />
                )}
                {view === 'recovery' && course && (
                  <RecoveryPanel
                    course={course}
                    onConfigureCourse={() => go('course-config', course.id)}
                  />
                )}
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
                    onChange={refresh}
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
                    onChange={refresh}
                    onGrade={openActivityGrades}
                  />
                )}
                {view === 'students' && course && (
                  <StudentPanel
                    course={course}
                    onChange={refresh}
                    onOpenAttendance={() => go('attendance', course.id)}
                    onOpenProfile={(studentId) => openStudentProfile(course.id, studentId)}
                  />
                )}
                {view === 'student-profile' && course && (
                  <StudentProfilePanel
                    course={course}
                    courses={[...data.courses, ...(data.archivedCourses ?? [])]}
                    studentId={profileStudentId}
                    plans={data.plans}
                    activePeriod={data.plan.period}
                    teacherProfile={data.teacherProfile}
                    onBack={() => go(profileReturnView)}
                    onSelectStudent={setProfileStudentId}
                    onOpenInCourse={openStudentProfile}
                    onOpenReport={() => {
                      go('reports', course.id);
                      setReportStudentId(profileStudentId);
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
                    onSelectCourse={(nextId) => setCourseId(nextId)}
                    onOpenStudentProfile={openStudentProfile}
                  />
                )}
                {view === 'history' && <HistoryPanel />}
                {view === 'preferences' && (
                  <PreferencesPanel courses={data.courses} activePeriod={data.plan.period} />
                )}
                {view === 'statistics' && (
                  <StatisticsPanel
                    courses={data.courses}
                    activities={data.activities}
                    activePeriod={data.plan.period}
                    today={data.today}
                    onOpenStudent={openStudentProfile}
                  />
                )}
                {view === 'calendar' && (
                  <CalendarPanel
                    courses={data.courses}
                    activities={data.activities}
                    plans={data.plans}
                    today={data.today}
                    onOpenCourse={(id, target) => go(target, id)}
                  />
                )}
                {view === 'activity-board' && (
                  <ActivityBoard
                    courses={data.courses}
                    activities={data.activities}
                    activePeriod={data.plan.period}
                    today={data.today}
                    onOpenCourse={(id) => go('grades', id)}
                    onOpenActivities={() => openActivitySection('all')}
                  />
                )}
                {view === 'observations' && (
                  <ObservationsPanel
                    courses={data.courses}
                    activePeriod={data.plan.period}
                    today={data.today}
                    onOpenStudent={openStudentProfile}
                  />
                )}
                {view === 'family-messages' && (
                  <FamilyMessagesPanel courses={data.courses} activePeriod={data.plan.period} />
                )}
                {view === 'resources' && <ResourceLibrary courses={data.courses} />}
                {view === 'accounts' && data.isAdmin && <AccountsAdmin today={data.today} onChange={refresh} />}
                {view === 'imports' && (
                  <ImportWizard
                    courses={data.courses}
                    onChange={refresh}
                    onOpenCriteria={() => openActivitySection('criteria')}
                    onOpenSequence={() => openActivitySection('sequence')}
                    onOpenExports={() => go('preferences')}
                  />
                )}
                {view === 'participation' && (
                  <ParticipationCards
                    courses={data.courses}
                    plan={data.plan}
                    today={data.today}
                    initialCourseId={courseId}
                    onOpenAttendance={(id) => go('attendance', id)}
                  />
                )}
                {view === 'settings' && (
                  <EvaluationProfilePanel
                    key={data.evaluationProfile.version}
                    profile={data.evaluationProfile}
                    onSaved={refresh}
                  />
                )}
                {view === 'settings' && profileConfig.periodGrade === 'specific_competencies' && (
                  <SpecificCompetenciesPanel
                    courses={data.courses}
                    activities={data.activities}
                    plans={data.plans}
                    currentPeriod={data.plan.period}
                    competencies={data.specificCompetencies ?? []}
                    onSaved={refresh}
                  />
                )}
                {view === 'settings' && (
                  <PlanPanel
                    key={data.plan.period + planTargetPeriod}
                    plan={data.plan}
                    plans={data.plans}
                    targetPeriod={planTargetPeriod || undefined}
                    onSelectPeriod={(nextPeriod) => {
                      const exists = data.plans.some((item) => item.period === nextPeriod);
                      if (exists) {
                        setPlanTargetPeriod('');
                        void activatePeriod(nextPeriod);
                      } else {
                        setPlanTargetPeriod(nextPeriod);
                      }
                    }}
                    onChange={async () => {
                      const target = planTargetPeriod;
                      await refresh();
                      setPlanTargetPeriod('');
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
        <SyncStatus onSent={refresh} />
        {quickJumpOpen && (
          <div
            className="modal-backdrop workflow-fullscreen-backdrop"
            role="presentation"
            onClick={(event) => {
              if (event.target === event.currentTarget) setQuickJumpOpen(false);
            }}
          >
            <section
              className="quick-jump-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Salto rápido a módulos y cursos"
            >
              {(() => {
                const items: {
                  id: string;
                  group: string;
                  label: string;
                  hint?: string;
                  run: () => void;
                }[] = [
                  {
                    id: 'home',
                    group: 'Hub central',
                    label: 'Inicio',
                    hint: 'Clases de hoy y alertas vencidas',
                    run: () => go('home'),
                  },
                  {
                    id: 'activities:all',
                    group: 'Planificación › Actividades',
                    label: 'Mis actividades',
                    hint: 'Crear actividad o examen',
                    run: () => openActivitySection('all'),
                  },
                  {
                    id: 'activities:criteria',
                    group: 'Planificación › Actividades',
                    label: 'Plantillas de criterios',
                    hint: 'Criterios reutilizables para rúbricas',
                    run: () => openActivitySection('criteria'),
                  },
                  {
                    id: 'activities:sequence',
                    group: 'Planificación por período',
                    label: 'Secuencia didáctica',
                    run: () => openActivitySection('sequence'),
                  },
                  {
                    id: 'activities:indicators',
                    group: 'Planificación por período',
                    label: 'Indicadores de logro',
                    run: () => openActivitySection('indicators'),
                  },
                  {
                    id: 'settings',
                    group: 'Planificación por período',
                    label: 'Configurar períodos (P1–P4)',
                    hint: 'Períodos, pesos y competencias específicas',
                    run: () => go('settings'),
                  },
                  {
                    id: 'attendance',
                    group: 'Registro › Asistencia',
                    label: 'Asistencia › Registro diario',
                    run: () => go('attendance'),
                  },
                  {
                    id: 'attendance-summary',
                    group: 'Registro › Asistencia',
                    label: 'Asistencia › Registro oficial mensual',
                    run: () => go('attendance-summary'),
                  },
                  {
                    id: 'attendance-weekly',
                    group: 'Registro › Asistencia',
                    label: 'Asistencia › Resumen semanal',
                    run: () => go('attendance-weekly'),
                  },
                  {
                    id: 'grades',
                    group: 'Registro › Calificaciones',
                    label: 'Calificar',
                    hint: 'Captura rápida de notas',
                    run: () => go('grades'),
                  },
                  {
                    id: 'general',
                    group: 'Registro › Calificaciones',
                    label: 'Libro de calificaciones',
                    hint: 'Consolidado y exportar Excel (CSV)',
                    run: () => go('general'),
                  },
                  {
                    id: 'recovery',
                    group: 'Registro › Calificaciones',
                    label: 'Recuperación y cierre anual',
                    hint: 'RP1–RP4, CF, Completivo y Extraordinario',
                    run: () => go('recovery'),
                  },
                  {
                    id: 'courses',
                    group: 'Cursos y Estudiantes',
                    label: 'Administrar cursos',
                    run: () => go('courses'),
                  },
                  {
                    id: 'course-config',
                    group: 'Cursos y Estudiantes',
                    label: 'Configurar cursos',
                    run: () => go('course-config'),
                  },
                  {
                    id: 'students-general',
                    group: 'Cursos y Estudiantes',
                    label: 'Estudiantes › Lista general',
                    run: () => go('students-general'),
                  },
                  {
                    id: 'teacher-profile',
                    group: 'Docente',
                    label: 'Perfil docente',
                    run: () => go('teacher-profile'),
                  },
                  {
                    id: 'timetable',
                    group: 'Docente',
                    label: 'Mi jornada (horario)',
                    run: () => go('timetable'),
                  },
                  {
                    id: 'reports',
                    group: 'Informes',
                    label: 'Informe por estudiante',
                    run: () => go('reports'),
                  },
                  {
                    id: 'executive-report',
                    group: 'Informes',
                    label: 'Reporte a Dirección',
                    run: () => go('executive-report'),
                  },
                  {
                    id: 'history',
                    group: 'Herramientas',
                    label: 'Historial y respaldo',
                    run: () => go('history'),
                  },
                  {
                    id: 'preferences',
                    group: 'Herramientas',
                    label: 'Configuración',
                    run: () => go('preferences'),
                  },
                  ...(
                    [
                      ['statistics', 'Informes', 'Estadísticas'],
                      ['observations', 'Informes', 'Observaciones'],
                      ['family-messages', 'Informes', 'Comunicación con familias'],
                      ['calendar', 'Planificación', 'Calendario'],
                      ['resources', 'Planificación', 'Biblioteca de recursos'],
                      ['activity-board', 'Actividades', 'Tablero y entregas'],
                      ['participation', 'Asistencia', 'Participación en tarjetas'],
                      ['imports', 'Herramientas', 'Importación de datos'],
                    ] as [View, string, string][]
                  ).map(([id, group, label]) => ({ id, group, label, run: () => go(id) })),
                  ...(data?.courses ?? []).map((item) => ({
                    id: `course:${item.id}`,
                    group: 'Cambiar a curso',
                    label: `${item.code}, ${item.name}`,
                    hint: `${item.students.length} estudiantes`,
                    run: () => {
                      setCourseId(item.id);
                      if (view === 'home' || view === 'courses') go('grades', item.id);
                    },
                  })),
                ];
                const needle = quickJumpQuery.trim().toLowerCase();
                const filtered = needle
                  ? items.filter((item) =>
                      `${item.label} ${item.group} ${item.hint ?? ''}`
                        .toLowerCase()
                        .includes(needle),
                    )
                  : items;
                return (
                  <>
                    <div className="quick-jump-head">
                      <Search size={16} />
                      <input
                        autoFocus
                        type="text"
                        className="quick-jump-input"
                        placeholder="Ir a un módulo o curso… (ej. Calificar, Examen, Recuperación, 2.º A)"
                        value={quickJumpQuery}
                        onChange={(event) => setQuickJumpQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && filtered[0]) {
                            event.preventDefault();
                            filtered[0].run();
                            setQuickJumpOpen(false);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="Cerrar salto rápido"
                        onClick={() => setQuickJumpOpen(false)}
                      >
                        <X size={16} />
                      </button>
                    </div>
                    <div className="quick-jump-list" role="listbox">
                      {filtered.length ? (
                        filtered.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className="quick-jump-item"
                            onClick={() => {
                              item.run();
                              setQuickJumpOpen(false);
                            }}
                          >
                            <div>
                              <strong>{item.label}</strong>
                              {item.hint && <small>{item.hint}</small>}
                            </div>
                            <span className="quick-jump-group">{item.group}</span>
                          </button>
                        ))
                      ) : (
                        <p className="muted quick-jump-empty">
                          No hay módulos o cursos que coincidan con «{quickJumpQuery}».
                        </p>
                      )}
                    </div>
                  </>
                );
              })()}
            </section>
          </div>
        )}
      </div>
    </EvaluationProfileContext.Provider>
  );
}
function Home({
  data,
  course,
  go,
  onGradeActivity,
  onReload,
}: {
  data: Bootstrap;
  course: Course;
  go: (v: View, id?: string) => void;
  onGradeActivity: (activityId: string, courseId: string) => void;
  onReload: () => Promise<void>;
}) {
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');
  const overview = useRemote<HomeScheduleOverview>('home-schedule-overview');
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
            {scheduleConfigured ? `Mi jornada del ${weekdayLabel}` : 'Un nuevo día, todo en su lugar'}
          </p>
          <h1>{heroHeading}</h1>
          {scheduleConfigured && featuredSlot ? (
            <p>
              Bloque {featuredSlot.entry.block}, {featuredSlot.entry.startTime}–
              {featuredSlot.entry.endTime}
              {featuredCourse.subject ? `, ${featuredCourse.subject}` : ''}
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
                    {plannedClass.evaluationTitle ? `, ${plannedClass.evaluationTitle}` : ''}
                  </small>
                )}
              </div>
              <div>
                <span>Última clase registrada en {featuredCourse.code}</span>
                <strong>
                  {overview.loading
                    ? 'Consultando historial…'
                    : courseOverview?.lastClass
                      ? `${lessonTypeLabel[courseOverview.lastClass.lessonType] ?? 'Clase'}, ${formatDate(courseOverview.lastClass.date)}`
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
      {scheduleConfigured && todaySchedule.length > 0 && (
        <section className="home-dayboard panel" aria-labelledby="home-dayboard-title">
          <div className="home-dayboard-heading">
            <div>
              <p className="eyebrow">HORARIO DOCENTE · {weekdayLabel}</p>
              <h2 id="home-dayboard-title">Tus clases de hoy</h2>
            </div>
            <span className="home-dayboard-count">
              {todaySchedule.length} {todaySchedule.length === 1 ? 'bloque' : 'bloques'}
            </span>
          </div>
          <div className="home-dayboard-list">
            {todaySchedule.map(({ entry, status }) => {
              const scheduledCourse = data.courses.find((item) => item.id === entry.courseId);
              if (!scheduledCourse) return null;
              const scheduledOverview = overview.data?.courses.find(
                (item) => item.courseId === scheduledCourse.id,
              );
              const scheduledPlan = scheduledOverview?.plannedClasses[0];
              const lastLesson = scheduledOverview?.lastClass;
              const statusLabel =
                status === 'current'
                  ? 'En curso'
                  : status === 'next'
                    ? 'Siguiente'
                    : status === 'past'
                      ? 'Bloque pasado'
                      : 'Más tarde';
              return (
                <article
                  className={`home-dayboard-item home-dayboard-${status}`}
                  key={entry.id}
                >
                  <div className="home-dayboard-time">
                    <strong>{entry.startTime}</strong>
                    <span>{entry.endTime}</span>
                  </div>
                  <div className="home-dayboard-course">
                    <div className="home-dayboard-course-heading">
                      <strong>{scheduledCourse.code}</strong>
                      <span>{statusLabel}</span>
                    </div>
                    <p>{scheduledCourse.subject || scheduledCourse.name}</p>
                    <small>
                      {scheduledPlan?.title
                        ? `Preparada: ${scheduledPlan.title}`
                        : 'Sin clase preparada para hoy'}
                    </small>
                    <small>
                      {lastLesson
                        ? `Última: ${lessonTypeLabel[lastLesson.lessonType] ?? 'Clase'} · ${formatDate(lastLesson.date)}`
                        : 'Aún sin clase registrada'}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="icon-button home-dayboard-action"
                    aria-label={`Abrir asistencia de ${scheduledCourse.code}`}
                    title={`Registrar ${scheduledCourse.code}`}
                    onClick={() => go('attendance', scheduledCourse.id)}
                  >
                    <CalendarCheck2 size={17} />
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      )}
      <OverdueActivitiesPanel data={data} onGradeActivity={onGradeActivity} onReload={onReload} />
      <AttendanceRiskPanel onOpenCourse={(id) => go('attendance-summary', id)} />
      <OnboardingChecklist data={data} go={go} scheduleConfigured={scheduleConfigured} />
      <div className="metrics home-metrics">
        <button
          type="button"
          className="metric metric-interactive"
          onClick={() => go('students-general')}
        >
          <span>
            <span className="metric-icon-badge">
              <UsersRound size={16} />
            </span>
            Estudiantes en lista
          </span>
          <strong>{total}</strong>
          <small>Identidad estable por matrícula</small>
        </button>
        <button type="button" className="metric metric-interactive" onClick={() => go('courses')}>
          <span>
            <span className="metric-icon-badge">
              <GraduationCap size={16} />
            </span>
            Cursos activos
          </span>
          <strong>{data.courses.length}</strong>
          <small>Configuración MINERD por curso</small>
        </button>
        <button
          type="button"
          className="metric metric-interactive"
          onClick={() => go('activities')}
        >
          <span>
            <span className="metric-icon-badge">
              <BookOpenCheck size={16} />
            </span>
            Actividades preparadas
          </span>
          <strong>{preparedActivities}</strong>
          <small>
            {data.courses.length === 1
              ? 'En tu curso activo'
              : `Distribuidas en ${data.courses.length} cursos`}
          </small>
        </button>
        <button type="button" className="metric metric-interactive" onClick={() => go('settings')}>
          <span>
            <span className="metric-icon-badge">
              <ShieldCheck size={16} />
            </span>
            Período activo
          </span>
          <strong>{data.plan.period}</strong>
          <small>
            {data.plan.status === 'confirmed' ? 'Período confirmado' : 'Período en preparación'}
          </small>
        </button>
      </div>
      <div className="subheading">
        <h2>Captura por curso</h2>
        <span className="muted">Acceso directo a asistencia y calificaciones de cada sección</span>
      </div>
      <div className="course-grid">
        {data.courses.map((c, i) => {
          const levelSpec = getEducationLevelSpec(c.educationLevel);
          return (
            <article key={c.id} className={'course-card course-tone-' + (i % 4)}>
              <div className="course-card-top">
                <span className="course-emblem">{c.code}</span>
                <span className="course-student-count">{c.students.length} estudiantes</span>
              </div>
              <h3>{c.name}</h3>
              <p className="course-card-meta">
                {levelSpec ? (
                  <span className="course-level-tag">{levelSpec.shortLabel}</span>
                ) : null}
                <span>{c.subject || 'Asistencia diaria y notas por actividad.'}</span>
              </p>
              <div className="course-card-capture-actions">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => go('attendance', c.id)}
                >
                  <CalendarCheck2 size={15} /> Asistencia
                </button>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => go('grades', c.id)}
                >
                  <ClipboardList size={15} /> Calificar
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </>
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
  onReload: () => Promise<void>;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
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
      await onReload();
      setPostponingId(null);
      setReason('');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const groupedByCourse = new Map<string, { code: string; count: number; firstTitle: string }>();
  for (const item of overdue) {
    const code = courseById.get(item.courseId)?.code ?? 'Curso';
    const existing = groupedByCourse.get(item.courseId);
    if (existing) {
      existing.count += 1;
    } else {
      groupedByCourse.set(item.courseId, { code, count: 1, firstTitle: item.title });
    }
  }
  const reminderButtons = [...groupedByCourse.entries()];

  return (
    <>
      <div
        className="home-overdue-pills"
        role="region"
        aria-label="Recordatorios de actividades por calificar"
      >
        {reminderButtons.map(([cid, info]) => (
          <button
            key={cid}
            type="button"
            className="home-overdue-pill"
            title={`${info.code}: ${info.count === 1 ? info.firstTitle : `${info.count} actividades pendientes por calificar`}`}
            onClick={() => {
              setError('');
              setDrawerOpen(true);
            }}
          >
            <span className="home-overdue-dot" aria-hidden="true" />
            <Clock3 size={13} />
            <span>
              <strong>{info.code}</strong>,{' '}
              {info.count === 1
                ? info.firstTitle.length > 26
                  ? `${info.firstTitle.slice(0, 26)}…`
                  : info.firstTitle
                : `${info.count} por calificar`}
            </span>
          </button>
        ))}
      </div>

      {drawerOpen && (
        <div
          className="modal-backdrop workflow-fullscreen-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !busy) setDrawerOpen(false);
          }}
        >
          <section
            className="home-overdue-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-overdue-title"
          >
            <div className="home-overdue-modal-head">
              <div>
                <p className="eyebrow">Bitácora de aula: fecha propuesta cumplida</p>
                <h2 id="home-overdue-title">
                  {overdue.length}{' '}
                  {overdue.length === 1
                    ? 'actividad pendiente por calificar'
                    : 'actividades pendientes por calificar'}
                </h2>
                <p className="muted">
                  Puedes calificarlas ahora o postergarlas para otro día dejando constancia del
                  motivo.
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Cerrar recordatorios"
                disabled={busy}
                onClick={() => setDrawerOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            {error && (
              <div className="notice warning" role="alert">
                {error}
              </div>
            )}
            <div className="overdue-activity-list">
              {overdue.map((item) => {
                const itemCourse = courseById.get(item.courseId);
                const totalStudents = itemCourse
                  ? itemCourse.students.filter((s) => s.active).length
                  : 0;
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
                        {item.sequenceCode && (
                          <span className="pill">Sec. {item.sequenceCode}</span>
                        )}{' '}
                        <strong>{item.title}</strong>
                        <p className="muted">
                          Creada el <strong>{formatDate(createdDate)}</strong>, propuesta para el{' '}
                          <strong>{formatDate(item.date)}</strong>. {graded} de {totalStudents}{' '}
                          calificados
                        </p>
                      </div>
                      <div className="toolbar">
                        <button
                          type="button"
                          className="button primary"
                          onClick={() => {
                            setDrawerOpen(false);
                            onGradeActivity(item.id, item.courseId);
                          }}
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
                          <CalendarCheck2 size={15} />{' '}
                          {isOpen ? 'Cancelar' : 'Postergar para otro día'}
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
                        <div
                          className="rubric-pill-group"
                          role="group"
                          aria-label="Motivos frecuentes"
                        >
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
                            Postergar también en los demás cursos donde esta actividad aún no tiene
                            notas
                          </label>
                        )}
                        <div className="toolbar">
                          <button
                            type="button"
                            className="button primary"
                            disabled={busy || !newDate || !reason.trim()}
                            onClick={() => void submitPostpone(item.id)}
                          >
                            {busy ? (
                              <LoaderCircle className="spin" size={15} />
                            ) : (
                              <Check size={15} />
                            )}{' '}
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
                              ? `Actividad creada, propuesta para el ${formatDate(entry.toDate)}.`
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
        </div>
      )}
    </>
  );
}
const INCIDENT_QUICK_PRESETS: {
  label: string;
  kind: 'nota_docente' | 'reunion_padres' | 'acuerdo' | 'plan_refuerzo' | 'orientacion';
}[] = [
  { label: 'Incidencia de conducta en aula', kind: 'nota_docente' },
  { label: 'Salida a enfermería / emergencia', kind: 'orientacion' },
  { label: 'Llegada tarde al bloque', kind: 'nota_docente' },
  { label: 'Derivación a Orientación / Psicología', kind: 'orientacion' },
  { label: 'Aviso o cita con familia', kind: 'reunion_padres' },
];

function SchoolClockPill({
  courses,
  activeCourseId,
  activePeriod,
  onOpenTimetable,
  onOpenAttendance,
}: {
  courses: Course[];
  activeCourseId: string;
  activePeriod: string;
  onOpenTimetable: () => void;
  onOpenAttendance: (courseId: string) => void;
}) {
  const [now, setNow] = useState<Date | null>(null);
  const [open, setOpen] = useState(false);
  const [incCourseId, setIncCourseId] = useState('');
  const [incStudentId, setIncStudentId] = useState('');
  const [incTitle, setIncTitle] = useState('');
  const [incKind, setIncKind] = useState<
    'nota_docente' | 'reunion_padres' | 'acuerdo' | 'plan_refuerzo' | 'orientacion'
  >('nota_docente');
  const [incVisibility, setIncVisibility] = useState<'docente' | 'padres' | 'direccion' | 'todos'>(
    'direccion',
  );
  const [incNotes, setIncNotes] = useState('');
  const [incBusy, setIncBusy] = useState(false);
  const [incError, setIncError] = useState('');
  const [incSuccess, setIncSuccess] = useState('');
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');

  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    const syncTimetable = () => timetable.reload();
    window.addEventListener('registro:timetable-updated', syncTimetable);
    return () => window.removeEventListener('registro:timetable-updated', syncTimetable);
  }, [timetable]);

  const active = now
    ? activeSchoolBlock(now, timetable.data, courses, DEFAULT_SCHOOL_TIMEZONE)
    : null;
  const timeText = now ? formatSchoolTime(now, DEFAULT_SCHOOL_TIMEZONE) : '--:--:--';
  const dateText = now ? formatSchoolDateShort(now, DEFAULT_SCHOOL_TIMEZONE) : '';
  const selectedCourse =
    courses.find((c) => c.id === incCourseId) ??
    courses.find((c) => c.id === (active?.courseId || activeCourseId)) ??
    courses[0];
  const activeStudents = selectedCourse ? selectedCourse.students.filter((s) => s.active) : [];

  function openClockModal() {
    const initialCourseId = active?.courseId || activeCourseId || courses[0]?.id || '';
    const target = courses.find((c) => c.id === initialCourseId);
    setIncCourseId(initialCourseId);
    setIncStudentId(target?.students.find((s) => s.active)?.id ?? '');
    setIncError('');
    setIncSuccess('');
    setOpen(true);
  }

  async function saveIncident(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedCourse || !incStudentId) {
      setIncError('Selecciona el curso y el estudiante.');
      return;
    }
    const cleanTitle = incTitle.trim();
    if (!cleanTitle) {
      setIncError('Indica el tipo o título de la incidencia.');
      return;
    }
    const moment = new Date();
    const shortTime = formatSchoolTimeShort(moment, DEFAULT_SCHOOL_TIMEZONE);
    const blockTag = active ? `. Bloque ${active.block}` : '';
    const stampedTitle = `[${shortTime}${blockTag}] ${cleanTitle}`.slice(0, 200);
    const stampLine = `Hora exacta registrada: ${formatReportTimestamp(moment, DEFAULT_SCHOOL_TIMEZONE)}${
      active ? ` (Bloque ${active.block}: ${active.startTime}–${active.endTime})` : ''
    }.`;
    const fullNotes = incNotes.trim() ? `${stampLine}\n${incNotes.trim()}` : stampLine;

    setIncBusy(true);
    setIncError('');
    setIncSuccess('');
    try {
      await apiPost('save-student-followup', {
        courseId: selectedCourse.id,
        studentId: incStudentId,
        period: activePeriod,
        entryDate: schoolDateIso(moment, DEFAULT_SCHOOL_TIMEZONE),
        kind: incKind,
        visibility: incVisibility,
        title: stampedTitle,
        notes: fullNotes,
        resolved: false,
      });
      setIncTitle('');
      setIncNotes('');
      setIncSuccess(`Incidencia guardada con sello ${shortTime} en la ficha del estudiante.`);
    } catch (cause) {
      setIncError(errorText(cause));
    } finally {
      setIncBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={'school-clock-pill' + (active?.courseCode ? ' in-class' : '')}
        title={
          active
            ? `Hora escolar (${DEFAULT_SCHOOL_TIMEZONE}). Bloque ${active.block} (${active.startTime}–${active.endTime}). Clic para registrar incidencia con hora exacta`
            : `Reloj escolar (${DEFAULT_SCHOOL_TIMEZONE}), ${dateText}. Clic para abrir reloj e incidencias.`
        }
        onClick={openClockModal}
      >
        <Clock3 size={14} />
        <span className="school-clock-time">{timeText}</span>
        <span className="school-clock-tz">RD</span>
        {active?.courseCode ? (
          <span className="school-clock-block">
            B{active.block}, {active.courseCode} ({active.minutesLeft}m)
          </span>
        ) : null}
      </button>

      {open && (
        <div
          className="modal-backdrop workflow-fullscreen-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !incBusy) setOpen(false);
          }}
        >
          <section
            className="home-overdue-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="school-clock-modal-title"
          >
            <div className="home-overdue-modal-head">
              <div>
                <p className="eyebrow">Reloj escolar ({DEFAULT_SCHOOL_TIMEZONE})</p>
                <h2 id="school-clock-modal-title">
                  {timeText}, {dateText}
                </h2>
                <p className="muted">
                  {active
                    ? `En clase: Bloque ${active.block} (${active.startTime}–${active.endTime})${
                        active.courseCode ? `, curso ${active.courseCode}` : ''
                      }. Quedan ${active.minutesLeft} min.`
                    : 'Fuera de bloque programado. Todas las incidencias se sellan con la hora exacta oficial de RD.'}
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Cerrar reloj escolar"
                disabled={incBusy}
                onClick={() => setOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            {courses.length > 0 && (
              <form onSubmit={saveIncident} className="overdue-postpone-form">
                <strong>Registrar incidencia en clase (con hora exacta)</strong>
                <div className="rubric-pill-group" role="group" aria-label="Incidencias frecuentes">
                  {INCIDENT_QUICK_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className={'rubric-level-pill' + (incTitle === preset.label ? ' selected' : '')}
                      onClick={() => {
                        setIncTitle(preset.label);
                        setIncKind(preset.kind);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="form-grid">
                  <label>
                    Curso
                    <select
                      value={selectedCourse?.id ?? ''}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        setIncCourseId(nextId);
                        const nextCourse = courses.find((c) => c.id === nextId);
                        setIncStudentId(nextCourse?.students.find((s) => s.active)?.id ?? '');
                      }}
                    >
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code}, {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Estudiante
                    <select
                      value={incStudentId}
                      onChange={(event) => setIncStudentId(event.target.value)}
                    >
                      {activeStudents.length ? (
                        activeStudents.map((s) => (
                          <option key={s.id} value={s.id}>
                            #{s.number}, {s.name}
                          </option>
                        ))
                      ) : (
                        <option value="">Sin estudiantes en este curso</option>
                      )}
                    </select>
                  </label>
                </div>
                <div className="form-grid">
                  <label>
                    Incidencia / motivo
                    <input
                      required
                      maxLength={160}
                      value={incTitle}
                      onChange={(event) => setIncTitle(event.target.value)}
                      placeholder="Ej.: Incidencia de conducta, salida a enfermería…"
                    />
                  </label>
                  <label>
                    Visible para
                    <select
                      value={incVisibility}
                      onChange={(event) =>
                        setIncVisibility(
                          event.target.value as 'docente' | 'padres' | 'direccion' | 'todos',
                        )
                      }
                    >
                      <option value="direccion">Docente y Dirección</option>
                      <option value="docente">Solo docente (privado)</option>
                      <option value="padres">Docente y familia</option>
                      <option value="todos">Todos (familia y Dirección)</option>
                    </select>
                  </label>
                </div>
                <label>
                  Detalle opcional
                  <input
                    maxLength={500}
                    value={incNotes}
                    onChange={(event) => setIncNotes(event.target.value)}
                    placeholder="Qué ocurrió o qué acción se tomó en el momento…"
                  />
                </label>
                {incError && (
                  <div className="notice warning" role="alert">
                    {incError}
                  </div>
                )}
                {incSuccess && (
                  <div className="notice ok" role="status">
                    {incSuccess}
                  </div>
                )}
                <div className="toolbar">
                  <button
                    type="submit"
                    className="button primary"
                    disabled={incBusy || !activeStudents.length}
                  >
                    {incBusy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{' '}
                    Guardar incidencia con hora exacta
                  </button>
                  {active?.courseId && (
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => {
                        setOpen(false);
                        onOpenAttendance(active.courseId!);
                      }}
                    >
                      <CalendarCheck2 size={15} /> Ir a asistencia ({active.courseCode})
                    </button>
                  )}
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      setOpen(false);
                      onOpenTimetable();
                    }}
                  >
                    <Clock3 size={15} /> Mi jornada
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function OnboardingChecklist({
  data,
  go,
  scheduleConfigured,
}: {
  data: Bootstrap;
  go: (view: View, id?: string) => void;
  scheduleConfigured: boolean;
}) {
  const [open, setOpen] = useState(false);
  const profileReady = Boolean(
    data.teacherProfile.fullName.trim() && data.teacherProfile.schoolName.trim(),
  );
  const coursesWithMinerd = data.courses.filter((c) => Boolean(c.educationLevel)).length;
  const coursesReady = data.courses.length > 0 && coursesWithMinerd === data.courses.length;
  const studentsReady = data.courses.some((c) => c.students.length > 0);
  const steps = [
    {
      id: 'profile',
      done: profileReady && scheduleConfigured,
      label: 'Perfil docente y Mi jornada',
      detail: !profileReady
        ? 'Completa tu centro educativo y datos MINERD'
        : !scheduleConfigured
          ? 'Asigna tus bloques en Mi jornada para ver tus clases de hoy'
          : 'Listo',
      action: () => go(profileReady ? 'timetable' : 'teacher-profile'),
    },
    {
      id: 'courses',
      done: coursesReady,
      label: 'Nivel MINERD en tus cursos',
      detail: coursesReady
        ? 'Todos tus cursos tienen nivel configurado'
        : `${coursesWithMinerd}/${data.courses.length} cursos con nivel y escala MINERD`,
      action: () => go('courses'),
    },
    {
      id: 'students',
      done: studentsReady,
      label: 'Cargar lista de estudiantes',
      detail: studentsReady ? 'Matrícula cargada' : 'Añade o importa los estudiantes de tus cursos',
      action: () => go('students-general'),
    },
    {
      id: 'period',
      done: data.plan.status === 'confirmed',
      label: `Revisar período activo (${data.plan.period})`,
      detail:
        data.plan.status === 'confirmed'
          ? 'Período confirmado'
          : 'Confirma fechas y reglas del período cuando estés listo',
      action: () => go('settings'),
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;

  return (
    <section className="home-onboarding-card" aria-label="Primeros pasos de configuración">
      <div className="home-onboarding-head">
        <div>
          <strong>
            Primeros pasos ({doneCount}/{steps.length}):
          </strong>
          <span className="muted">
            {' '}
            Completa tu configuración inicial para aprovechar el horario y las normas MINERD.
          </span>
        </div>
        <button
          type="button"
          className="text-button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? 'Ocultar' : 'Ver guía'}
        </button>
      </div>
      {open && (
        <div className="home-onboarding-list">
          {steps.map((step) => (
            <button
              key={step.id}
              type="button"
              className={'home-onboarding-item' + (step.done ? ' done' : '')}
              onClick={step.action}
            >
              <span className="home-onboarding-check" aria-hidden="true">
                {step.done ? <Check size={13} /> : null}
              </span>
              <div>
                <strong>{step.label}</strong>
                <small>{step.detail}</small>
              </div>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function StudentDirectory({
  courses,
  onOpenCourse,
  onOpenProfile,
  onReload,
}: {
  courses: Course[];
  onOpenCourse: (courseId: string) => void;
  onOpenProfile: (courseId: string, studentId: string) => void;
  onReload: () => void;
}) {
  const [query, setQuery] = useState('');
  const [courseFilter, setCourseFilter] = useState('all');
  const [addOpen, setAddOpen] = useState(false);
  const [newCourseId, setNewCourseId] = useState(() => courses[0]?.id ?? '');
  const [newName, setNewName] = useState('');
  const [newNumber, setNewNumber] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState('');
  const [addSuccess, setAddSuccess] = useState('');

  async function submitQuickStudent(event: React.FormEvent) {
    event.preventDefault();
    const target = courses.find((c) => c.id === newCourseId) ?? courses[0];
    if (!target) return;
    const cleanName = newName.trim();
    if (!cleanName) {
      setAddError('Escribe el nombre completo del estudiante.');
      return;
    }
    const maxNum = target.students.reduce((m, s) => Math.max(m, s.number), 0);
    const parsedNum = newNumber.trim() ? Number(newNumber) : maxNum + 1;
    if (!Number.isInteger(parsedNum) || parsedNum < 1) {
      setAddError('El número de lista debe ser un entero positivo.');
      return;
    }
    setAddBusy(true);
    setAddError('');
    setAddSuccess('');
    try {
      const autoId = `std-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      await apiPost('roster', {
        courseId: target.id,
        rows: [{ externalId: autoId, number: parsedNum, name: cleanName }],
      });
      setNewName('');
      setNewNumber('');
      setAddSuccess(`Se agregó a ${cleanName} (#${parsedNum}) en ${target.code}.`);
      onReload();
    } catch (cause) {
      setAddError(errorText(cause));
    } finally {
      setAddBusy(false);
    }
  }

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
          <p className="eyebrow">Lista general de estudiantes</p>
          <h1>Estudiantes</h1>
          <p className="muted">
            Una identidad por curso. Desde aquí puedes agregar estudiantes, importar listas o abrir
            cada sección.
          </p>
        </div>
        <div className="toolbar">
          {courses.length > 0 && (
            <button
              type="button"
              className="button primary"
              aria-expanded={addOpen}
              onClick={() => {
                setAddOpen((current) => !current);
                setAddError('');
                setAddSuccess('');
                if (!newCourseId && courses[0]) setNewCourseId(courses[0].id);
              }}
            >
              {addOpen ? 'Cerrar formulario' : '+ Añadir estudiante'}
            </button>
          )}
          <button
            type="button"
            className="button secondary"
            onClick={() =>
              document
                .getElementById('roster-workbook-import-anchor')
                ?.scrollIntoView({ behavior: 'smooth' })
            }
          >
            <Download size={15} /> Importar Excel
          </button>
          <span className="pill">{total} activos</span>
        </div>
      </div>
      {addOpen && courses.length > 0 && (
        <section className="panel quick-student-panel">
          <form onSubmit={submitQuickStudent} className="quick-student-form">
            <label>
              Curso
              <select
                value={newCourseId || courses[0]?.id || ''}
                onChange={(event) => setNewCourseId(event.target.value)}
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code}, {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Nombre completo del estudiante
              <input
                required
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Ej.: Pérez Gómez, Ana María"
              />
            </label>
            <label>
              N.º de lista (opcional)
              <input
                type="number"
                min={1}
                value={newNumber}
                onChange={(event) => setNewNumber(event.target.value)}
                placeholder="Automático"
              />
            </label>
            <button type="submit" className="button primary" disabled={addBusy}>
              {addBusy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Guardar
            </button>
          </form>
          <small className="muted">
            El identificador interno se genera automáticamente para mantener estable su historial.
          </small>
          {addError && (
            <div className="notice warning" role="alert">
              {addError}
            </div>
          )}
          {addSuccess && (
            <div className="notice ok" role="status">
              {addSuccess}
            </div>
          )}
        </section>
      )}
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
          <p className="eyebrow">Trazabilidad</p>
          <h1>Historial y respaldo</h1>
          <p className="muted">
            Consulta las operaciones confirmadas y conserva una copia de los datos.
          </p>
        </div>
        <a className="button primary" href={yearUrl('/api/registro?action=export')} download>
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
  plans,
  targetPeriod,
  onSelectPeriod,
  onChange,
}: {
  plan: EvaluationPlan;
  plans: EvaluationPlan[];
  targetPeriod?: string;
  onSelectPeriod: (period: string) => void;
  onChange: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<EvaluationPlan>(() =>
    targetPeriod
      ? {
          ...structuredClone(plan),
          period: targetPeriod,
          status: 'provisional',
          sequence: undefined,
          note: `Copia provisional de ${plan.period}. Define las fechas y revisa las reglas antes de guardar.`,
        }
      : structuredClone(plan),
  );
  const [editing, setEditing] = useState(Boolean(targetPeriod));
  const [planMode, setPlanMode] = useState<'simple' | 'advanced'>('simple');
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
    Math.round(dailyShareTotal * 100) / 100 === 100,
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
      await onChange();
      setSaved('Plan guardado. Los informes se calcularán con estas reglas.');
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
          <p className="eyebrow">PERÍODOS ESCOLARES, P1–P4</p>
          <h1>Configurar períodos, {draft.period}</h1>
          <p className="muted">
            Cambia de período en 1 clic o ajusta sus fechas y reglas de cálculo.
          </p>
        </div>
        <span className={'pill ' + (draft.status === 'confirmed' ? '' : 'provisional')}>
          {draft.status === 'confirmed' ? 'Plan confirmado' : 'Plan provisional'}
        </span>
      </div>
      <div className="period-tabs-bar" role="tablist" aria-label="Períodos P1 a P4">
        {(['P1', 'P2', 'P3', 'P4'] as const).map((periodKey) => {
          const exists = plans.some((item) => item.period === periodKey);
          const active = draft.period === periodKey;
          return (
            <button
              key={periodKey}
              type="button"
              role="tab"
              aria-selected={active}
              className={'period-tab-btn' + (active ? ' active' : '')}
              onClick={() => onSelectPeriod(periodKey)}
            >
              <strong>{periodKey}</strong>
              <small>{exists ? 'Configurado' : 'Crear'}</small>
            </button>
          );
        })}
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
              <p className="eyebrow">Configuración editable</p>
              <h2>Período {draft.period}</h2>
              <p className="muted">
                {planMode === 'simple'
                  ? 'Define las fechas de inicio y cierre del período. Las categorías MINERD ya vienen listas.'
                  : 'Modo avanzado: ajusta pesos por categoría, máximos brutos y distribución diaria.'}
              </p>
            </div>
            <div className="toolbar">
              <div className="mode-switch-tabs" role="tablist" aria-label="Modo del plan">
                <button
                  type="button"
                  role="tab"
                  aria-selected={planMode === 'simple'}
                  className={planMode === 'simple' ? 'active' : ''}
                  onClick={() => setPlanMode('simple')}
                >
                  Modo fácil
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={planMode === 'advanced'}
                  className={planMode === 'advanced' ? 'active' : ''}
                  onClick={() => setPlanMode('advanced')}
                >
                  Modo avanzado
                </button>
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
          </div>
          <div className="form-grid period-fields">
            {planMode === 'advanced' && (
              <label>
                Nombre del período
                <input
                  maxLength={80}
                  required
                  value={draft.period}
                  onChange={(e) => setDraft((d) => ({ ...d, period: e.target.value }))}
                />
              </label>
            )}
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
          {planMode === 'advanced' && (
            <>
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
                        {c.group && <small className="muted cell-note">Se resume en: {c.group}</small>}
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
                                Define porcentajes internos. La suma debe ser 100%. Comportamiento
                                y disciplina son un solo aspecto. La plataforma suma el aporte de
                                las clases impartidas.
                              </p>
                            </div>
                            <div className="daily-allocation-fields">
                              {(
                                [
                                  ['participation', 'Participación'],
                                  ['behavior', 'Comportamiento y disciplina'],
                                ] as const
                              ).map(([key, label]) => {
                                const values = c.dailyWeights ?? {
                                  participation: 0,
                                  behavior: 0,
                                  discipline: 0,
                                };
                                // Conducta = comportamiento + disciplina (planes anteriores los separaban).
                                const pct =
                                  key === 'behavior'
                                    ? values.behavior + values.discipline
                                    : values[key];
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
                                              ...(key === 'behavior' ? { discipline: 0 } : {}),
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
            </>
          )}
          {draft.status === 'confirmed' &&
            (Math.round(total * 100) / 100 !== 100 ||
              draft.categories.some((c) => c.dailyMax === null && c.expectedRaw === null) ||
              !dailyWeightsValid) && (
              <div className="notice warning">
                Para confirmar, las categorías deben sumar 100 puntos, las actividades deben tener
                su máximo bruto y la distribución diaria debe sumar 100%.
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
                        {c.group && <small className="muted cell-note">Se resume en: {c.group}</small>}
                      </td>
                      <td>
                        {c.weight} puntos
                        {c.key === 'participation' && c.dailyWeights && (
                          <small>
                            {c.dailyWeights.participation}% participación y{' '}
                            {c.dailyWeights.behavior + c.dailyWeights.discipline}% comportamiento y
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
