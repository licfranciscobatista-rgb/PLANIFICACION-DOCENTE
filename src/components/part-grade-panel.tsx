'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardList, LoaderCircle, X } from 'lucide-react';
import { apiPost, useRemote } from '@/lib/client';
import {
  PART_MAX_POINTS,
  changedCells,
  parseScore,
  partEditorColumns,
  partTotal,
  scoreError,
  scoreText,
  type PartCellChange,
  type PartEditorColumn,
  type PartSheet,
} from '@/lib/part-grade-editor';

const fmt = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });

export type PartSelection = {
  courseId: string;
  courseCode: string;
  studentId: string;
  studentName: string;
  studentNumber: number;
  partNumber: number;
  /** Casilla que se tocó en el libro; el cursor empieza ahí. */
  focusColumnId?: string;
};

export type PartSaveResult = {
  cells: PartCellChange[];
  before: number | null;
  after: number | null;
};

export default function PartGradePanel({
  selection,
  period,
  hasNext,
  refreshKey,
  onClose,
  onSaved,
  onOpenCapture,
}: {
  selection: PartSelection;
  period: string;
  hasNext: boolean;
  /** Cambia cuando otra acción (como Deshacer) modificó notas, para volver a leerlas. */
  refreshKey: number;
  onClose: () => void;
  onSaved: (result: PartSaveResult, next: boolean) => Promise<void> | void;
  onOpenCapture?: (courseId: string) => void;
}) {
  const sheet = useRemote<PartSheet>('quick-grades', { courseId: selection.courseId, period });
  const refreshSheet = sheet.refresh;
  const firstRefresh = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey !== firstRefresh.current) void refreshSheet().catch(() => undefined);
    // refreshSheet cambia en cada render; solo importa el aviso de refreshKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);
  const columns = useMemo(
    () =>
      sheet.data ? partEditorColumns(sheet.data, selection.partNumber, selection.studentId) : [],
    [sheet.data, selection.partNumber, selection.studentId],
  );
  const active = sheet.data?.students.some((student) => student.id === selection.studentId);
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    // Esc cierra el panel solo si el foco está dentro de él.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !panel.current?.contains(event.target as Node)) return;
      event.preventDefault();
      close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <aside
      id="part-grade-panel"
      className="part-grade-panel"
      aria-labelledby="part-grade-title"
      ref={panel}
    >
      <div className="part-grade-head">
        <div>
          <p className="eyebrow">
            {selection.courseCode}, N.º {selection.studentNumber}, {selection.partNumber}.ª parte
            del {period}
          </p>
          <h3 id="part-grade-title">{selection.studentName}</h3>
        </div>
        <button
          type="button"
          className="part-grade-close"
          aria-label="Cerrar la corrección"
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {sheet.loading && !sheet.data && (
        <div className="loading-state" role="status">
          <LoaderCircle className="spin" aria-hidden="true" /> Cargando las columnas…
        </div>
      )}
      {sheet.error && (
        <p className="part-grade-error" role="alert">
          {sheet.error}
        </p>
      )}
      {sheet.data && !active && (
        <p className="muted">
          Este estudiante no está activo en el curso; sus notas no se pueden corregir aquí.
        </p>
      )}
      {sheet.data && active && !columns.length && (
        <div className="part-grade-empty">
          <p>
            La {selection.partNumber}.ª parte todavía no tiene columnas en {selection.courseCode}.
            Créalas en Calificar y luego podrás corregirlas desde aquí.
          </p>
          {onOpenCapture && (
            <button
              type="button"
              className="button secondary"
              onClick={() => onOpenCapture(selection.courseId)}
            >
              <ClipboardList size={16} aria-hidden="true" /> Ir a Calificar
            </button>
          )}
        </div>
      )}
      {sheet.data && active && columns.length > 0 && (
        <PartGradeForm
          key={`${selection.courseId}:${selection.studentId}:${selection.partNumber}`}
          columns={columns}
          selection={selection}
          period={period}
          hasNext={hasNext}
          onClose={onClose}
          onSaved={async (result, next) => {
            if (result.cells.length) await refreshSheet();
            await onSaved(result, next);
          }}
        />
      )}
    </aside>
  );
}

