'use client';

import { useEffect, useMemo, useState, type ClipboardEvent, type FormEvent } from 'react';
import { Check, ClipboardPaste, LoaderCircle, Plus, Save, Tag, Trash2, X } from 'lucide-react';
import { plural, pluralWord } from '@/lib/plural';
import type { ActivityCategoryKey, Course, QuickGradeColumn, QuickGradeSheet } from '@/lib/model';
import { ApiError, apiPost, errorText, useRemote } from '@/lib/client';
import { latestRevision, saveCapture, useWithPending } from '@/lib/capture-queue';
import { quickTarget, sheetWithPending } from '@/lib/outbox';
import { parsePeriodScorePaste } from '@/lib/period-sheet-paste';
import { quickGradeHeaderChanged } from '@/lib/quick-grade-headers';
import { lockedPeriod } from '@/lib/course-lock';
import LockNotice from './lock-notice';
import { useCellDraft } from './use-cell-draft';

type DraftColumn = {
  id?: string;
  label: string;
  maxPoints: number;
  partNumber: number | null;
  category: ActivityCategoryKey | null;
};
type ColumnHeader = {
  label: string;
  maxPoints: number;
  partNumber: number | null;
  category: ActivityCategoryKey | null;
};

const periodNames: Record<string, string> = {
  P1: 'Primer período',
  P2: 'Segundo período',
  P3: 'Tercer período',
  P4: 'Cuarto período',
};
const categoryNames: Record<string, string> = {
  exam: 'Examen',
  participation: 'Participación',
  notebook: 'Libreta',
  sequence: 'Secuencia',
  homework: 'Tarea',
  extra: 'Puntos extra',
};
const fmt = (value: number) =>
  new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 }).format(value);

