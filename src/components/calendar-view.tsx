'use client';

import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock3, Download } from 'lucide-react';
import { useRemote } from '@/lib/client';
import { activityCategoryLabel, activityDateLabel } from '@/lib/activity-labels';
import { buildTeacherCalendar } from '@/lib/ical';
import type { Activity, Course, EvaluationPlan, TeacherTimetable } from '@/lib/model';

const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const SHORT_WEEKDAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** Fechas como texto AAAA-MM-DD, calculadas en UTC para que no cambien con la zona horaria. */
function toDate(value: string) {
  return new Date(`${value}T12:00:00Z`);
}
function toKey(date: Date) {
  return date.toISOString().slice(0, 10);
}
function addDays(value: string, days: number) {
  const date = toDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return toKey(date);
}
function weekday(value: string) {
  return toDate(value).getUTCDay() || 7;
}
function mondayOf(value: string) {
  return addDays(value, 1 - weekday(value));
}
function monthGrid(value: string) {
  const first = `${value.slice(0, 7)}-01`;
  const start = mondayOf(first);
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

export default function CalendarPanel({
  courses,
  activities,
  plans,
  today,
  onOpenCourse,
}: {
  courses: Course[];
  activities: Activity[];
  plans: EvaluationPlan[];
  today: string;
  onOpenCourse: (courseId: string, target: 'attendance' | 'grades') => void;
}) {
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');
  const [mode, setMode] = useState<'week' | 'month'>('week');
  const [anchor, setAnchor] = useState(today);
  const [courseId, setCourseId] = useState('all');

  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses]);
  const courseIndex = (id: string) => Math.max(0, courses.findIndex((course) => course.id === id));
  const visibleActivities = useMemo(
    () =>
      activities.filter(
        (activity) =>
          /^\d{4}-\d{2}-\d{2}/.test(activity.date) &&
          (courseId === 'all' || activity.courseId === courseId),
      ),
    [activities, courseId],
  );
  const activitiesByDate = useMemo(() => {
    const map = new Map<string, Activity[]>();
    for (const activity of visibleActivities) {
      const key = activity.date.slice(0, 10);
      map.set(key, [...(map.get(key) ?? []), activity]);
    }
    return map;
  }, [visibleActivities]);
  const periodMarks = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const plan of plans) {
      if (plan.startDate) map.set(plan.startDate, [...(map.get(plan.startDate) ?? []), `Inicio ${plan.period}`]);
      if (plan.endDate) map.set(plan.endDate, [...(map.get(plan.endDate) ?? []), `Cierre ${plan.period}`]);
    }
    return map;
  }, [plans]);

  const entries = (timetable.data?.entries ?? []).filter(
    (entry) => courseId === 'all' || entry.courseId === courseId,
  );
  const blocks = useMemo(() => {
    const times = timetable.data?.blockTimes ?? [];
    const numbers = new Set<number>([
      ...times.map((time) => time.block),
      ...(timetable.data?.entries ?? []).map((entry) => entry.block),
    ]);
    return [...numbers]
      .sort((a, b) => a - b)
      .map((block) => {
        const time = times.find((item) => item.block === block);
        const entry = (timetable.data?.entries ?? []).find((item) => item.block === block);
        return {
          block,
          start: time?.startTime ?? entry?.startTime ?? '',
          end: time?.endTime ?? entry?.endTime ?? '',
        };
      });
  }, [timetable.data]);

  const weekStart = mondayOf(anchor);
  const weekDays = Array.from({ length: 5 }, (_, index) => addDays(weekStart, index));
  const grid = monthGrid(anchor);
  const anchorMonth = anchor.slice(0, 7);
  const upcoming = visibleActivities
    .filter((activity) => activity.date.slice(0, 10) >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 6);
  const activePlan =
    plans.find((plan) => plan.startDate <= today && today <= plan.endDate) ?? plans[0] ?? null;
  const periodActivities = activePlan
    ? visibleActivities.filter((activity) => activity.period === activePlan.period)
    : [];
  const periodDone = periodActivities.filter((activity) => activity.date.slice(0, 10) < today);
  const periodProgress =
    activePlan && activePlan.startDate && activePlan.endDate
      ? Math.min(
          100,
          Math.max(
            0,
            ((toDate(today).getTime() - toDate(activePlan.startDate).getTime()) /
              Math.max(1, toDate(activePlan.endDate).getTime() - toDate(activePlan.startDate).getTime())) *
              100,
          ),
        )
      : null;

  const move = (direction: -1 | 1) => {
    if (mode === 'week') setAnchor(addDays(anchor, direction * 7));
    else {
      const date = toDate(`${anchor.slice(0, 7)}-01`);
      date.setUTCMonth(date.getUTCMonth() + direction);
      setAnchor(toKey(date));
    }
  };
  const title =
    mode === 'week'
      ? `Semana del ${Number(weekDays[0]!.slice(8))} de ${MONTHS[Number(weekDays[0]!.slice(5, 7)) - 1]} al ${Number(weekDays[4]!.slice(8))} de ${MONTHS[Number(weekDays[4]!.slice(5, 7)) - 1]}`
      : `${MONTHS[Number(anchor.slice(5, 7)) - 1]} de ${anchor.slice(0, 4)}`;

  const [exportNote, setExportNote] = useState('');
  const exportCalendar = () => {
    const chosen = courseId === 'all' ? courses : courses.filter((course) => course.id === courseId);
    const { text, events } = buildTeacherCalendar({
      courses: chosen,
      activities,
      plans,
      timetable: timetable.data ?? null,
      today,
    });
    if (!events) {
      setExportNote('No hay clases ni actividades con fecha para exportar.');
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `calendario-${courseId === 'all' ? 'todos' : (chosen[0]?.code || 'curso').replace(/[^A-Za-z0-9-]+/g, '-')}.ics`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportNote(`Descargado con ${events} ${events === 1 ? 'evento' : 'eventos'}. Ábrelo o impórtalo en Google Calendar, Outlook o el calendario del celular.`);
  };

  const activityChip = (activity: Activity) => (
    <button
      type="button"
      key={activity.id}
      className={`calendar-activity calendar-tone-${courseIndex(activity.courseId) % 6}`}
      title={`${activity.title}, ${activityCategoryLabel(activity.category)}`}
      onClick={() => onOpenCourse(activity.courseId, 'grades')}
    >
      <strong>{courseById.get(activity.courseId)?.code}</strong> {activity.title}
    </button>
  );

  return (
    <div className="calendar-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Calendario</h1>
          <p className="muted">Tu horario de clases y las actividades con fecha, por semana o por mes.</p>
        </div>
        <div className="screen-filters">
          <label>
            Curso
            <select value={courseId} onChange={(event) => setCourseId(event.target.value)}>
              <option value="all">Todos los cursos</option>
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.code}, {course.name}
                </option>
              ))}
            </select>
          </label>
          <div className="screen-segmented" role="group" aria-label="Vista del calendario">
            <button
              type="button"
              aria-pressed={mode === 'week'}
              onClick={() => setMode('week')}
            >
              Semana
            </button>
            <button
              type="button"
              aria-pressed={mode === 'month'}
              onClick={() => setMode('month')}
            >
              Mes
            </button>
          </div>
          <button
            type="button"
            className="button secondary"
            onClick={exportCalendar}
            disabled={timetable.loading}
          >
            <Download size={16} aria-hidden="true" /> Descargar calendario
          </button>
        </div>
      </div>
      {exportNote && (
        <p className="notice" role="status">
          {exportNote}
        </p>
      )}

      <div className="calendar-layout">
        <section className="panel calendar-main" aria-label={title}>
          <div className="calendar-toolbar">
            <h2>{title}</h2>
            <div className="calendar-nav">
              <button type="button" className="icon-button" aria-label="Anterior" onClick={() => move(-1)}>
                <ChevronLeft size={18} />
              </button>
              <button type="button" className="button secondary" onClick={() => setAnchor(today)}>
                Hoy
              </button>
              <button type="button" className="icon-button" aria-label="Siguiente" onClick={() => move(1)}>
                <ChevronRight size={18} />
              </button>
            </div>
          </div>

          {mode === 'week' ? (
            <div
              className="calendar-week-scroll"
              tabIndex={0}
              role="region"
              aria-label={`Vista semanal · ${title}`}
            >
              <table className="calendar-week">
                <thead>
                  <tr>
                    <th scope="col">Bloque</th>
                    {weekDays.map((day, index) => (
                      <th
                        scope="col"
                        key={day}
                        className={day === today ? 'calendar-today' : undefined}
                      >
                        {WEEKDAYS[index]} {Number(day.slice(8))}
                        {periodMarks.get(day)?.map((mark) => (
                          <small key={mark} className="calendar-period-mark">
                            {mark}
                          </small>
                        ))}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {blocks.length ? (
                    blocks.map((block) => (
                      <tr key={block.block}>
                        <th scope="row">
                          <span>Bloque {block.block}</span>
                          {block.start && (
                            <small>
                              <Clock3 size={11} aria-hidden="true" /> {block.start}–{block.end}
                            </small>
                          )}
                        </th>
                        {weekDays.map((day, index) => {
                          const classes = entries.filter(
                            (entry) => entry.weekday === index + 1 && entry.block === block.block,
                          );
                          const dayActivities = (activitiesByDate.get(day) ?? []).filter(
                            (activity) => activity.block === block.block,
                          );
                          return (
                            <td key={day} className={day === today ? 'calendar-today' : undefined}>
                              {classes.map((entry) => {
                                const course = courseById.get(entry.courseId);
                                return (
                                  <button
                                    type="button"
                                    key={entry.id}
                                    className={`calendar-class calendar-tone-${courseIndex(entry.courseId) % 6}`}
                                    onClick={() => onOpenCourse(entry.courseId, 'attendance')}
                                  >
                                    <strong>{course?.code ?? 'Curso'}</strong>
                                    <small>{course?.subject || course?.name}</small>
                                  </button>
                                );
                              })}
                              {dayActivities.map(activityChip)}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6} className="muted">
                        Carga tu horario en Docente › Mi jornada para ver tus clases aquí.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {weekDays.some((day) => (activitiesByDate.get(day) ?? []).some((a) => !blocks.some((b) => b.block === a.block))) && (
                <div className="calendar-unplaced">
                  <strong>Otras actividades de la semana</strong>
                  <div>
                    {weekDays.flatMap((day) =>
                      (activitiesByDate.get(day) ?? [])
                        .filter((activity) => !blocks.some((block) => block.block === activity.block))
                        .map(activityChip),
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="calendar-month" role="grid" aria-label={title}>
              {SHORT_WEEKDAYS.map((day) => (
                <div key={day} className="calendar-month-head" role="columnheader">
                  {day}
                </div>
              ))}
              {grid.map((day) => {
                const dayActivities = activitiesByDate.get(day) ?? [];
                return (
                  <div
                    key={day}
                    role="gridcell"
                    className={
                      'calendar-day' +
                      (day.slice(0, 7) !== anchorMonth ? ' calendar-day-outside' : '') +
                      (day === today ? ' calendar-today' : '')
                    }
                  >
                    <span className="calendar-day-number">{Number(day.slice(8))}</span>
                    {periodMarks.get(day)?.map((mark) => (
                      <small key={mark} className="calendar-period-mark">
                        {mark}
                      </small>
                    ))}
                    {dayActivities.slice(0, 3).map(activityChip)}
                    {dayActivities.length > 3 && (
                      <small className="calendar-more">+{dayActivities.length - 3} más</small>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <aside className="calendar-side">
          <section className="panel calendar-side-card" aria-labelledby="calendar-next">
            <h2 id="calendar-next">Próximas actividades</h2>
            {upcoming.length ? (
              <ul>
                {upcoming.map((activity) => (
                  <li key={activity.id}>
                    <button
                      type="button"
                      className="stats-list-button"
                      onClick={() => onOpenCourse(activity.courseId, 'grades')}
                    >
                      <span>
                        <strong>{activity.title}</strong>
                        <small>
                          {courseById.get(activity.courseId)?.code}, {activityDateLabel(activity.date)}
                        </small>
                      </span>
                      <span className="screen-chip">{activity.period}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">No hay actividades con fecha próxima.</p>
            )}
          </section>
          {activePlan && (
            <section className="panel calendar-side-card" aria-labelledby="calendar-period">
              <h2 id="calendar-period">Avance de {activePlan.period}</h2>
              <p className="muted">
                Del {activityDateLabel(activePlan.startDate)} al {activityDateLabel(activePlan.endDate)}
              </p>
              {periodProgress !== null && (
                <div className="screen-progress">
                  <div>
                    <span>Tiempo transcurrido</span>
                    <strong>{Math.round(periodProgress)}%</strong>
                  </div>
                  <span className="stats-bar-track" aria-hidden="true">
                    <span style={{ width: `${periodProgress}%` }} />
                  </span>
                </div>
              )}
              <div className="screen-progress">
                <div>
                  <span>Actividades con fecha cumplida</span>
                  <strong>
                    {periodDone.length} de {periodActivities.length}
                  </strong>
                </div>
                <span className="stats-bar-track" aria-hidden="true">
                  <span
                    style={{
                      width: `${periodActivities.length ? (periodDone.length / periodActivities.length) * 100 : 0}%`,
                    }}
                  />
                </span>
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
