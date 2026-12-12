'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, LoaderCircle, Plus, Save, Settings2, Trash2 } from 'lucide-react';
import { apiPost, errorText, useRemote } from '@/lib/client';
import type {
  ActivityCategoryKey,
  Course,
  PeriodSheetCaptureKey,
  PeriodSheetPlan,
  PeriodSheetView,
} from '@/lib/model';
import { parsePeriodScorePaste } from '@/lib/period-sheet-paste';

const fmt = (value: number | null | undefined) =>
  value == null ? '—' : new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 }).format(value);
type SheetCategory = PeriodSheetView['categories'][number];
const labels: Record<PeriodSheetCaptureKey, string> = {
  participation: 'Participación',
  discipline: 'Disciplina',
  exam: 'Examen',
  notebook: 'Libreta',
};
const sheetCategory = (key: PeriodSheetCaptureKey): ActivityCategoryKey =>
  key === 'discipline' ? 'participation' : key;
function matches(column: PeriodSheetPlan['columns'][number], key: PeriodSheetCaptureKey) {
  if (key === 'participation')
    return (
      column.category === 'participation' &&
      (column.captureKey === 'participation' || !column.captureKey)
    );
  if (key === 'discipline')
    return column.category === 'participation' && column.captureKey === 'discipline';
  return column.category === key && (column.captureKey === key || !column.captureKey);
}
function newColumn(
  category: SheetCategory,
  label: string,
  max: number,
  key: PeriodSheetCaptureKey,
) {
  return {
    id: crypto.randomUUID(),
    label,
    maxPoints: max,
    date: null,
    category: category.key,
    group: category.group ?? category.label,
    competency: category.competency,
    captureKey: key,
  };
}

