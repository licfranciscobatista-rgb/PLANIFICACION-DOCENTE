'use client';

import { useEffect, useMemo, useState } from 'react';
import { ClipboardList, Download, Link2, LoaderCircle, Pencil, Search, Table2 } from 'lucide-react';
import { apiPost, downloadJson, useRemote } from '@/lib/client';
import type { TeacherLedgerColumn, TeacherLedgerSummary } from '@/lib/model';
import {
  PERIOD_GRADE_LABELS,
  comparablePeriodScore,
  profileChangesGrade,
} from '@/lib/profile-grade';
import { buildLedgerCsv } from '@/lib/grade-capture-helpers';
import {
  partEditorColumns,
  undoCells,
  type PartEditorColumn,
  type PartSheet,
} from '@/lib/part-grade-editor';
import { useEvaluationProfile } from './evaluation-profile-context';
import PartActivityAssign from './part-activity-assign';
import PartGradePanel, { type PartSaveResult, type PartSelection } from './part-grade-panel';
import DailyWindowControl from './daily-window';
import { plural, pluralWord } from '@/lib/plural';

const fmt = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
const dailyNames = {
  participation: 'Participación',
  behavior: 'Comportamiento',
  discipline: 'Disciplina',
} as const;
const categoryNames: Record<TeacherLedgerColumn['category'], string> = {
  exam: 'Examen',
  participation: 'Participación',
  notebook: 'Libreta y tareas',
  sequence: 'Trabajo para entregar',
  homework: 'Práctica para casa',
  extra: 'Puntos extra',
  behavior: 'Conducta',
  discipline: 'Disciplina',
};

type LastPartSave = PartSaveResult & { selection: PartSelection; period: string };

