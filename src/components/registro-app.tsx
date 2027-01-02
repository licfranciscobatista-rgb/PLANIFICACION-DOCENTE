'use client';
import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { createAuthClient } from '@neon/auth/next';
import { LoaderCircle, ShieldCheck, BadgeCheck } from 'lucide-react';
import type { Bootstrap, EvaluationPlan } from '@/lib/model';
import { apiPost, errorText, formatDate, useRemote } from '@/lib/client';
import { forgetLocalWork, pendingBeforeSignOut, startOutbox } from '@/lib/capture-queue';
import { keepPage, startOfflineCopy } from '@/lib/offline-copy';
import { formatMoment } from '@/lib/school-clock';
import ScreenBoundary from './screen-boundary';
import { useSchoolDay } from './use-school-day';
import { AttendancePanel, AttendanceSummaryPanel, GradesPanel } from './captures';
import TeacherLedgerPanel from './ledger';
import StudentPanel, { RosterWorkbookImportPanel } from './students';
import { ActivityWorkspace } from './activity-workspace';
import { isActivityEvaluationReady } from '@/lib/evaluation-readiness';
import { defaultEvaluationProfile, quickCaptureEnabled } from '@/lib/evaluation-profile';
import { defaultProfileForLevel } from '@/lib/minerd';
import { EvaluationProfileContext } from './evaluation-profile-context';
import { EvaluationProfilePanel } from './evaluation-profile-panel';
import { SpecificCompetenciesPanel } from './specific-competencies-panel';
import CourseTabs from './course-tabs';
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
import ResourceLibrary from './resource-library';
import ImportWizard from './import-wizard';
import ParticipationCards from './participation-cards';
import Sidebar from './sidebar';
import SyncStatus from './sync-status';
import TopBar from './topbar';
import type { ActivitySection, View } from './app-views';
import HistoryPanel from './history';
import Home from './home';
import StudentDirectory from './student-directory';
import PlanPanel from './plan-panel';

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