export default function PeriodEvaluationPanel({
  courses,
  period,
  captureType,
  sameCategoryActivityCount = 0,
  onOpenPlan,
}: {
  courses: Course[];
  period: string;
  captureType: PeriodSheetCaptureKey;
  sameCategoryActivityCount?: number;
  onOpenPlan: () => void;
}) {
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const [dirty, setDirty] = useState(false);
  const selected = courses.find((course) => course.id === courseId) ?? courses[0];
  const remote = useRemote<PeriodSheetView>('period-sheet', {
    period,
    courseId: selected?.id ?? '',
  });
  return (
    <section className="panel period-evaluation" aria-labelledby="period-evaluation-title">
      <div className="table-toolbar">
        <div>
          <p className="eyebrow">CAPTURA DIRECTA</p>
          <h2 id="period-evaluation-title">
            {labels[captureType]} · {period}
          </h2>
          <p className="muted">
            Lista independiente para esta nota; sus resultados alimentan el resumen del período.
          </p>
        </div>
        <div className="toolbar">
          <span className="pill">Período activo · {period}</span>
          {courses.length > 1 && (
            <label>
              Curso
              <select
                aria-label={`Curso de ${labels[captureType]}`}
                value={selected?.id ?? ''}
                disabled={dirty}
                onChange={(event) => setCourseId(event.target.value)}
              >
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.code}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      {captureType === 'exam' && sameCategoryActivityCount > 0 && (
        <div className="notice" role="note">
          <strong>
            Hay {sameCategoryActivityCount} actividad{sameCategoryActivityCount === 1 ? '' : 'es'}{' '}
            de Examen preparada{sameCategoryActivityCount === 1 ? '' : 's'} en {period}.
          </strong>{' '}
          Si guardas esta captura directa, sus notas seguirán visibles como evidencia en el libro,
          pero no se sumarán junto con esta nota para evitar duplicar puntos.
        </div>
      )}
      {captureType === 'notebook' && (
        <div className="notice" role="note">
          <strong>Elige una sola forma de completar Libretas:</strong> con esta captura directa, las
          notas de actividades y revisiones diarias de esa categoría se conservan como evidencia,
          pero no se vuelven a sumar.{' '}
          {sameCategoryActivityCount > 0
            ? `Hay ${sameCategoryActivityCount} actividad${sameCategoryActivityCount === 1 ? '' : 'es'} de Libreta preparada${sameCategoryActivityCount === 1 ? '' : 's'} en ${period}.`
            : ''}
        </div>
      )}
      {captureType === 'participation' && (
        <div className="notice" role="note">
          <strong>
            Esta nota directa sustituye la dimensión Participación del registro diario.
          </strong>{' '}
          Las actividades preparadas en Participación quedan visibles como evidencia, sin sumarse
          otra vez.{' '}
          {sameCategoryActivityCount > 0
            ? `Hay ${sameCategoryActivityCount} actividad${sameCategoryActivityCount === 1 ? '' : 'es'} en esa categoría para ${period}.`
            : ''}
        </div>
      )}
      {captureType === 'discipline' && (
        <div className="notice" role="note">
          <strong>Esta nota sustituye solo Disciplina dentro de los 15 puntos.</strong> Asistencia,
          Participación y Comportamiento diarios se conservan por separado.
        </div>
      )}
      {remote.error && (
        <div className="notice warning" role="alert">
          {remote.error}
          <button type="button" className="text-button" onClick={remote.reload}>
            Reintentar
          </button>
        </div>
      )}
      {remote.loading && (
        <p role="status">
          <LoaderCircle className="spin" size={16} /> Cargando la lista…
        </p>
      )}
      {remote.data && !remote.loading && (
        <SheetEditor
          key={period + selected?.id + captureType + remote.data.plan.revision}
          data={remote.data}
          courseCode={selected?.code ?? ''}
          captureType={captureType}
          onDirty={setDirty}
          onReload={remote.reload}
          onOpenPlan={onOpenPlan}
        />
      )}
    </section>
  );
}

function SheetEditor({
  data,
  courseCode,
  captureType,
  onDirty,
  onReload,
  onOpenPlan,
}: {
  data: PeriodSheetView;
  courseCode: string;
  captureType: PeriodSheetCaptureKey;
  onDirty: (dirty: boolean) => void;
  onReload: () => void;
  onOpenPlan: () => void;
}) {
  const storageKey = `period-sheet-notes:${data.courseId}:${data.plan.period}`;
  const [restored] = useState(() => {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      return value?.revision === data.plan.revision && value.scores
        ? (value as { revision: number; scores: Record<string, Record<string, number | null>> })
        : null;
    } catch {
      return null;
    }
  });
  const [plan, setPlan] = useState(data.plan),
    [draft, setDraft] = useState(data.plan),
    [configuring, setConfiguring] = useState(false),
    [confirmedRevision, setConfirmedRevision] = useState(data.plan.revision);
  const initial = Object.fromEntries(data.rows.map((row) => [row.student.id, row.result.scores]));
  const [scores, setScores] = useState<Record<string, Record<string, number | null>>>(() =>
    Object.fromEntries(
      data.rows.map((row) => [
        row.student.id,
        Object.fromEntries(
          data.plan.columns.map((column) => {
            const value = restored?.scores[row.student.id]?.[column.id];
            return [
              column.id,
              value === null ||
              (typeof value === 'number' &&
                Number.isFinite(value) &&
                value >= 0 &&
                value <= column.maxPoints)
                ? value
                : row.result.scores[column.id],
            ];
          }),
        ),
      ]),
    ),
  );
  const [savedScores, setSavedScores] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [sortBy, setSortBy] = useState<'manual' | 'date'>('manual');
  const categories = new Map(data.categories.map((item) => [item.key, item]));
  const category = categories.get(sheetCategory(captureType));
  const dimension = captureType === 'participation' || captureType === 'discipline';
  const dimensionMax = dimension
    ? ((category?.weight ?? 0) * (category?.dailyWeights?.[captureType] ?? 0)) / 100
    : null;
  const visible = plan.columns.filter((column) => matches(column, captureType));
  const visibleDraft = draft.columns.filter((column) => matches(column, captureType));
  const scoreDirty = JSON.stringify(scores) !== JSON.stringify(savedScores),
    configDirty = JSON.stringify(plan) !== JSON.stringify(draft);
  const legacyParticipation = plan.columns.some(
    (column) => column.category === 'participation' && !column.captureKey,
  );
  const hasLegacyMode = plan.columns.some((column) => !column.category);
  const directAssigned = (key: ActivityCategoryKey) =>
    draft.columns
      .filter(
        (column) =>
          column.category === key &&
          column.captureKey !== 'participation' &&
          column.captureKey !== 'discipline',
      )
      .reduce((sum, column) => sum + column.maxPoints, 0);
  const participationColumns = draft.columns.filter(
    (column) => column.category === 'participation',
  );
  const mixedParticipation =
    participationColumns.some(
      (column) => column.captureKey === 'participation' || column.captureKey === 'discipline',
    ) &&
    participationColumns.some(
      (column) => column.captureKey !== 'participation' && column.captureKey !== 'discipline',
    );
  const invalid =
    categorized(draft.columns) &&
    (draft.columns.some((column) => !column.category) ||
      data.categories.some(
        (item) => item.key !== 'participation' && directAssigned(item.key) > item.weight,
      ) ||
      directAssigned('participation') > (categories.get('participation')?.weight ?? 0) ||
      mixedParticipation);
  useEffect(() => {
    try {
      if (scoreDirty)
        localStorage.setItem(storageKey, JSON.stringify({ revision: plan.revision, scores }));
      else localStorage.removeItem(storageKey);
    } catch {}
  }, [storageKey, scoreDirty, scores, plan.revision]);
  useEffect(() => {
    if (!scoreDirty && !configDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [scoreDirty, configDirty]);
  useEffect(() => {
    onDirty(scoreDirty || configDirty || busy);
  }, [scoreDirty, configDirty, busy, onDirty]);
  function dirty() {
    setMessage('');
  }
  function editColumn(id: string, patch: Partial<PeriodSheetPlan['columns'][number]>) {
    setDraft((current) => ({
      ...current,
      columns: current.columns.map((column) =>
        column.id === id ? { ...column, ...patch } : column,
      ),
    }));
    dirty();
  }
  function addDefaultColumn(label: string, globalNotebook = false) {
    if (!category) return null;
    const remaining = Math.max(
      0,
      Math.round((category.weight - directAssigned(sheetCategory(captureType))) * 100) / 100,
    );
    if (dimension && !(dimensionMax && dimensionMax > 0)) return null;
    if ((captureType === 'exam' || captureType === 'notebook') && remaining <= 0) return null;
    const max = dimension
      ? (category.dailyMax ?? 10)
      : captureType === 'notebook' && !globalNotebook
        ? Math.min(category.dailyMax ?? 2, remaining)
        : remaining;
    return max > 0 ? newColumn(category, label, max, captureType) : null;
  }
  async function savePlan(value: PeriodSheetPlan) {
    setBusy(true);
    onDirty(true);
    setError('');
    setMessage('');
    try {
      const saved = await apiPost<PeriodSheetPlan>('period-sheet-plan', value);
      const next = Object.fromEntries(
        data.rows.map((row) => [
          row.student.id,
          Object.fromEntries(
            saved.columns.map((column) => [
              column.id,
              scores[row.student.id]?.[column.id] ?? row.result.scores[column.id] ?? null,
            ]),
          ),
        ]),
      );
      setPlan(saved);
      setDraft(saved);
      setConfirmedRevision(saved.revision);
      setScores(next);
      setSavedScores(structuredClone(next));
      setConfiguring(false);
      setMessage('Configuración guardada. La captura está integrada al período.');
      onDirty(false);
    } catch (cause) {
      setError(errorText(cause));
      onDirty(true);
    } finally {
      setBusy(false);
    }
  }
  function start(globalNotebook = false) {
    const column = addDefaultColumn(
      captureType === 'notebook'
        ? globalNotebook
          ? 'Nota global de libreta'
          : 'Revisión de libreta 1'
        : labels[captureType],
      globalNotebook,
    );
    if (!column) {
      setError('No quedan puntos disponibles o falta configurar el peso de esta captura.');
      return;
    }
    void savePlan({ ...plan, enabled: true, columns: [...plan.columns, column] });
  }
  function addColumn() {
    const column = addDefaultColumn(
      captureType === 'notebook'
        ? `Revisión de libreta ${visibleDraft.length + 1}`
        : `${labels[captureType]} ${visibleDraft.length + 1}`,
    );
    if (column) {
      setDraft((current) => ({ ...current, columns: [...current.columns, column] }));
      dirty();
    }
  }
  async function saveGrades() {
    setBusy(true);
    onDirty(true);
    setError('');
    setMessage('');
    try {
      const receipt = await apiPost<{ revision: number }>('period-sheet-grades', {
        period: plan.period,
        courseId: data.courseId,
        revision: plan.revision,
        rows: data.rows.map((row) => ({
          studentId: row.student.id,
          scores: scores[row.student.id],
        })),
      });
      const next = { ...plan, revision: receipt.revision };
      setPlan(next);
      setDraft(next);
      setConfirmedRevision(next.revision);
      setSavedScores(structuredClone(scores));
      onDirty(false);
      setMessage(`${labels[captureType]} guardada. El libro del período ya refleja esta captura.`);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const columns =
    sortBy === 'date'
      ? [...visible].sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'))
      : visible;
  function pasteScores(row: number, column: number, text: string) {
    const result = parsePeriodScorePaste(
      text,
      row,
      column,
      data.rows.map((item) => ({ id: item.student.id })),
      columns,
    );
    if (result.error) {
      setError(result.error);
      return;
    }
    setError('');
    setMessage(`Se pegaron ${result.updates.length} celdas. Pulsa Guardar ${labels[captureType]}.`);
    setScores((current) => {
      const next = { ...current };
      for (const item of result.updates)
        next[item.studentId] = { ...next[item.studentId], [item.columnId]: item.score };
      return next;
    });
  }
  const legacyDisciplineBlocked =
    captureType === 'discipline' && legacyParticipation && !visible.length;
  const cannotMix = hasLegacyMode && plan.columns.length > 0;
  const assignedDirect = directAssigned(sheetCategory(captureType));

  return (
    <>
      {error && (
        <div className="notice warning" role="alert">
          {error}
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              if (window.confirm('¿Descartar el borrador y volver a cargar la captura?')) {
                localStorage.removeItem(storageKey);
                onDirty(false);
                onReload();
              }
            }}
          >
            Recargar captura
          </button>
        </div>
      )}
      {message && (
        <div className="notice success" role="status">
          {message}
        </div>
      )}
      <div className="quick-capture-heading">
        <div>
          <p className="eyebrow">CALIFICAR · {courseCode}</p>
          <h2>{labels[captureType]}</h2>
          <p className="muted">
            Una lista propia para esta nota; guarda aquí y aparece en el resumen del período.
          </p>
        </div>
        <span className="pill">
          {category?.label ?? labels[captureType]} · {fmt(category?.weight)} pts
        </span>
      </div>
      {dimension ? (
        <div className="notice">
          Esta nota reemplaza solo {labels[captureType].toLowerCase()} dentro de los 15 puntos.
          Comportamiento diario sigue calculándose desde Asistencia. Aporte máximo:{' '}
          {fmt(dimensionMax)} puntos.
        </div>
      ) : (
        <div className="notice">
          La nota directa entra en {labels[captureType].toLowerCase()}. Si hay actividades en esa
          misma categoría, quedan como evidencia y no se suman otra vez.
        </div>
      )}
      {cannotMix && (
        <div className="notice warning">
          Este período usa la modalidad antigua sobre 100; no se puede mezclar con las capturas por
          categoría.
        </div>
      )}
      {legacyDisciplineBlocked && (
        <div className="notice warning">
          Ya existe una captura antigua que ocupa los 15 puntos completos de Participación,
          Comportamiento y Disciplina. No se puede añadir Disciplina sin redistribuirla primero.
        </div>
      )}

      {!visible.length && !configuring && !cannotMix && !legacyDisciplineBlocked && (
        <div className="period-sheet-start">
          {captureType === 'notebook' ? (
            <>
              <p>
                Escoge cómo registrar la libreta. Puedes poner una nota global o llevar cada
                revisión por separado.
              </p>
              <div className="toolbar">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !category}
                  onClick={() => start(true)}
                >
                  <Plus size={16} /> Una nota global · {fmt(category?.weight)} pts
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || !category}
                  onClick={() => start(false)}
                >
                  Revisiones · {fmt(category?.dailyMax ?? 2)} pts cada una
                </button>
              </div>
            </>
          ) : (
            <>
              <p>
                {dimension
                  ? 'La nota se convierte al peso configurado para esta dimensión.'
                  : 'La captura usa el máximo disponible de esta categoría.'}
              </p>
              <button
                type="button"
                className="button primary"
                disabled={busy || !category || (dimension && !(dimensionMax && dimensionMax > 0))}
                onClick={() => start()}
              >
                <Plus size={16} /> Iniciar {labels[captureType]}
              </button>
              {dimension && !(dimensionMax && dimensionMax > 0) && (
                <div className="notice warning">
                  <span>
                    Configura el reparto de los 15 puntos entre participación, comportamiento y
                    disciplina antes de capturar esta nota.
                  </span>
                  <button type="button" className="button secondary" onClick={onOpenPlan}>
                    <Settings2 size={15} /> Configurar reparto
                  </button>
                </div>
              )}
            </>
          )}
          {!plan.columns.length && (
            <details className="period-sheet-source">
              <summary>Modalidad antigua sobre 100</summary>
              <p className="muted">
                Es exclusiva; no combina con actividades ni capturas por categorías.
              </p>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() =>
                  void savePlan({
                    ...plan,
                    enabled: true,
                    columns: [
                      {
                        id: crypto.randomUUID(),
                        label: 'Nota del período',
                        maxPoints: 100,
                        date: null,
                      },
                    ],
                  })
                }
              >
                <Plus size={16} /> Calificar sobre 100
              </button>
            </details>
          )}
        </div>
      )}

      {visible.length > 0 && (
        <>
          <div className="toolbar period-sheet-actions">
            <strong>{labels[captureType]}</strong>
            <span className="muted">
              {dimension
                ? `Aporte máximo: ${fmt(dimensionMax)} pts`
                : `${fmt(assignedDirect)} / ${fmt(category?.weight)} pts distribuidos`}
            </span>
            <button
              type="button"
              className="button secondary"
              disabled={busy || scoreDirty}
              onClick={() => {
                setDraft(plan);
                setConfiguring(!configuring);
              }}
            >
              <Settings2 size={16} />
              {configuring ? 'Cerrar edición' : 'Editar máximos'}
            </button>
            <label>
              Orden
              <select
                aria-label="Orden de columnas"
                value={sortBy}
                disabled={configuring}
                onChange={(event) => setSortBy(event.target.value as 'manual' | 'date')}
              >
                <option value="manual">Orden actual</option>
                <option value="date">Por fecha</option>
              </select>
            </label>
          </div>
          {!plan.enabled && (
            <div className="notice">
              Esta captura está guardada, pero aún no participa en el período.{' '}
              <button
                type="button"
                className="text-button"
                disabled={busy || scoreDirty || configDirty}
                onClick={() => void savePlan({ ...plan, enabled: true })}
              >
                Integrar en el período
              </button>
            </div>
          )}
        </>
      )}

      {configuring && (
        <form
          className="period-sheet-config"
          onSubmit={(event) => {
            event.preventDefault();
            void savePlan({ ...draft, enabled: true });
          }}
        >
          <p className="muted">
            Edita las columnas de {labels[captureType]}. Las otras capturas se conservan sin
            mostrarse aquí.
          </p>
          {invalid && (
            <div className="notice warning" role="alert">
              Revisa la distribución: no puede superar el máximo de su categoría ni mezclar el
              cálculo diario completo con Participación/Disciplina directas.
            </div>
          )}
          <fieldset disabled={busy} className="bare-fieldset">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Qué evaluarás</th>
                    <th>Máximo</th>
                    <th>Fecha opcional</th>
                    <th>Orden</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDraft.map((column, index) => (
                    <tr key={column.id}>
                      <td>
                        <input
                          aria-label={`Nombre de ${labels[captureType]} ${index + 1}`}
                          required
                          maxLength={160}
                          value={column.label}
                          onChange={(event) => editColumn(column.id, { label: event.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          aria-label={`Máximo de ${column.label}`}
                          className="score-input"
                          type="number"
                          min={0.01}
                          max={100}
                          step={0.01}
                          required
                          value={column.maxPoints}
                          onChange={(event) =>
                            editColumn(column.id, { maxPoints: Number(event.target.value) })
                          }
                        />
                      </td>
                      <td>
                        <input
                          aria-label={`Fecha de ${column.label}`}
                          type="date"
                          value={column.date ?? ''}
                          onChange={(event) =>
                            editColumn(column.id, { date: event.target.value || null })
                          }
                        />
                      </td>
                      <td>
                        <div className="toolbar">
                          <button
                            type="button"
                            className="button secondary"
                            aria-label={`Mover ${column.label} arriba`}
                            disabled={index === 0}
                            onClick={() => {
                              const order = visibleDraft;
                              const source = draft.columns.findIndex(
                                  (item) => item.id === order[index].id,
                                ),
                                target = draft.columns.findIndex(
                                  (item) => item.id === order[index - 1]?.id,
                                );
                              if (target < 0) return;
                              const next = [...draft.columns];
                              const [moved] = next.splice(source, 1);
                              next.splice(target, 0, moved);
                              setDraft((value) => ({ ...value, columns: next }));
                              dirty();
                            }}
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            className="button secondary"
                            aria-label={`Mover ${column.label} abajo`}
                            disabled={index === visibleDraft.length - 1}
                            onClick={() => {
                              const order = visibleDraft;
                              const source = draft.columns.findIndex(
                                  (item) => item.id === order[index].id,
                                ),
                                target = draft.columns.findIndex(
                                  (item) => item.id === order[index + 1]?.id,
                                );
                              if (target < 0) return;
                              const next = [...draft.columns];
                              const [moved] = next.splice(source, 1);
                              next.splice(target, 0, moved);
                              setDraft((value) => ({ ...value, columns: next }));
                              dirty();
                            }}
                          >
                            <ArrowDown size={14} />
                          </button>
                        </div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="button secondary"
                          aria-label={`Quitar ${column.label}`}
                          disabled={data.rows.some(
                            (row) =>
                              scores[row.student.id]?.[column.id] !== null &&
                              scores[row.student.id]?.[column.id] !== undefined,
                          )}
                          onClick={() => {
                            setDraft((current) => ({
                              ...current,
                              columns: current.columns.filter((item) => item.id !== column.id),
                            }));
                            dirty();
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
            <div className="toolbar">
              <button
                type="button"
                className="button secondary"
                disabled={
                  draft.columns.length >= 100 ||
                  ((captureType === 'exam' || captureType === 'notebook') &&
                    assignedDirect >= (category?.weight ?? 0))
                }
                onClick={addColumn}
              >
                <Plus size={15} /> Añadir otra columna
              </button>
              <strong>
                {dimension
                  ? `Aporte máximo: ${fmt(dimensionMax)} pts`
                  : `${fmt(assignedDirect)} / ${fmt(category?.weight)} pts`}
              </strong>
              <button className="button primary" disabled={!draft.columns.length || invalid}>
                <Save size={15} /> Guardar cambios
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setDraft(plan);
                  setConfiguring(false);
                  onDirty(scoreDirty);
                }}
              >
                Cancelar
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {visible.length > 0 && !configuring && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveGrades();
          }}
        >
          <fieldset className="bare-fieldset" disabled={busy}>
            <p className="muted">
              Pega desde Excel un bloque tabulado en la primera celda. Se valida todo antes de
              modificar la lista.
            </p>
            <div className="table-wrap period-sheet-table-wrap">
              <table className="data-table period-sheet-table">
                <thead>
                  <tr>
                    <th>N.º</th>
                    <th>Estudiante</th>
                    {columns.map((column) => (
                      <th key={column.id}>
                        {column.label}
                        <small>
                          Máximo {fmt(column.maxPoints)} pts{column.date ? ` · ${column.date}` : ''}
                        </small>
                      </th>
                    ))}
                    <th>{dimension ? 'Aporte al período' : 'Total / categoría'}</th>
                    <th>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row, rowIndex) => {
                    const values = columns.map(
                      (column) => scores[row.student.id]?.[column.id] ?? null,
                    );
                    const pending = values.filter((value) => value === null).length;
                    const rawPossible = columns.reduce((sum, column) => sum + column.maxPoints, 0);
                    const rawEarned = columns.reduce(
                      (sum, column) => sum + (scores[row.student.id]?.[column.id] ?? 0),
                      0,
                    );
                    const earned =
                      dimension && rawPossible
                        ? Math.round((rawEarned / rawPossible) * (dimensionMax ?? 0) * 100) / 100
                        : rawEarned;
                    const maximum = dimension ? dimensionMax : category?.weight;
                    const complete = dimension || rawPossible === category?.weight;
                    return (
                      <tr key={row.student.id}>
                        <td>{String(row.student.number).padStart(2, '0')}</td>
                        <td className="student-name">{row.student.name}</td>
                        {columns.map((column, columnIndex) => (
                          <td key={column.id}>
                            <input
                              className="score-input"
                              aria-label={`${row.student.name} · ${column.label}`}
                              type="number"
                              min={0}
                              max={column.maxPoints}
                              step={0.01}
                              placeholder="—"
                              value={scores[row.student.id]?.[column.id] ?? ''}
                              onPaste={(event) => {
                                const text = event.clipboardData.getData('text/plain');
                                if (!text.includes('\t') && !text.includes('\n')) return;
                                event.preventDefault();
                                const result = parsePeriodScorePaste(
                                  text,
                                  rowIndex,
                                  columnIndex,
                                  data.rows.map((item) => ({ id: item.student.id })),
                                  columns,
                                );
                                if (result.error) {
                                  setError(result.error);
                                  return;
                                }
                                setError('');
                                setMessage(
                                  `Se pegaron ${result.updates.length} celdas. Pulsa Guardar ${labels[captureType]}.`,
                                );
                                setScores((current) => {
                                  const next = { ...current };
                                  for (const update of result.updates)
                                    next[update.studentId] = {
                                      ...next[update.studentId],
                                      [update.columnId]: update.score,
                                    };
                                  return next;
                                });
                              }}
                              onChange={(event) => {
                                const score =
                                  event.target.value === '' ? null : Number(event.target.value);
                                setScores((current) => ({
                                  ...current,
                                  [row.student.id]: {
                                    ...current[row.student.id],
                                    [column.id]: score,
                                  },
                                }));
                                dirty();
                              }}
                            />
                          </td>
                        ))}
                        <td>
                          <strong>
                            {fmt(earned)} / {fmt(maximum)}
                          </strong>
                          <small className="cell-description">
                            {dimension
                              ? `${fmt(rawEarned)} / ${fmt(rawPossible)} en esta captura`
                              : pending
                                ? `${pending} pendiente(s)`
                                : complete
                                  ? ''
                                  : `Faltan ${fmt((category?.weight ?? 0) - rawPossible)} puntos por distribuir`}
                          </small>
                        </td>
                        <td>
                          {pending
                            ? `${pending} pendiente(s)`
                            : complete
                              ? 'Completa'
                              : 'Completar máximo'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!data.rows.length && (
              <p className="empty-state compact">
                Añade estudiantes al curso para escribir sus notas.
              </p>
            )}
            <div className="toolbar period-sheet-actions">
              <button className="button primary" disabled={!scoreDirty || busy}>
                <Save size={16} /> Guardar {labels[captureType]}
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={!scoreDirty || busy}
                onClick={() => {
                  setScores(structuredClone(savedScores));
                  setDraft(plan);
                  onDirty(false);
                  setError('');
                }}
              >
                Descartar cambios
              </button>
              {scoreDirty && (
                <span className="muted">
                  Borrador sin guardar; se conserva al cambiar de apartado.
                </span>
              )}
            </div>
          </fieldset>
        </form>
      )}
    </>
  );
}

function categorized(columns: PeriodSheetPlan['columns']) {
  return columns.some((column) => Boolean(column.category));
}
