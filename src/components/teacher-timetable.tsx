'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CalendarDays,
  Check,
  Clock3,
  LoaderCircle,
  Pencil,
  Plus,
  Save,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react';
import type {
  Course,
  TeacherTimetable,
  TeacherTimetableBlockTime,
  TeacherTimetableEntry,
} from '@/lib/model';
import { DEFAULT_BLOCK_TIMES } from '@/lib/teacher-config';
import { apiPost, errorText, useRemote } from '@/lib/client';

const days = [
  ['1', 'Lunes'],
  ['2', 'Martes'],
  ['3', 'Miércoles'],
  ['4', 'Jueves'],
  ['5', 'Viernes'],
  ['6', 'Sábado'],
  ['7', 'Domingo'],
] as const;
const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `slot-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const minutes = (value: string) => {
  const [hours, mins] = value.split(':').map(Number);
  return hours * 60 + mins;
};
const time = (value: number) =>
  `${String(Math.floor(value / 60) % 24).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
const showRange = (from: string, to: string) => `${from}–${to}`;

export default function TeacherTimetablePanel({ courses }: { courses: Course[] }) {
  const remote = useRemote<TeacherTimetable>('teacher-timetable');
  const [entries, setEntries] = useState<TeacherTimetableEntry[]>([]);
  const [blockTimes, setBlockTimes] = useState<TeacherTimetableBlockTime[]>(DEFAULT_BLOCK_TIMES);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(false);
  const [showWeekend, setShowWeekend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (remote.data) {
      setEntries(remote.data.entries);
      setBlockTimes(remote.data.blockTimes);
      setRevision(remote.data.revision);
      setEditing(remote.data.entries.length === 0);
      setShowWeekend(remote.data.entries.some((entry) => entry.weekday > 5));
    }
  }, [remote.data]);

  const courseById = useMemo(
    () => new Map(courses.map((course) => [course.id, course])),
    [courses],
  );
  const dirty =
    Boolean(remote.data) &&
    (JSON.stringify(entries) !== JSON.stringify(remote.data?.entries ?? []) ||
      JSON.stringify(blockTimes) !== JSON.stringify(remote.data?.blockTimes ?? []));
  const courseCount = new Set(entries.map((entry) => entry.courseId)).size;
  const dayCount = new Set(entries.map((entry) => entry.weekday)).size;
  const visibleDays = showWeekend ? days : days.slice(0, 5);
  const orderedBlocks = [...blockTimes].sort((a, b) => a.block - b.block);
  const breakLabels = new Map([
    [1, 'Desayuno'],
    [3, 'Recreo'],
    [6, 'Almuerzo'],
  ]);
  const breaks = orderedBlocks.slice(0, -1).flatMap((period, index) => {
    const next = orderedBlocks[index + 1]!;
    const gap = minutes(next.startTime) - minutes(period.endTime);
    return gap > 0
      ? [
          {
            label: breakLabels.get(period.block) ?? 'Pausa',
            after: period.block,
            from: period.endTime,
            to: next.startTime,
          },
        ]
      : [];
  });
  const entriesByCell = new Map(entries.map((entry) => [`${entry.weekday}:${entry.block}`, entry]));
  function changeBlockTime(block: number, field: 'startTime' | 'endTime', value: string) {
    setBlockTimes((rows) =>
      rows.map((period) => (period.block === block ? { ...period, [field]: value } : period)),
    );
    setEntries((rows) =>
      rows.map((entry) => (entry.block === block ? { ...entry, [field]: value } : entry)),
    );
    setMessage('');
    setError('');
  }
  function assign(day: number, block: number, courseId: string) {
    const key = `${day}:${block}`;
    const existing = entriesByCell.get(key);
    setEntries((rows) => {
      const without = rows.filter((entry) => `${entry.weekday}:${entry.block}` !== key);
      if (!courseId) return without;
      const period = blockTimes.find((item) => item.block === block);
      if (!period) return without;
      return [
        ...without,
        {
          id: existing?.id ?? newId(),
          weekday: day,
          startTime: period.startTime,
          endTime: period.endTime,
          courseId,
          block,
        },
      ].sort((a, b) => a.weekday - b.weekday || a.block - b.block);
    });
    setMessage('');
    setError('');
  }
  function addBlock() {
    if (blockTimes.length >= 12) {
      setError('El horario admite hasta 12 bloques.');
      return;
    }
    const last = orderedBlocks[orderedBlocks.length - 1];
    const nextBlock = (last?.block ?? 0) + 1;
    const start = last ? minutes(last.endTime) + 10 : 480;
    if (start + 40 >= 24 * 60) {
      setError('No caben más bloques después de la hora actual.');
      return;
    }
    setBlockTimes((rows) =>
      [...rows, { block: nextBlock, startTime: time(start), endTime: time(start + 40) }].sort(
        (a, b) => a.block - b.block,
      ),
    );
    setMessage('');
    setError('');
  }
  function removeLastBlock() {
    const last = orderedBlocks[orderedBlocks.length - 1];
    if (!last) return;
    if (entries.some((entry) => entry.block === last.block)) {
      setError(`Quita primero los cursos asignados al bloque ${last.block}.`);
      return;
    }
    setBlockTimes((rows) => rows.filter((period) => period.block !== last.block));
    setMessage('');
    setError('');
  }
  function cancel() {
    if (remote.data) {
      setEntries(remote.data.entries);
      setBlockTimes(remote.data.blockTimes);
    }
    setEditing(false);
    setMessage('');
    setError('');
  }
  async function save() {
    if (!remote.data || !dirty) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const saved = await apiPost<TeacherTimetable>('teacher-timetable', {
        revision,
        blockTimes,
        entries,
      });
      setEntries(saved.entries);
      setBlockTimes(saved.blockTimes);
      setRevision(saved.revision);
      setEditing(false);
      remote.reload();
      window.dispatchEvent(new Event('registro:timetable-updated'));
      setMessage(
        'Horario guardado. El registro diario sugerirá el curso y bloque según el día y la hora.',
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="teacher-timetable-page" aria-labelledby="teacher-timetable-title">
      <header className="teacher-timetable-heading">
        <div>
          <p className="eyebrow">Configuración del docente</p>
          <h1 id="teacher-timetable-title">
            <CalendarClock size={22} /> Mi jornada
          </h1>
          <p className="muted">
            El horario escolar general define los bloques y las pausas, sin fijar materias. Cada
            docente asigna aquí sus cursos a los bloques de cada día.
          </p>
        </div>
        {!editing ? (
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setEditing(true);
              setMessage('');
            }}
            disabled={!courses.length || remote.loading}
          >
            <Pencil size={16} /> Editar horario
          </button>
        ) : (
          <div className="toolbar">
            <button type="button" className="button secondary" onClick={cancel} disabled={busy}>
              <X size={15} /> Cancelar
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => void save()}
              disabled={busy || remote.loading || !dirty}
            >
              {busy ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />} Guardar
              horario
            </button>
          </div>
        )}
      </header>

      {remote.loading && !remote.data ? (
        <div className="loading-state">
          <LoaderCircle className="spin" /> Cargando horario…
        </div>
      ) : !courses.length ? (
        <div className="empty-state">
          <h2>Primero crea tus cursos</h2>
          <p>Después podrás asignarlos a los bloques de cada día.</p>
        </div>
      ) : (
        <>
          <section className="timetable-overview" aria-label="Resumen del horario semanal">
            <div className="timetable-summary-stats">
              <article>
                <span>
                  <Clock3 size={15} /> Bloques asignados
                </span>
                <strong>{entries.length}</strong>
              </article>
              <article>
                <span>
                  <UsersRound size={15} /> Cursos en el horario
                </span>
                <strong>{courseCount}</strong>
              </article>
              <article>
                <span>
                  <CalendarDays size={15} /> Días con clases
                </span>
                <strong>{dayCount}</strong>
              </article>
            </div>
            <div className="teacher-bell-schedule">
              <div>
                <strong>Horario escolar general, sin materia</strong>
                <span>
                  Plantilla común editable para cualquier docente; las pausas no se registran como
                  clases
                </span>
              </div>
              <div
                className="teacher-bell-chips"
                role="region"
                aria-label="Horas de los bloques"
                tabIndex={0}
              >
                {orderedBlocks.map((period) => (
                  <span key={period.block}>
                    <b>{period.block}</b>
                    <small>{showRange(period.startTime, period.endTime)}</small>
                  </span>
                ))}
              </div>
              {breaks.length > 0 && (
                <p className="teacher-break-summary">
                  {breaks.map((item) => (
                    <span key={item.after}>
                      {item.label}: {showRange(item.from, item.to)}
                    </span>
                  ))}
                </p>
              )}
            </div>
            <div className="table-wrap teacher-timetable-matrix-wrap">
              <table className="data-table teacher-timetable-matrix">
                <thead>
                  <tr>
                    <th>Día</th>
                    {orderedBlocks.map((period) => (
                      <th key={period.block}>
                        <span>Bloque {period.block}</span>
                        <small>{showRange(period.startTime, period.endTime)}</small>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleDays.map(([day, label]) => (
                    <tr key={day}>
                      <th scope="row">{label}</th>
                      {orderedBlocks.map((period) => {
                        const entry = entriesByCell.get(`${day}:${period.block}`);
                        const assigned = entry ? courseById.get(entry.courseId) : null;
                        return (
                          <td key={period.block}>
                            {editing ? (
                              <select
                                aria-label={`${label}, bloque ${period.block}`}
                                value={entry?.courseId ?? ''}
                                onChange={(event) =>
                                  assign(Number(day), period.block, event.target.value)
                                }
                              >
                                <option value="">Sin clase</option>
                                {courses.map((course) => (
                                  <option key={course.id} value={course.id}>
                                    {course.code}
                                  </option>
                                ))}
                              </select>
                            ) : assigned ? (
                              <span className="teacher-timetable-course-cell">
                                <strong>{assigned.code}</strong>
                                <small>{assigned.name}</small>
                              </span>
                            ) : (
                              <span className="teacher-timetable-empty-cell">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {editing && (
              <div className="timetable-block-editor">
                <div className="timetable-editor-heading">
                  <div>
                    <p className="eyebrow">Horas del centro</p>
                    <h2>Ajustar bloques</h2>
                    <p className="muted">
                      Estas horas son compartidas por los cursos en cada bloque. Puedes usar la
                      plantilla y cambiar solo lo que varía en tu centro.
                    </p>
                  </div>
                  <div className="toolbar">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={addBlock}
                      disabled={blockTimes.length >= 12 || busy}
                    >
                      <Plus size={15} /> Añadir bloque
                    </button>
                    {blockTimes.length > 1 && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="Quitar último bloque"
                        onClick={removeLastBlock}
                        disabled={busy}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="teacher-block-time-grid">
                  {orderedBlocks.map((period) => (
                    <fieldset key={period.block}>
                      <legend>Bloque {period.block}</legend>
                      <label>
                        Desde
                        <input
                          aria-label={`Inicio del bloque ${period.block}`}
                          type="time"
                          value={period.startTime}
                          onChange={(event) =>
                            changeBlockTime(period.block, 'startTime', event.target.value)
                          }
                        />
                      </label>
                      <label>
                        Hasta
                        <input
                          aria-label={`Fin del bloque ${period.block}`}
                          type="time"
                          value={period.endTime}
                          onChange={(event) =>
                            changeBlockTime(period.block, 'endTime', event.target.value)
                          }
                        />
                      </label>
                    </fieldset>
                  ))}
                </div>
                <div className="teacher-timetable-editor-actions">
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => setShowWeekend((value) => !value)}
                  >
                    {showWeekend ? 'Ocultar fin de semana' : 'Añadir sábado y domingo'}
                  </button>
                  <span className="muted">
                    Los espacios vacíos representan bloques sin clase en este registro.
                  </span>
                </div>
              </div>
            )}
            {entries.length === 0 && (
              <div className="notice">
                Aún no hay cursos asignados.{' '}
                {editing
                  ? 'Selecciona un curso en cada celda que corresponda.'
                  : 'Pulsa «Editar horario» para asignar los cursos.'}
              </div>
            )}
          </section>
          <p className="teacher-timetable-footnote">
            <Check size={14} /> El horario solo propone el curso y el bloque. La clase se confirma y
            la asistencia se guarda desde el registro diario; una actividad escolar o una suspensión
            no se marcarán como impartidas automáticamente.
          </p>
          {error && (
            <div className="notice warning" role="alert">
              {error}
            </div>
          )}
          {message && (
            <div className="notice success" role="status">
              {message}
            </div>
          )}
        </>
      )}
    </section>
  );
}
