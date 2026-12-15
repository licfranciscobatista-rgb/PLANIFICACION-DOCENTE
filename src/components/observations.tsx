'use client';

import { useMemo, useState } from 'react';
import { CheckCircle2, Plus, RotateCcw } from 'lucide-react';
import { apiPost, errorText, useRemote } from '@/lib/client';
import { activityDateLabel } from '@/lib/activity-labels';
import type {
  Course,
  FollowupKind,
  FollowupVisibility,
  StudentFollowup,
  StudentFollowupInput,
} from '@/lib/model';
import { FOLLOWUP_KIND_LABELS, FOLLOWUP_VISIBILITY_LABELS } from '@/lib/student-profile';

const KINDS = Object.keys(FOLLOWUP_KIND_LABELS) as FollowupKind[];
const VISIBILITIES = Object.keys(FOLLOWUP_VISIBILITY_LABELS) as FollowupVisibility[];

export default function ObservationsPanel({
  courses,
  activePeriod,
  today,
  onOpenStudent,
}: {
  courses: Course[];
  activePeriod: string;
  today: string;
  onOpenStudent: (courseId: string, studentId: string) => void;
}) {
  const remote = useRemote<StudentFollowup[]>('all-followups');
  const [courseId, setCourseId] = useState('all');
  const [kind, setKind] = useState<'all' | FollowupKind>('all');
  const [status, setStatus] = useState<'all' | 'open' | 'resolved'>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstCourse = courses[0];
  const [draft, setDraft] = useState<StudentFollowupInput>({
    courseId: firstCourse?.id ?? '',
    studentId: firstCourse?.students.find((student) => student.active)?.id ?? '',
    period: activePeriod,
    entryDate: today,
    kind: 'nota_docente',
    visibility: 'docente',
    title: '',
    notes: '',
  });

  const students = useMemo(() => {
    const map = new Map<string, { name: string; code: string }>();
    for (const course of courses)
      for (const student of course.students)
        map.set(student.id, { name: student.name, code: course.code });
    return map;
  }, [courses]);
  const all = remote.data ?? [];
  const items = all.filter(
    (item) =>
      (courseId === 'all' || item.courseId === courseId) &&
      (kind === 'all' || item.kind === kind) &&
      (status === 'all' || (status === 'resolved' ? item.resolved : !item.resolved)),
  );
  const counts = KINDS.map((key) => ({
    key,
    label: FOLLOWUP_KIND_LABELS[key],
    count: all.filter(
      (item) => item.kind === key && (courseId === 'all' || item.courseId === courseId),
    ).length,
  }));
  const draftCourse = courses.find((course) => course.id === draft.courseId);

  async function save(input: StudentFollowupInput) {
    setBusy(true);
    setError(null);
    try {
      await apiPost<StudentFollowup>('save-student-followup', input);
      await remote.refresh();
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="observations-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Observaciones y anotaciones</h1>
          <p className="muted">
            La bitácora de todos tus estudiantes en una línea de tiempo. Cada anotación sigue
            guardada en el perfil del estudiante.
          </p>
        </div>
        <button type="button" className="button primary" onClick={() => setFormOpen(!formOpen)}>
          <Plus size={16} aria-hidden="true" /> Nueva anotación
        </button>
      </div>

      <div className="screen-tabs" role="group" aria-label="Filtrar por tipo">
        <button type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>
          Todas
        </button>
        {KINDS.map((key) => (
          <button key={key} type="button" aria-pressed={kind === key} onClick={() => setKind(key)}>
            {FOLLOWUP_KIND_LABELS[key]}
          </button>
        ))}
      </div>

      {error && (
        <p className="screen-error" role="alert">
          {error}
        </p>
      )}

      {formOpen && (
        <form
          className="panel screen-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await save(draft)) {
              setDraft({ ...draft, title: '', notes: '' });
              setFormOpen(false);
            }
          }}
        >
          <h2>Nueva anotación</h2>
          <div className="screen-form-grid">
            <label>
              Curso
              <select
                value={draft.courseId}
                onChange={(event) => {
                  const course = courses.find((item) => item.id === event.target.value);
                  setDraft({
                    ...draft,
                    courseId: event.target.value,
                    studentId: course?.students.find((student) => student.active)?.id ?? '',
                  });
                }}
              >
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.code}, {course.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Estudiante
              <select
                value={draft.studentId}
                onChange={(event) => setDraft({ ...draft, studentId: event.target.value })}
              >
                {draftCourse?.students
                  .filter((student) => student.active)
                  .map((student) => (
                    <option key={student.id} value={student.id}>
                      {student.number}. {student.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Fecha
              <input
                type="date"
                value={draft.entryDate}
                max={today}
                onChange={(event) => setDraft({ ...draft, entryDate: event.target.value })}
              />
            </label>
            <label>
              Tipo
              <select
                value={draft.kind}
                onChange={(event) => setDraft({ ...draft, kind: event.target.value as FollowupKind })}
              >
                {KINDS.map((key) => (
                  <option key={key} value={key}>
                    {FOLLOWUP_KIND_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quién la ve
              <select
                value={draft.visibility}
                onChange={(event) =>
                  setDraft({ ...draft, visibility: event.target.value as FollowupVisibility })
                }
              >
                {VISIBILITIES.map((key) => (
                  <option key={key} value={key}>
                    {FOLLOWUP_VISIBILITY_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Período
              <select
                value={draft.period}
                onChange={(event) => setDraft({ ...draft, period: event.target.value })}
              >
                {['P1', 'P2', 'P3', 'P4'].map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label className="screen-form-wide">
              Título
              <input
                value={draft.title}
                maxLength={200}
                required
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </label>
            <label className="screen-form-wide">
              Detalle
              <textarea
                rows={3}
                maxLength={4000}
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
              />
            </label>
          </div>
          <div className="screen-form-actions">
            <button type="button" className="button secondary" onClick={() => setFormOpen(false)}>
              Cancelar
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={busy || !draft.studentId || !draft.title.trim()}
            >
              {busy ? 'Guardando…' : 'Guardar anotación'}
            </button>
          </div>
        </form>
      )}

      <div className="observations-layout">
        <section className="panel observations-timeline" aria-label="Línea de tiempo">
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
            <label>
              Estado
              <select
                value={status}
                onChange={(event) => setStatus(event.target.value as typeof status)}
              >
                <option value="all">Todas</option>
                <option value="open">Abiertas</option>
                <option value="resolved">Resueltas</option>
              </select>
            </label>
          </div>
          {remote.loading && !remote.data ? (
            <p className="muted">Cargando anotaciones…</p>
          ) : items.length ? (
            <ol className="timeline">
              {items.map((item) => {
                const student = students.get(item.studentId);
                return (
                  <li key={item.id} className={'timeline-item' + (item.resolved ? ' resolved' : '')}>
                    <span className="timeline-date">{activityDateLabel(item.entryDate)}</span>
                    <article>
                      <div className="board-card-tags">
                        <span className={`screen-chip timeline-kind-${item.kind}`}>
                          {FOLLOWUP_KIND_LABELS[item.kind]}
                        </span>
                        <span className="screen-chip screen-chip-soft">{item.period}</span>
                        {item.resolved && (
                          <span className="screen-chip screen-chip-success">Resuelta</span>
                        )}
                      </div>
                      <h3>{item.title}</h3>
                      {item.notes && <p>{item.notes}</p>}
                      <div className="timeline-meta">
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => onOpenStudent(item.courseId, item.studentId)}
                        >
                          {student ? `${student.name}, ${student.code}` : 'Ver estudiante'}
                        </button>
                        <small>{FOLLOWUP_VISIBILITY_LABELS[item.visibility]}</small>
                        <button
                          type="button"
                          className="text-button"
                          disabled={busy}
                          onClick={() =>
                            save({
                              id: item.id,
                              courseId: item.courseId,
                              studentId: item.studentId,
                              period: item.period,
                              entryDate: item.entryDate,
                              kind: item.kind,
                              visibility: item.visibility,
                              title: item.title,
                              notes: item.notes,
                              resolved: !item.resolved,
                            })
                          }
                        >
                          {item.resolved ? (
                            <>
                              <RotateCcw size={14} aria-hidden="true" /> Reabrir
                            </>
                          ) : (
                            <>
                              <CheckCircle2 size={14} aria-hidden="true" /> Marcar resuelta
                            </>
                          )}
                        </button>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="muted">No hay anotaciones con estos filtros.</p>
          )}
        </section>
        <aside className="panel observations-summary" aria-labelledby="observations-summary">
          <h2 id="observations-summary">Resumen por tipo</h2>
          <ul>
            {counts.map((item) => (
              <li key={item.key}>
                <span>{item.label}</span>
                <strong>{item.count}</strong>
              </li>
            ))}
          </ul>
          <p className="muted">
            Abiertas: {all.filter((item) => !item.resolved).length}. Resueltas:{' '}
            {all.filter((item) => item.resolved).length}.
          </p>
        </aside>
      </div>
    </div>
  );
}
