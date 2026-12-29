'use client';

import { useMemo, useState } from 'react';
import { CalendarClock, ClipboardCheck, Hourglass, Search, TriangleAlert } from 'lucide-react';
import { activityCategoryLabel, activityDateLabel } from '@/lib/activity-labels';
import type { Activity, Course } from '@/lib/model';
import { plural } from '@/lib/plural';

type Column = 'prepare' | 'scheduled' | 'grading' | 'done';
const COLUMNS: { id: Column; label: string; hint: string }[] = [
  { id: 'prepare', label: 'Por preparar', hint: 'Falta configurar cómo se evalúa' },
  { id: 'scheduled', label: 'Programadas', hint: 'Listas, con fecha por llegar' },
  { id: 'grading', label: 'Por calificar', hint: 'Ya se aplicaron o tienen notas a medias' },
  { id: 'done', label: 'Completadas', hint: 'Todo el curso tiene nota' },
];
const PERIODS = ['P1', 'P2', 'P3', 'P4'];

function columnOf(activity: Activity, students: number, today: string): Column {
  const graded = activity.gradedCount ?? 0;
  if (students > 0 && graded >= students) return 'done';
  if (activity.evaluationConfigured === false) return 'prepare';
  if (graded === 0 && activity.date.slice(0, 10) > today) return 'scheduled';
  return 'grading';
}