function PartGradeForm({
  columns,
  selection,
  period,
  hasNext,
  onClose,
  onSaved,
}: {
  columns: PartEditorColumn[];
  selection: PartSelection;
  period: string;
  hasNext: boolean;
  onClose: () => void;
  onSaved: (result: PartSaveResult, next: boolean) => Promise<void>;
}) {
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(columns.map((column) => [column.id, scoreText(column.value)])),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const firstEditable = columns.find((column) => !column.locked);
  const focusColumnId = selection.focusColumnId;
  useEffect(() => {
    const target =
      columns.find((column) => column.id === focusColumnId && !column.locked) ?? firstEditable;
    const input = target ? inputs.current[target.id] : null;
    input?.focus();
    input?.select();
    // Al abrir este estudiante y esta parte, y cada vez que se toca otra casilla suya.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusColumnId]);

  const errors = Object.fromEntries(
    columns.map((column) => [
      column.id,
      column.locked ? null : scoreError(texts[column.id] ?? '', column.maxPoints),
    ]),
  );
  const values = columns.map((column) => {
    if (column.locked) return column.value;
    const parsed = parseScore(texts[column.id] ?? '');
    return parsed === 'invalid' ? null : parsed;
  });
  const total = partTotal(values);
  const before = partTotal(columns.map((column) => column.value)).counted;
  const hasEmpty = values.some((value) => value === null);

  async function save(next: boolean) {
    const invalid = columns.find((column) => errors[column.id]);
    if (invalid) {
      setError('Corrige las casillas marcadas antes de guardar.');
      inputs.current[invalid.id]?.focus();
      return;
    }
    const cells = changedCells(columns, texts);
    setSaving(true);
    setError('');
    try {
      if (cells.length)
        await apiPost('quick-grade-save-student', {
          courseId: selection.courseId,
          period,
          studentId: selection.studentId,
          cells,
        });
      await onSaved({ cells, before, after: total.counted }, next);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'No se pudo guardar la corrección.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="part-grade-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save(hasNext);
      }}
    >
      <div className="part-grade-fields">
        {columns.map((column) => {
          const id = `part-grade-${column.id}`;
          const problem = errors[column.id];
          return (
            <div className="part-grade-field" key={column.id}>
              <label htmlFor={id}>{column.label}</label>
              {column.locked ? (
                <span id={id} className="part-grade-locked">
                  {column.value === null ? 'Sin nota' : fmt.format(column.value)}
                </span>
              ) : (
                <input
                  id={id}
                  ref={(element) => {
                    inputs.current[column.id] = element;
                  }}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={texts[column.id] ?? ''}
                  aria-invalid={problem ? true : undefined}
                  aria-describedby={`${id}-max${problem ? ` ${id}-error` : ''}`}
                  onChange={(event) => {
                    const text = event.target.value;
                    setTexts((current) => ({ ...current, [column.id]: text }));
                    setError('');
                  }}
                />
              )}
              <span id={`${id}-max`} className="part-grade-max">
                de {fmt.format(column.maxPoints)}
              </span>
              {column.locked ? (
                <span className="part-grade-note">
                  Su actividad usa rúbrica: se corrige desde la actividad.
                </span>
              ) : column.activityId ? (
                <span className="part-grade-note">
                  Unida a «{column.activityTitle ?? 'su actividad'}»: el cambio también se guarda
                  allí.
                </span>
              ) : null}
              {problem && (
                <span id={`${id}-error`} className="part-grade-field-error">
                  {problem}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="part-grade-total" aria-live="polite">
        <span>Total de la parte</span>
        <strong>
          {total.counted === null
            ? 'Pendiente'
            : `${fmt.format(total.counted)} / ${PART_MAX_POINTS}`}
        </strong>
      </div>
      {total.overCap && total.sum !== null && (
        <p className="part-grade-warning">
          Las columnas suman {fmt.format(total.sum)}; la parte cuenta {PART_MAX_POINTS} como máximo.
        </p>
      )}
      {hasEmpty && (
        <p className="part-grade-hint">Mientras falte una nota, la parte queda pendiente.</p>
      )}
      {error && (
        <p className="part-grade-error" role="alert">
          {error}
        </p>
      )}
      <div className="part-grade-actions">
        <button type="submit" className="button primary" disabled={saving}>
          {saving ? 'Guardando…' : hasNext ? 'Guardar y siguiente' : 'Guardar'}
        </button>
        {hasNext && (
          <button
            type="button"
            className="button secondary"
            disabled={saving}
            onClick={() => void save(false)}
          >
            Guardar
          </button>
        )}
        <button type="button" className="text-button" onClick={onClose}>
          Cancelar
        </button>
      </div>
      <p className="part-grade-keys">
        Enter guarda{hasNext ? ' y pasa al siguiente estudiante' : ''} · Esc cancela
      </p>
    </form>
  );
}
