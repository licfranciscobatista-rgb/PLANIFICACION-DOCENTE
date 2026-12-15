'use client';
import { useMemo, useState } from 'react';
import { Check, LoaderCircle, Plus, Save, Trash2 } from 'lucide-react';
import { apiPost, errorText } from '@/lib/client';
import { ACTIVITY_CATEGORY_LABELS } from '@/lib/activity-labels';
import type { Activity, Course, EvaluationPlan, SpecificCompetency } from '@/lib/model';

type Draft = { id?: string; code: string; label: string };
const fmt = (value: number) =>
  new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 }).format(value);

/** Specific competencies of each course and the activities assigned to them, as the official register organizes a period. */
export function SpecificCompetenciesPanel({
  courses,
  activities,
  plans,
  currentPeriod,
  competencies,
  onSaved,
}: {
  courses: Course[];
  activities: Activity[];
  plans: EvaluationPlan[];
  currentPeriod: string;
  competencies: SpecificCompetency[];
  onSaved: () => Promise<void>;
}) {
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const [period, setPeriod] = useState(currentPeriod);
  const [notice, setNotice] = useState('');
  const course = courses.find((item) => item.id === courseId) ?? courses[0];
  const own = useMemo(
    () => competencies.filter((item) => item.courseId === course?.id),
    [competencies, course?.id],
  );
  if (!course)
    return (
      <section className="panel">
        <h2>Competencias específicas</h2>
        <p className="muted">Primero crea un curso.</p>
      </section>
    );
  const periods = [...new Set([currentPeriod, ...plans.map((item) => item.period)])].sort();
  return (
    <section
      className="panel specific-competencies-panel"
      aria-labelledby="specific-competencies-title"
    >
      <div className="section-heading">
        <div>
          <p className="eyebrow">Competencias específicas de {course.code}</p>
          <h2 id="specific-competencies-title">CE del curso y sus actividades</h2>
          <p className="muted">
            Escribe las competencias específicas del área que se imparte en este curso. Luego asigna
            cada actividad del período a una CE: sus valores deben sumar 100 en cada CE.
          </p>
        </div>
        <div className="toolbar">
          <label>
            Curso
            <select
              value={course.id}
              onChange={(event) => {
                setCourseId(event.target.value);
                setNotice('');
              }}
            >
              {courses.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.code} · {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Período
            <select value={period} onChange={(event) => setPeriod(event.target.value)}>
              {periods.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {notice && (
        <div className="notice success" role="status">
          <Check size={16} />
          {notice}
        </div>
      )}
      <CompetencyEditor
        key={`${course.id}:${own.map((item) => `${item.id}:${item.code}:${item.label}`).join('|')}`}
        courseId={course.id}
        competencies={own}
        onSaved={async () => {
          await onSaved();
          setNotice(`Competencias de ${course.code} guardadas.`);
        }}
        onEdit={() => setNotice('')}
      />
      <ActivityAssignments
        activities={activities.filter(
          (item) =>
            item.courseId === course.id &&
            item.period === period &&
            item.activeForGrading !== false &&
            item.category !== 'extra',
        )}
        competencies={own}
        period={period}
        onSaved={onSaved}
      />
    </section>
  );
}

function CompetencyEditor({
  courseId,
  competencies,
  onSaved,
  onEdit,
}: {
  courseId: string;
  competencies: SpecificCompetency[];
  onSaved: () => Promise<void>;
  onEdit: () => void;
}) {
  const initial: Draft[] = competencies.map((item) => ({
    id: item.id,
    code: item.code,
    label: item.label,
  }));
  const [draft, setDraft] = useState<Draft[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  function patch(index: number, change: Partial<Draft>) {
    setDraft((items) => items.map((item, i) => (i === index ? { ...item, ...change } : item)));
    setError('');
    onEdit();
  }
  function add() {
    setDraft((items) => [...items, { code: `CE${items.length + 1}`, label: '' }]);
    onEdit();
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      await apiPost<SpecificCompetency[]>('specific-competencies', {
        courseId,
        items: draft.map((item) => ({
          ...(item.id ? { id: item.id } : {}),
          code: item.code,
          label: item.label,
        })),
      });
      await onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="specific-competency-editor">
      {draft.length === 0 && (
        <div className="notice">
          Este curso todavía no tiene competencias específicas. Añade las del área, por ejemplo CE1
          a CE4 como aparecen en el boletín.
        </div>
      )}
      {draft.length > 0 && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Código</th>
                <th>Competencia específica</th>
                <th>
                  <span className="sr-only">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {draft.map((item, index) => (
                <tr key={item.id ?? `new-${index}`}>
                  <td>
                    <input
                      aria-label={`Código de la competencia ${index + 1}`}
                      maxLength={20}
                      value={item.code}
                      onChange={(event) => patch(index, { code: event.target.value })}
                    />
                  </td>
                  <td>
                    <textarea
                      aria-label={`Descripción de ${item.code || `la competencia ${index + 1}`}`}
                      rows={2}
                      maxLength={2000}
                      value={item.label}
                      onChange={(event) => patch(index, { label: event.target.value })}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="button secondary"
                      aria-label={`Quitar ${item.code || `la competencia ${index + 1}`}`}
                      onClick={() => {
                        setDraft((items) => items.filter((_, i) => i !== index));
                        onEdit();
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      <div className="toolbar">
        <button
          type="button"
          className="button secondary"
          disabled={busy || draft.length >= 12}
          onClick={add}
        >
          <Plus size={15} /> Añadir competencia
        </button>
        <button
          type="button"
          className="button primary"
          disabled={busy || !dirty || draft.some((item) => !item.code.trim() || !item.label.trim())}
          onClick={() => void save()}
        >
          {busy ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />} Guardar
          competencias
        </button>
      </div>
    </div>
  );
}

function ActivityAssignments({
  activities,
  competencies,
  period,
  onSaved,
}: {
  activities: Activity[];
  competencies: SpecificCompetency[];
  period: string;
  onSaved: () => Promise<void>;
}) {
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  async function assign(activityId: string, specificCompetencyId: string) {
    setBusyId(activityId);
    setError('');
    try {
      await apiPost<Activity>('activity-specific-competency', {
        activityId,
        specificCompetencyId: specificCompetencyId || null,
      });
      await onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId('');
    }
  }
  if (!competencies.length) return null;
  const unassigned = activities.filter((item) => !item.specificCompetencyId).length;
  return (
    <div className="specific-competency-assignments">
      <h3>Actividades de {period}</h3>
      <div
        className="specific-competency-totals"
        role="list"
        aria-label="Puntos planificados por competencia"
      >
        {competencies.map((item) => {
          const planned = activities
            .filter((activity) => activity.specificCompetencyId === item.id)
            .reduce((sum, activity) => sum + activity.maxPoints, 0);
          return (
            <span
              key={item.id}
              role="listitem"
              className={'pill' + (Math.round(planned * 100) === 10000 ? '' : ' provisional')}
              title={item.label}
            >
              {item.code} · {fmt(planned)} de 100 puntos
            </span>
          );
        })}
        {unassigned > 0 && (
          <span role="listitem" className="pill provisional">
            {unassigned} sin CE
          </span>
        )}
      </div>
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      {activities.length === 0 ? (
        <p className="muted">No hay actividades en {period} para este curso.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Actividad</th>
                <th>Categoría</th>
                <th>Valor</th>
                <th>Competencia específica</th>
              </tr>
            </thead>
            <tbody>
              {activities.map((activity) => (
                <tr key={activity.id}>
                  <td>{activity.title}</td>
                  <td>{ACTIVITY_CATEGORY_LABELS[activity.category]}</td>
                  <td>{fmt(activity.maxPoints)}</td>
                  <td>
                    <select
                      aria-label={`Competencia específica de ${activity.title}`}
                      value={activity.specificCompetencyId ?? ''}
                      disabled={Boolean(busyId)}
                      onChange={(event) => void assign(activity.id, event.target.value)}
                    >
                      <option value="">Sin asignar</option>
                      {competencies.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.code}
                        </option>
                      ))}
                    </select>
                    {busyId === activity.id && <LoaderCircle className="spin" size={14} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">
        Asignar una CE no cambia las notas guardadas; solo decide en qué competencia cuentan. Las
        actividades sin CE no entran en la nota del período.
      </p>
    </div>
  );
}
