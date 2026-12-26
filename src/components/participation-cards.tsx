'use client';

import { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Save } from 'lucide-react';
import { errorText, formatDate, useRemote } from '@/lib/client';
import { saveCapture, useWithPending } from '@/lib/capture-queue';
import { lockedPeriod } from '@/lib/course-lock';
import { attendanceWithPending, sessionTarget } from '@/lib/outbox';
import type { AttendanceView, Course, EvaluationPlan, TeacherTimetable } from '@/lib/model';
import LockNotice from './lock-notice';
import { plural } from '@/lib/plural';

type Rating = { participation: number | null; behavior: number | null; discipline: number | null };
// Comportamiento y disciplina se valoran juntos; disciplina guarda el mismo valor.
const FIELDS: { key: 'participation' | 'behavior'; label: string }[] = [
  { key: 'participation', label: 'Participación' },
  { key: 'behavior', label: 'Comportamiento y disciplina' },
];

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');
}

export default function ParticipationCards({
  courses,
  plan,
  today,
  initialCourseId,
  onOpenAttendance,
  onOpenClosing,
}: {
  courses: Course[];
  plan: EvaluationPlan;
  today: string;
  initialCourseId?: string;
  onOpenAttendance: (courseId: string) => void;
  onOpenClosing: () => void;
}) {
  const [courseId, setCourseId] = useState(initialCourseId || courses[0]?.id || '');
  const [date, setDate] = useState(today);
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  const dayBlocks = useMemo(
    () =>
      (timetable.data?.entries ?? [])
        .filter((entry) => entry.courseId === courseId && entry.weekday === weekday)
        .map((entry) => entry.block)
        .sort((a, b) => a - b),
    [timetable.data, courseId, weekday],
  );
  const [block, setBlock] = useState(1);
  useEffect(() => {
    if (dayBlocks.length && !dayBlocks.includes(block)) setBlock(dayBlocks[0]!);
    // Solo se ajusta al cambiar el horario del día; el docente puede elegir otro bloque.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayBlocks]);

  const remote = useRemote<AttendanceView>(
    'attendance',
    { courseId, date, block },
    Boolean(courseId && date),
  );
  const target = sessionTarget(courseId, date, block);
  const data = useWithPending(remote, target, attendanceWithPending);
  const view = { ...remote, data };
  const max = plan.categories.find((category) => category.key === 'participation')?.dailyMax ?? 10;
  const [ratings, setRatings] = useState<Record<string, Rating>>({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const next: Record<string, Rating> = {};
    for (const row of data?.rows ?? [])
      next[row.studentId] = {
        participation: row.participation,
        behavior: row.behavior,
        discipline: row.discipline,
      };
    setRatings(next);
    setDirty(false);
  }, [data]);
  useEffect(() => {
    setMessage(null);
    setError(null);
  }, [courseId, date, block]);

  const session = view.data?.session;
  const confirmed = session?.status === 'impartida' && Boolean(session.id);
  const eligible = (view.data?.rows ?? []).filter(
    (row) => row.status === 'P' || row.status === 'T',
  );
  const others = (view.data?.rows ?? []).length - eligible.length;
  const future = date > today;
  const course = courses.find((item) => item.id === courseId);
  const locked = course ? lockedPeriod(course, { date }) : null;

  const change = (studentId: string, key: keyof Rating, delta: number) => {
    setRatings((current) => {
      const rating = current[studentId] ?? {
        participation: null,
        behavior: null,
        discipline: null,
      };
      const base = rating[key] ?? (delta > 0 ? max - 1 : max + 1);
      const value = Math.min(max, Math.max(0, base + delta));
      return { ...current, [studentId]: { ...rating, [key]: value } };
    });
    setDirty(true);
    setMessage(null);
  };
  const fillAll = () => {
    setRatings((current) => {
      const next = { ...current };
      for (const row of eligible) {
        const rating = next[row.studentId] ?? {
          participation: null,
          behavior: null,
          discipline: null,
        };
        next[row.studentId] = {
          participation: rating.participation ?? max,
          behavior: rating.behavior ?? max,
          discipline: rating.discipline ?? max,
        };
      }
      return next;
    });
    setDirty(true);
  };

  async function save() {
    if (!session) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const rows = eligible.map((row) => ({
        studentId: row.studentId,
        participation: ratings[row.studentId]?.participation ?? null,
        behavior: ratings[row.studentId]?.behavior ?? null,
        discipline: ratings[row.studentId]?.behavior ?? null,
        comment: row.comment,
      }));
      const receipt = await saveCapture(
        'daily-assessment',
        {
          requestId: crypto.randomUUID(),
          courseId,
          date,
          block,
          revision: session.revision,
          assessmentRevision: session.assessmentRevision,
          rows,
          // Lo que la clase marcó como no evaluado sigue así, salvo que aquí se haya valorado.
          skip: (session.skippedDimensions ?? []).filter((key) =>
            rows.every((row) => row[key] === null),
          ),
        },
        {
          target,
          label: `Valoración de ${course?.code ?? 'la clase'}, ${formatDate(date)}, bloque ${block}`,
        },
      );
      // Recargar la lista limpia los avisos; el de éxito se muestra después.
      await view.refresh();
      setMessage(
        receipt.queued
          ? 'Valoración guardada en este equipo. Se enviará sola cuando vuelva el internet.'
          : `Valoración guardada, comprobante ${receipt.operationId.slice(0, 8)}.`,
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const rated = eligible.filter((row) =>
    FIELDS.every(
      (field) =>
        ratings[row.studentId]?.[field.key] !== null &&
        ratings[row.studentId]?.[field.key] !== undefined,
    ),
  ).length;

  return (
    <div className="participation-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Participación en tarjetas</h1>
          <p className="muted">
            Valora a cada estudiante presente con los botones más y menos. Los valores van de 0 a{' '}
            {max}, como en el registro diario.
          </p>
        </div>
        <div className="screen-filters">
          <label>
            Curso
            <select value={courseId} onChange={(event) => setCourseId(event.target.value)}>
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.code}, {course.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Fecha
            <input
              type="date"
              value={date}
              max={today}
              onChange={(event) => event.target.value && setDate(event.target.value)}
            />
          </label>
          <label>
            Bloque
            <select value={block} onChange={(event) => setBlock(Number(event.target.value))}>
              {Array.from({ length: 10 }, (_, index) => index + 1).map((item) => (
                <option key={item} value={item}>
                  Bloque {item}
                  {dayBlocks.includes(item) ? ' (en tu horario)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && (
        <p className="screen-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="screen-notice" role="status">
          {message}
        </p>
      )}

      {locked && (
        <LockNotice period={locked} courseCode={course!.code} onOpenClosing={onOpenClosing} />
      )}
      {view.loading && !view.data ? (
        <p className="muted">Cargando la lista…</p>
      ) : view.error ? (
        <p className="screen-error" role="alert">
          {view.error}
        </p>
      ) : future ? (
        <div className="panel library-empty">
          <p>Una clase futura todavía no admite valoraciones.</p>
        </div>
      ) : !confirmed ? (
        <div className="panel library-empty">
          <p>
            Primero confirma la asistencia de este curso, fecha y bloque. Después vuelve aquí para
            valorar a los presentes.
          </p>
          <button
            type="button"
            className="button primary"
            onClick={() => onOpenAttendance(courseId)}
          >
            Ir a la asistencia
          </button>
        </div>
      ) : (
        <fieldset className="bare-fieldset" disabled={Boolean(locked)}>
          <div className="participation-toolbar">
            <span>
              <strong>{rated}</strong> de {plural(eligible.length, 'estudiante')} con valoración
              {others === 1
                ? ', 1 ausente o con excusa no se valora'
                : others > 1
                  ? `, ${others} ausentes o con excusa no se valoran`
                  : ''}
            </span>
            <div>
              <button type="button" className="button secondary" onClick={fillAll}>
                Completar vacíos con {max}
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy || !dirty}
                onClick={save}
              >
                <Save size={16} aria-hidden="true" /> {busy ? 'Guardando…' : 'Guardar valoración'}
              </button>
            </div>
          </div>
          <ul className="participation-grid">
            {eligible.map((row) => {
              const rating = ratings[row.studentId];
              return (
                <li key={row.studentId} className="panel participation-card">
                  <div className="participation-card-head">
                    <span className="participation-avatar" aria-hidden="true">
                      {initials(row.name)}
                    </span>
                    <span>
                      <strong>{row.name}</strong>
                      <small>
                        N.º {row.number}
                        {row.status === 'T' ? ', llegó tarde' : ''}
                      </small>
                    </span>
                  </div>
                  {FIELDS.map((field) => {
                    const value = rating?.[field.key] ?? null;
                    return (
                      <div key={field.key} className="participation-stepper">
                        <span>{field.label}</span>
                        <div>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`Bajar ${field.label.toLowerCase()} de ${row.name}`}
                            disabled={value === 0}
                            onClick={() => change(row.studentId, field.key, -1)}
                          >
                            <Minus size={15} />
                          </button>
                          <output aria-live="polite">{value ?? '—'}</output>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`Subir ${field.label.toLowerCase()} de ${row.name}`}
                            disabled={value === max}
                            onClick={() => change(row.studentId, field.key, 1)}
                          >
                            <Plus size={15} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
    </div>
  );
}