export default function TeacherLedgerPanel({
  courseId,
  courseCode,
  onOpenCapture,
}: {
  courseId?: string;
  courseCode?: string;
  /** Lleva a Calificar · captura directa de un curso, para crear las columnas de una parte. */
  onOpenCapture?: (courseId: string) => void;
}) {
  const [period, setPeriod] = useState<string>();
  const profile = useEvaluationProfile();
  const remote = useRemote<TeacherLedgerSummary>('teacher-ledger', {
    ...(period ? { period } : {}),
    ...(courseId ? { courseId } : {}),
  });
  const [course, setCourse] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const courses = useMemo(
    () => [
      ...new Map((remote.data?.rows ?? []).map((row) => [row.course.id, row.course])).values(),
    ],
    [remote.data],
  );
  const selectedCourse = courseId ?? course ?? courses[0]?.id ?? 'all';
  const selectedPeriod = period ?? remote.data?.period ?? 'P2';
  const rows = useMemo(
    () =>
      (remote.data?.rows ?? []).filter(
        (row) =>
          (selectedCourse === 'all' || row.course.id === selectedCourse) &&
          `${row.course.code} ${row.student.name} ${row.student.number}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [remote.data, selectedCourse, search],
  );
  const showProfile =
    profileChangesGrade(profile) ||
    rows.some(
      (row) =>
        row.profileGrade &&
        (row.profileGrade.method !== 'weighted_categories' ||
          (row.profileGrade.score !== null &&
            row.profileGrade.label !== String(row.profileGrade.score))),
    );
  const groups = useMemo(
    () =>
      (remote.data?.groups ?? [])
        .map((group) => ({
          ...group,
          columns: group.columns.filter(
            (column) => selectedCourse === 'all' || column.courseIds.includes(selectedCourse),
          ),
        }))
        .filter((group) => group.columns.length),
    [remote.data, selectedCourse],
  );
  const columns = useMemo(() => groups.flatMap((group) => group.columns), [groups]);
  const categoryGroups = useMemo(() => {
    const grouped = new Map<string, TeacherLedgerSummary['categories']>();
    for (const category of remote.data?.categories ?? []) {
      const label = category.group || category.label;
      grouped.set(label, [...(grouped.get(label) ?? []), category]);
    }
    return [...grouped.entries()].map(([label, categories]) => ({
      key: categories.map((category) => category.key).join('+'),
      label,
      categories,
      weight: categories.reduce((sum, category) => sum + category.weight, 0),
    }));
  }, [remote.data?.categories]);
  const showCourse = selectedCourse === 'all';
  const legacyDirectPlan = Boolean(
    remote.data?.directPlan?.enabled &&
    !remote.data.directPlan.columns.some((column) => Boolean(column.category)),
  );
  const partRows = rows.filter((row) => row.parts?.length === 4);
  const usesParts = (remote.data?.rows ?? []).some((row) => row.parts?.length === 4);
  const [partFilter, setPartFilter] = useState<number | 'all'>('all');
  const visibleParts = partFilter === 'all' ? [1, 2, 3, 4] : [partFilter];
  // Con un curso y una parte elegidos, el libro muestra las columnas de esa parte como en la hoja.
  const detailPart =
    usesParts && partFilter !== 'all' && selectedCourse !== 'all' ? partFilter : null;
  const partSheet = useRemote<PartSheet>(
    'quick-grades',
    { courseId: selectedCourse, period: selectedPeriod },
    detailPart !== null,
  );
  const detailColumns = useMemo(
    () => (detailPart && partSheet.data ? partEditorColumns(partSheet.data, detailPart, '') : []),
    [detailPart, partSheet.data],
  );
  const detailValues = useMemo(() => {
    const values = new Map<string, (number | null)[]>();
    if (detailPart && partSheet.data)
      for (const student of partSheet.data.students)
        values.set(
          student.id,
          partEditorColumns(partSheet.data, detailPart, student.id).map((column) => column.value),
        );
    return values;
  }, [detailPart, partSheet.data]);
  const [editing, setEditing] = useState<PartSelection | null>(null);
  // Columna calificada sin planificar que el docente está uniendo a su actividad.
  const [assigning, setAssigning] = useState<string | null>(null);
  const assigningColumn =
    detailPart !== null ? (detailColumns.find((column) => column.id === assigning) ?? null) : null;
  const linkedColumns = detailColumns.filter((column) => column.activityId).length;
  const [lastSave, setLastSave] = useState<LastPartSave | null>(null);
  const [saveNotice, setSaveNotice] = useState('');
  const [savedCell, setSavedCell] = useState('');
  const [undoing, setUndoing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    if (!savedCell) return;
    const timer = window.setTimeout(() => setSavedCell(''), 2600);
    return () => window.clearTimeout(timer);
  }, [savedCell]);
  const cellKey = (studentId: string, partNumber: number) => `${studentId}:${partNumber}`;
  const selectionFor = (row: (typeof partRows)[number], partNumber: number): PartSelection => ({
    courseId: row.course.id,
    courseCode: row.course.code,
    studentId: row.student.id,
    studentName: row.student.name,
    studentNumber: row.student.number,
    partNumber,
  });
  const editingIndex = editing
    ? partRows.findIndex(
        (row) => row.student.id === editing.studentId && row.course.id === editing.courseId,
      )
    : -1;
  const nextRow = editingIndex >= 0 ? partRows[editingIndex + 1] : undefined;
  const editingKey = editing ? cellKey(editing.studentId, editing.partNumber) : '';
  const editingColumn = editing?.focusColumnId;
  useEffect(() => {
    // Al abrir una casilla o pasar al siguiente estudiante, queda a la vista y fuera del panel.
    if (editingKey)
      document
        .querySelector<HTMLElement>('.part-grade-layout.editing .part-grade-cell.selected')
        ?.closest('td')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [editingKey, editingColumn]);
  function focusCell(key: string) {
    window.requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-part-cell="${key}"]`)?.focus(),
    );
  }
  function closeEditor() {
    if (editing) focusCell(cellKey(editing.studentId, editing.partNumber));
    setEditing(null);
  }
  async function partSaved(result: PartSaveResult, next: boolean) {
    const selection = editing;
    if (!selection) return;
    if (result.cells.length) {
      setLastSave({ ...result, selection, period: selectedPeriod });
      setSaveNotice(
        `Guardado: ${selection.partNumber}.ª parte de N.º ${selection.studentNumber} (${partLabel(result.before)} → ${partLabel(result.after)}).`,
      );
      setSavedCell(cellKey(selection.studentId, selection.partNumber));
      await Promise.all([remote.refresh(), detailPart !== null ? partSheet.refresh() : null]);
    }
    if (next && nextRow)
      setEditing({
        ...selectionFor(nextRow, selection.partNumber),
        focusColumnId: selection.focusColumnId,
      });
    else {
      if (next) setSaveNotice((notice) => `${notice} Era el último estudiante de la lista.`.trim());
      closeEditor();
    }
  }
  async function undoLastSave() {
    if (!lastSave) return;
    setUndoing(true);
    try {
      await apiPost('quick-grade-save-student', {
        courseId: lastSave.selection.courseId,
        period: lastSave.period,
        studentId: lastSave.selection.studentId,
        cells: undoCells(lastSave.cells),
      });
      setSaveNotice(
        `Se deshizo el cambio en la ${lastSave.selection.partNumber}.ª parte de N.º ${lastSave.selection.studentNumber}.`,
      );
      setSavedCell(cellKey(lastSave.selection.studentId, lastSave.selection.partNumber));
      setLastSave(null);
      setRefreshKey((key) => key + 1);
      await Promise.all([remote.refresh(), detailPart !== null ? partSheet.refresh() : null]);
    } catch (problem) {
      setSaveNotice(
        problem instanceof Error ? problem.message : 'No se pudo deshacer el último cambio.',
      );
    } finally {
      setUndoing(false);
    }
  }

  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">
            {courseId ? `Matriz del curso ${courseCode ?? ''}` : 'Registro docente'},{' '}
            {selectedPeriod}
          </p>
          <h1>
            {courseId ? `Matriz de ${courseCode ?? 'este curso'}` : 'Libro de calificaciones'}
          </h1>
          <p className="muted">
            Estudiantes en filas, evidencias y criterios en columnas; los resultados se resumen al
            final de cada fila.
          </p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            className="button secondary"
            disabled={!remote.data || !rows.length}
            onClick={() => {
              if (!remote.data) return;
              const csv = buildLedgerCsv(remote.data, rows, profile.scale.passingScore);
              const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `libro-${selectedCourse}-${remote.data.period}.csv`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Download size={17} /> Exportar Excel (CSV)
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={!remote.data}
            onClick={() =>
              remote.data &&
              downloadJson(`libro-${selectedCourse}-${remote.data.period}.json`, {
                ...remote.data,
                groups,
                rows,
              })
            }
          >
            <Download size={17} /> Descargar JSON
          </button>
        </div>
      </div>
      <div className="notice">
        {remote.data?.directPlan?.enabled && !legacyDirectPlan
          ? 'El cuadro directo y las actividades llegan a la misma matriz. Cada categoría directa aparece una sola vez; las actividades de esa categoría se guardan como evidencia sin duplicar puntos.'
          : 'El resumen convierte las categorías a los puntos del período. Las categorías agrupadas se suman en una columna y conservan el desglose. Los puntos extra se agregan aparte; abajo están las actividades, criterios y competencias.'}
      </div>
      {selectedCourse !== 'all' && /^P[1-4]$/.test(selectedPeriod) && (
        <DailyWindowControl
          courseId={selectedCourse}
          period={selectedPeriod}
          onSaved={remote.reload}
        />
      )}
      <section className="panel ledger-panel">
        <div className="table-toolbar ledger-toolbar">
          <div className="search-field">
            <Search size={17} />
            <input
              aria-label="Buscar en libro general"
              placeholder="Buscar estudiante…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          {!courseId && (
            <label>
              Curso
              <select
                aria-label="Filtrar curso"
                value={selectedCourse}
                onChange={(event) => {
                  setEditing(null);
                  setAssigning(null);
                  setCourse(event.target.value);
                }}
              >
                <option value="all">Todos los cursos</option>
                {courses.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.code}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Período
            <select
              aria-label="Período de calificaciones"
              value={selectedPeriod}
              onChange={(event) => {
                setEditing(null);
                setAssigning(null);
                setLastSave(null);
                setSaveNotice('');
                setPeriod(event.target.value);
              }}
            >
              {(remote.data?.availablePeriods ?? [selectedPeriod]).map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          {usesParts && (
            <label>
              Parte
              <select
                aria-label="Parte del período"
                value={String(partFilter)}
                onChange={(event) => {
                  setEditing(null);
                  setAssigning(null);
                  setPartFilter(event.target.value === 'all' ? 'all' : Number(event.target.value));
                }}
              >
                <option value="all">Las cuatro partes</option>
                {[1, 2, 3, 4].map((number) => (
                  <option key={number} value={number}>
                    {number}.ª parte
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="pill">{plural(rows.length, 'estudiante')}</span>
        </div>
        {remote.loading && !remote.data && (
          <div className="loading-state">
            <LoaderCircle className="spin" /> Preparando el libro general…
          </div>
        )}
        {remote.error && (
          <div className="notice warning" role="alert">
            {remote.error}
          </div>
        )}
        {remote.data && (
          <>
            {partRows.length > 0 && (
              <section className="ledger-development panel" aria-labelledby="period-parts-title">
                <div className="ledger-development-heading">
                  <div>
                    <p className="eyebrow">Libro oficial, {selectedPeriod}</p>
                    <h2 id="period-parts-title">
                      {partFilter === 'all'
                        ? 'Cuatro partes de 25 puntos'
                        : `${partFilter}.ª parte, 25 puntos`}
                    </h2>
                    <p className="muted">
                      Estas partes determinan el acumulado del curso. Las categorías y actividades
                      de abajo se conservan como respaldo y no se suman otra vez.
                    </p>
                    <p className="part-grade-intro">
                      <Pencil size={14} aria-hidden="true" />
                      {detailPart !== null
                        ? ' Toca cualquier nota para corregirla sin salir del libro.'
                        : ' Toca la nota de una parte para corregir sus columnas sin salir del libro. Elige una parte arriba para ver sus columnas.'}
                    </p>
                    {detailPart !== null && detailColumns.length > 0 && (
                      <p className="part-grade-intro">
                        <Link2 size={14} aria-hidden="true" /> Si calificaste sin planificar, usa
                        «Asignar actividad» en cada columna cuando tengas su actividad.{' '}
                        <strong>
                          {linkedColumns} de {detailColumns.length}
                        </strong>{' '}
                        {detailColumns.length === 1 ? 'columna ya tiene' : 'columnas ya tienen'}{' '}
                        actividad.
                      </p>
                    )}
                  </div>
                </div>
                {saveNotice && (
                  <div className="part-grade-saved" role="status">
                    <span>{saveNotice}</span>
                    {lastSave && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={undoing}
                        onClick={() => void undoLastSave()}
                      >
                        {undoing ? 'Deshaciendo…' : 'Deshacer'}
                      </button>
                    )}
                  </div>
                )}
                {assigningColumn && partSheet.data && detailPart !== null && (
                  <PartActivityAssign
                    key={assigningColumn.id}
                    column={assigningColumn}
                    sheet={partSheet.data}
                    part={detailPart}
                    period={selectedPeriod}
                    courseCode={partRows[0]?.course.code ?? ''}
                    onClose={() => setAssigning(null)}
                    onAssigned={async (result) => {
                      const label = assigningColumn.label;
                      await Promise.all([remote.refresh(), partSheet.refresh()]);
                      setRefreshKey((key) => key + 1);
                      setAssigning(null);
                      setLastSave(null);
                      setSaveNotice(
                        `«${label}» quedó unida a «${result.title}» con ${plural(result.savedRows, 'nota')}. Las correcciones desde el libro también se guardan en la actividad.`,
                      );
                    }}
                  />
                )}
                <div className={editing ? 'part-grade-layout editing' : 'part-grade-layout'}>
                  {detailPart !== null ? (
                    <PartDetailTable
                      assigning={assigning}
                      onAssign={(columnId) => {
                        closeEditor();
                        setAssigning((current) => (current === columnId ? null : columnId));
                      }}
                      part={detailPart}
                      courseCode={partRows[0]?.course.code ?? ''}
                      courseId={selectedCourse}
                      rows={partRows}
                      columns={detailColumns}
                      values={detailValues}
                      loading={partSheet.loading && !partSheet.data}
                      error={partSheet.error}
                      editing={editing}
                      savedCell={savedCell}
                      onOpenCapture={onOpenCapture}
                      onEdit={(row, focusColumnId) => {
                        const selected =
                          editing?.studentId === row.student.id &&
                          editing.partNumber === detailPart;
                        setAssigning(null);
                        if (selected && !focusColumnId) closeEditor();
                        else setEditing({ ...selectionFor(row, detailPart), focusColumnId });
                      }}
                    />
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            {showCourse && <th>Curso</th>}
                            <th>N.º</th>
                            <th>Estudiante</th>
                            {visibleParts.map((number) => (
                              <th key={number}>
                                {number}.ª parte<small>25 puntos</small>
                              </th>
                            ))}
                            <th>Acumulado / 100</th>
                            <th>Estado</th>
                          </tr>
                        </thead>
                        <tbody>
                          {partRows.map((row) => (
                            <tr key={row.student.id}>
                              {showCourse && <td>{row.course.code}</td>}
                              <td>{row.student.number}</td>
                              <td className="student-name">{row.student.name}</td>
                              {row
                                .parts!.filter((part) => visibleParts.includes(part.number))
                                .map((part) => {
                                  const key = cellKey(row.student.id, part.number);
                                  const selected =
                                    editing?.studentId === row.student.id &&
                                    editing.courseId === row.course.id &&
                                    editing.partNumber === part.number;
                                  return (
                                    <td key={part.number}>
                                      <button
                                        type="button"
                                        className={
                                          'part-grade-cell' +
                                          (selected ? ' selected' : '') +
                                          (savedCell === key ? ' saved' : '')
                                        }
                                        data-part-cell={key}
                                        aria-expanded={selected}
                                        aria-controls={selected ? 'part-grade-panel' : undefined}
                                        aria-label={`Corregir la ${part.number}.ª parte de ${row.student.name}: ${part.points === null ? 'pendiente' : `${fmt.format(part.points)} de 25`}`}
                                        onClick={() =>
                                          selected
                                            ? closeEditor()
                                            : setEditing(selectionFor(row, part.number))
                                        }
                                      >
                                        {part.points === null ? (
                                          <span className="pending-label">Pendiente</span>
                                        ) : (
                                          <strong>{fmt.format(part.points)} / 25</strong>
                                        )}
                                        <Pencil size={12} aria-hidden="true" />
                                      </button>
                                    </td>
                                  );
                                })}
                              <td>
                                {row.weightedTotal === null ? (
                                  <span className="pending-label">Pendiente</span>
                                ) : (
                                  <strong>{fmt.format(row.weightedTotal)} / 100</strong>
                                )}
                              </td>
                              <td>
                                <span className="pill provisional">
                                  {row.finalized ? 'Completo' : 'En proceso'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {editing && (
                    <PartGradePanel
                      selection={editing}
                      period={selectedPeriod}
                      hasNext={Boolean(nextRow)}
                      refreshKey={refreshKey}
                      onClose={closeEditor}
                      onSaved={partSaved}
                      onOpenCapture={onOpenCapture}
                    />
                  )}
                </div>
              </section>
            )}
            {legacyDirectPlan && (
              <section className="ledger-development panel">
                <h2>Cuadro del período, {selectedPeriod}</h2>
                <p className="muted">
                  Las columnas suman directamente hasta 100. Las actividades se conservan por
                  separado porque este cuadro no está asignado a categorías.
                </p>
                <div
                  className="table-wrap"
                  role="region"
                  tabIndex={0}
                  aria-label="Cuadro del período"
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        {showCourse && <th>Curso</th>}
                        <th>N.º</th>
                        <th>Estudiante</th>
                        {remote.data.directPlan!.columns.map((column) => (
                          <th key={column.id}>
                            {column.label}
                            <small>
                              {fmt.format(column.maxPoints)} {pluralWord(column.maxPoints, 'punto')}
                              {column.date ? ', ' + column.date : ''}
                            </small>
                          </th>
                        ))}
                        <th>Acumulado / 100</th>
                        <th>Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.student.id}>
                          {showCourse && <td>{row.course.code}</td>}
                          <td>{row.student.number}</td>
                          <td>{row.student.name}</td>
                          {remote.data!.directPlan!.columns.map((column) => {
                            const value = row.scores.find((score) => score.key === column.id);
                            return (
                              <td key={column.id}>
                                {value?.points === null || value?.points === undefined
                                  ? 'Pendiente'
                                  : fmt.format(value.points)}
                              </td>
                            );
                          })}
                          <td>
                            {row.weightedTotal === null
                              ? 'Pendiente'
                              : fmt.format(row.weightedTotal)}
                          </td>
                          <td>{row.finalized ? 'Completo' : 'En progreso'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!rows.length && <p>No hay estudiantes para esta selección.</p>}
              </section>
            )}
            {!legacyDirectPlan && (
              <>
                <section
                  className="ledger-development panel"
                  aria-labelledby="grade-development-title"
                >
                  <div className="ledger-development-heading">
                    <div>
                      <p className="eyebrow">Resumen del período {remote.data.period}</p>
                      <h2 id="grade-development-title">
                        {partRows.length === rows.length && rows.length
                          ? 'Categorías conservadas como respaldo'
                          : 'Calificación por estudiante'}
                      </h2>
                      <p className="muted">
                        {partRows.length === rows.length && rows.length
                          ? 'El acumulado oficial de este curso se muestra arriba por partes. Estas categorías no se vuelven a sumar.'
                          : 'Cada categoría lleva sus evidencias a la distribución acordada; las celdas muestran el aporte actual y cuánto falta.'}
                      </p>
                    </div>
                  </div>
                  <div
                    className="table-wrap ledger-category-wrap"
                    tabIndex={0}
                    role="region"
                    aria-label="Resumen por categoría"
                  >
                    <table className="data-table ledger-category-table">
                      <thead>
                        <tr>
                          {showCourse && <th>Curso</th>}
                          <th>N.º</th>
                          <th>Estudiante</th>
                          {categoryGroups.map((category) => (
                            <th key={category.key}>
                              {category.label}
                              <small>
                                {fmt.format(category.weight)} {pluralWord(category.weight, 'punto')}
                              </small>
                            </th>
                          ))}
                          <th>
                            Puntos extra<small>Adicionales</small>
                          </th>
                          <th>Acumulado</th>
                          {showProfile && (
                            <th>
                              Según tu perfil
                              <small>{PERIOD_GRADE_LABELS[profile.periodGrade]}</small>
                            </th>
                          )}
                          <th>Estado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row) => (
                          <tr key={row.student.id}>
                            {showCourse && (
                              <td>
                                <span className="pill">{row.course.code}</span>
                              </td>
                            )}
                            <td className="row-number">
                              {String(row.student.number).padStart(2, '0')}
                            </td>
                            <td className="student-name">{row.student.name}</td>
                            {categoryGroups.map((category) => {
                              const scores = category.categories.map((item) =>
                                row.categories.find((score) => score.key === item.key),
                              );
                              const complete =
                                scores.length === category.categories.length &&
                                scores.every(
                                  (score) =>
                                    score !== undefined &&
                                    score.points !== null &&
                                    score.pending === 0 &&
                                    !score.provisional &&
                                    !score.planIncomplete,
                                );
                              const points = scores.reduce(
                                (sum, score) => sum + (score?.points ?? 0),
                                0,
                              );
                              const pending = scores.reduce(
                                (sum, score) => sum + (score?.pending ?? 0),
                                0,
                              );
                              return (
                                <td key={category.key} className="ledger-category-score">
                                  {complete ? (
                                    <strong>
                                      {fmt.format(points)} / {fmt.format(category.weight)}
                                    </strong>
                                  ) : (
                                    <strong className="pending-label">
                                      Pendiente, {fmt.format(points)} /{' '}
                                      {fmt.format(category.weight)}
                                    </strong>
                                  )}
                                  {category.categories.length > 1 ? (
                                    scores.map((score, index) => (
                                      <small key={category.categories[index]!.key}>
                                        {category.categories[index]!.label}:{' '}
                                        {score?.points === null || score?.points === undefined
                                          ? 'Pend.'
                                          : `${fmt.format(score.points)} / ${fmt.format(category.categories[index]!.weight)}`}
                                        {score?.pending ? `, ${score.pending} pend.` : ''}
                                      </small>
                                    ))
                                  ) : (
                                    <small>
                                      {scores[0]
                                        ? `${fmt.format(scores[0].rawEarned)} / ${fmt.format(scores[0].rawPossible)} bruto${pending ? `, ${plural(pending, 'pendiente')}` : ''}`
                                        : 'Sin evidencia'}
                                    </small>
                                  )}
                                  {scores.map(
                                    (score, index) =>
                                      score?.dailyBreakdown &&
                                      Object.entries(score.dailyBreakdown).map(([key, detail]) => (
                                        <small key={`${category.categories[index]!.key}:${key}`}>
                                          {dailyNames[key as keyof typeof dailyNames]}{' '}
                                          {detail.percentage}%: {fmt.format(detail.points)} /{' '}
                                          {fmt.format(
                                            (category.categories[index]!.weight *
                                              detail.percentage) /
                                              100,
                                          )}{' '}
                                          pt
                                        </small>
                                      )),
                                  )}
                                  {scores.some(
                                    (score) => score?.planIncomplete || score?.provisional,
                                  ) && (
                                    <small className="cell-description">
                                      Máximo o evidencias por completar
                                    </small>
                                  )}
                                </td>
                              );
                            })}
                            <td className="ledger-score">
                              <strong>{fmt.format(row.bonusPoints)}</strong>
                              <small>/ {fmt.format(row.bonusPossible)} extra</small>
                            </td>
                            <td className="ledger-score">
                              {row.weightedTotal === null ? (
                                <span className="pending-label">—</span>
                              ) : (
                                <strong>{fmt.format(row.weightedTotal)}</strong>
                              )}
                              <small>/ 100 + extra</small>
                            </td>
                            {showProfile && (
                              <td className="ledger-score">
                                {!row.profileGrade || row.profileGrade.score === null ? (
                                  <span className="pending-label">—</span>
                                ) : (
                                  <strong>{row.profileGrade.label}</strong>
                                )}
                                {row.profileGrade && row.profileGrade.score !== null && (
                                  <small>
                                    {profile.scale.type === 'number_100'
                                      ? '/ 100'
                                      : fmt.format(row.profileGrade.score)}
                                    {row.profileGrade.provisional ? ', provisional' : ''}
                                  </small>
                                )}
                                {row.profileGrade?.specificCompetencies &&
                                  row.profileGrade.specificCompetencies.length > 0 && (
                                    <small className="ledger-ce-breakdown">
                                      {row.profileGrade.specificCompetencies
                                        .map(
                                          (item) =>
                                            `${item.code} ${item.score === null ? '—' : fmt.format(item.score)}`,
                                        )
                                        .join(', ')}
                                    </small>
                                  )}
                              </td>
                            )}
                            <td>
                              {(() => {
                                // A partial sum while the period runs is not a low grade.
                                const comparable = comparablePeriodScore(row);
                                const belowMin =
                                  comparable !== null && comparable < profile.scale.passingScore;
                                return (
                                  <div className="grade-result-cell">
                                    <span
                                      className={'pill ' + (row.finalized ? '' : 'provisional')}
                                    >
                                      {row.finalized ? 'Completo' : 'En proceso'}
                                    </span>
                                    {belowMin && (
                                      <span className="pill grade-risk-pill">
                                        En riesgo (&lt; {profile.scale.passingScore})
                                      </span>
                                    )}
                                  </div>
                                );
                              })()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="footnote">
                    Las categorías diarias de conducta y libreta usan solo clases impartidas. Una
                    categoría por actividad requiere sus evidencias y el máximo bruto esperado; los
                    pendientes no se convierten en cero. El total solo se marca completo cuando
                    todas las reglas y notas están cerradas.
                  </p>
                </section>
                <div className="ledger-development-heading">
                  <div>
                    <p className="eyebrow">Evidencias y competencias</p>
                    <h2>Detalle de actividades por competencia</h2>
                    <p className="muted">
                      Cada actividad conserva su propia columna; las rúbricas se desglosan por
                      criterio.
                    </p>
                  </div>
                </div>
                <div
                  className="table-wrap ledger-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Libro de calificaciones"
                >
                  <table
                    className={`data-table ledger-table ${showCourse ? 'ledger-all' : 'ledger-one'}`}
                    style={{ minWidth: `${Math.max(900, 540 + columns.length * 138)}px` }}
                  >
                    <thead>
                      <tr>
                        {showCourse && <th rowSpan={2}>Curso</th>}
                        <th rowSpan={2}>N.º</th>
                        <th rowSpan={2}>Estudiante</th>
                        {groups.map((group) => (
                          <th key={group.key} colSpan={group.columns.length}>
                            {group.label}
                          </th>
                        ))}
                        <th rowSpan={2}>Total bruto</th>
                        <th rowSpan={2}>Aporte al período / 100</th>
                        <th rowSpan={2}>Observaciones</th>
                      </tr>
                      <tr>
                        {columns.map((column) => (
                          <th key={column.key} title={`${column.categoryLabel}, ${column.label}`}>
                            <span className="ledger-column-title">{column.label}</span>
                            <small className="ledger-column-meta">
                              {categoryNames[column.category]}
                              {column.date ? `, creada ${column.date}` : ''}, máx.{' '}
                              {fmt.format(column.maxPoints)}
                            </small>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => {
                        const scoreByKey = new Map(row.scores.map((score) => [score.key, score]));
                        return (
                          <tr key={row.student.id}>
                            {showCourse && (
                              <td>
                                <span className="pill">{row.course.code}</span>
                              </td>
                            )}
                            <td className="row-number">
                              {String(row.student.number).padStart(2, '0')}
                            </td>
                            <td className="student-name">{row.student.name}</td>
                            {columns.map((column) => {
                              const value = scoreByKey.get(column.key);
                              if (!value || value.state === 'not_applicable')
                                return (
                                  <td key={column.key} className="ledger-empty">
                                    —
                                    {column.kind === 'behavior' &&
                                      value?.state === 'not_applicable' && (
                                        <small>Sin valoración por ausencia/excusa</small>
                                      )}
                                  </td>
                                );
                              if (value.state === 'excluded')
                                return (
                                  <td key={column.key} className="ledger-excluded">
                                    {value.points === null ? (
                                      '—'
                                    ) : (
                                      <>
                                        <strong>{fmt.format(value.points)}</strong>
                                        <small>/ {fmt.format(value.possible)}</small>
                                      </>
                                    )}
                                    <small className="cell-description">
                                      No cuenta: clase no impartida
                                    </small>
                                  </td>
                                );
                              if (value.state === 'not_counted')
                                return (
                                  <td key={column.key} className="ledger-excluded">
                                    {value.points === null ? (
                                      '—'
                                    ) : (
                                      <>
                                        <strong>{fmt.format(value.points)}</strong>
                                        <small>/ {fmt.format(value.possible)}</small>
                                      </>
                                    )}
                                    <small className="cell-description">
                                      Conservada como evidencia; categoría en captura directa
                                    </small>
                                  </td>
                                );
                              if (value.state === 'pending')
                                return (
                                  <td key={column.key} className="ledger-score">
                                    {value.points === null ? (
                                      <strong className="pending-label">Pend.</strong>
                                    ) : (
                                      <strong>{fmt.format(value.points)}</strong>
                                    )}
                                    <small>/ {fmt.format(value.possible)}</small>
                                    {value.pending > 0 && (
                                      <small className="cell-description">
                                        {plural(value.pending, 'pendiente')}
                                      </small>
                                    )}
                                  </td>
                                );
                              return (
                                <td key={column.key} className="ledger-score">
                                  <strong>{fmt.format(value.points ?? 0)}</strong>
                                  <small>/ {fmt.format(value.possible)}</small>
                                </td>
                              );
                            })}
                            <td className="ledger-score">
                              <strong>{fmt.format(row.rawTotal)}</strong>
                              <small>/ {fmt.format(row.rawPossible)}</small>
                            </td>
                            <td>
                              {row.weightedTotal === null ? (
                                <span className="pending-label">Pendiente</span>
                              ) : (
                                <strong>{fmt.format(row.weightedTotal)}</strong>
                              )}
                            </td>
                            <td className="ledger-observations" title={row.observations.join(', ')}>
                              {row.observations.length ? row.observations.join(', ') : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th colSpan={showCourse ? 3 : 2}>Puntos acumulados</th>
                        {columns.map((column) => {
                          const values = rows
                            .map((row) => row.scores.find((score) => score.key === column.key))
                            .filter((item): item is NonNullable<typeof item> =>
                              Boolean(
                                item &&
                                item.state !== 'excluded' &&
                                item.state !== 'not_applicable' &&
                                item.state !== 'not_counted',
                              ),
                            );
                          const points = values.reduce((sum, item) => sum + (item.points ?? 0), 0),
                            possible = values.reduce((sum, item) => sum + item.possible, 0);
                          return (
                            <th key={column.key}>
                              {fmt.format(points)} / {fmt.format(possible)}
                            </th>
                          );
                        })}
                        <th>
                          {fmt.format(rows.reduce((sum, row) => sum + row.rawTotal, 0))} /{' '}
                          {fmt.format(rows.reduce((sum, row) => sum + row.rawPossible, 0))}
                        </th>
                        <th colSpan={2}>Pendientes y clases no impartidas se distinguen</th>
                      </tr>
                    </tfoot>
                  </table>
                  {!rows.length && (
                    <div className="empty-state">
                      <Table2 size={32} />
                      <h2>No hay coincidencias</h2>
                      <p>Cambia el curso o el texto de búsqueda.</p>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {remote.data && (
          <p className="footnote">
            {remote.data.note}
            {!legacyDirectPlan &&
              ' El total ponderado permanece provisional si falta confirmar el plan.'}
          </p>
        )}
      </section>
    </>
  );
}

function partLabel(points: number | null) {
  return points === null ? 'pendiente' : `${fmt.format(points)} / 25`;
}

type LedgerRow = TeacherLedgerSummary['rows'][number];

/** Una parte del período con sus columnas, como en la hoja del docente. */
function PartDetailTable({
  part,
  courseCode,
  courseId,
  rows,
  columns,
  values,
  loading,
  error,
  editing,
  savedCell,
  assigning,
  onAssign,
  onOpenCapture,
  onEdit,
}: {
  part: number;
  courseCode: string;
  courseId: string;
  rows: LedgerRow[];
  columns: PartEditorColumn[];
  values: Map<string, (number | null)[]>;
  loading: boolean;
  error: string;
  editing: PartSelection | null;
  savedCell: string;
  assigning: string | null;
  onAssign: (columnId: string) => void;
  onOpenCapture?: (courseId: string) => void;
  onEdit: (row: LedgerRow, focusColumnId?: string) => void;
}) {
  if (error)
    return (
      <div className="notice warning" role="alert">
        {error}
      </div>
    );
  if (loading)
    return (
      <div className="loading-state" role="status">
        <LoaderCircle className="spin" aria-hidden="true" /> Cargando las columnas de la {part}.ª
        parte…
      </div>
    );
  if (!columns.length)
    return (
      <div className="part-grade-empty part-detail-empty">
        <p>
          La {part}.ª parte todavía no tiene columnas en {courseCode}. Créalas en Calificar y luego
          podrás verlas y corregirlas aquí.
        </p>
        {onOpenCapture && (
          <button
            type="button"
            className="button secondary"
            onClick={() => onOpenCapture(courseId)}
          >
            <ClipboardList size={16} aria-hidden="true" /> Ir a Calificar
          </button>
        )}
      </div>
    );
  return (
    <div className="table-wrap">
      <table className="data-table part-detail-table">
        <thead>
          <tr>
            <th>N.º</th>
            <th>Estudiante</th>
            {columns.map((column) => (
              <th key={column.id} className="part-detail-head">
                {column.label}
                <small>de {fmt.format(column.maxPoints)}</small>
                {column.activityId ? (
                  <span
                    className="part-detail-activity"
                    title={`Unida a «${column.activityTitle ?? 'su actividad'}»`}
                  >
                    <Link2 size={12} aria-hidden="true" />
                    <span>{column.activityTitle ?? 'Con actividad'}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="part-detail-assign"
                    aria-label={`Asignar actividad a ${column.label}`}
                    aria-expanded={assigning === column.id}
                    onClick={() => onAssign(column.id)}
                  >
                    <Link2 size={12} aria-hidden="true" /> Asignar actividad
                  </button>
                )}
              </th>
            ))}
            <th>
              Total de la parte<small>25 puntos</small>
            </th>
            <th>Acumulado / 100</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const points = row.parts?.find((item) => item.number === part)?.points ?? null;
            const rowValues = values.get(row.student.id) ?? [];
            const editingRow = editing?.studentId === row.student.id && editing.partNumber === part;
            const key = `${row.student.id}:${part}`;
            return (
              <tr key={row.student.id} className={editingRow ? 'part-detail-editing' : undefined}>
                <td>{row.student.number}</td>
                <td className="student-name">{row.student.name}</td>
                {columns.map((column, index) => {
                  const value = rowValues[index] ?? null;
                  const selected = editingRow && editing?.focusColumnId === column.id;
                  return (
                    <td key={column.id}>
                      <button
                        type="button"
                        className={
                          'part-grade-cell part-detail-cell' + (selected ? ' selected' : '')
                        }
                        aria-label={`Corregir ${column.label} de ${row.student.name}: ${value === null ? 'sin nota' : `${fmt.format(value)} de ${fmt.format(column.maxPoints)}`}`}
                        onClick={() => onEdit(row, column.id)}
                      >
                        {value === null ? (
                          <span className="pending-label">Sin nota</span>
                        ) : (
                          fmt.format(value)
                        )}
                      </button>
                    </td>
                  );
                })}
                <td>
                  <button
                    type="button"
                    className={
                      'part-grade-cell' +
                      (editingRow && !editing?.focusColumnId ? ' selected' : '') +
                      (savedCell === key ? ' saved' : '')
                    }
                    data-part-cell={key}
                    aria-expanded={editingRow}
                    aria-controls={editingRow ? 'part-grade-panel' : undefined}
                    aria-label={`Corregir la ${part}.ª parte de ${row.student.name}: ${points === null ? 'pendiente' : `${fmt.format(points)} de 25`}`}
                    onClick={() => onEdit(row)}
                  >
                    {points === null ? (
                      <span className="pending-label">Pendiente</span>
                    ) : (
                      <strong>{fmt.format(points)} / 25</strong>
                    )}
                    <Pencil size={12} aria-hidden="true" />
                  </button>
                </td>
                <td>
                  {row.weightedTotal === null ? (
                    <span className="pending-label">Pendiente</span>
                  ) : (
                    <strong>{fmt.format(row.weightedTotal)} / 100</strong>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