/** Lo que un docente sin cursos puede abrir: crear o recibir el primero y sus propios datos. */
const WITHOUT_COURSES: View[] = [
  'account',
  'courses',
  'course-advanced',
  'teacher-profile',
  'preferences',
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
  /** El que se eligió en Actividades. Mientras no se elija ninguno, el período activo. */
  const [chosenPeriod, setChosenPeriod] = useState<string | null>(null);
  const [activitySection, setActivitySection] = useState<ActivitySection>('all');
  const [activityEntryInitialized, setActivityEntryInitialized] = useState(
    initialView !== 'activities',
  );
  const [planTargetPeriod, setPlanTargetPeriod] = useState('');
  const [registerDate, setRegisterDate] = useState('');
  const [registerBlock, setRegisterBlock] = useState(1);
  const today = useSchoolDay(boot.data?.today, boot.seenAt);
  const data = useMemo(
    () => boot.data && { ...boot.data, today: today ?? boot.data.today },
    [boot.data, today],
  );
  const course = data?.courses.find((c) => c.id === courseId) || data?.courses[0];
  const activityPeriod = chosenPeriod ?? data?.plan.period ?? 'P2';
  // Pone al día los datos sin desmontar la pantalla: siguen a la vista el aviso de lo guardado, el
  // lugar de la página y lo que esté abierto.
  const refresh = () => boot.refresh().catch(() => boot.reload());
  const account = accountId || 'demo';
  useEffect(() => startOutbox(account), [account]);
  useEffect(() => void startOfflineCopy(account).catch(() => undefined), [account]);
  // Con los datos ya en pantalla, esta página queda lista para abrir otra vez sin internet.
  const loaded = Boolean(boot.data) && !boot.offline;
  useEffect(() => {
    if (loaded) void keepPage(account).catch(() => undefined);
  }, [loaded, account]);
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
    await forgetLocalWork();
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
  useEffect(() => {
    if (data?.courses.length === 0 && !WITHOUT_COURSES.includes(view)) setView('courses');
  }, [data?.courses.length, view]);
  useEffect(() => {
    if (view !== 'activities' || !data || activityEntryInitialized) return;
    setActivitySection('all');
    setActivityEntryInitialized(true);
  }, [view, data, activityEntryInitialized]);
  function go(v: View, id?: string) {
    if (id) setCourseId(id);
    setReportStudentId('');
    setView(v);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function openStudentProfile(targetCourseId: string, studentId: string) {
    setProfileReturnView(view === 'students' ? 'students' : 'students-general');
    setProfileStudentId(studentId);
    go('student-profile', targetCourseId);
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
    setChosenPeriod(target.period);
    setActivitySection('all');
    setActivityEntryInitialized(true);
    go('activities', id);
  }
  async function activatePeriod(period: string) {
    setPeriodBusy(true);
    setPeriodError('');
    try {
      await apiPost<EvaluationPlan>('activate-plan', { period });
      setChosenPeriod(null);
      await refresh();
    } catch (e) {
      setPeriodError(errorText(e));
    } finally {
      setPeriodBusy(false);
    }
  }
  function selectActivityPeriod(period: string) {
    setChosenPeriod(period);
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
    setChosenPeriod(null);
    setActivitySection('all');
    setActivityEntryInitialized(true);
    go('activities', courseScope);
  }
  function openActivitySection(section: ActivitySection) {
    // Al entrar desde otra pantalla se trabaja en el período activo; entre sus secciones, en el elegido.
    if (view !== 'activities') setChosenPeriod(null);
    setActivityCourseScopeId(null);
    setActivitySection(section);
    setActivityEntryInitialized(true);
    go('activities');
  }
  const open = (target: View, section?: ActivitySection) =>
    section ? openActivitySection(section) : go(target);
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
        <Sidebar
          view={view}
          section={activitySection}
          usesRubrics={profileConfig.grading.methods.includes('rubric')}
          isAdmin={Boolean(data?.isAdmin)}
          demo={demo}
          teacherName={data?.teacherProfile.fullName || teacherName}
          onOpen={open}
          onSignOut={() => void signOut()}
        />
        <div className="app-main">
          <TopBar
            view={view}
            section={activitySection}
            courses={data?.courses ?? []}
            activeCourseId={course?.id ?? ''}
            activePeriod={data?.plan.period ?? 'P1'}
            schoolYear={
              data?.teacherProfile.schoolYear ?? data?.evaluationProfile.schoolYear ?? '2026-2027'
            }
            demo={demo}
            onOpen={open}
            onOpenCourse={go}
            onSelectCourse={(id) => {
              setCourseId(id);
              if (view === 'home' || view === 'courses') go('grades', id);
            }}
            onOpenStudent={openStudentProfile}
          />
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
            {boot.offline && data && (
              <div className="notice warning offline-copy" role="status">
                El servidor no responde. Ves lo último que se consultó en este equipo, el{' '}
                {formatMoment(boot.seenAt)}. Puedes pasar lista y calificar: se enviará cuando
                vuelva.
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
                  <CourseTabs
                    courses={data.courses}
                    selectedId={course.id}
                    onSelect={setCourseId}
                  />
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
            ) : data && (course || WITHOUT_COURSES.includes(view)) ? (
              <ScreenBoundary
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
                    onOpenStudent={openStudentProfile}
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
                    onOpenClosing={() => go('course-advanced', course.id)}
                    onOpenStudent={openStudentProfile}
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
                    onOpenClosing={() => go('course-advanced')}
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
                    onOpenClosing={() => go('course-advanced')}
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
                    onOpenClosing={() => go('course-advanced')}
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
                    today={data.today}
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
                {view === 'history' && (
                  <HistoryPanel
                    onRestored={refresh}
                    years={data.schoolYears ?? []}
                    emptyYear={
                      data.courses.length || data.archivedCourses?.length
                        ? null
                        : data.teacherProfile.schoolYear
                    }
                  />
                )}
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
                {view === 'accounts' && data.isAdmin && (
                  <AccountsAdmin today={data.today} onChange={refresh} />
                )}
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
                    onOpenClosing={() => go('course-advanced')}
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
                        setChosenPeriod(target);
                        go('activities');
                      }
                    }}
                  />
                )}
              </ScreenBoundary>
            ) : null}
          </main>
          <footer className="app-footer">
            <span>Registro docente</span>
            <span>Los guardados se confirman con un comprobante.</span>
          </footer>
        </div>
        <SyncStatus onSent={refresh} />
      </div>
    </EvaluationProfileContext.Provider>
  );
}
