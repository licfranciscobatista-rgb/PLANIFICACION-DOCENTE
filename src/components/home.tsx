'use client';

import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpenCheck,
  CalendarCheck2,
  Clock3,
  ClipboardList,
  GraduationCap,
  ShieldCheck,
  UsersRound,
} from 'lucide-react';
import type { Bootstrap, Course, HomeScheduleOverview, TeacherTimetable } from '@/lib/model';
import { formatDate, useRemote } from '@/lib/client';
import { getEducationLevelSpec } from '@/lib/minerd';
import { yearEnded, type NearPassingStudent } from '@/lib/recovery';
import EarlyWarningPanel from './early-warning';
import NearPassingPanel from './near-passing';
import OverdueActivitiesPanel from './overdue-activities';
import OnboardingChecklist from './onboarding-checklist';
import type { View } from './app-views';
import { plural } from '@/lib/plural';

export default function Home({
  data,
  course,
  go,
  onGradeActivity,
  onOpenStudent,
  onReload,
}: {
  data: Bootstrap;
  course: Course;
  go: (v: View, id?: string) => void;
  onGradeActivity: (activityId: string, courseId: string) => void;
  onOpenStudent: (courseId: string, studentId: string) => void;
  onReload: () => Promise<void>;
}) {
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');
  const overview = useRemote<HomeScheduleOverview>('home-schedule-overview');
  // Las notas finales se calculan cuando el año ya terminó en algún curso que sigue abierto.
  const finalsReady = data.courses.some(
    ({ closedPeriods = [] }) =>
      !closedPeriods.includes('ANUAL') && yearEnded(closedPeriods, data.plans, data.today),
  );
  const decisions = useRemote<NearPassingStudent[]>(
    'pending-final-decisions',
    {},
    finalsReady,
    undefined,
    true,
  );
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
            {scheduleConfigured
              ? `Mi jornada del ${weekdayLabel}`
              : 'Un nuevo día, todo en su lugar'}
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
                <article className={`home-dayboard-item home-dayboard-${status}`} key={entry.id}>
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
      <NearPassingPanel
        students={decisions.data ?? []}
        showCourse
        visible={4}
        onDecided={(changed) => (changed ? decisions.refresh() : undefined)}
        onOpenStudent={onOpenStudent}
      />
      <OverdueActivitiesPanel data={data} onGradeActivity={onGradeActivity} onReload={onReload} />
      <EarlyWarningPanel
        today={data.today}
        onOpenStudent={onOpenStudent}
        onOpenRegister={(id) => go('attendance-summary', id)}
        onOpenObservations={() => go('observations')}
      />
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
                <span className="course-student-count">
                  {plural(c.students.length, 'estudiante')}
                </span>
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
                <button type="button" className="button primary" onClick={() => go('grades', c.id)}>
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
