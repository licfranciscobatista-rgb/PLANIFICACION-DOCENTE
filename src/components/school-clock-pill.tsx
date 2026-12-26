'use client';

import { useEffect, useState } from 'react';
import { CalendarCheck2, Clock3, Check, LoaderCircle, X } from 'lucide-react';
import type { Course, TeacherTimetable } from '@/lib/model';
import { apiPost, errorText, useRemote } from '@/lib/client';
import {
  activeSchoolBlock,
  DEFAULT_SCHOOL_TIMEZONE,
  formatReportTimestamp,
  formatSchoolDateShort,
  formatSchoolTime,
  formatSchoolTimeShort,
  schoolDateIso,
} from '@/lib/school-clock';
import { Popup } from './modal';

const INCIDENT_QUICK_PRESETS: {
  label: string;
  kind: 'nota_docente' | 'reunion_padres' | 'acuerdo' | 'plan_refuerzo' | 'orientacion';
}[] = [
  { label: 'Incidencia de conducta en aula', kind: 'nota_docente' },
  { label: 'Salida a enfermería / emergencia', kind: 'orientacion' },
  { label: 'Llegada tarde al bloque', kind: 'nota_docente' },
  { label: 'Derivación a Orientación / Psicología', kind: 'orientacion' },
  { label: 'Aviso o cita con familia', kind: 'reunion_padres' },
];