export default function ActivityBoard({
  courses,
  activities,
  activePeriod,
  today,
  onOpenCourse,
  onOpenActivities,
}: {
  courses: Course[];
  activities: Activity[];
  activePeriod: string;
  today: string;
  onOpenCourse: (courseId: string) => void;
  onOpenActivities: () => void;
}) {
  const [courseId, setCourseId] = useState('all');
  const [period, setPeriod] = useState(PERIODS.includes(activePeriod) ? activePeriod : 'all');
  const [search, setSearch] = useState('');

  const activeStudents = useMemo(
    () =>
      new Map(
        courses.map((course) => [
          course.id,
          course.students.filter((student) => student.active).length,
        ]),
      ),
    [courses],
  );
  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses]);
  const inWeek = (date: string) => date >= today && date <= addDays(today, 7);

  const items = useMemo(() => {
    const query = search.trim().toLowerCase();
    return activities
      .filter(
        (activity) =>
          (courseId === 'all' || activity.courseId === courseId) &&
          (period === 'all' || activity.period === period) &&
          (!query || activity.title.toLowerCase().includes(query)),
      )
      .map((activity) => {
        const students = activeStudents.get(activity.courseId) ?? 0;
        const column = columnOf(activity, students, today);
        const graded = Math.min(activity.gradedCount ?? 0, students);
        return {
          activity,
          column,
          students,
          graded,
          overdue: column === 'grading' && activity.date.slice(0, 10) < today,
        };
      })
      .sort((a, b) => a.activity.date.localeCompare(b.activity.date));
  }, [activities, courseId, period, search, activeStudents, today]);

  const summary = useMemo(() => {
    const evaluable = items.filter((item) => item.column !== 'prepare');
    const expected = evaluable.reduce((sum, item) => sum + item.students, 0);
    const graded = evaluable.reduce((sum, item) => sum + item.graded, 0);
    return {
      rate: expected ? Math.round((graded / expected) * 1000) / 10 : null,
      graded,
      expected,
      toGrade: items.filter((item) => item.column === 'grading').length,
      overdue: items.filter((item) => item.overdue).length,
      week: items.filter(
        (item) => item.column !== 'done' && inWeek(item.activity.date.slice(0, 10)),
      ).length,
    };
    // inWeek solo depende de today, que ya está en items.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  return (
    <div className="board-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Tablero de actividades</h1>
          <p className="muted">
            Cada actividad aparece en la columna que le toca según su configuración, su fecha y
            cuántas notas tiene.
          </p>
        </div>
        <div className="screen-filters">
          <label className="screen-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={search}
              placeholder="Buscar actividad"
              aria-label="Buscar actividad"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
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
          <label>
            Período
            <select value={period} onChange={(event) => setPeriod(event.target.value)}>
              <option value="all">Todos</option>
              {PERIODS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <section className="screen-kpis" aria-label="Control de entregas">
        <article className="screen-kpi">
          <span className="screen-kpi-icon" aria-hidden="true">
            <ClipboardCheck size={18} />
          </span>
          <span>Notas registradas</span>
          <strong>{summary.rate === null ? '—' : `${summary.rate}%`}</strong>
          <small>
            {summary.graded} de {plural(summary.expected, 'nota esperada', 'notas esperadas')}
          </small>
          {summary.rate !== null && (
            <span className="stats-bar-track" aria-hidden="true">
              <span style={{ width: `${summary.rate}%` }} />
            </span>
          )}
        </article>
        <article className="screen-kpi">
          <span className="screen-kpi-icon" aria-hidden="true">
            <Hourglass size={18} />
          </span>
          <span>Por calificar</span>
          <strong>{summary.toGrade}</strong>
          <small>Actividades aplicadas sin todas sus notas</small>
        </article>
        <article className="screen-kpi">
          <span className="screen-kpi-icon screen-kpi-icon-warn" aria-hidden="true">
            <TriangleAlert size={18} />
          </span>
          <span>Atrasadas</span>
          <strong>{summary.overdue}</strong>
          <small>Con fecha pasada y notas pendientes</small>
        </article>
        <article className="screen-kpi">
          <span className="screen-kpi-icon" aria-hidden="true">
            <CalendarClock size={18} />
          </span>
          <span>Próximos 7 días</span>
          <strong>{summary.week}</strong>
          <small>Actividades con fecha esta semana</small>
        </article>
      </section>

      <div className="board-columns">
        {COLUMNS.map((column) => {
          const columnItems = items.filter((item) => item.column === column.id);
          return (
            <section
              key={column.id}
              className={`board-column board-column-${column.id}`}
              aria-labelledby={`board-${column.id}`}
            >
              <header>
                <h2 id={`board-${column.id}`}>
                  {column.label} <span className="screen-chip">{columnItems.length}</span>
                </h2>
                <small>{column.hint}</small>
              </header>
              <ul>
                {columnItems.map(({ activity, students, graded, overdue }) => (
                  <li key={activity.id} className="board-card">
                    <div className="board-card-tags">
                      <span className="screen-chip">{courseById.get(activity.courseId)?.code}</span>
                      <span className="screen-chip screen-chip-soft">
                        {activityCategoryLabel(activity.category)}
                      </span>
                      {overdue && <span className="screen-chip screen-chip-danger">Atrasada</span>}
                    </div>
                    <strong>{activity.title}</strong>
                    <small>
                      {activityDateLabel(activity.date)}, {activity.period},{' '}
                      {plural(activity.maxPoints, 'punto')}
                    </small>
                    {column.id !== 'prepare' && students > 0 && (
                      <div className="screen-progress">
                        <div>
                          <span>Notas</span>
                          <strong>
                            {graded}/{students}
                          </strong>
                        </div>
                        <span className="stats-bar-track" aria-hidden="true">
                          <span style={{ width: `${(graded / students) * 100}%` }} />
                        </span>
                      </div>
                    )}
                    <div className="board-card-actions">
                      {column.id === 'prepare' ? (
                        <button type="button" className="button secondary" onClick={onOpenActivities}>
                          Configurar
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={column.id === 'grading' ? 'button primary' : 'button secondary'}
                          onClick={() => onOpenCourse(activity.courseId)}
                        >
                          {column.id === 'done' ? 'Revisar notas' : 'Calificar'}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
                {!columnItems.length && <li className="board-empty">Sin actividades aquí.</li>}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function addDays(value: string, days: number) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