export function QuickGradeMatrix({
  course,
  period: initialPeriod,
  onOpenClosing,
}: {
  course: Course;
  period: string;
  onOpenClosing: () => void;
}) {
  const [period, setPeriod] = useState(initialPeriod);
  const locked = lockedPeriod(course, { period });
  const query = useRemote<QuickGradeSheet>('quick-grades', { courseId: course.id, period });
  const target = quickTarget(course.id, period);
  const remote = { ...query, data: useWithPending(query, target, sheetWithPending) };
  const [createOpen, setCreateOpen] = useState(false);
  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [addColumnDraft, setAddColumnDraft] = useState<DraftColumn>({
    label: '',
    maxPoints: 5,
    partNumber: null,
    category: 'exam',
  });
  const [title, setTitle] = useState('');
  const [capturePart, setCapturePart] = useState(1);
  const [newColumns, setNewColumns] = useState<DraftColumn[]>([
    { label: 'Participación', maxPoints: 3, partNumber: 1, category: 'participation' },
    { label: 'Examen', maxPoints: 12, partNumber: 1, category: 'exam' },
    { label: 'Libreta', maxPoints: 5, partNumber: 1, category: 'notebook' },
    { label: 'Tarea', maxPoints: 5, partNumber: 1, category: 'homework' },
  ]);
  const [batchId, setBatchId] = useState('');
  const [headerDraft, setHeaderDraft] = useState<Record<string, ColumnHeader>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [resolveColumn, setResolveColumn] = useState('');
  const [useExisting, setUseExisting] = useState(false);
  const [resolveTitle, setResolveTitle] = useState('');
  const [resolveCategory, setResolveCategory] = useState<ActivityCategoryKey>('exam');
  const [resolveDate, setResolveDate] = useState('');
  const [resolveActivityId, setResolveActivityId] = useState('');

  const batch = remote.data?.batches.find((item) => item.id === batchId) ?? remote.data?.batches[0];
  const hasNoSavedCaptures = remote.data?.batches.length === 0;
  useEffect(() => {
    if (hasNoSavedCaptures) setCreateOpen(true);
  }, [hasNoSavedCaptures]);
  const initialScores = useMemo(
    () =>
      batch
        ? Object.fromEntries(
            remote.data!.students.map((student) => [
              student.id,
              Object.fromEntries(
                batch.columns.map((column) => [
                  column.id,
                  batch.scores[student.id]?.[column.id] ?? null,
                ]),
              ),
            ]),
          )
        : {},
    [batch, remote.data?.students],
  );
  useEffect(() => {
    if (!batch) {
      setBatchId('');
      setHeaderDraft({});
      return;
    }
    setBatchId(batch.id);
    setHeaderDraft(
      Object.fromEntries(
        batch.columns.map((column) => [
          column.id,
          {
            label: column.label,
            maxPoints: column.maxPoints,
            partNumber: column.partNumber,
            category: column.category as ActivityCategoryKey | null,
          },
        ]),
      ),
    );
    setResolveColumn('');
  }, [batch?.id, batch?.revision, initialScores]);

  // Los renglones unidos a una actividad se corrigen en ella.
  const maximums = useMemo(
    () =>
      Object.fromEntries(
        (batch?.columns ?? [])
          .filter((column) => !column.activityId)
          .map((column) => [column.id, column.maxPoints]),
      ),
    [batch],
  );
  const notes = useCellDraft(batch?.id ?? '', initialScores, maximums);
  const { scores, dirty: scoreDirty } = notes;
  const revision = batch ? latestRevision(target, batch.revision, batch.id) : 0;
  const matrixParts = batch
    ? [
        ...new Set(
          batch.columns
            .map((column) => column.partNumber)
            .filter((part): part is number => part !== null),
        ),
      ].sort((a, b) => a - b)
    : [];
  const hasHeaderChanges = batch
    ? batch.columns.some((column) => {
        const draft = headerDraft[column.id];
        return !column.activityId && draft && quickGradeHeaderChanged(column, draft);
      })
    : false;
  const dirty = Boolean(batch) && (scoreDirty || hasHeaderChanges);

  // Las notas escritas quedan en este equipo; la configuración a medias, no.
  useEffect(() => {
    if (!hasHeaderChanges) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasHeaderChanges]);

  function updateScore(studentId: string, columnId: string, value: string) {
    notes.write([{ studentId, columnId, score: value === '' ? null : Number(value) }]);
    setMessage('');
  }

  async function createBatch(event: FormEvent) {
    event.preventDefault();
    if (!remote.data) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const created = await apiPost<QuickGradeSheet>('quick-grade-create', {
        courseId: course.id,
        period,
        title,
        partNumber: capturePart,
        columns: newColumns.map((column) => ({
          ...column,
          partNumber: capturePart,
          title: column.label,
        })),
      });
      setTitle('');
      setCreateOpen(false);
      setBatchId(created.batches[0]?.id ?? '');
      remote.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function openAddColumn() {
    const part = batch?.columns.find((column) => column.partNumber !== null)?.partNumber ?? null;
    setAddColumnDraft({ label: '', maxPoints: 5, partNumber: part, category: 'exam' });
    setAddColumnOpen(true);
  }

  async function addColumn(event: FormEvent) {
    event.preventDefault();
    if (!batch) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiPost<{ columnId: string; revision: number }>('quick-grade-add-column', {
        batchId: batch.id,
        revision,
        label: addColumnDraft.label,
        title: addColumnDraft.label,
        category: addColumnDraft.category,
        maxPoints: addColumnDraft.maxPoints,
        partNumber: addColumnDraft.partNumber,
      });
      setAddColumnOpen(false);
      setMessage('Renglón añadido a la matriz.');
      remote.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!batch || !remote.data || !scoreDirty || hasHeaderChanges) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const receipt = await saveCapture(
        'quick-grade-cells',
        {
          requestId: crypto.randomUUID(),
          courseId: course.id,
          period,
          batchId: batch.id,
          cells: notes.cells,
        },
        { target, label: `${batch.title || 'Captura directa'}, ${course.code} ${period}` },
      );
      notes.accept(notes.cells);
      setMessage(
        receipt.queued
          ? 'Notas guardadas en este equipo. Se enviarán solas cuando vuelva el internet.'
          : batch.columns.some((column) => column.partNumber !== null)
            ? 'Notas guardadas. Cada parte reúne sus renglones y aporta como máximo 25 puntos al libro oficial.'
            : 'Notas guardadas. Puedes asignar cada renglón a una parte del período o clasificarlo como actividad cuando confirmes qué evaluaste.',
      );
      await remote.refresh().catch(() => undefined);
    } catch (cause) {
      setError(errorText(cause));
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
        setError(
          `${cause.message} Lo que escribiste sigue en la tabla: guarda otra vez para dejarlo o descarta tus cambios.`,
        );
        await remote.refresh().catch(() => undefined);
        notes.insist();
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveHeaders() {
    if (!batch) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      let current = revision;
      for (const column of batch.columns) {
        if (column.activityId) continue;
        const draft = headerDraft[column.id];
        if (!draft || !quickGradeHeaderChanged(column, draft)) continue;
        const result = await apiPost<{ revision: number }>('quick-grade-edit-column', {
          batchId: batch.id,
          revision: current,
          columnId: column.id,
          label: draft.label,
          title: draft.label,
          category: draft.category,
          maxPoints: draft.maxPoints,
          partNumber: draft.partNumber,
        });
        current = result.revision;
      }
      setMessage('Renglones, máximos y partes actualizados.');
      remote.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function openResolver(column: QuickGradeColumn) {
    setResolveColumn(column.id);
    setResolveTitle(column.label);
    setResolveCategory(
      column.label.toLocaleLowerCase().includes('libreta')
        ? 'notebook'
        : column.label.toLocaleLowerCase().includes('particip')
          ? 'participation'
          : column.label.toLocaleLowerCase().includes('tarea')
            ? 'homework'
            : 'exam',
    );
    const today = new Date().toISOString().slice(0, 10),
      start = remote.data?.periodDates.start ?? today,
      end = remote.data?.periodDates.end ?? today;
    setResolveDate(today < start ? start : today > end ? end : today);
    setUseExisting(false);
    setResolveActivityId('');
  }

  async function resolve(event: FormEvent) {
    event.preventDefault();
    if (!batch || !resolveColumn || dirty) {
      setError('Guarda primero las notas antes de configurar esta columna.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const column = batch.columns.find((item) => item.id === resolveColumn)!;
      const body = useExisting
        ? {
            batchId: batch.id,
            revision,
            columnId: column.id,
            activityId: resolveActivityId,
          }
        : {
            batchId: batch.id,
            revision,
            columnId: column.id,
            title: resolveTitle,
            category: resolveCategory,
            date: resolveDate,
          };
      const result = await apiPost<{ title: string; category: string; savedRows: number }>(
        'quick-grade-assign',
        body,
      );
      setMessage(
        `“${result.title}” quedó vinculado a ${categoryNames[result.category] ?? result.category} para ${plural(result.savedRows, 'estudiante')}. El puntaje de la parte no se cuenta dos veces.`,
      );
      setResolveColumn('');
      remote.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function linkParts() {
    if (!batch || dirty) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await apiPost<{ linked: number[] }>('quick-grade-link-parts', {
        batchId: batch.id,
        revision,
      });
      setMessage(
        `Las partes ${result.linked.join(' y ')} de ${course.code}, ${period} ya aparecen en el libro oficial. Cada nota vacía permanece pendiente.`,
      );
      remote.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function paste(event: ClipboardEvent<HTMLInputElement>, row: number, col: number) {
    const text = event.clipboardData.getData('text/plain');
    if (!text.includes('\t') && !text.includes('\n')) return;
    event.preventDefault();
    if (!batch || !remote.data) return;
    const columns = batch.columns.filter((item) => !item.activityId);
    const startColumn = columns.findIndex((item) => item.id === batch.columns[col]?.id);
    const result = parsePeriodScorePaste(
      text,
      row,
      startColumn,
      remote.data.students.map((item) => ({ id: item.id })),
      columns,
    );
    if (result.error) {
      setError(result.error);
      return;
    }
    setError('');
    setMessage(
      `${pluralWord(result.updates.length, 'Se pegó', 'Se pegaron')} ${plural(result.updates.length, 'celda')}. Guarda la matriz para ${pluralWord(result.updates.length, 'confirmarla', 'confirmarlas')}.`,
    );
    notes.write(result.updates);
  }

  const labels = remote.data?.categories ?? [];
  const categoryOptions = [
    ...labels.filter((item) => item.key !== 'extra'),
    { key: 'extra', label: categoryNames.extra },
  ];
  // Only scores already saved lock a row: its maximum, category and part stay fixed, its name can still be corrected.
  const columnHasSavedScores = (columnId: string) =>
    Boolean(
      batch &&
      remote.data?.students.some(
        (student) =>
          batch.scores[student.id]?.[columnId] !== null &&
          batch.scores[student.id]?.[columnId] !== undefined,
      ),
    );
  const batchHasScores = Boolean(
    batch && batch.columns.some((column) => columnHasSavedScores(column.id)),
  );
  const batchParts = batch
    ? [
        ...new Set(
          batch.columns
            .map((column) => column.partNumber)
            .filter((part): part is number => part !== null),
        ),
      ]
    : [];
  const batchPart = batchParts.length === 1 ? batchParts[0]! : null;
  return (
    <section className="quick-grade-matrix" aria-labelledby="quick-matrix-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Captura rápida sin programar actividad</p>
          <h2 id="quick-matrix-title">Matriz de calificaciones</h2>
          <p className="muted">
            Una columna por concepto, como en Excel. Agrupa varios renglones en la misma parte del
            período; sus puntos llegan juntos al libro.
          </p>
        </div>
        <div className="toolbar">
          <label>
            Período
            <select
              aria-label="Período de matriz rápida"
              value={period}
              onChange={(event) => {
                if (
                  dirty &&
                  !window.confirm(
                    'Hay cambios sin guardar. Las notas escritas quedan en este equipo para cuando vuelvas a este período. ¿Cambiar de período?',
                  )
                )
                  return;
                setPeriod(event.target.value);
              }}
            >
              {['P1', 'P2', 'P3', 'P4'].map((key) => (
                <option key={key} value={key}>
                  {key}, {periodNames[key]}
                </option>
              ))}
            </select>
          </label>
          <span className="pill">Curso {course.code}</span>
        </div>
      </div>
      <div className="notice quick-grade-notice">
        <strong>Configuración por curso:</strong> esta matriz y sus renglones pertenecen solo a{' '}
        {course.code}. Antes de abrirla, define la parte del período, qué evalúa cada renglón, su
        categoría y su máximo. La categoría identifica el renglón; el total oficial se calcula por
        parte, con un límite de 25 puntos. Asistencia y disciplina diaria siguen en su registro
        habitual.
      </div>
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="notice success" role="status">
          <Check size={16} />
          {message}
        </div>
      )}
      {remote.loading && !remote.data && (
        <div className="loading-state">
          <LoaderCircle className="spin" /> Cargando la matriz…
        </div>
      )}
      {remote.error && (
        <div className="notice warning" role="alert">
          {remote.error}
          <button className="text-button" onClick={remote.reload}>
            Reintentar
          </button>
        </div>
      )}
      {locked && (
        <LockNotice period={locked} courseCode={course.code} onOpenClosing={onOpenClosing} />
      )}
      {remote.data && (
        <fieldset className="bare-fieldset" disabled={Boolean(locked)}>
          <div className="toolbar quick-matrix-toolbar">
            <label>
              Captura guardada
              <select
                aria-label="Captura rápida guardada"
                value={batch?.id ?? ''}
                disabled={dirty}
                onChange={(event) => setBatchId(event.target.value)}
              >
                <option value="">Elige una captura</option>
                {remote.data.batches.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title || 'Sin título'}:{' '}
                    {plural(
                      item.columns.filter((column) => !column.activityId).length,
                      'renglón',
                      'renglones',
                    )}{' '}
                    sin actividad vinculada
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="button primary"
              onClick={() => setCreateOpen((value) => !value)}
            >
              {createOpen ? <X size={16} /> : <Plus size={16} />}
              {createOpen ? 'Cerrar' : 'Nueva captura'}
            </button>
            {batch && (
              <span className="pill">
                {batch.columns.filter((column) => column.activityId).length} vinculadas a actividad
                y {batch.columns.filter((column) => !column.activityId).length} directas
              </span>
            )}
          </div>
          {createOpen && (
            <form className="panel quick-matrix-create" onSubmit={createBatch}>
              <div className="section-heading">
                <div>
                  <h3>Prepara la parte de {course.code} antes de calificar</h3>
                  <p className="muted">
                    La configuración es exclusiva de este curso. Elige una parte y define aquí cada
                    renglón; al abrir la matriz ya sabrás qué se está calificando.
                  </p>
                </div>
              </div>
              <div className="quick-resolve-fields">
                <label>
                  Parte del período
                  <select
                    aria-label="Parte del período de la nueva matriz"
                    value={capturePart}
                    onChange={(event) => {
                      const part = Number(event.target.value);
                      setCapturePart(part);
                      setNewColumns((items) =>
                        items.map((item) => ({ ...item, partNumber: part })),
                      );
                    }}
                  >
                    {[1, 2, 3, 4].map((part) => (
                      <option key={part} value={part}>
                        {period},{' '}
                        {part === 1
                          ? 'primera'
                          : part === 2
                            ? 'segunda'
                            : part === 3
                              ? 'tercera'
                              : 'cuarta'}{' '}
                        parte, máximo 25 puntos
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Nombre de esta parte / captura
                  <input
                    maxLength={160}
                    placeholder={`${period}. Parte ${capturePart}`}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </label>
              </div>
              <div className="table-wrap">
                <table className="data-table quick-matrix-setup">
                  <thead>
                    <tr>
                      <th>Qué evalúas</th>
                      <th>Categoría</th>
                      <th>Máximo</th>
                      <th>
                        <span className="sr-only">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {newColumns.map((column, index) => (
                      <tr key={column.id ?? index}>
                        <td>
                          <input
                            aria-label={`Qué evalúa el renglón ${index + 1}`}
                            value={column.label}
                            onChange={(event) =>
                              setNewColumns((items) =>
                                items.map((item, i) =>
                                  i === index ? { ...item, label: event.target.value } : item,
                                ),
                              )
                            }
                          />
                        </td>
                        <td>
                          <select
                            aria-label={`Categoría del renglón ${index + 1}`}
                            value={column.category ?? ''}
                            onChange={(event) =>
                              setNewColumns((items) =>
                                items.map((item, i) =>
                                  i === index
                                    ? {
                                        ...item,
                                        category: event.target.value as ActivityCategoryKey,
                                      }
                                    : item,
                                ),
                              )
                            }
                          >
                            <option value="">Elige categoría</option>
                            {categoryOptions.map((item) => (
                              <option key={item.key} value={item.key}>
                                {item.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            aria-label={`Máximo del renglón ${index + 1}`}
                            type="number"
                            min="0.01"
                            max="10000"
                            step="0.01"
                            required
                            value={column.maxPoints}
                            onChange={(event) =>
                              setNewColumns((items) =>
                                items.map((item, i) =>
                                  i === index
                                    ? { ...item, maxPoints: Number(event.target.value) }
                                    : item,
                                ),
                              )
                            }
                          />
                        </td>
                        <td>
                          <button
                            className="button secondary"
                            type="button"
                            aria-label={`Quitar renglón ${index + 1}`}
                            disabled={newColumns.length <= 1}
                            onClick={() =>
                              setNewColumns((items) => items.filter((_, i) => i !== index))
                            }
                          >
                            <Trash2 size={15} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="toolbar">
                <button
                  type="button"
                  className="button secondary"
                  disabled={newColumns.length >= 20}
                  onClick={() =>
                    setNewColumns((items) => [
                      ...items,
                      {
                        label: `Renglón ${items.length + 1}`,
                        maxPoints: 5,
                        partNumber: capturePart,
                        category: 'exam',
                      },
                    ])
                  }
                >
                  <Plus size={15} /> Añadir renglón
                </button>
                <button
                  className="button primary"
                  disabled={
                    busy ||
                    newColumns.some(
                      (item) => !item.label.trim() || !item.category || item.maxPoints <= 0,
                    )
                  }
                >
                  <Save size={16} /> Guardar configuración y abrir matriz
                </button>
              </div>
            </form>
          )}
          {batch ? (
            <>
              <div className="quick-matrix-titlebar">
                <div>
                  <span className="eyebrow">
                    {period}, {course.code}
                  </span>
                  <h3>{batch.title || 'Captura sin título'}</h3>
                </div>
                <div className="quick-matrix-title-total">
                  <strong>
                    {fmt(batch.columns.reduce((sum, column) => sum + column.maxPoints, 0))}
                  </strong>
                  <small>puntos brutos posibles</small>
                </div>
              </div>
              {batch.columns.some((column) => !column.activityId) && (
                <p className="muted quick-matrix-tip">
                  <ClipboardPaste size={15} /> Puedes pegar un bloque desde Excel. Un renglón con
                  notas guardadas conserva su máximo, categoría y parte; su nombre se puede
                  corregir.
                </p>
              )}
              <div className="toolbar quick-matrix-toolbar">
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || dirty || batch.columns.length >= 20}
                  onClick={openAddColumn}
                >
                  <Plus size={15} /> Añadir renglón a esta parte
                </button>
                {batchHasScores && (
                  <small className="muted">
                    Puedes añadir renglones; la parte quedará pendiente hasta calificarlos.
                  </small>
                )}
              </div>
              {addColumnOpen && (
                <form className="panel quick-matrix-resolver" onSubmit={addColumn}>
                  <div className="quick-resolve-fields">
                    <label>
                      Qué evalúa este renglón
                      <input
                        required
                        maxLength={160}
                        value={addColumnDraft.label}
                        onChange={(event) =>
                          setAddColumnDraft((current) => ({
                            ...current,
                            label: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label>
                      Categoría
                      <select
                        required
                        value={addColumnDraft.category ?? ''}
                        onChange={(event) =>
                          setAddColumnDraft((current) => ({
                            ...current,
                            category: event.target.value as ActivityCategoryKey,
                          }))
                        }
                      >
                        <option value="">Elige categoría</option>
                        {categoryOptions.map((item) => (
                          <option key={item.key} value={item.key}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Máximo de puntos
                      <input
                        required
                        type="number"
                        min="0.01"
                        max="10000"
                        step="0.01"
                        value={addColumnDraft.maxPoints}
                        onChange={(event) =>
                          setAddColumnDraft((current) => ({
                            ...current,
                            maxPoints: Number(event.target.value),
                          }))
                        }
                      />
                    </label>
                    <label>
                      Parte del período
                      <select
                        disabled={batchPart !== null}
                        value={addColumnDraft.partNumber ?? ''}
                        onChange={(event) =>
                          setAddColumnDraft((current) => ({
                            ...current,
                            partNumber: event.target.value ? Number(event.target.value) : null,
                          }))
                        }
                      >
                        <option value="">Sin asignar</option>
                        {[1, 2, 3, 4].map((part) => (
                          <option key={part} value={part}>
                            {period}, parte {part}, máx. 25
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="toolbar">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setAddColumnOpen(false)}
                    >
                      Cancelar
                    </button>
                    <button
                      className="button primary"
                      disabled={
                        busy || !addColumnDraft.label.trim() || addColumnDraft.maxPoints <= 0
                      }
                    >
                      <Plus size={15} /> Añadir renglón
                    </button>
                  </div>
                </form>
              )}
              {batch.columns.length === 2 &&
                batch.columns.every((column) => column.maxPoints === 25 && !column.activityId) && (
                  <div className="notice quick-grade-notice">
                    <strong>Cuatro partes de 25:</strong> estas dos columnas pueden ocupar{' '}
                    {remote.data.linkedPartCount === 0 ? 'las partes 1 y 2' : 'las partes 3 y 4'}{' '}
                    del total oficial de este curso y período. Las categorías y actividades
                    anteriores se conservan como respaldo y no se suman otra vez.{' '}
                    {batch.columns.every((column) => column.partLinked) ? (
                      <strong>Ya vinculadas al libro oficial.</strong>
                    ) : remote.data.linkedPartCount >= 4 ? (
                      <strong>Las cuatro partes ya están vinculadas.</strong>
                    ) : (
                      <button
                        type="button"
                        className="button primary"
                        disabled={busy || dirty}
                        onClick={() => void linkParts()}
                      >
                        Vincular estas dos partes al libro oficial
                      </button>
                    )}
                  </div>
                )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <fieldset className="bare-fieldset" disabled={busy}>
                  <div
                    className="table-wrap quick-matrix-wrap"
                    tabIndex={0}
                    role="region"
                    aria-label="Notas de la captura"
                  >
                    <table className="data-table quick-matrix-table">
                      <thead>
                        <tr>
                          <th>N.º</th>
                          <th>Estudiante</th>
                          {batch.columns.map((column, index) => {
                            const header = headerDraft[column.id] ?? {
                              label: column.label,
                              maxPoints: column.maxPoints,
                              partNumber: column.partNumber,
                              category: column.category as ActivityCategoryKey | null,
                            };
                            const hasScores = remote.data!.students.some(
                              (student) =>
                                scores[student.id]?.[column.id] !== null &&
                                scores[student.id]?.[column.id] !== undefined,
                            );
                            const locked = columnHasSavedScores(column.id);
                            return (
                              <th key={column.id}>
                                <div className="quick-matrix-column-head">
                                  <input
                                    aria-label={`Qué evalúa el renglón ${index + 1}`}
                                    disabled={Boolean(column.activityId)}
                                    value={header.label}
                                    onChange={(event) =>
                                      setHeaderDraft((current) => ({
                                        ...current,
                                        [column.id]: { ...header, label: event.target.value },
                                      }))
                                    }
                                  />
                                  <label>
                                    Categoría
                                    <select
                                      aria-label={`Categoría de ${header.label}`}
                                      title={
                                        locked ? 'Fijo: este renglón ya tiene notas' : undefined
                                      }
                                      disabled={Boolean(column.activityId) || locked}
                                      value={header.category ?? ''}
                                      onChange={(event) =>
                                        setHeaderDraft((current) => ({
                                          ...current,
                                          [column.id]: {
                                            ...header,
                                            category: event.target
                                              .value as ActivityCategoryKey | null,
                                          },
                                        }))
                                      }
                                    >
                                      <option value="">Sin asignar</option>
                                      {categoryOptions.map((item) => (
                                        <option key={item.key} value={item.key}>
                                          {item.label}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <label>
                                    Máx.
                                    <input
                                      aria-label={`Máximo ${header.label}`}
                                      title={
                                        locked ? 'Fijo: este renglón ya tiene notas' : undefined
                                      }
                                      type="number"
                                      min="0.01"
                                      max="10000"
                                      step="0.01"
                                      disabled={Boolean(column.activityId) || locked}
                                      value={header.maxPoints}
                                      onChange={(event) =>
                                        setHeaderDraft((current) => ({
                                          ...current,
                                          [column.id]: {
                                            ...header,
                                            maxPoints: Number(event.target.value),
                                          },
                                        }))
                                      }
                                    />
                                  </label>
                                  <label>
                                    Parte
                                    <select
                                      aria-label={`Parte de ${header.label}`}
                                      disabled={
                                        Boolean(column.activityId) || locked || batchPart !== null
                                      }
                                      value={header.partNumber ?? ''}
                                      onChange={(event) =>
                                        setHeaderDraft((current) => ({
                                          ...current,
                                          [column.id]: {
                                            ...header,
                                            partNumber: event.target.value
                                              ? Number(event.target.value)
                                              : null,
                                          },
                                        }))
                                      }
                                    >
                                      <option value="">Sin asignar</option>
                                      {[1, 2, 3, 4].map((part) => (
                                        <option key={part} value={part}>
                                          {period}, parte {part}, máx. 25
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  {column.activityId ? (
                                    <small className="quick-column-assigned">
                                      <Check size={13} /> {column.title || 'Integrada'},{' '}
                                      {categoryNames[column.category ?? ''] ?? column.category}
                                    </small>
                                  ) : column.category ? (
                                    <small className="quick-column-assigned">
                                      {categoryNames[header.category ?? ''] ??
                                        'Categoría pendiente'}
                                    </small>
                                  ) : hasScores ? (
                                    <button
                                      type="button"
                                      className="text-button quick-column-classify"
                                      disabled={dirty}
                                      onClick={() =>
                                        openResolver({
                                          ...column,
                                          label: header.label,
                                          maxPoints: header.maxPoints,
                                          partNumber: header.partNumber,
                                        })
                                      }
                                    >
                                      <Tag size={13} /> Completar registro anterior
                                    </button>
                                  ) : null}
                                </div>
                              </th>
                            );
                          })}
                          {matrixParts.map((part) => (
                            <th key={`part-${part}`}>
                              Parte {part}
                              <small>hasta 25 puntos</small>
                            </th>
                          ))}
                          <th>Suma anotada</th>
                        </tr>
                      </thead>
                      <tbody>
                        {remote.data.students.map((student, rowIndex) => {
                          const partTotals = matrixParts.map((part) => {
                            const columns = batch.columns.filter(
                              (column) => column.partNumber === part,
                            );
                            const entered = columns.filter(
                              (column) =>
                                scores[student.id]?.[column.id] !== null &&
                                scores[student.id]?.[column.id] !== undefined,
                            ).length;
                            const raw = columns.reduce(
                              (sum, column) => sum + (scores[student.id]?.[column.id] ?? 0),
                              0,
                            );
                            return {
                              part,
                              columns,
                              entered,
                              raw,
                              points: Math.min(25, raw),
                              complete: columns.length > 0 && entered === columns.length,
                            };
                          });
                          const total = batch.columns.reduce(
                            (sum, column) => sum + (scores[student.id]?.[column.id] ?? 0),
                            0,
                          );
                          const completed = batch.columns.filter(
                            (column) =>
                              scores[student.id]?.[column.id] !== null &&
                              scores[student.id]?.[column.id] !== undefined,
                          ).length;
                          return (
                            <tr key={student.id}>
                              <td>{String(student.number).padStart(2, '0')}</td>
                              <td className="student-name">{student.name}</td>
                              {batch.columns.map((column, colIndex) => (
                                <td key={column.id}>
                                  {column.activityId ? (
                                    <span className="quick-matrix-readonly">
                                      {scores[student.id]?.[column.id] ?? '—'}
                                    </span>
                                  ) : (
                                    <input
                                      className="score-input"
                                      type="number"
                                      aria-label={`${student.name}, ${column.label}`}
                                      min="0"
                                      max={headerDraft[column.id]?.maxPoints ?? column.maxPoints}
                                      step="0.01"
                                      placeholder="—"
                                      value={scores[student.id]?.[column.id] ?? ''}
                                      disabled={hasHeaderChanges}
                                      onPaste={(event) => paste(event, rowIndex, colIndex)}
                                      onChange={(event) =>
                                        updateScore(student.id, column.id, event.target.value)
                                      }
                                    />
                                  )}
                                </td>
                              ))}
                              {partTotals.map((part) => (
                                <td
                                  className="quick-matrix-part-total"
                                  key={`part-total-${part.part}`}
                                >
                                  <strong className={part.complete ? '' : 'pending-label'}>
                                    {part.complete
                                      ? `${fmt(part.points)} / 25`
                                      : `Pendiente, ${fmt(part.points)} / 25`}
                                  </strong>
                                  <small>
                                    {part.entered}/
                                    {plural(part.columns.length, 'renglón', 'renglones')}
                                    {part.raw > 25 ? ', máximo oficial aplicado' : ''}
                                  </small>
                                </td>
                              ))}
                              <td>
                                <strong>{fmt(total)}</strong>
                                <small>
                                  {completed}/{plural(batch.columns.length, 'nota')}
                                </small>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="toolbar quick-matrix-save">
                    <button
                      type="submit"
                      className="button primary"
                      disabled={!scoreDirty || busy || hasHeaderChanges}
                    >
                      <Save size={16} /> Guardar notas
                    </button>
                    {scoreDirty && (
                      <button type="button" className="button secondary" onClick={notes.discard}>
                        Descartar cambios
                      </button>
                    )}
                    <button
                      type="button"
                      className="button secondary"
                      disabled={busy || scoreDirty || !hasHeaderChanges}
                      onClick={() => void saveHeaders()}
                    >
                      <Save size={15} /> Guardar configuración
                    </button>
                    <span className="muted">
                      {hasHeaderChanges
                        ? 'Guarda primero la configuración para habilitar las notas.'
                        : scoreDirty
                          ? 'Sin guardar; se conserva en este equipo al cambiar de apartado.'
                          : 'Los campos vacíos conservan estado pendiente.'}
                    </span>
                  </div>
                </fieldset>
              </form>
              {resolveColumn && (
                <div className="panel quick-matrix-resolver">
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">Configuración del renglón</p>
                      <h3>¿Qué evaluaste?</h3>
                      <p className="muted">
                        Vincúlalo a una actividad ya preparada o crea una nota directa. Su puntaje
                        permanece en la parte que seleccionaste y no se suma dos veces.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setResolveColumn('')}
                    >
                      Cerrar
                    </button>
                  </div>
                  <form onSubmit={resolve}>
                    <label className="check-label">
                      <input
                        type="checkbox"
                        checked={useExisting}
                        onChange={(event) => setUseExisting(event.target.checked)}
                      />
                      <span>Vincular a una actividad ya preparada</span>
                    </label>
                    {useExisting ? (
                      <label>
                        Actividad
                        <select
                          required
                          value={resolveActivityId}
                          onChange={(event) => setResolveActivityId(event.target.value)}
                        >
                          <option value="">Selecciona la actividad</option>
                          {remote.data.activities.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.title}, {categoryNames[item.category] ?? item.category}, máx.{' '}
                              {fmt(item.maxPoints)}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <div className="quick-resolve-fields">
                        <label>
                          Qué actividad evaluaste
                          <input
                            required
                            maxLength={250}
                            value={resolveTitle}
                            onChange={(event) => setResolveTitle(event.target.value)}
                          />
                        </label>
                        <label>
                          Categoría
                          <select
                            value={resolveCategory}
                            onChange={(event) =>
                              setResolveCategory(event.target.value as ActivityCategoryKey)
                            }
                          >
                            {labels.map((item) => (
                              <option key={item.key} value={item.key}>
                                {item.label}
                              </option>
                            ))}
                            <option value="extra">Puntos extra</option>
                          </select>
                        </label>
                        <label>
                          Fecha
                          <input
                            type="date"
                            min={remote.data.periodDates.start}
                            max={remote.data.periodDates.end}
                            required
                            value={resolveDate}
                            onChange={(event) => setResolveDate(event.target.value)}
                          />
                        </label>
                      </div>
                    )}
                    <div className="toolbar">
                      <button
                        className="button primary"
                        disabled={busy || !batch || dirty || (useExisting && !resolveActivityId)}
                      >
                        <Check size={16} />
                        {useExisting ? 'Vincular notas' : 'Crear actividad simple y vincular notas'}
                      </button>
                      {dirty && (
                        <small className="muted">
                          Guarda los cambios de la matriz antes de integrarla.
                        </small>
                      )}
                    </div>
                  </form>
                </div>
              )}
            </>
          ) : !createOpen ? (
            <div className="empty-state quick-matrix-empty">
              <h3>Todavía no hay capturas en {course.code}</h3>
              <p>
                Crea una captura: eliges la parte del período y defines sus renglones. No necesitas
                preparar actividades antes; luego puedes vincular cada renglón a una actividad si
                hace falta.
              </p>
              <button type="button" className="button primary" onClick={() => setCreateOpen(true)}>
                <Plus size={16} /> Nueva captura rápida
              </button>
            </div>
          ) : null}
        </fieldset>
      )}
    </section>
  );
}
