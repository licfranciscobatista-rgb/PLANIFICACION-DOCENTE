'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link2, LoaderCircle, X } from 'lucide-react';
import { apiPost, errorText } from '@/lib/client';
import {
  activityDraft,
  assignableActivities,
  missingScores,
  type PartEditorColumn,
  type PartSheet,
} from '@/lib/part-grade-editor';
import { pluralWord } from '@/lib/plural';

const CATEGORY_NAMES: Record<string, string> = {
  exam: 'Examen',
  participation: 'Participación',
  notebook: 'Libreta',
  sequence: 'Secuencia',
  homework: 'Tarea',
  extra: 'Puntos extra',
};
const fmt = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });

function todayText() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export type AssignedActivity = { title: string; category: string; savedRows: number };

/**
 * Une una columna calificada sin planificar a su actividad. Las notas pasan a la actividad y la
 * parte sigue contando igual: no se suman dos veces.
 */
export default function PartActivityAssign({
  column,
  sheet,
  part,
  period,
  courseCode,
  onClose,
  onAssigned,
}: {
  column: PartEditorColumn;
  sheet: PartSheet;
  part: number;
  period: string;
  courseCode: string;
  onClose: () => void;
  onAssigned: (result: AssignedActivity) => Promise<void> | void;
}) {
  const categories = useMemo(() => {
    const planned = (sheet.categories ?? []).filter((item) => item.key !== 'extra');
    return [...planned, { key: 'extra', label: CATEGORY_NAMES.extra! }];
  }, [sheet.categories]);
  const draft = useMemo(
    () =>
      activityDraft(
        column,
        part,
        period,
        categories.map((item) => item.key),
        sheet.periodDates,
        todayText(),
      ),
    [categories, column, part, period, sheet.periodDates],
  );
  const options = assignableActivities(sheet.activities ?? [], column.maxPoints);
  const missing = missingScores(sheet, column.id);
  const revision = sheet.batches.find((batch) => batch.id === column.batchId)?.revision ?? 0;
  const [mode, setMode] = useState<'new' | 'existing'>(options.length ? 'existing' : 'new');
  const [title, setTitle] = useState(draft.title);
  const [category, setCategory] = useState(draft.category);
  const [date, setDate] = useState(draft.date);
  const [activityId, setActivityId] = useState(options.length === 1 ? options[0]!.id : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = `part-assign-${column.id}`;

  useEffect(() => {
    heading.current?.focus();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (missing || busy) return;
    setBusy(true);
    setError('');
    try {
      const base = { batchId: column.batchId, revision, columnId: column.id };
      const result = await apiPost<AssignedActivity>(
        'quick-grade-assign',
        mode === 'existing' ? { ...base, activityId } : { ...base, title, category, date },
      );
      await onAssigned(result);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }

  return (
    <section className="part-activity-assign" aria-labelledby={headingId}>
      <div className="part-activity-assign-head">
        <div>
          <p className="eyebrow">
            {courseCode}, {part}.ª parte del {period}
          </p>
          <h3 id={headingId} ref={heading} tabIndex={-1}>
            ¿A qué actividad pertenece «{column.label}»?
          </h3>
          <p className="muted">
            Calificaste esta columna sin una actividad planificada. Únela a su actividad: las notas
            pasan a la actividad y la parte sigue contando igual, sin sumarse dos veces.
          </p>
        </div>
        <button
          type="button"
          className="part-grade-close"
          aria-label="Cerrar sin asignar"
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {missing > 0 && (
        <div className="notice warning">
          {missing === 1 ? 'Falta 1 nota' : `Faltan ${missing} notas`} en «{column.label}». Escribe
          0 a quien no lo presentó y luego únela a su actividad.
        </div>
      )}
      <form onSubmit={submit}>
        <fieldset className="part-activity-modes">
          <legend>Actividad</legend>
          <label className="check-label">
            <input
              type="radio"
              name={`${headingId}-mode`}
              checked={mode === 'existing'}
              disabled={!options.length}
              onChange={() => setMode('existing')}
            />
            <span>Usar una actividad ya planificada</span>
          </label>
          <label className="check-label">
            <input
              type="radio"
              name={`${headingId}-mode`}
              checked={mode === 'new'}
              onChange={() => setMode('new')}
            />
            <span>Crear la actividad ahora</span>
          </label>
          {!options.length && (
            <p className="part-grade-hint">
              No hay actividades de {fmt.format(column.maxPoints)}{' '}
              {pluralWord(column.maxPoints, 'punto')} sin notas en {courseCode}, {period}. Puedes
              crearla ahora.
            </p>
          )}
        </fieldset>
        {mode === 'existing' ? (
          <label className="part-activity-field">
            Actividad planificada
            <select
              required
              value={activityId}
              onChange={(event) => setActivityId(event.target.value)}
            >
              <option value="">Selecciona la actividad</option>
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}, {CATEGORY_NAMES[item.category] ?? item.category}, de{' '}
                  {fmt.format(item.maxPoints)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="part-activity-fields">
            <label className="part-activity-field">
              Nombre de la actividad
              <input
                required
                maxLength={250}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="part-activity-field">
              Categoría
              <select value={category} onChange={(event) => setCategory(event.target.value)}>
                {categories.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="part-activity-field">
              Fecha
              <input
                type="date"
                required
                min={sheet.periodDates?.start || undefined}
                max={sheet.periodDates?.end || undefined}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
          </div>
        )}
        {error && (
          <p className="part-grade-error" role="alert">
            {error}
          </p>
        )}
        <div className="part-grade-actions">
          <button
            type="submit"
            className="button primary"
            disabled={busy || missing > 0 || (mode === 'existing' && !activityId)}
          >
            {busy ? (
              <LoaderCircle size={16} className="spin" aria-hidden="true" />
            ) : (
              <Link2 size={16} aria-hidden="true" />
            )}
            {mode === 'existing' ? 'Unir a la actividad' : 'Crear y unir'}
          </button>
          <button type="button" className="text-button" onClick={onClose}>
            Cancelar
          </button>
        </div>
        <p className="part-grade-hint">
          Después podrás seguir corrigiendo estas notas aquí: cada cambio también se guarda en la
          actividad.
        </p>
      </form>
    </section>
  );
}