export default function SchoolClockPill({
  courses,
  activeCourseId,
  activePeriod,
  onOpenTimetable,
  onOpenAttendance,
}: {
  courses: Course[];
  activeCourseId: string;
  activePeriod: string;
  onOpenTimetable: () => void;
  onOpenAttendance: (courseId: string) => void;
}) {
  const [now, setNow] = useState<Date | null>(null);
  const [open, setOpen] = useState(false);
  const [incCourseId, setIncCourseId] = useState('');
  const [incStudentId, setIncStudentId] = useState('');
  const [incTitle, setIncTitle] = useState('');
  const [incKind, setIncKind] = useState<
    'nota_docente' | 'reunion_padres' | 'acuerdo' | 'plan_refuerzo' | 'orientacion'
  >('nota_docente');
  const [incVisibility, setIncVisibility] = useState<'docente' | 'padres' | 'direccion' | 'todos'>(
    'direccion',
  );
  const [incNotes, setIncNotes] = useState('');
  const [incBusy, setIncBusy] = useState(false);
  const [incError, setIncError] = useState('');
  const [incSuccess, setIncSuccess] = useState('');
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');

  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    const syncTimetable = () => timetable.reload();
    window.addEventListener('registro:timetable-updated', syncTimetable);
    return () => window.removeEventListener('registro:timetable-updated', syncTimetable);
  }, [timetable]);

  const active = now
    ? activeSchoolBlock(now, timetable.data, courses, DEFAULT_SCHOOL_TIMEZONE)
    : null;
  const timeText = now ? formatSchoolTime(now, DEFAULT_SCHOOL_TIMEZONE) : '--:--:--';
  const dateText = now ? formatSchoolDateShort(now, DEFAULT_SCHOOL_TIMEZONE) : '';
  const selectedCourse =
    courses.find((c) => c.id === incCourseId) ??
    courses.find((c) => c.id === (active?.courseId || activeCourseId)) ??
    courses[0];
  const activeStudents = selectedCourse ? selectedCourse.students.filter((s) => s.active) : [];

  function openClockModal() {
    const initialCourseId = active?.courseId || activeCourseId || courses[0]?.id || '';
    const target = courses.find((c) => c.id === initialCourseId);
    setIncCourseId(initialCourseId);
    setIncStudentId(target?.students.find((s) => s.active)?.id ?? '');
    setIncError('');
    setIncSuccess('');
    setOpen(true);
  }

  async function saveIncident(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedCourse || !incStudentId) {
      setIncError('Selecciona el curso y el estudiante.');
      return;
    }
    const cleanTitle = incTitle.trim();
    if (!cleanTitle) {
      setIncError('Indica el tipo o título de la incidencia.');
      return;
    }
    const moment = new Date();
    const shortTime = formatSchoolTimeShort(moment, DEFAULT_SCHOOL_TIMEZONE);
    const blockTag = active ? `. Bloque ${active.block}` : '';
    const stampedTitle = `[${shortTime}${blockTag}] ${cleanTitle}`.slice(0, 200);
    const stampLine = `Hora exacta registrada: ${formatReportTimestamp(moment, DEFAULT_SCHOOL_TIMEZONE)}${
      active ? ` (Bloque ${active.block}: ${active.startTime}–${active.endTime})` : ''
    }.`;
    const fullNotes = incNotes.trim() ? `${stampLine}\n${incNotes.trim()}` : stampLine;

    setIncBusy(true);
    setIncError('');
    setIncSuccess('');
    try {
      await apiPost('save-student-followup', {
        courseId: selectedCourse.id,
        studentId: incStudentId,
        period: activePeriod,
        entryDate: schoolDateIso(moment, DEFAULT_SCHOOL_TIMEZONE),
        kind: incKind,
        visibility: incVisibility,
        title: stampedTitle,
        notes: fullNotes,
        resolved: false,
      });
      setIncTitle('');
      setIncNotes('');
      setIncSuccess(`Incidencia guardada con sello ${shortTime} en la ficha del estudiante.`);
    } catch (cause) {
      setIncError(errorText(cause));
    } finally {
      setIncBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={'school-clock-pill' + (active?.courseCode ? ' in-class' : '')}
        title={
          active
            ? `Hora escolar (${DEFAULT_SCHOOL_TIMEZONE}). Bloque ${active.block} (${active.startTime}–${active.endTime}). Clic para registrar incidencia con hora exacta`
            : `Reloj escolar (${DEFAULT_SCHOOL_TIMEZONE}), ${dateText}. Clic para abrir reloj e incidencias.`
        }
        onClick={openClockModal}
      >
        <Clock3 size={14} />
        <span className="school-clock-time">{timeText}</span>
        <span className="school-clock-tz">RD</span>
        {active?.courseCode ? (
          <span className="school-clock-block">
            B{active.block}, {active.courseCode} ({active.minutesLeft}m)
          </span>
        ) : null}
      </button>

      {open && (
        <Popup
          className="home-overdue-modal"
          label="Reloj escolar e incidencias"
          close={() => setOpen(false)}
          busy={incBusy}
        >
          <div className="home-overdue-modal-head">
            <div>
              <p className="eyebrow">Reloj escolar ({DEFAULT_SCHOOL_TIMEZONE})</p>
              <h2>
                {timeText}, {dateText}
              </h2>
              <p className="muted">
                {active
                  ? `En clase: Bloque ${active.block} (${active.startTime}–${active.endTime})${
                      active.courseCode ? `, curso ${active.courseCode}` : ''
                    }. Quedan ${active.minutesLeft} min.`
                  : 'Fuera de bloque programado. Todas las incidencias se sellan con la hora exacta oficial de RD.'}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Cerrar reloj escolar"
              disabled={incBusy}
              onClick={() => setOpen(false)}
            >
              <X size={18} />
            </button>
          </div>

          {courses.length > 0 && (
            <form onSubmit={saveIncident} className="overdue-postpone-form">
              <strong>Registrar incidencia en clase (con hora exacta)</strong>
              <div className="rubric-pill-group" role="group" aria-label="Incidencias frecuentes">
                {INCIDENT_QUICK_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className={'rubric-level-pill' + (incTitle === preset.label ? ' selected' : '')}
                    onClick={() => {
                      setIncTitle(preset.label);
                      setIncKind(preset.kind);
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="form-grid">
                <label>
                  Curso
                  <select
                    value={selectedCourse?.id ?? ''}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      setIncCourseId(nextId);
                      const nextCourse = courses.find((c) => c.id === nextId);
                      setIncStudentId(nextCourse?.students.find((s) => s.active)?.id ?? '');
                    }}
                  >
                    {courses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code}, {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Estudiante
                  <select
                    value={incStudentId}
                    onChange={(event) => setIncStudentId(event.target.value)}
                  >
                    {activeStudents.length ? (
                      activeStudents.map((s) => (
                        <option key={s.id} value={s.id}>
                          #{s.number}, {s.name}
                        </option>
                      ))
                    ) : (
                      <option value="">Sin estudiantes en este curso</option>
                    )}
                  </select>
                </label>
              </div>
              <div className="form-grid">
                <label>
                  Incidencia / motivo
                  <input
                    required
                    maxLength={160}
                    value={incTitle}
                    onChange={(event) => setIncTitle(event.target.value)}
                    placeholder="Ej.: Incidencia de conducta, salida a enfermería…"
                  />
                </label>
                <label>
                  Visible para
                  <select
                    value={incVisibility}
                    onChange={(event) =>
                      setIncVisibility(
                        event.target.value as 'docente' | 'padres' | 'direccion' | 'todos',
                      )
                    }
                  >
                    <option value="direccion">Docente y Dirección</option>
                    <option value="docente">Solo docente (privado)</option>
                    <option value="padres">Docente y familia</option>
                    <option value="todos">Todos (familia y Dirección)</option>
                  </select>
                </label>
              </div>
              <label>
                Detalle opcional
                <input
                  maxLength={500}
                  value={incNotes}
                  onChange={(event) => setIncNotes(event.target.value)}
                  placeholder="Qué ocurrió o qué acción se tomó en el momento…"
                />
              </label>
              {incError && (
                <div className="notice warning" role="alert">
                  {incError}
                </div>
              )}
              {incSuccess && (
                <div className="notice ok" role="status">
                  {incSuccess}
                </div>
              )}
              <div className="toolbar">
                <button
                  type="submit"
                  className="button primary"
                  disabled={incBusy || !activeStudents.length}
                >
                  {incBusy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{' '}
                  Guardar incidencia con hora exacta
                </button>
                {active?.courseId && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      setOpen(false);
                      onOpenAttendance(active.courseId!);
                    }}
                  >
                    <CalendarCheck2 size={15} /> Ir a asistencia ({active.courseCode})
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    setOpen(false);
                    onOpenTimetable();
                  }}
                >
                  <Clock3 size={15} /> Mi jornada
                </button>
              </div>
            </form>
          )}
        </Popup>
      )}
    </>
  );
}
