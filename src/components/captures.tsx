'use client';
import { round2 } from '@/lib/rounding';
import { yearUrl } from '@/lib/client';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  CircleCheck,
  CircleX,
  Clock3,
  ChartPie,
  UsersRound,
  Save,
  Search,
  AlertCircle,
  LoaderCircle,
  Download,
  Plus,
  RotateCcw,
} from 'lucide-react';
import { COMPETENCY_GROUPS, PERIOD_START } from '@/lib/model';
import type {
  Activity,
  AttendanceView,
  ClassLessonType,
  Course,
  CourseRegisterSummary,
  GradesView,
  PeriodSheetCaptureKey,
  TeacherProfile,
  TeacherTimetable,
} from '@/lib/model';
import { downloadJson, errorText, formatDate, useRemote } from '@/lib/client';
import { saveCapture, useWithPending } from '@/lib/capture-queue';
import {
  activityTarget,
  attendanceWithPending,
  blankAttendance,
  gradesWithPending,
  sessionTarget,
} from '@/lib/outbox';
import { statusWithMarks } from '@/lib/session-status';
import { AttendanceWorkbookImportPanel } from './attendance-workbook-import';
import PeriodEvaluationPanel from './period-evaluation';
import { QuickGradeMatrix } from './quick-grade-matrix';
import { suggestTeacherBlock } from '@/lib/timetable';
import { isActivityEvaluationReady } from '@/lib/evaluation-readiness';
import { activityDateLabel, activityMethodLabel } from '@/lib/activity-labels';
import { quickCaptureEnabled } from '@/lib/evaluation-profile';
import { getEducationLevelSpec } from '@/lib/minerd';
import {
  ATTENDANCE_MINIMUM,
  ATTENDANCE_MIN_MONTH_DAYS,
  attendanceAlertCounts,
  attendanceLevelLabel,
  attendanceStanding,
  monthAlerts,
  monthStanding,
} from '@/lib/attendance-alerts';
import { lockedPeriod } from '@/lib/course-lock';
import LockNotice from './lock-notice';
import { scaleLabel } from '@/lib/profile-grade';
import {
  ATTENDANCE_MARKS,
  QUALITATIVE_DAILY_LEVELS,
  qualitativeLevelForScore,
  scoreForQualitativeLevel,
} from '@/lib/daily-ratings';
import {
  lpiCodeFromScore,
  lpiScoreFor,
  parseScoreColumnPaste,
  type LpiCode,
} from '@/lib/grade-capture-helpers';
import { useEvaluationProfile } from './evaluation-profile-context';
import { plural, pluralWord } from '@/lib/plural';

const marks = ATTENDANCE_MARKS;
type AssessmentDimension = 'participation' | 'behavior' | 'discipline';
/**
 * Comportamiento y disciplina se valoran juntos: el mismo valor se guarda en los dos campos,
 * así el reparto del plan y las notas anteriores siguen igual.
 */
const ASSESSMENT_DIMENSIONS: { key: 'participation' | 'behavior'; label: string }[] = [
  { key: 'participation', label: 'Participación' },
  { key: 'behavior', label: 'Comportamiento y disciplina' },
];
/** Plantillas por tipo de clase: indican qué aspectos no se evalúan ese día. */
const LESSON_ASSESSMENT_TEMPLATES: { id: string; label: string; skip: AssessmentDimension[] }[] = [
  { id: 'regular', label: 'Clase regular', skip: [] },
  { id: 'exam', label: 'Examen o prueba', skip: ['participation'] },
  { id: 'participation-only', label: 'Solo participación', skip: ['behavior', 'discipline'] },
];

const quickObservationOptions = [
  'Participación destacada',
  'Requiere apoyo académico',
  'Situación de convivencia',
  'Acuerdo de seguimiento',
  'Contactar a la familia',
];
function schoolLocalTime() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Santo_Domingo',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  return `${parts.find((part) => part.type === 'hour')?.value ?? '00'}:${parts.find((part) => part.type === 'minute')?.value ?? '00'}`;
}
function Loader({ error }: { error?: string }) {
  return error ? (
    <div className="notice warning" role="alert">
      {error}
    </div>
  ) : (
    <div className="loading-state">
      <LoaderCircle className="spin" /> Cargando registros…
    </div>
  );
}
function useDraft<T>(key: string, initial: T, initialRevision: number) {
  const [state, setState] = useState(() => {
    if (typeof window !== 'undefined')
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const x = JSON.parse(raw);
          if (x && typeof x.revision === 'number' && x.value)
            return x as { value: T; revision: number; request?: { signature: string; id: string } };
        }
      } catch {}
    return {
      value: initial,
      revision: initialRevision,
      request: undefined as { signature: string; id: string } | undefined,
    };
  });
  const [base, setBase] = useState(JSON.stringify(initial));
  const [confirmedRevision, setConfirmedRevision] = useState(initialRevision);
  const snapshot = useRef({ value: initial, revision: initialRevision });
  const request = useRef(state.request);
  const dirty = JSON.stringify(state.value) !== base;
  useEffect(() => {
    try {
      if (dirty) localStorage.setItem(key, JSON.stringify({ ...state, request: request.current }));
      else localStorage.removeItem(key);
    } catch {}
  }, [state, dirty, key]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
  function operation() {
    const signature = JSON.stringify({ value: state.value, revision: state.revision });
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    try {
      localStorage.setItem(key, JSON.stringify({ ...state, request: request.current }));
    } catch {}
    return request.current.id;
  }
  function saved(revision: number) {
    snapshot.current = { value: state.value, revision };
    setBase(JSON.stringify(state.value));
    setConfirmedRevision(revision);
    setState((v) => ({ ...v, revision }));
    request.current = undefined;
    localStorage.removeItem(key);
  }
  function rebase(value: T, revision: number) {
    snapshot.current = { value, revision };
    setBase(JSON.stringify(value));
    setConfirmedRevision(revision);
    setState({ value, revision, request: undefined });
    request.current = undefined;
    localStorage.removeItem(key);
  }
  function discard() {
    if (dirty && !window.confirm('¿Descartar este borrador y cargar los valores guardados?'))
      return;
    setState(snapshot.current);
    setConfirmedRevision(snapshot.current.revision);
    setBase(JSON.stringify(snapshot.current.value));
    request.current = undefined;
    localStorage.removeItem(key);
  }
  return {
    value: state.value,
    set: (value: T) => setState((x) => ({ ...x, value })),
    revision: state.revision,
    dirty,
    stale: state.revision !== confirmedRevision,
    operation,
    saved,
    rebase,
    discard,
  };
}
function DraftNotice({
  dirty,
  stale,
  onDiscard,
  onExport,
}: {
  dirty: boolean;
  stale: boolean;
  onDiscard: () => void;
  onExport: () => void;
}) {
  if (!dirty && !stale) return null;
  return (
    <div className={'notice ' + (stale ? 'warning' : 'draft-notice')}>
      <AlertCircle size={17} />
      <span>
        {stale
          ? 'Hay una versión más reciente en la base. Conserva el borrador antes de recargar.'
          : 'Cambios pendientes de enviar. El borrador se conserva al cambiar de apartado.'}
      </span>
      <button className="text-button" onClick={onExport}>
        <Download size={14} /> Borrador
      </button>
      <button className="text-button" onClick={onDiscard}>
        <RotateCcw size={14} /> Descartar
      </button>
    </div>
  );
}
export function AttendancePanel({
  course,
  today,
  date,
  onDateChange,
  block,
  onBlockChange,
  onOpenClosing,
}: {
  course: Course;
  today: string;
  date: string;
  onDateChange: (value: string) => void;
  block: number;
  onBlockChange: (value: number) => void;
  onOpenClosing: () => void;
}) {
  const timetable = useRemote<TeacherTimetable>('teacher-timetable');
  const [clockTick, setClockTick] = useState(0);
  const [manualBlockOpen, setManualBlockOpen] = useState(false);
  const manualBlockFor = useRef('');
  const dateKey = `${course.id}:${date}`;
  const locked = lockedPeriod(course, { date });
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick((value) => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const currentTime = schoolLocalTime();
  const timetableEntries = timetable.data?.entries ?? [];
  const suggestedBlock = suggestTeacherBlock(timetableEntries, course.id, date, today, currentTime);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  const todaysEntries = timetableEntries.filter(
    (entry) => entry.courseId === course.id && entry.weekday === weekday,
  );
  const autoBlock = manualBlockFor.current === dateKey ? null : suggestedBlock;
  const selectedBlock = autoBlock ?? block;
  const remote = useRemote<AttendanceView>(
    'attendance',
    { courseId: course.id, date, block: selectedBlock },
    true,
    // Sin internet y sin haber abierto antes esta clase, se pasa lista con los estudiantes cargados.
    () => blankAttendance(course, date, selectedBlock, today),
  );
  const view = useWithPending(
    remote,
    sessionTarget(course.id, date, selectedBlock),
    attendanceWithPending,
  );
  useEffect(() => {
    if (manualBlockFor.current === dateKey || suggestedBlock === null) return;
    onBlockChange(suggestedBlock);
  }, [course.id, date, today, clockTick, timetable.data, onBlockChange, suggestedBlock]);
  const blockHint = timetable.loading
    ? 'Revisando tu horario…'
    : suggestedBlock !== null
      ? `Bloque ${suggestedBlock} detectado por el horario docente.`
      : todaysEntries.length
        ? `Este día tiene ${todaysEntries.length} bloques; se seleccionará automáticamente cuando la hora coincida.`
        : 'No hay bloque configurado para este día.';
  const chooseDate = (value: string) => {
    if (value) {
      manualBlockFor.current = '';
      setManualBlockOpen(false);
      onDateChange(value);
    }
  };
  const useDetectedBlock = () => {
    manualBlockFor.current = '';
    setManualBlockOpen(false);
    if (suggestedBlock !== null) onBlockChange(suggestedBlock);
  };
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Registro diario de {course.code}</p>
          <h1>Registro de la clase</h1>
          <p className="muted">
            Toma la asistencia y, en el mismo bloque, registra participación y comportamiento.
          </p>
        </div>
        <div className="toolbar attendance-session-controls">
          <label>
            Fecha
            <input
              type="date"
              min={PERIOD_START}
              value={date || today}
              onChange={(e) => chooseDate(e.target.value)}
            />
          </label>
          {autoBlock !== null && !manualBlockOpen ? (
            <div className="detected-block-control">
              <span>
                <small>Bloque detectado</small>
                <strong>Bloque {autoBlock}</strong>
              </span>
              <button
                type="button"
                className="text-button"
                onClick={() => setManualBlockOpen(true)}
              >
                Cambiar
              </button>
            </div>
          ) : (
            <label>
              Bloque
              <select
                aria-label={`Bloque de ${course.code}`}
                value={selectedBlock}
                onChange={(e) => {
                  manualBlockFor.current = dateKey;
                  setManualBlockOpen(true);
                  onBlockChange(Number(e.target.value));
                }}
              >
                {(todaysEntries.length
                  ? todaysEntries
                      .map((entry) => entry.block)
                      .filter((item, index, all) => all.indexOf(item) === index)
                  : Array.from({ length: 12 }, (_, index) => index + 1)
                ).map((value) => (
                  <option key={value} value={value}>
                    Bloque {value}
                  </option>
                ))}
              </select>
              <small className="timetable-detection-hint">{blockHint}</small>
              {suggestedBlock !== null && manualBlockFor.current === dateKey && (
                <button
                  type="button"
                  className="text-button use-timetable-button"
                  onClick={useDetectedBlock}
                >
                  Usar horario
                </button>
              )}
            </label>
          )}
        </div>
      </div>
      {locked && (
        <LockNotice period={locked} courseCode={course.code} onOpenClosing={onOpenClosing} />
      )}
      {view?.unverified && (
        <div className="notice warning" role="status">
          <AlertCircle size={17} />
          <span>
            El servidor no responde y esta clase no se había abierto. Puedes pasar lista; si ya
            tenía marcas, al volver la conexión podrás comparar y elegir.
          </span>
        </div>
      )}
      {view ? (
        <AttendanceCapture
          key={course.id + date + selectedBlock + view.session.revision}
          initial={view}
          courseCode={course.code}
          today={today}
          onReload={remote.reload}
          mode="attendance"
          locked={Boolean(locked)}
        />
      ) : (
        <Loader error={remote.error} />
      )}
    </>
  );
}
export function AttendanceSummaryPanel({
  course,
  courses,
  demo,
  section,
  teacherProfile,
}: {
  course: Course;
  courses: Course[];
  demo: boolean;
  section: 'month' | 'week';
  teacherProfile: TeacherProfile;
}) {
  const [weekStart, setWeekStart] = useState('');
  const [monthKey, setMonthKey] = useState('');
  const remote = useRemote<CourseRegisterSummary>('register-summary', { courseId: course.id });
  const data = remote.data;
  const weeks = data?.weeks.filter((week) => week.taught > 0 || week.notTaught > 0) ?? [];
  const months = data?.months.filter((month) => month.taught > 0) ?? [];
  const selectedWeek =
    weeks.find((week) => week.startDate === weekStart) ?? weeks[weeks.length - 1];
  const selectedMonth = months.find((month) => month.key === monthKey) ?? months[months.length - 1];
  const shortDate = (value: string) => {
    const [year, month, day] = value.split('-');
    return `${day}/${month}/${year}`;
  };
  const monthDay = (value: string) => value.split('-')[2] ?? '';
  const yearStanding = new Map(
    (data?.rows ?? []).map((row) => [row.student.id, attendanceStanding(row)] as const),
  );
  // La alerta juzga el mes elegido, no el curso: el 80 % del año se decide al cierre.
  const riskAlerts = selectedMonth
    ? monthAlerts({ courseId: course.id, courseCode: course.code }, selectedMonth)
    : [];
  const riskCounts = attendanceAlertCounts(riskAlerts);
  if (!data)
    return (
      <>
        <div className="section-heading">
          <div>
            <p className="eyebrow">Asistencia de {course.code}</p>
            <h1>{section === 'month' ? 'Registro mensual' : 'Resumen semanal'}</h1>
          </div>
        </div>
        <Loader error={remote.error} />
      </>
    );
  return (
    <>
      <div className="section-heading attendance-summary-heading">
        <div>
          <p className="eyebrow">Registro docente de {course.code}</p>
          <h1>
            {section === 'month'
              ? 'Registro mensual de asistencia'
              : 'Resumen semanal de asistencia'}
          </h1>
          <p className="muted">
            {section === 'month'
              ? 'Marcas y totales por día trabajado. Las sesiones no impartidas se excluyen.'
              : 'Conteo de cuántas veces asistió cada estudiante en cada semana.'}
          </p>
        </div>
      </div>
      {section === 'month' && (
        <section className="panel monthly-register-sheet" aria-labelledby="monthly-register-title">
          <header className="monthly-register-top">
            {demo && (
              <p className="monthly-register-demo-mark">MUESTRA FICTICIA, NO APTA PARA ENTREGA</p>
            )}
            <p className="monthly-register-ministry">REGISTRO DE ASISTENCIA Y PUNTUALIDAD</p>
            <h2 id="monthly-register-title">
              {course.subject || teacherProfile.subject || 'Materia'}, {data.course.code}
            </h2>
            <div className="monthly-register-meta">
              <span>{data.course.name}</span>
              <span>
                {getEducationLevelSpec(course.educationLevel)?.label ||
                  teacherProfile.educationLevel ||
                  'Nivel sin especificar'}
              </span>
              <span>{teacherProfile.schoolYear.replace('-', '–')}</span>
              <span>Mes: {selectedMonth?.label ?? 'Sin sesiones impartidas'}</span>
            </div>
            <div className="monthly-register-fields">
              <span>
                Docente: {teacherProfile.fullName || '__________________________________________'}
              </span>
              <span>
                Centro educativo: {teacherProfile.schoolName || '________________________________'}
              </span>
            </div>
          </header>
          <div className="toolbar monthly-register-controls no-print">
            <label>
              Mes
              <select
                aria-label="Mes del registro oficial"
                value={selectedMonth?.key ?? ''}
                onChange={(e) => setMonthKey(e.target.value)}
              >
                {months.map((month) => (
                  <option key={month.key} value={month.key}>
                    {month.label}, {plural(month.taught, 'día trabajado', 'días trabajados')}
                  </option>
                ))}
              </select>
            </label>
            <a
              className="button primary"
              href={yearUrl(
                `/api/registro?action=attendance-register-pdf&courseId=${encodeURIComponent(course.id)}`,
              )}
              download
            >
              Descargar registro PDF
            </a>
          </div>
          {riskAlerts.length > 0 && (
            <div
              className={`attendance-risk-banner no-print attendance-risk-${riskCounts.critica ? 'critica' : 'seguimiento'}`}
              role="status"
            >
              <p>
                {riskCounts.critica > 0 && (
                  <strong>
                    {riskCounts.critica}{' '}
                    {riskCounts.critica === 1 ? 'estudiante tuvo' : 'estudiantes tuvieron'} menos de{' '}
                    {ATTENDANCE_MINIMUM} % de asistencia en {selectedMonth?.label}.
                  </strong>
                )}{' '}
                {riskCounts.seguimiento > 0 &&
                  `${riskCounts.seguimiento} ${riskCounts.seguimiento === 1 ? 'quedó' : 'quedaron'} entre ${ATTENDANCE_MINIMUM} % y 85 %, en seguimiento.`}
              </p>
              <p className="attendance-risk-note">
                Es la asistencia de este mes. El 80 % que exige el MINERD se decide al cerrar el
                año, con todas las clases.
              </p>
              <ul>
                {riskAlerts.map((alert) => (
                  <li key={alert.studentId} className={`attendance-level-${alert.level}`}>
                    {String(alert.number).padStart(2, '0')} {alert.name}, {alert.percent} %,{' '}
                    {alert.missed} {alert.missed === 1 ? 'falta' : 'faltas'}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {selectedMonth ? (
            <>
              <div
                className="table-wrap monthly-register-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Registro mensual"
              >
                <table className="data-table monthly-register-table">
                  <caption>
                    {data.course.code}, {selectedMonth.label},{' '}
                    {plural(selectedMonth.taught, 'día trabajado', 'días trabajados')};{' '}
                    {plural(selectedMonth.notTaught, 'no impartido', 'no impartidos')}, fuera del
                    conteo.
                  </caption>
                  <thead>
                    <tr>
                      <th rowSpan={2}>N.º</th>
                      <th rowSpan={2}>Alumnos</th>
                      <th colSpan={selectedMonth.slots.length}>
                        DÍAS TRABAJADOS, UNA MARCA POR FECHA
                      </th>
                      <th rowSpan={2}>T</th>
                      <th rowSpan={2}>%</th>
                      <th
                        rowSpan={2}
                        className="no-print"
                        title="Asistencia de las clases impartidas hasta hoy"
                      >
                        Hasta hoy
                      </th>
                    </tr>
                    <tr>
                      {selectedMonth.slots.map((slot, index) => (
                        <th key={slot.date}>
                          <span>{index + 1}</span>
                          <small>
                            {monthDay(slot.date)}/{slot.date.slice(5, 7)}
                          </small>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedMonth.rows.map((row) => (
                      <tr key={row.student.id}>
                        <td className="row-number">
                          {String(row.student.number).padStart(2, '0')}
                        </td>
                        <td className="student-name">{row.student.name}</td>
                        {selectedMonth.slots.map((slot, index) => {
                          const mark = row.marks[index];
                          return (
                            <td
                              key={slot.date}
                              className={'register-mark' + (mark ? ' register-mark-' + mark : '')}
                            >
                              {mark ?? '—'}
                            </td>
                          );
                        })}
                        <td>
                          {row.pending === 0 ? <strong>{row.totalAttendance}</strong> : 'Pend.'}
                        </td>
                        {(() => {
                          const standing = monthStanding(selectedMonth, row);
                          return (
                            <td
                              className={
                                'attendance-month-cell' +
                                (standing.level ? ' attendance-level-' + standing.level : '')
                              }
                              title={
                                standing.level
                                  ? `${standing.percent} % de los días marcados del mes, ${attendanceLevelLabel(standing.level)}`
                                  : undefined
                              }
                            >
                              {row.attendancePercent === null ? '—' : row.attendancePercent + '%'}
                            </td>
                          );
                        })()}
                        {(() => {
                          const standing = yearStanding.get(row.student.id);
                          const notes = [
                            standing
                              ? `${plural(standing.marked, 'clase impartida', 'clases impartidas')} con marca`
                              : '',
                            standing?.pending
                              ? `${standing.pending} sin marcar, fuera de la cuenta`
                              : '',
                          ].filter(Boolean);
                          return (
                            <td className="no-print attendance-year-cell" title={notes.join('; ')}>
                              {standing?.percent === null || !standing
                                ? '—'
                                : standing.percent + '%'}
                              {standing?.pending ? '*' : ''}
                            </td>
                          );
                        })()}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="monthly-register-legend no-print">
                En pantalla, el % del mes se marca en rojo si queda bajo {ATTENDANCE_MINIMUM} % y en
                amarillo de {ATTENDANCE_MINIMUM} % a menos de 85 %, desde{' '}
                {ATTENDANCE_MIN_MONTH_DAYS} días marcados. Es una alerta del mes, no la nota del
                curso: el 80 % del MINERD se decide al cerrar el año. «Hasta hoy» suma solo las
                clases ya impartidas; * = tiene clases sin marcar, que no cuentan. Los colores y esa
                columna no salen en el registro impreso.
              </p>
              <p className="monthly-register-legend">
                P = presente, A = ausencia, T = tardanza, E = excusa, R = retiro voluntario desde
                esa fecha. Si un estudiante asistió a un bloque y faltó a otro el mismo día, el
                registro oficial muestra T; el detalle por bloque se conserva en el resumen semanal.
                Tres tardanzas equivalen a una ausencia. T y % quedan pendientes si falta una marca.
              </p>
              <p className="monthly-register-signature">
                Firma del docente: ___________________________________________{' '}
                <span>Fecha: __________________</span>
              </p>
            </>
          ) : (
            <div className="empty-state">
              No hay sesiones impartidas para imprimir en este curso.
            </div>
          )}
        </section>
      )}
      {section === 'month' && (
        <AttendanceWorkbookImportPanel course={course} courses={courses} onChange={remote.reload} />
      )}
      {section === 'week' && (
        <>
          <section className="panel weekly-summary-panel" aria-labelledby="weekly-register-title">
            <div className="weekly-register-heading">
              <div>
                <p className="eyebrow">Asistencia por estudiante</p>
                <h2 id="weekly-register-title">Veces que asistió cada semana</h2>
                <p>
                  Cada celda muestra presentes o tardanzas sobre las clases impartidas esa semana.
                </p>
              </div>
            </div>
            {weeks.length ? (
              <div
                className="table-wrap weekly-register-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Asistencia por semana"
              >
                <table
                  className="data-table weekly-register-table weekly-matrix-table"
                  style={{ minWidth: `${Math.max(1100, 270 + weeks.length * 112)}px` }}
                >
                  <caption>
                    {data.course.code}, P + T muestra cuántas veces asistió. El porcentaje usa las
                    clases impartidas y excluye los días con R desde el retiro.
                  </caption>
                  <thead>
                    <tr>
                      <th>N.º</th>
                      <th>Estudiante</th>
                      {weeks.map((week) => (
                        <th key={week.startDate}>
                          <span>
                            {shortDate(week.startDate)}–{shortDate(week.endDate)}
                          </span>
                          <small>
                            {week.taught} impartidas, {week.notTaught} no impartidas
                          </small>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {course.students
                      .slice()
                      .sort((a, b) => a.number - b.number)
                      .map((student) => (
                        <tr key={student.id}>
                          <td className="row-number">{String(student.number).padStart(2, '0')}</td>
                          <td className="student-name">{student.name}</td>
                          {weeks.map((week) => {
                            const row = week.rows.find((item) => item.student.id === student.id);
                            const worked = row ? week.taught - row.withdrawn : 0;
                            return (
                              <td key={week.startDate} className="weekly-count-cell">
                                {week.taught && row ? (
                                  <>
                                    <strong>
                                      {row.attended} / {worked}
                                    </strong>
                                    <small>
                                      {row.pending
                                        ? plural(row.pending, 'pendiente')
                                        : row.attendancePercent === null
                                          ? '—'
                                          : `${row.attendancePercent}%`}
                                    </small>
                                  </>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty-state">
                Todavía no hay semanas con clases registradas en {course.code}.
              </div>
            )}
            <p className="weekly-register-note">
              La tardanza cuenta como asistencia en el conteo semanal. El registro mensual aplica la
              regla de tres tardanzas por una ausencia al calcular T y %.
            </p>
          </section>
          <section className="panel weekly-detail-panel" aria-labelledby="weekly-detail-title">
            <div className="weekly-register-heading">
              <div>
                <p className="eyebrow">Detalle de la semana</p>
                <h2 id="weekly-detail-title">Marcas por día</h2>
                <p>
                  {selectedWeek
                    ? `Semana del ${shortDate(selectedWeek.startDate)} al ${shortDate(selectedWeek.endDate)}, ${selectedWeek.taught} impartidas, ${selectedWeek.notTaught} no impartidas`
                    : 'Selecciona una semana con clases registradas.'}
                </p>
              </div>
              <div className="toolbar weekly-register-controls">
                <label>
                  Semana
                  <select
                    aria-label="Semana de asistencia"
                    value={selectedWeek?.startDate ?? ''}
                    onChange={(e) => setWeekStart(e.target.value)}
                  >
                    {weeks.map((week) => (
                      <option key={week.startDate} value={week.startDate}>
                        {shortDate(week.startDate)} – {shortDate(week.endDate)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
            {selectedWeek && selectedWeek.taught > 0 ? (
              <div
                className="table-wrap weekly-register-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Detalle de la semana"
              >
                <table className="data-table weekly-register-table">
                  <thead>
                    <tr>
                      <th>N.º</th>
                      <th>Estudiante</th>
                      {selectedWeek.slots.map((slot) => (
                        <th key={`${slot.date}:${slot.block}`}>
                          <span>{shortDate(slot.date)}</span>
                          <small>Bloque {slot.block}</small>
                        </th>
                      ))}
                      <th>P</th>
                      <th>A</th>
                      <th>T</th>
                      <th>E</th>
                      <th>R</th>
                      <th>Asistió</th>
                      <th>%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedWeek.rows.map((row) => (
                      <tr key={row.student.id}>
                        <td className="row-number">
                          {String(row.student.number).padStart(2, '0')}
                        </td>
                        <td className="student-name">{row.student.name}</td>
                        {selectedWeek.slots.map((slot, index) => {
                          const mark = row.marks[index];
                          return (
                            <td
                              key={`${slot.date}:${slot.block}`}
                              className={'register-mark' + (mark ? ' register-mark-' + mark : '')}
                            >
                              {mark ?? '—'}
                            </td>
                          );
                        })}
                        <td>{row.present}</td>
                        <td>{row.absent}</td>
                        <td>{row.late}</td>
                        <td>{row.excused}</td>
                        <td>{row.withdrawn}</td>
                        <td>
                          <strong>
                            {row.attended} / {selectedWeek.taught - row.withdrawn}
                          </strong>
                        </td>
                        <td>
                          {row.attendancePercent === null ? 'Pend.' : row.attendancePercent + '%'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty-state">En esta semana no se impartió ninguna clase.</div>
            )}
          </section>
        </>
      )}
    </>
  );
}
function AttendanceCapture({
  initial,
  courseCode,
  today,
  onReload,
  mode,
  locked,
}: {
  initial: AttendanceView;
  courseCode: string;
  today: string;
  onReload: () => void;
  mode: 'attendance' | 'behavior';
  /** De un período cerrado: se consulta, pero no se cambia. */
  locked: boolean;
}) {
  const sessionKey =
    initial.session.courseId + ':' + initial.session.date + ':' + initial.session.block;
  const initialValue = {
    rows: initial.rows,
    lessonType: initial.session.lessonType,
    topic: initial.session.topic,
    notes: initial.session.notes,
  };
  const initialRatings = {
    rows: initial.rows.map(
      ({
        studentId,
        behavior,
        discipline,
        participation,
        participationMax,
        dailyAssessmentRequired,
        comment,
      }) => ({
        studentId,
        behavior,
        discipline,
        participation,
        participationMax,
        dailyAssessmentRequired,
        comment,
      }),
    ),
    // La clase guarda qué aspectos no se evaluaron ese día.
    skip: (initial.session.skippedDimensions ?? []) as AssessmentDimension[],
  };
  const attendanceDraft = useDraft(
    'attendance:' + sessionKey,
    initialValue,
    initial.session.revision,
  );
  const assessmentDraft = useDraft(
    'daily-assessment:' + sessionKey,
    initialRatings,
    initial.session.assessmentRevision,
  );
  const captureModeKey = 'attendance-mode:' + sessionKey;
  const profile = useEvaluationProfile();
  const [sessionRevision, setSessionRevision] = useState(initial.session.revision);
  const [captureMode, setCaptureMode] = useState<'attendance' | 'behavior'>(mode);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const frozen = saving || locked;
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [assessmentAutoSave, setAssessmentAutoSave] = useState<
    'idle' | 'pending' | 'saved' | 'queued' | 'error'
  >('idle');
  const target = sessionTarget(
    initial.session.courseId,
    initial.session.date,
    initial.session.block,
  );
  const sessionLabel = `${courseCode}, ${formatDate(initial.session.date)}, bloque ${initial.session.block}`;
  const assessmentSavingRef = useRef(false);
  const assessmentSaveRef = useRef<() => Promise<void>>(async () => {});
  const [status, setStatus] = useState(initial.session.status);
  const future = initial.session.date > today;
  const pendingCount = attendanceDraft.value.rows.filter((r) => r.status === null).length;
  const recordedCount = attendanceDraft.value.rows.length - pendingCount;
  const classMarkCount = attendanceDraft.value.rows.filter(
    (r) => r.status !== null && r.status !== 'R',
  ).length;
  const canConfirm = classMarkCount > 0 || initial.session.status === 'impartida';
  const behaviorReady = status === 'impartida';
  const activeDraft = captureMode === 'attendance' ? attendanceDraft : assessmentDraft;
  const assessableCount = attendanceDraft.value.rows.filter(
    (r) => r.status === 'P' || r.status === 'T',
  ).length;
  const behaviorRecordedCount = assessmentDraft.value.rows.filter((r) => {
    const attendance = attendanceDraft.value.rows.find((item) => item.studentId === r.studentId);
    return (attendance?.status === 'P' || attendance?.status === 'T') && r.behavior !== null;
  }).length;
  const skipped = new Set<AssessmentDimension>(assessmentDraft.value.skip ?? []);
  const evaluated = ASSESSMENT_DIMENSIONS.filter((item) => !skipped.has(item.key));
  const completedAssessmentCount = assessmentDraft.value.rows.filter((r) => {
    const attendance = attendanceDraft.value.rows.find((item) => item.studentId === r.studentId);
    return (
      (attendance?.status === 'P' || attendance?.status === 'T') &&
      evaluated.every((item) => r[item.key] !== null && r[item.key] !== undefined)
    );
  }).length;
  function setSkipped(requested: AssessmentDimension[]) {
    const next: AssessmentDimension[] = requested.filter((key) => key !== 'discipline');
    if (next.includes('behavior')) next.push('discipline');
    assessmentDraft.set({
      ...assessmentDraft.value,
      skip: next,
      rows: assessmentDraft.value.rows.map((row) => {
        const patch: Partial<typeof row> = {};
        for (const key of next) patch[key] = null;
        return { ...row, ...patch };
      }),
    });
  }
  useEffect(() => {
    if (initial.session.status !== 'impartida') return;
    try {
      setCaptureMode(
        window.localStorage.getItem(captureModeKey) === 'attendance' ? 'attendance' : 'behavior',
      );
    } catch {
      setCaptureMode('behavior');
    }
  }, [captureModeKey, initial.session.status]);
  function attendanceRow(id: string, patch: Partial<AttendanceView['rows'][number]>) {
    attendanceDraft.set({
      ...attendanceDraft.value,
      rows: attendanceDraft.value.rows.map((r) => (r.studentId === id ? { ...r, ...patch } : r)),
    });
  }
  function assessmentRow(id: string, patch: Partial<(typeof assessmentDraft.value.rows)[number]>) {
    assessmentDraft.set({
      ...assessmentDraft.value,
      rows: assessmentDraft.value.rows.map((r) => (r.studentId === id ? { ...r, ...patch } : r)),
    });
  }
  function changeCaptureMode(next: 'attendance' | 'behavior', rememberConfirmed = false) {
    setCaptureMode(next);
    try {
      if (next === 'attendance') window.localStorage.setItem(captureModeKey, 'attendance');
      else if (behaviorReady || rememberConfirmed)
        window.localStorage.setItem(captureModeKey, 'behavior');
      else window.localStorage.removeItem(captureModeKey);
    } catch {}
  }
  async function saveAttendance() {
    if (assessmentDraft.dirty || assessmentDraft.stale) {
      setError(
        'Guarda o descarta primero la valoración diaria pendiente y recarga si otra pestaña ya la cambió.',
      );
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const receipt = await saveCapture(
        'attendance',
        {
          ...attendanceDraft.value,
          rows: attendanceDraft.value.rows.map(({ studentId, status }) => ({ studentId, status })),
          requestId: attendanceDraft.operation(),
          courseId: initial.session.courseId,
          date: initial.session.date,
          block: initial.session.block,
          revision: attendanceDraft.revision,
        },
        { target, label: `Asistencia de ${sessionLabel}` },
      );
      attendanceDraft.saved(receipt.revision);
      setSessionRevision(receipt.revision);
      const savedStatus =
        receipt.status ??
        statusWithMarks(
          { status, scheduled: initial.session.scheduled },
          attendanceDraft.value.rows.map((row) => row.status),
        );
      setStatus(savedStatus);
      const refreshedRatings = {
        ...assessmentDraft.value,
        rows: assessmentDraft.value.rows.map((row) => {
          const attendance = attendanceDraft.value.rows.find(
            (item) => item.studentId === row.studentId,
          );
          return attendance?.status === 'P' || attendance?.status === 'T'
            ? row
            : {
                ...row,
                behavior: null,
                participation: null,
                dailyAssessmentRequired: false,
                comment: '',
              };
        }),
      };
      assessmentDraft.rebase(refreshedRatings, assessmentDraft.revision);
      setReviewOpen(false);
      if (savedStatus === 'impartida') changeCaptureMode('behavior', true);
      const students = `${receipt.savedRows} ${receipt.savedRows === 1 ? 'estudiante' : 'estudiantes'}`;
      setMessage(
        receipt.queued
          ? `Asistencia de ${students} guardada en este equipo. Se enviará sola cuando vuelva el internet.`
          : `Asistencia confirmada: ${students}` +
              (pendingCount ? `, ${pendingCount} sin marcar` : '') +
              (savedStatus === 'impartida'
                ? '. Completa ahora la valoración del bloque.'
                : '. La sesión queda como no impartida.'),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  async function saveDailyAssessment(automatic = false) {
    if (
      !behaviorReady ||
      attendanceDraft.dirty ||
      assessmentDraft.stale ||
      future ||
      !assessmentDraft.dirty ||
      assessmentSavingRef.current
    )
      return;
    assessmentSavingRef.current = true;
    // El guardado automático no detiene a quien sigue marcando: lo nuevo sale en el siguiente envío.
    if (!automatic) setSaving(true);
    setError('');
    setMessage('');
    try {
      const receipt = await saveCapture(
        'daily-assessment',
        {
          requestId: assessmentDraft.operation(),
          courseId: initial.session.courseId,
          date: initial.session.date,
          block: initial.session.block,
          revision: sessionRevision,
          assessmentRevision: assessmentDraft.revision,
          // Disciplina toma siempre el valor de comportamiento.
          rows: assessmentDraft.value.rows.map((row) => ({ ...row, discipline: row.behavior })),
          skip: assessmentDraft.value.skip ?? [],
        },
        { target, label: `Valoración de ${sessionLabel}` },
      );
      assessmentDraft.saved(receipt.revision);
      setAssessmentAutoSave(receipt.queued ? 'queued' : 'saved');
      setMessage(
        receipt.queued
          ? 'Valoración guardada en este equipo. Se enviará sola cuando vuelva el internet.'
          : completedAssessmentCount >= assessableCount && assessableCount > 0
            ? `Valoración completa guardada: ${completedAssessmentCount} de ${plural(assessableCount, 'estudiante')}. Ya puedes pasar a otra clase.`
            : `Valoración guardada: ${completedAssessmentCount} de ${plural(assessableCount, 'estudiante')} con todo completo. Los espacios sin marcar siguen pendientes y puedes retomarlos aquí.` +
              (automatic ? '' : ` Comprobante ${receipt.operationId.slice(0, 8)}.`),
      );
    } catch (e) {
      setAssessmentAutoSave('error');
      setError(errorText(e));
    } finally {
      assessmentSavingRef.current = false;
      setSaving(false);
    }
  }
  assessmentSaveRef.current = async () => saveDailyAssessment(true);
  const assessmentSnapshot = JSON.stringify(assessmentDraft.value);
  useEffect(() => {
    if (
      captureMode !== 'behavior' ||
      !behaviorReady ||
      attendanceDraft.dirty ||
      assessmentDraft.stale ||
      future ||
      !assessmentDraft.dirty
    ) {
      if (!assessmentDraft.dirty)
        setAssessmentAutoSave((cur) => (cur === 'pending' ? 'idle' : cur));
      return;
    }
    setAssessmentAutoSave('pending');
    const timer = window.setTimeout(() => {
      void assessmentSaveRef.current();
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    captureMode,
    behaviorReady,
    attendanceDraft.dirty,
    assessmentDraft.stale,
    future,
    assessmentDraft.dirty,
    assessmentDraft.revision,
    assessmentSnapshot,
  ]);
  const rows = attendanceDraft.value.rows.filter((r) =>
    (r.name + ' ' + r.number).toLowerCase().includes(search.toLowerCase()),
  );
  const ratingById = new Map(assessmentDraft.value.rows.map((row) => [row.studentId, row]));
  const counts = Object.fromEntries(
    marks.map(([m]) => [m, attendanceDraft.value.rows.filter((r) => r.status === m).length]),
  );
  // La tardanza cuenta como asistencia; el porcentaje solo mira a quienes ya tienen estado.
  const attendedCount = (counts.P ?? 0) + (counts.T ?? 0);
  const attendanceRate =
    recordedCount > 0 ? Math.round((attendedCount / recordedCount) * 1000) / 10 : null;
  const countIcons = { P: CircleCheck, A: CircleX, T: Clock3 } as const;
  const shortDate = initial.session.date.split('-').reverse().join('/');
  return (
    <>
      <section className="attendance-summary-strip" aria-label="Resumen de la sesión">
        <div className="attendance-metrics-primary">
          <div className="attendance-count-card attendance-count-total">
            <span className="attendance-count-icon" aria-hidden="true">
              <UsersRound size={14} />
            </span>
            <span>En lista</span>
            <strong>{attendanceDraft.value.rows.length}</strong>
          </div>
          {marks.slice(0, 3).map(([mark, label]) => {
            const Icon = countIcons[mark as keyof typeof countIcons];
            return (
              <div className={'attendance-count-card attendance-count-' + mark} key={mark}>
                <span className="attendance-count-icon" aria-hidden="true">
                  <Icon size={14} />
                </span>
                <span>{label}</span>
                <strong className={'mark-color-' + mark}>{counts[mark!]}</strong>
              </div>
            );
          })}
          <div className="attendance-count-card attendance-count-rate">
            <span className="attendance-count-icon" aria-hidden="true">
              <ChartPie size={14} />
            </span>
            <span>Asistencia hoy</span>
            <strong>{attendanceRate === null ? '—' : `${attendanceRate}%`}</strong>
          </div>
        </div>
        <div className="attendance-metrics-secondary" aria-label="Otros estados y valoraciones">
          {marks.slice(3).map(([mark, label]) => (
            <span className="attendance-summary-chip" key={mark}>
              {label}: <strong className={'mark-color-' + mark}>{counts[mark!]}</strong>
            </span>
          ))}
          <span className="attendance-summary-chip">
            Sesión: <strong>{attendanceDraft.dirty ? 'Borrador' : status.replace('_', ' ')}</strong>
          </span>
          <span className="attendance-summary-chip">
            Comportamiento:{' '}
            <strong>
              {behaviorRecordedCount}/{assessableCount}
            </strong>
          </span>
          <span className="attendance-summary-chip">
            Valoraciones completas:{' '}
            <strong>
              {completedAssessmentCount}/{assessableCount}
            </strong>
          </span>
        </div>
      </section>
      {future && (
        <div className="notice">
          {initial.session.scheduled
            ? 'Esta fecha y bloque figuran en el horario; la asistencia queda programada hasta que llegue el día.'
            : 'Este bloque no aparece en el horario cargado. Las fechas posteriores a ' +
              initial.session.calendarThrough +
              ' necesitan que se complete el calendario.'}
        </div>
      )}
      {!initial.session.scheduled && !future && (
        <div className="notice warning">
          Este día y bloque no aparecen en el horario cargado hasta{' '}
          {initial.session.calendarThrough}. Si hubo una clase extraordinaria, marca la asistencia;
          sin marcas queda como no programada.
        </div>
      )}
      <div
        className="toolbar attendance-capture-tabs"
        role="tablist"
        aria-label="Pasos del registro diario"
      >
        <button
          type="button"
          role="tab"
          aria-selected={captureMode === 'attendance'}
          className={'button ' + (captureMode === 'attendance' ? 'primary' : 'secondary')}
          onClick={() => changeCaptureMode('attendance')}
        >
          <Check size={16} /> 1. Asistencia
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={captureMode === 'behavior'}
          className={'button ' + (captureMode === 'behavior' ? 'primary' : 'secondary')}
          onClick={() => changeCaptureMode('behavior')}
        >
          <Save size={16} /> 2. Participación y comportamiento
        </button>
      </div>
      <p className="attendance-flow-hint" role="status">
        {behaviorReady
          ? 'Asistencia confirmada. Completa aquí la participación y el comportamiento y disciplina; los cambios se guardan automáticamente y puedes cambiar de curso.'
          : 'Confirma la asistencia para abrir la valoración del bloque en esta misma pantalla.'}
      </p>
      <DraftNotice
        dirty={activeDraft.dirty}
        stale={activeDraft.stale}
        onDiscard={activeDraft.discard}
        onExport={() =>
          downloadJson(
            captureMode === 'attendance'
              ? 'borrador-asistencia.json'
              : 'borrador-valoracion-diaria.json',
            activeDraft.value,
          )
        }
      />
      {captureMode === 'attendance' ? (
        <>
          <section className="panel">
            <fieldset disabled={frozen} className="bare-fieldset">
              <details className="attendance-class-details">
                <summary>
                  <span>
                    Datos de la clase <small>Opcional · tipo, tema y observación</small>
                  </span>
                  {attendanceDraft.value.topic && <strong>{attendanceDraft.value.topic}</strong>}
                </summary>
                <div className="form-grid session-fields">
                  <label>
                    Tipo de clase
                    <select
                      value={attendanceDraft.value.lessonType}
                      onChange={(e) =>
                        attendanceDraft.set({
                          ...attendanceDraft.value,
                          lessonType: e.target.value as ClassLessonType,
                        })
                      }
                    >
                      {initial.session.lessonType === 'importada' && (
                        <option value="importada">Tipo no especificado, importado</option>
                      )}
                      <option value="teoria">Teórica</option>
                      <option value="practica">Práctica</option>
                      <option value="ejercicios">Ejercicios</option>
                      <option value="repaso">Repaso</option>
                      <option value="correcciones">Correcciones</option>
                      <option value="actividad_escolar">Actividad escolar</option>
                    </select>
                  </label>
                  <label>
                    Tema trabajado
                    <input
                      placeholder="Tema o actividad del día"
                      maxLength={200}
                      value={attendanceDraft.value.topic}
                      onChange={(e) =>
                        attendanceDraft.set({ ...attendanceDraft.value, topic: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Observación de la clase
                    <input
                      placeholder="Opcional"
                      maxLength={1000}
                      value={attendanceDraft.value.notes}
                      onChange={(e) =>
                        attendanceDraft.set({ ...attendanceDraft.value, notes: e.target.value })
                      }
                    />
                  </label>
                </div>
              </details>
              <div className="table-toolbar">
                <div className="search-field">
                  <Search size={17} />
                  <input
                    aria-label="Buscar estudiante"
                    placeholder="Buscar estudiante…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="button secondary"
                  disabled={future}
                  onClick={() =>
                    attendanceDraft.set({
                      ...attendanceDraft.value,
                      // Quien se retiró sigue retirado.
                      rows: attendanceDraft.value.rows.map((r) =>
                        r.status === 'R' ? r : { ...r, status: 'P' },
                      ),
                    })
                  }
                >
                  <Check size={16} /> Todos presentes
                </button>
              </div>
              <div
                className="table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Asistencia de la clase"
              >
                <table className="data-table attendance-table">
                  <thead>
                    <tr>
                      <th>N.º</th>
                      <th>Estudiante</th>
                      <th>Asistencia</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.studentId}>
                        <td className="row-number">{String(r.number).padStart(2, '0')}</td>
                        <td className="student-name">{r.name}</td>
                        <td>
                          <div className="attendance-marks">
                            {marks.map(([m, label]) => (
                              <button
                                type="button"
                                aria-label={label + ' ' + r.name}
                                aria-pressed={r.status === m}
                                title={label}
                                disabled={future}
                                key={m}
                                className={
                                  'attendance-mark mark-' + m + (r.status === m ? ' selected' : '')
                                }
                                onClick={() =>
                                  attendanceRow(
                                    r.studentId,
                                    r.status === m ? { status: null } : { status: m },
                                  )
                                }
                              >
                                <span className="attendance-mark-short">{m}</span>
                                <span className="attendance-mark-full">{label}</span>
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && (
                  <div className="empty-state">
                    No hay estudiantes que coincidan con la búsqueda.
                  </div>
                )}
              </div>
            </fieldset>
          </section>
          {reviewOpen && (
            <section
              className="panel attendance-confirmation-panel"
              aria-labelledby="attendance-confirmation-title"
            >
              <div className="attendance-confirmation-heading">
                <div>
                  <p className="eyebrow">Revisión antes de guardar</p>
                  <h2 id="attendance-confirmation-title">Confirma la lista de {courseCode}</h2>
                  <p>
                    {shortDate}. Bloque {initial.session.block}. Al confirmar, la sesión y sus
                    marcas entran en los resúmenes y el registro mensual.
                  </p>
                </div>
                <span className="attendance-confirmation-total">
                  {recordedCount} / {attendanceDraft.value.rows.length}
                  <small>con estado</small>
                </span>
              </div>
              <div className="attendance-review-counts">
                {marks.map(([mark, label]) => (
                  <div className="attendance-review-count" key={mark}>
                    <span>{label}</span>
                    <strong className={'mark-color-' + mark}>{counts[mark!]}</strong>
                  </div>
                ))}
                <div className="attendance-review-count pending">
                  <span>Pendientes</span>
                  <strong>{pendingCount}</strong>
                </div>
              </div>
              {pendingCount > 0 && (
                <div className="notice warning">
                  <AlertCircle size={17} />
                  <span>
                    {pendingCount === 1
                      ? 'Queda 1 estudiante'
                      : `Quedan ${pendingCount} estudiantes`}{' '}
                    sin estado. Si confirmas ahora, la clase contará como impartida y lo que falta
                    seguirá pendiente; puedes completarlo más tarde.
                  </span>
                </div>
              )}
              <div className="toolbar attendance-confirmation-actions">
                <button
                  className="button secondary"
                  type="button"
                  disabled={saving}
                  onClick={() => setReviewOpen(false)}
                >
                  Volver a la lista
                </button>
                <button
                  className="button primary"
                  type="button"
                  disabled={frozen || attendanceDraft.stale || !canConfirm}
                  onClick={saveAttendance}
                >
                  {saving ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{' '}
                  {saving
                    ? 'Confirmando…'
                    : pendingCount
                      ? 'Confirmar con ' + plural(pendingCount, 'pendiente')
                      : 'Confirmar asistencia'}
                </button>
              </div>
            </section>
          )}
          <div className="save-bar" hidden={locked}>
            <span>
              <strong>{recordedCount}</strong> de{' '}
              {plural(attendanceDraft.value.rows.length, 'estudiante')} con estado y{' '}
              <strong>{pendingCount}</strong> {pluralWord(pendingCount, 'pendiente')}.
              <small>
                {' '}
                El borrador se conserva en este navegador; solo confirmar actualiza la asistencia.
              </small>
            </span>
            <div className="toolbar">
              <button
                className="button secondary"
                disabled={saving || attendanceDraft.dirty}
                onClick={onReload}
              >
                Actualizar
              </button>
              <button
                className="button primary"
                disabled={
                  frozen ||
                  attendanceDraft.stale ||
                  future ||
                  !canConfirm ||
                  (!attendanceDraft.dirty && status === 'impartida')
                }
                onClick={() => {
                  setError('');
                  setMessage('');
                  setReviewOpen(true);
                }}
              >
                <Check size={17} /> Revisar y confirmar
              </button>
            </div>
          </div>
          {classMarkCount === 0 && status !== 'impartida' && !future && (
            <div className="notice">
              Todavía no hay marcas de asistencia. Esta fecha seguirá como{' '}
              {initial.session.scheduled ? 'no impartida' : 'no programada'}; marca la lista para
              poder confirmarla.
            </div>
          )}
        </>
      ) : (
        <>
          {!behaviorReady && (
            <div className="notice warning">
              La participación y el comportamiento y disciplina se habilitan después de confirmar la
              asistencia de este curso, fecha y bloque.
            </div>
          )}
          <div className="panel">
            <div className="table-toolbar">
              <div>
                <strong>Valoración cualitativa del bloque</strong>
                <p className="muted">
                  Evalúa participación y comportamiento y disciplina de forma cualitativa (sin
                  puntaje numérico): <strong>D</strong> Destacado, <strong>A</strong> Adecuado,{' '}
                  <strong>P</strong> En proceso, <strong>R</strong> Requiere apoyo. Los cambios se
                  guardan automáticamente.
                </p>
                <p className="muted" role="status">
                  {assessmentAutoSave === 'pending'
                    ? 'Guardando cambios…'
                    : assessmentAutoSave === 'saved' && !assessmentDraft.dirty
                      ? 'Guardado en la cuenta'
                      : assessmentAutoSave === 'queued' && !assessmentDraft.dirty
                        ? 'Guardado en este equipo; se enviará al volver el internet'
                        : assessmentAutoSave === 'error'
                          ? 'No se pudo guardar; el borrador sigue en este navegador'
                          : 'Los espacios sin marcar siguen pendientes.'}
                </p>
              </div>
              <div className="toolbar">
                <button
                  type="button"
                  className="button secondary"
                  disabled={
                    frozen ||
                    !behaviorReady ||
                    future ||
                    attendanceDraft.dirty ||
                    assessmentDraft.stale
                  }
                  onClick={() => {
                    const eligibleIds = new Set(
                      attendanceDraft.value.rows
                        .filter((item) => item.status === 'P' || item.status === 'T')
                        .map((item) => item.studentId),
                    );
                    assessmentDraft.set({
                      ...assessmentDraft.value,
                      rows: assessmentDraft.value.rows.map((item) => {
                        if (!eligibleIds.has(item.studentId)) return item;
                        const max = item.participationMax ?? 10;
                        const adecuado = scoreForQualitativeLevel(QUALITATIVE_DAILY_LEVELS[1], max);
                        return {
                          ...item,
                          participation: skipped.has('participation')
                            ? null
                            : (item.participation ?? adecuado),
                          behavior: skipped.has('behavior') ? null : (item.behavior ?? adecuado),
                          discipline: skipped.has('behavior') ? null : (item.behavior ?? adecuado),
                        };
                      }),
                    });
                  }}
                >
                  <Check size={15} /> Pendientes como Adecuado
                </button>
                <div className="search-field">
                  <Search size={17} />
                  <input
                    aria-label="Buscar estudiante"
                    placeholder="Buscar estudiante…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
              </div>
            </div>
            <fieldset
              className="bare-fieldset"
              disabled={
                frozen || !behaviorReady || future || attendanceDraft.dirty || assessmentDraft.stale
              }
            >
              <div className="lesson-template-bar">
                <div className="lesson-template-row" role="group" aria-label="Tipo de clase">
                  <span>Tipo de clase</span>
                  {LESSON_ASSESSMENT_TEMPLATES.map((template) => {
                    const active =
                      template.skip.length === skipped.size &&
                      template.skip.every((key) => skipped.has(key));
                    // Plantilla activa según los aspectos que se evalúan hoy.
                    return (
                      <button
                        key={template.id}
                        type="button"
                        aria-pressed={active}
                        className={'lesson-template' + (active ? ' active' : '')}
                        onClick={() => setSkipped(template.skip)}
                      >
                        {template.label}
                      </button>
                    );
                  })}
                </div>
                <div className="lesson-template-row" role="group" aria-label="Aspectos a evaluar">
                  <span>Evaluar hoy</span>
                  {ASSESSMENT_DIMENSIONS.map((item) => (
                    <label key={item.key} className="lesson-dimension">
                      <input
                        type="checkbox"
                        checked={!skipped.has(item.key)}
                        disabled={!skipped.has(item.key) && evaluated.length === 1}
                        onChange={(event) =>
                          setSkipped(
                            event.target.checked
                              ? [...skipped].filter((key) => key !== item.key)
                              : [...skipped, item.key],
                          )
                        }
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
                {skipped.size > 0 && (
                  <p className="muted">
                    Lo que no se evalúa hoy no cuenta en la nota de esta clase, ni a favor ni en
                    contra.
                  </p>
                )}
              </div>
              <div
                className="table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Valoración de la clase"
              >
                <table className="data-table attendance-table">
                  <thead>
                    <tr>
                      <th>N.º</th>
                      <th>Estudiante</th>
                      <th>Asistencia</th>
                      {evaluated.map((item) => (
                        <th key={item.key}>{item.label}</th>
                      ))}
                      <th>Observación</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const rating = ratingById.get(r.studentId);
                      const eligible = r.status === 'P' || r.status === 'T';
                      const max = rating?.participationMax ?? r.participationMax ?? 10;
                      const renderQualitativeCell = (
                        field: 'participation' | 'behavior' | 'discipline',
                        fieldLabel: string,
                        value: number | null | undefined,
                        ineligibleNote: string,
                      ) => {
                        const currentLevel = qualitativeLevelForScore(value, max);
                        return (
                          <div className="qualitative-cell">
                            <div
                              className="qualitative-pill-row"
                              role="group"
                              aria-label={`${fieldLabel} ${r.name}`}
                            >
                              {QUALITATIVE_DAILY_LEVELS.map((level) => {
                                const selected = currentLevel?.key === level.key;
                                return (
                                  <button
                                    key={level.key}
                                    type="button"
                                    disabled={!eligible}
                                    aria-pressed={selected}
                                    title={`${fieldLabel}: ${level.label}`}
                                    className={
                                      `qual-pill qual-${level.key}` + (selected ? ' selected' : '')
                                    }
                                    onClick={() =>
                                      assessmentRow(r.studentId, {
                                        [field]: selected
                                          ? null
                                          : scoreForQualitativeLevel(level, max),
                                      })
                                    }
                                  >
                                    {level.short}
                                  </button>
                                );
                              })}
                            </div>
                            <span className="percent-note">
                              {!eligible ? ineligibleNote : (currentLevel?.label ?? 'Pendiente')}
                            </span>
                          </div>
                        );
                      };
                      return (
                        <tr key={r.studentId}>
                          <td className="row-number">{String(r.number).padStart(2, '0')}</td>
                          <td className="student-name">{r.name}</td>
                          <td>
                            <span className={'pill ' + (eligible ? '' : 'provisional')}>
                              {marks.find(([m]) => m === r.status)?.[1] ?? 'Pendiente'}
                            </span>
                          </td>
                          {evaluated.map((item) => (
                            <td key={item.key}>
                              {renderQualitativeCell(
                                item.key,
                                item.label,
                                rating?.[item.key],
                                item.key === 'participation'
                                  ? 'Sin asistencia'
                                  : item.key === 'behavior'
                                    ? 'No evaluado'
                                    : 'No evaluada',
                              )}
                            </td>
                          ))}
                          <td>
                            <div className="attendance-observation-cell">
                              <select
                                aria-label={'Opción rápida de observación ' + r.name}
                                defaultValue=""
                                disabled={!eligible}
                                onChange={(e) => {
                                  const choice = e.currentTarget.value;
                                  if (!choice) return;
                                  const current = rating?.comment?.trim() ?? '';
                                  const parts = current.split(/\s*;\s*/).filter(Boolean);
                                  if (!parts.includes(choice)) parts.push(choice);
                                  assessmentRow(r.studentId, {
                                    comment: parts.join('; ').slice(0, 500),
                                  });
                                  e.currentTarget.value = '';
                                }}
                              >
                                <option value="">Añadir opción rápida…</option>
                                {quickObservationOptions.map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </select>
                              <input
                                aria-label={'Observación ' + r.name}
                                placeholder="Añadir detalle opcional"
                                maxLength={500}
                                value={rating?.comment ?? ''}
                                disabled={!eligible}
                                onChange={(e) =>
                                  assessmentRow(r.studentId, { comment: e.target.value })
                                }
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!rows.length && (
                  <div className="empty-state">
                    No hay estudiantes que coincidan con la búsqueda.
                  </div>
                )}
              </div>
            </fieldset>
          </div>
          <div className="save-bar" hidden={locked}>
            <span>
              <strong>{behaviorRecordedCount}</strong> de {plural(assessableCount, 'estudiante')}{' '}
              con comportamiento registrado y <strong>{completedAssessmentCount}</strong> con la
              valoración completa
              <small>
                {' '}
                {profile.periodGrade === 'weighted_categories'
                  ? 'El plan define el porcentaje de cada dimensión dentro de los 15 puntos del período.'
                  : 'Valoración cualitativa del bloque (D, A, P, R) para seguimiento del estudiante.'}
              </small>
            </span>
            <div className="toolbar">
              <button
                className="button secondary"
                disabled={saving || assessmentDraft.dirty}
                onClick={onReload}
              >
                Actualizar
              </button>
              <button
                className="button primary"
                disabled={
                  frozen ||
                  assessmentDraft.stale ||
                  future ||
                  !behaviorReady ||
                  attendanceDraft.dirty ||
                  !assessmentDraft.dirty
                }
                onClick={() => void saveDailyAssessment(false)}
              >
                {saving ? (
                  <LoaderCircle className="spin" size={17} />
                ) : !assessmentDraft.dirty && assessmentAutoSave === 'saved' ? (
                  <Check size={17} />
                ) : (
                  <Save size={17} />
                )}{' '}
                {saving
                  ? 'Guardando…'
                  : !assessmentDraft.dirty && assessmentAutoSave === 'saved'
                    ? 'Guardado'
                    : 'Guardar ahora'}
              </button>
            </div>
          </div>
        </>
      )}
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="notice success" role="status">
          <Check size={17} />
          {message}
        </div>
      )}
      <p className="footnote">
        Sin marcas guardadas, un bloque pasado del horario queda como no impartido; fuera del
        calendario queda no programado. Las valoraciones se guardan por separado y solo incluyen
        estudiantes presentes o tardíos.
      </p>
    </>
  );
}
export function GradesPanel({
  mode,
  course,
  activities,
  selectedActivityId,
  period,
  onOpenActivities,
  onConfigureActivity,
  onOpenPlan,
  onOpenClosing,
  onChange,
}: {
  mode: 'activities' | 'quick';
  course: Course;
  activities: Activity[];
  selectedActivityId?: string;
  period: string;
  onOpenActivities: () => void;
  onConfigureActivity: (activityId: string, courseId: string) => void;
  onOpenPlan: () => void;
  onOpenClosing: () => void;
  onChange?: () => void;
}) {
  const locked = lockedPeriod(course, { period });
  const [quickCapture, setQuickCapture] = useState<PeriodSheetCaptureKey | null>(null);
  const profile = useEvaluationProfile();
  const list = activities.filter(
    (a) => a.courseId === course.id && (a.activeForGrading ?? true) && isActivityEvaluationReady(a),
  );
  const pendingSetup = activities.filter(
    (a) =>
      a.courseId === course.id && (a.activeForGrading ?? true) && !isActivityEvaluationReady(a),
  );
  const sameCategoryActivityCount =
    quickCapture && quickCapture !== 'discipline'
      ? list.filter(
          (activity) =>
            activity.period === period &&
            activity.category ===
              (quickCapture === 'participation' ? 'participation' : quickCapture),
        ).length
      : 0;
  const [selected, setSelected] = useState(selectedActivityId || '');
  useEffect(() => {
    setSelected(selectedActivityId || '');
  }, [selectedActivityId]);
  const id = selected && list.some((a) => a.id === selected) ? selected : '';
  const activeStudentsCount = course.students.filter((s) => s.active).length;
  const remote = useRemote<GradesView>(
    'grades',
    { activityId: id },
    mode === 'activities' && Boolean(id),
  );
  const gradesView = useWithPending(remote, activityTarget(id), gradesWithPending);
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">
            {mode === 'quick'
              ? 'Calificaciones sin programar'
              : 'Calificaciones de actividades preparadas'}
          </p>
          <h1>{mode === 'quick' ? 'Captura directa' : 'Calificar actividades'}</h1>
          <p className="muted">
            {mode === 'quick'
              ? 'Define parte, concepto, categoría y máximo antes de capturar; vincula la columna a una actividad después si hace falta.'
              : `La actividad se prepara una vez para ${course.code}. Aquí calificas a toda la lista del curso en una sola matriz; no se crea una actividad por estudiante.`}
          </p>
        </div>
      </div>
      {locked && (mode === 'activities' || !profile.quickCapture.matrix) && (
        <LockNotice period={locked} courseCode={course.code} onOpenClosing={onOpenClosing} />
      )}
      {mode === 'quick' ? (
        <>
          {!quickCaptureEnabled(profile) && (
            <div className="notice warning" role="status">
              Tu perfil de evaluación no usa la captura directa. Actívala en Plan de evaluación si
              la necesitas.
            </div>
          )}
          {profile.quickCapture.matrix && (
            <QuickGradeMatrix
              key={`${course.id}:${period}`}
              course={course}
              period={period}
              onOpenClosing={onOpenClosing}
            />
          )}
          {profile.quickCapture.categoryNotes && (
            <div className="panel quick-capture-menu">
              <div className="section-heading">
                <div>
                  <h2>Otras capturas directas</h2>
                  <p className="muted">
                    Estas opciones siguen usando el reparto de categorías ya configurado.
                  </p>
                </div>
              </div>
              <div
                className="toolbar quick-capture-buttons"
                role="tablist"
                aria-label="Capturas directas por categoría"
              >
                {(
                  [
                    ['participation', 'Participación'],
                    ['discipline', 'Disciplina'],
                    ['exam', 'Examen'],
                    ['notebook', 'Libreta'],
                  ] as [PeriodSheetCaptureKey, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={quickCapture === key}
                    className={'button ' + (quickCapture === key ? 'primary' : 'secondary')}
                    onClick={() => setQuickCapture(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {profile.quickCapture.categoryNotes && quickCapture && (
            <fieldset className="bare-fieldset" disabled={Boolean(locked)}>
              <PeriodEvaluationPanel
                courses={[course]}
                period={period}
                captureType={quickCapture}
                sameCategoryActivityCount={sameCategoryActivityCount}
                onOpenPlan={onOpenPlan}
              />
            </fieldset>
          )}
        </>
      ) : (
        <>
          {pendingSetup.length > 0 && (
            <div className="notice warning" role="status">
              <span>
                {pendingSetup.length === 1
                  ? `1 actividad incluida en ${course.code} todavía no aparece aquí porque falta configurarla`
                  : `${pendingSetup.length} actividades incluidas en ${course.code} todavía no aparecen aquí porque falta configurarlas`}
                : {pendingSetup.map((a) => a.title).join(', ')}.
              </span>{' '}
              <button
                type="button"
                className="button secondary"
                onClick={() => onConfigureActivity(pendingSetup[0].id, course.id)}
              >
                Configurar {pendingSetup.length === 1 ? 'la actividad' : 'la primera'}
              </button>
            </div>
          )}
          {!id ? (
            <section className="panel grade-chooser-panel" aria-labelledby="grade-chooser-title">
              <div className="table-toolbar">
                <div>
                  <p className="eyebrow">PASO PREVIO · {course.code}</p>
                  <h2 id="grade-chooser-title">¿Qué actividad vas a calificar?</h2>
                  <p className="muted">
                    Elige una actividad ya creada para abrir su lista de notas, o crea una nueva
                    primero.
                  </p>
                </div>
                <button type="button" className="button primary" onClick={onOpenActivities}>
                  <Plus size={16} /> Crear nueva actividad
                </button>
              </div>
              {list.length > 0 ? (
                <div className="grade-chooser-grid">
                  {list.map((a) => {
                    const graded = a.gradedCount ?? 0;
                    const done = activeStudentsCount > 0 && graded >= activeStudentsCount;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={'grade-chooser-card' + (done ? ' complete' : '')}
                        onClick={() => setSelected(a.id)}
                      >
                        <div className="grade-chooser-card-top">
                          <span className="pill">{activityMethodLabel(a)}</span>
                          <span className="muted">{activityDateLabel(a.date)}</span>
                        </div>
                        <strong>{a.title}</strong>
                        <div className="grade-chooser-card-meta">
                          <span>{a.maxPoints} pts</span>
                          <span>
                            {graded} / {activeStudentsCount} calificados
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="empty-state">
                  <h2>Todavía no hay actividades listas en {course.code}</h2>
                  <p>
                    Crea una nueva actividad (en Modo fácil o Modo avanzado) para empezar a
                    calificar.
                  </p>
                  <button type="button" className="button primary" onClick={onOpenActivities}>
                    <Plus size={16} /> Crear nueva actividad
                  </button>
                </div>
              )}
            </section>
          ) : (
            <>
              <div className="panel activity-selector">
                <div className="table-toolbar">
                  <label style={{ flex: 1 }}>
                    Actividad preparada para {course.code}
                    <select value={id} onChange={(e) => setSelected(e.target.value)}>
                      {list.map((a) => (
                        <option value={a.id} key={a.id}>
                          {activityDateLabel(a.date) +
                            ', ' +
                            (a.sequenceCode ? a.sequenceCode + ', ' : '') +
                            a.title +
                            ', ' +
                            activityMethodLabel(a) +
                            ' / ' +
                            a.maxPoints}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="toolbar">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setSelected('')}
                    >
                      Cambiar actividad
                    </button>
                    <button type="button" className="button secondary" onClick={onOpenActivities}>
                      <Plus size={15} /> Nueva actividad
                    </button>
                  </div>
                </div>
              </div>
              {gradesView ? (
                <GradeCapture
                  key={id + gradesView.activity.revision}
                  initial={gradesView}
                  course={course}
                  locked={Boolean(locked)}
                  onOpenActivities={onOpenActivities}
                  onConfigureActivity={onConfigureActivity}
                  onChange={onChange}
                />
              ) : (
                <Loader error={remote.error} />
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
function GradeCapture({
  initial,
  course,
  locked,
  onConfigureActivity,
  onChange,
}: {
  initial: GradesView;
  course: Course;
  /** De un período cerrado: se consulta, pero no se cambia. */
  locked: boolean;
  onOpenActivities: () => void;
  onConfigureActivity: (activityId: string, courseId: string) => void;
  onChange?: () => void;
}) {
  const activity = initial.activity;
  const [gradingStarted, setGradingStarted] = useState(activity.gradingStarted);
  const profile = useEvaluationProfile();
  const isLpiMode = profile.scale.type === 'minerd_lpi';
  const draft = useDraft('grades:' + activity.id, initial.rows, activity.revision);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  // Students that were pending when "Solo pendientes" was turned on. They stay in the list while
  // the teacher types a score, instead of disappearing with the first digit.
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string> | null>(null);
  const onlyPending = pendingIds !== null;
  const [bulkScore, setBulkScore] = useState(String(activity.maxPoints));
  const [gradeLayout, setGradeLayout] = useState<'table' | 'student'>(() =>
    activity.scoringMode !== 'points' && activity.rubric.length >= 3 ? 'student' : 'table',
  );
  const [focusedStudentId, setFocusedStudentId] = useState<string>(
    () => initial.rows[0]?.studentId ?? '',
  );
  const scoreInputs = useRef<Record<string, HTMLInputElement | null>>({});

  function computeRubricRow(levels: Record<string, number>) {
    const complete = activity.rubric.every((c) => levels[c.id] !== undefined);
    const max = activity.rubric.reduce(
      (n, c) => n + Math.max(...c.levels.map((l) => l.points)) * (c.weight ?? 1),
      0,
    );
    const raw =
      complete && activity.indicatorPoints.length
        ? activity.indicatorPoints.reduce((sum, allocation) => {
            const grouped = activity.rubric.filter(
              (criterion) => criterion.indicatorId === allocation.indicatorId,
            );
            const possible = grouped.reduce(
              (n, criterion) =>
                n +
                Math.max(...criterion.levels.map((level) => level.points)) *
                  (criterion.weight ?? 1),
              0,
            );
            const earned = grouped.reduce(
              (n, criterion) =>
                n + criterion.levels[levels[criterion.id]].points * (criterion.weight ?? 1),
              0,
            );
            return sum + (possible ? (allocation.points * earned) / possible : 0);
          }, 0)
        : complete
          ? activity.rubric.reduce((n, c) => n + c.levels[levels[c.id]].points * (c.weight ?? 1), 0)
          : 0;
    return {
      criterionLevels: Object.keys(levels).length ? levels : null,
      score: complete
        ? Math.round(
            (activity.indicatorPoints.length ? raw : (raw / max) * activity.maxPoints) * 100,
          ) / 100
        : null,
    };
  }

  function row(id: string, patch: Partial<GradesView['rows'][number]>) {
    draft.set(draft.value.map((r) => (r.studentId === id ? { ...r, ...patch } : r)));
  }
  function level(id: string, criterionId: string, value: string) {
    const current = draft.value.find((r) => r.studentId === id)!;
    const levels = { ...current.criterionLevels };
    if (value === '') delete levels[criterionId];
    else levels[criterionId] = Number(value);
    row(id, computeRubricRow(levels));
  }
  function applyCriterionToPending(criterionId: string, levelIndex: number) {
    let changed = 0;
    const next = draft.value.map((r) => {
      if (r.criterionLevels?.[criterionId] !== undefined) return r;
      changed++;
      const levels = { ...r.criterionLevels, [criterionId]: levelIndex };
      return { ...r, ...computeRubricRow(levels) };
    });
    if (!changed) {
      setMessage('Todos los estudiantes ya tienen una opción marcada en este criterio.');
      return;
    }
    draft.set(next);
    setError('');
    setMessage(
      `Nivel aplicado a ${plural(changed, 'estudiante pendiente', 'estudiantes pendientes')}. Recuerda guardar.`,
    );
  }
  function applyBulkPointsToPending(scoreValue: number) {
    if (!Number.isFinite(scoreValue) || scoreValue < 0 || scoreValue > activity.maxPoints) {
      setError(`La nota rápida debe estar entre 0 y ${activity.maxPoints}.`);
      return;
    }
    let changed = 0;
    const next = draft.value.map((r) => {
      if (r.score !== null) return r;
      changed++;
      return { ...r, score: round2(scoreValue) };
    });
    if (!changed) {
      setMessage('No hay estudiantes pendientes por rellenar.');
      return;
    }
    draft.set(next);
    setError('');
    setMessage(
      `Nota aplicada a ${plural(changed, 'estudiante pendiente', 'estudiantes pendientes')}. Recuerda guardar.`,
    );
  }

  const visibleRows = draft.value.filter((r) => {
    const matchesSearch = (r.name + ' ' + r.number).toLowerCase().includes(search.toLowerCase());
    if (!matchesSearch) return false;
    return pendingIds ? pendingIds.has(r.studentId) : true;
  });
  const pendingCount = draft.value.filter((r) => r.score === null).length;

  function handleScoreKeyDown(event: React.KeyboardEvent<HTMLInputElement>, visibleIndex: number) {
    if (event.key !== 'Enter' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const targetIndex = event.key === 'ArrowUp' ? visibleIndex - 1 : visibleIndex + 1;
    const targetRow = visibleRows[targetIndex];
    if (!targetRow) return;
    const input = scoreInputs.current[targetRow.studentId];
    if (input) {
      input.focus();
      input.select();
    }
  }

  function handleScorePaste(event: React.ClipboardEvent<HTMLInputElement>, visibleIndex: number) {
    const text = event.clipboardData.getData('text/plain');
    if (!text.includes('\n') && !text.includes('\r') && !text.includes('\t')) return;
    event.preventDefault();
    const result = parseScoreColumnPaste(
      text,
      visibleIndex,
      visibleRows,
      activity.maxPoints,
      isLpiMode,
    );
    if (result.error) {
      setError(result.error);
      return;
    }
    if (!result.updates.length) return;
    const updateMap = new Map(result.updates.map((item) => [item.studentId, item.score]));
    draft.set(
      draft.value.map((r) =>
        updateMap.has(r.studentId) ? { ...r, score: updateMap.get(r.studentId)! } : r,
      ),
    );
    setError('');
    setMessage(
      `Se pegaron ${result.updates.length} calificaciones desde el portapapeles. Guarda para confirmar.`,
    );
  }

  async function save() {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const receipt = await saveCapture(
        'grades',
        {
          activityId: activity.id,
          revision: draft.revision,
          requestId: draft.operation(),
          rows: draft.value.map(({ studentId, score, criterionLevels, comment }) => ({
            studentId,
            score,
            criterionLevels,
            comment,
          })),
        },
        {
          target: activityTarget(activity.id),
          label: `Notas de ${activity.title}, ${course.code}`,
        },
      );
      draft.saved(receipt.revision);
      setGradingStarted(
        draft.value.some(
          (r) => r.score !== null || Object.keys(r.criterionLevels ?? {}).length > 0,
        ),
      );
      onChange?.();
      const students = `${receipt.savedRows} ${receipt.savedRows === 1 ? 'estudiante' : 'estudiantes'}`;
      setMessage(
        receipt.queued
          ? `Notas de ${students} guardadas en este equipo. Se enviarán solas cuando vuelva el internet.`
          : `Calificaciones guardadas: ${students}. Comprobante ${receipt.operationId.slice(0, 8)}.`,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <div className="notice course-grade-scope">
        <strong>
          {course.code}, {plural(draft.value.length, 'estudiante')} en esta lista
        </strong>
        <span>
          Una sola actividad para el curso. Califica cada estudiante en esta matriz; puedes guardar
          el avance del grupo sin crear actividades individuales.
        </span>
      </div>
      <div className="metrics compact">
        <div className="metric">
          <span>Calificados</span>
          <strong>{draft.value.filter((r) => r.score !== null).length}</strong>
        </div>
        <div className="metric">
          <span>Pendientes</span>
          <strong>{pendingCount}</strong>
        </div>
        <div className="metric">
          <span>Valor de la actividad</span>
          <strong>
            {activity.maxPoints}
            <small> puntos</small>
          </strong>
        </div>
        <div className="metric">
          <span>Instrumento</span>
          <strong className="small-value">
            {activity.scoringMode === 'points' && isLpiMode
              ? 'Escala L / P / I'
              : activityMethodLabel(activity)}
          </strong>
        </div>
      </div>
      {activity.scoringMode === 'points' && (
        <div className="notice grade-direct-mode-note">
          <span>
            {gradingStarted
              ? 'La actividad ya comenzó a calificarse; su instrumento quedó bloqueado. '
              : ''}
            Atajos: pulsa <strong>Enter</strong> o <strong>↓ / ↑</strong> para moverte entre
            estudiantes, o pega una columna directa desde Excel (<strong>Ctrl+V</strong>).
          </span>
          {!gradingStarted && (
            <button
              type="button"
              className="button secondary"
              onClick={() => onConfigureActivity(activity.id, course.id)}
            >
              Cambiar instrumento
            </button>
          )}
        </div>
      )}
      <DraftNotice
        dirty={draft.dirty}
        stale={draft.stale}
        onDiscard={draft.discard}
        onExport={() => downloadJson('borrador-notas.json', draft.value)}
      />
      {activity.scoringMode === 'rubric' && <RubricReference activity={activity} />}
      <section className="panel">
        <div className="table-toolbar grade-quick-toolbar">
          <div className="search-field">
            <Search size={17} />
            <input
              placeholder="Buscar estudiante…"
              aria-label="Buscar estudiante en calificaciones"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="toolbar grade-quick-actions">
            <button
              type="button"
              className={'button ' + (onlyPending ? 'primary' : 'secondary')}
              aria-pressed={onlyPending}
              onClick={() =>
                setPendingIds((current) =>
                  current
                    ? null
                    : new Set(draft.value.filter((r) => r.score === null).map((r) => r.studentId)),
                )
              }
            >
              Solo pendientes ({pendingCount})
            </button>
            {activity.scoringMode === 'points' && isLpiMode && pendingCount > 0 && (
              <div
                className="lpi-bulk-group"
                role="group"
                aria-label="Rellenar pendientes con L, P o I"
              >
                <span className="muted">Pendientes:</span>
                {(['L', 'P', 'I'] as LpiCode[]).map((code) => (
                  <button
                    key={code}
                    type="button"
                    className={`lpi-pill lpi-${code.toLowerCase()}`}
                    onClick={() => applyBulkPointsToPending(lpiScoreFor(code, activity.maxPoints))}
                  >
                    Todos {code}
                  </button>
                ))}
              </div>
            )}
            {activity.scoringMode === 'points' && !isLpiMode && pendingCount > 0 && (
              <div className="bulk-score-control">
                <input
                  className="score-input bulk-score-input"
                  type="number"
                  min={0}
                  max={activity.maxPoints}
                  step={0.5}
                  aria-label="Nota para rellenar pendientes"
                  value={bulkScore}
                  onChange={(e) => setBulkScore(e.target.value)}
                />
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => applyBulkPointsToPending(Number(bulkScore))}
                >
                  Aplicar a pendientes
                </button>
              </div>
            )}
            <span className="pill">0 es una nota válida</span>
            {activity.scoringMode !== 'points' && (
              <div className="mode-switch-tabs" role="tablist" aria-label="Vista para calificar">
                <button
                  type="button"
                  role="tab"
                  aria-selected={gradeLayout === 'student'}
                  className={gradeLayout === 'student' ? 'active' : ''}
                  onClick={() => setGradeLayout('student')}
                >
                  Estudiante por estudiante
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={gradeLayout === 'table'}
                  className={gradeLayout === 'table' ? 'active' : ''}
                  onClick={() => setGradeLayout('table')}
                >
                  Tabla completa
                </button>
              </div>
            )}
          </div>
        </div>
        <fieldset disabled={saving || locked} className="bare-fieldset">
          {activity.scoringMode !== 'points' && gradeLayout === 'student' ? (
            (() => {
              const listRows = visibleRows.length ? visibleRows : draft.value;
              const currentIndex = Math.max(
                0,
                listRows.findIndex((item) => item.studentId === focusedStudentId),
              );
              const activeRow = listRows[currentIndex];
              if (!activeRow) {
                return (
                  <div className="empty-state">No hay estudiantes que coincidan con el filtro.</div>
                );
              }
              const pct =
                activeRow.score === null || activity.maxPoints <= 0
                  ? null
                  : Math.round((activeRow.score / activity.maxPoints) * 100);
              const badge = scaleLabel(profile.scale, pct);
              const setAllChecklistYes = () => {
                const levels: Record<string, number> = { ...activeRow.criterionLevels };
                for (const c of activity.rubric) {
                  let bestIdx = c.levels.length - 1;
                  let bestPts = -Infinity;
                  c.levels.forEach((lvl, idx) => {
                    if (lvl.points > bestPts) {
                      bestPts = lvl.points;
                      bestIdx = idx;
                    }
                  });
                  levels[c.id] = bestIdx;
                }
                row(activeRow.studentId, computeRubricRow(levels));
              };
              return (
                <div className="student-grader-shell">
                  <div className="student-grader-nav">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={currentIndex <= 0}
                      onClick={() => setFocusedStudentId(listRows[currentIndex - 1]!.studentId)}
                    >
                      ← Anterior
                    </button>
                    <label className="student-grader-select-wrap">
                      <span className="sr-only">Seleccionar estudiante</span>
                      <select
                        value={activeRow.studentId}
                        onChange={(e) => setFocusedStudentId(e.target.value)}
                      >
                        {listRows.map((item) => (
                          <option key={item.studentId} value={item.studentId}>
                            #{String(item.number).padStart(2, '0')} · {item.name} (
                            {item.score === null
                              ? 'Pendiente'
                              : `${item.score}/${activity.maxPoints}`}
                            )
                          </option>
                        ))}
                      </select>
                    </label>
                    <span className="pill">
                      {currentIndex + 1} / {listRows.length}
                    </span>
                    <button
                      type="button"
                      className="button primary"
                      disabled={currentIndex >= listRows.length - 1}
                      onClick={() => setFocusedStudentId(listRows[currentIndex + 1]!.studentId)}
                    >
                      Siguiente →
                    </button>
                  </div>
                  <div className="student-grader-card">
                    <div className="student-grader-head">
                      <div>
                        <p className="eyebrow">
                          ESTUDIANTE #{String(activeRow.number).padStart(2, '0')} ·{' '}
                          {activityMethodLabel(activity).toUpperCase()}
                        </p>
                        <h3>{activeRow.name}</h3>
                      </div>
                      <div className="student-grader-score">
                        <strong>
                          {activeRow.score === null ? 'Pendiente' : activeRow.score} /{' '}
                          {activity.maxPoints} pts
                        </strong>
                        <span className={'pill ' + (pct === null ? 'provisional' : '')}>
                          {pct === null
                            ? 'Pendiente'
                            : profile.scale.type === 'number_100'
                              ? `${pct}%`
                              : badge.label}
                        </span>
                        {activity.scoringMode === 'checklist' && (
                          <button
                            type="button"
                            className="button secondary"
                            onClick={setAllChecklistYes}
                          >
                            <Check size={14} /> Marcar todo Sí
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="student-grader-criteria">
                      {activity.rubric.map((c, cIndex) => {
                        const selected = activeRow.criterionLevels?.[c.id];
                        return (
                          <div className="student-grader-criterion" key={c.id}>
                            <div className="student-grader-criterion-head">
                              <strong>
                                {cIndex + 1}. {c.label}
                              </strong>
                              {activity.scoringMode === 'rubric' && c.competency && (
                                <span className="pill">
                                  {COMPETENCY_GROUPS.find((g) => g.key === c.competency)?.label ??
                                    c.competency}
                                </span>
                              )}
                            </div>
                            <div
                              className={
                                activity.scoringMode === 'checklist'
                                  ? 'checklist-pill-group'
                                  : 'rubric-pill-group'
                              }
                              role="group"
                              aria-label={`${c.label} ${activeRow.name}`}
                            >
                              {c.levels.map((l, i) => {
                                const isSelected = selected === i;
                                const pts =
                                  activity.scoringMode === 'rubric'
                                    ? l.points
                                    : l.points * (c.weight ?? 1);
                                const isChecklistYes =
                                  activity.scoringMode === 'checklist' && l.points > 0;
                                const isChecklistNo =
                                  activity.scoringMode === 'checklist' && l.points <= 0;
                                const scaleTier =
                                  activity.scoringMode === 'scale'
                                    ? ` scale-tier-${Math.min(3, Math.round((i / Math.max(1, c.levels.length - 1)) * 3))}`
                                    : '';
                                return (
                                  <button
                                    key={i}
                                    type="button"
                                    aria-pressed={isSelected}
                                    className={
                                      (activity.scoringMode === 'checklist'
                                        ? `checklist-pill ${isChecklistYes ? 'is-yes' : isChecklistNo ? 'is-no' : ''}`
                                        : `rubric-level-pill${scaleTier}`) +
                                      (isSelected ? ' selected' : '')
                                    }
                                    onClick={() =>
                                      level(activeRow.studentId, c.id, isSelected ? '' : String(i))
                                    }
                                  >
                                    <span>
                                      {activity.scoringMode === 'checklist'
                                        ? isChecklistYes
                                          ? `✓ ${l.label}`
                                          : `✗ ${l.label}`
                                        : l.label}
                                    </span>
                                    {activity.scoringMode !== 'checklist' && (
                                      <small>{pts} pts</small>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                            {selected !== undefined && c.levels[selected]?.description && (
                              <p className="muted student-grader-desc">
                                {c.levels[selected].description}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <label className="student-grader-comment">
                      Comentario / retroalimentación para {activeRow.name}
                      <input
                        aria-label={'Comentario ' + activeRow.name}
                        value={activeRow.comment}
                        maxLength={500}
                        placeholder="Observación opcional…"
                        onChange={(e) => row(activeRow.studentId, { comment: e.target.value })}
                      />
                    </label>
                  </div>
                </div>
              );
            })()
          ) : (
            <div
              className="table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Notas de la actividad"
            >
              <table className="data-table grade-capture-table">
                <thead>
                  <tr>
                    <th>N.º</th>
                    <th>Estudiante</th>
                    {activity.scoringMode !== 'points' &&
                      activity.rubric.map((c) => (
                        <th key={c.id}>
                          <span>{c.label}</span>
                          {activity.scoringMode === 'rubric' && (
                            <>
                              <small className="cell-description">
                                Competencia:{' '}
                                {COMPETENCY_GROUPS.find((g) => g.key === c.competency)?.label ??
                                  c.competency ??
                                  'Pendiente'}
                              </small>
                              <small className="cell-description">
                                Indicador:{' '}
                                {c.indicator ||
                                  activity.indicatorPoints.find(
                                    (item) => item.indicatorId === c.indicatorId,
                                  )?.label ||
                                  'Pendiente'}
                              </small>
                            </>
                          )}
                          <select
                            className="rubric-column-fill"
                            aria-label={`Aplicar nivel a pendientes en ${c.label}`}
                            value=""
                            onChange={(e) => {
                              if (e.target.value !== '')
                                applyCriterionToPending(c.id, Number(e.target.value));
                            }}
                          >
                            <option value="">Rellenar pendientes…</option>
                            {c.levels.map((l, idx) => (
                              <option key={idx} value={idx}>
                                {l.label} (
                                {activity.scoringMode === 'rubric'
                                  ? l.points
                                  : l.points * (c.weight ?? 1)}
                                )
                              </option>
                            ))}
                          </select>
                          <details className="grade-criterion-help">
                            <summary>
                              {activity.scoringMode === 'checklist'
                                ? 'Ver opciones'
                                : 'Ver niveles'}
                            </summary>
                            <div>
                              {c.levels.map((item, index) => (
                                <p key={`${item.label}-${index}`}>
                                  <strong>
                                    {item.label},{' '}
                                    {activity.scoringMode === 'rubric'
                                      ? item.points
                                      : item.points * (c.weight ?? 1)}
                                  </strong>
                                  {item.description && <span>{item.description}</span>}
                                </p>
                              ))}
                            </div>
                          </details>
                        </th>
                      ))}
                    <th>
                      {isLpiMode && activity.scoringMode === 'points'
                        ? 'Valoración (L / P / I)'
                        : `Nota final / ${activity.maxPoints}`}
                    </th>
                    <th>Porcentaje / Nivel</th>
                    <th>Comentario</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((r, visibleIndex) => {
                    const pct =
                      r.score === null || activity.maxPoints <= 0
                        ? null
                        : Math.round((r.score / activity.maxPoints) * 100);
                    const badge = scaleLabel(profile.scale, pct);
                    const activeLpi = lpiCodeFromScore(r.score, activity.maxPoints);
                    return (
                      <tr key={r.studentId}>
                        <td className="row-number">{String(r.number).padStart(2, '0')}</td>
                        <td className="student-name">{r.name}</td>
                        {activity.scoringMode !== 'points' &&
                          activity.rubric.map((c) => {
                            const selected = r.criterionLevels?.[c.id];
                            return (
                              <td
                                key={c.id}
                                className={
                                  'rubric-pills-cell' +
                                  (activity.scoringMode === 'scale' ? ' scale-cell' : '')
                                }
                              >
                                <div
                                  className={
                                    activity.scoringMode === 'checklist'
                                      ? 'checklist-pill-group'
                                      : 'rubric-pill-group'
                                  }
                                  role="group"
                                  aria-label={c.label + ' ' + r.name}
                                >
                                  {c.levels.map((l, i) => {
                                    const isSelected = selected === i;
                                    const pts =
                                      activity.scoringMode === 'rubric'
                                        ? l.points
                                        : l.points * (c.weight ?? 1);
                                    const isChecklistYes =
                                      activity.scoringMode === 'checklist' && l.points > 0;
                                    const isChecklistNo =
                                      activity.scoringMode === 'checklist' && l.points <= 0;
                                    const scaleTier =
                                      activity.scoringMode === 'scale'
                                        ? ` scale-tier-${Math.min(3, Math.round((i / Math.max(1, c.levels.length - 1)) * 3))}`
                                        : '';
                                    return (
                                      <button
                                        key={i}
                                        type="button"
                                        aria-pressed={isSelected}
                                        title={
                                          l.description
                                            ? `${l.label} (${pts} pts): ${l.description}`
                                            : `${l.label} (${pts} pts)`
                                        }
                                        className={
                                          (activity.scoringMode === 'checklist'
                                            ? `checklist-pill ${isChecklistYes ? 'is-yes' : isChecklistNo ? 'is-no' : ''}`
                                            : `rubric-level-pill${scaleTier}`) +
                                          (isSelected ? ' selected' : '')
                                        }
                                        onClick={() =>
                                          level(r.studentId, c.id, isSelected ? '' : String(i))
                                        }
                                      >
                                        <span>
                                          {activity.scoringMode === 'checklist'
                                            ? isChecklistYes
                                              ? `✓ ${l.label}`
                                              : `✗ ${l.label}`
                                            : l.label}
                                        </span>
                                        {activity.scoringMode !== 'checklist' && (
                                          <small>{pts}</small>
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>
                                {selected !== undefined && c.levels[selected]?.description && (
                                  <small className="selected-level-descriptor">
                                    {c.levels[selected].description}
                                  </small>
                                )}
                              </td>
                            );
                          })}
                        <td>
                          {activity.scoringMode === 'points' ? (
                            isLpiMode ? (
                              <div className="lpi-cell-controls">
                                <div
                                  className="lpi-pill-group"
                                  role="group"
                                  aria-label={`Nivel L/P/I de ${r.name}`}
                                >
                                  {(
                                    [
                                      ['L', 'Logrado'],
                                      ['P', 'En proceso'],
                                      ['I', 'Iniciado'],
                                    ] as [LpiCode, string][]
                                  ).map(([code, title]) => {
                                    const isSelected = activeLpi === code;
                                    return (
                                      <button
                                        key={code}
                                        type="button"
                                        title={title}
                                        aria-pressed={isSelected}
                                        className={`lpi-pill lpi-${code.toLowerCase()}${isSelected ? ' selected' : ''}`}
                                        onClick={() =>
                                          row(r.studentId, {
                                            score: isSelected
                                              ? null
                                              : lpiScoreFor(code, activity.maxPoints),
                                          })
                                        }
                                      >
                                        {code}
                                      </button>
                                    );
                                  })}
                                </div>
                                <input
                                  ref={(el) => {
                                    scoreInputs.current[r.studentId] = el;
                                  }}
                                  className="score-input score-input-compact"
                                  type="number"
                                  min={0}
                                  max={activity.maxPoints}
                                  step={0.01}
                                  value={r.score ?? ''}
                                  aria-label={'Nota ' + r.name}
                                  onKeyDown={(e) => handleScoreKeyDown(e, visibleIndex)}
                                  onPaste={(e) => handleScorePaste(e, visibleIndex)}
                                  onChange={(e) =>
                                    row(r.studentId, {
                                      score: e.target.value === '' ? null : Number(e.target.value),
                                    })
                                  }
                                />
                              </div>
                            ) : (
                              <input
                                ref={(el) => {
                                  scoreInputs.current[r.studentId] = el;
                                }}
                                className="score-input"
                                type="number"
                                min={0}
                                max={activity.maxPoints}
                                step={0.01}
                                value={r.score ?? ''}
                                aria-label={'Nota ' + r.name}
                                onKeyDown={(e) => handleScoreKeyDown(e, visibleIndex)}
                                onPaste={(e) => handleScorePaste(e, visibleIndex)}
                                onChange={(e) =>
                                  row(r.studentId, {
                                    score: e.target.value === '' ? null : Number(e.target.value),
                                  })
                                }
                              />
                            )
                          ) : (
                            <strong>{r.score === null ? 'Pendiente' : r.score.toFixed(2)}</strong>
                          )}
                        </td>
                        <td>
                          {pct === null ? (
                            <span className="pending-label">Pendiente</span>
                          ) : (
                            <div className="grade-result-cell">
                              <span
                                className={
                                  'pill ' +
                                  (badge.passing === false ? 'grade-risk-pill' : 'grade-pass-pill')
                                }
                              >
                                {profile.scale.type === 'number_100' ? `${pct}%` : badge.label}
                              </span>
                              {profile.scale.type !== 'number_100' && (
                                <small className="muted">{pct}%</small>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          <input
                            aria-label={'Comentario ' + r.name}
                            maxLength={500}
                            placeholder="Opcional"
                            value={r.comment}
                            onChange={(e) => row(r.studentId, { comment: e.target.value })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {!visibleRows.length && (
                    <tr>
                      <td
                        colSpan={activity.scoringMode !== 'points' ? activity.rubric.length + 5 : 5}
                        className="empty-state"
                      >
                        {onlyPending
                          ? 'Todos los estudiantes ya tienen calificación registrada.'
                          : 'No hay estudiantes que coincidan con la búsqueda.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </fieldset>
      </section>
      <div className="save-bar" hidden={locked}>
        <span>
          Una actividad para {course.code}; este guardado incluye{' '}
          {draft.value.length === 1 ? 'la fila' : `las ${draft.value.length} filas`} de la lista.
          Los cambios se aplican únicamente a <strong>{activity.title}</strong>.
        </span>
        <button
          className="button primary"
          onClick={save}
          disabled={saving || locked || draft.stale}
        >
          {saving ? <LoaderCircle className="spin" size={17} /> : <Save size={17} />}{' '}
          {saving ? 'Guardando…' : 'Guardar notas del curso'}
        </button>
      </div>
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="notice success" role="status">
          <Check size={17} />
          {message}
        </div>
      )}
    </>
  );
}

function RubricReference({ activity }: { activity: Activity }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const guideId = useId();
  const detailId = `${guideId}-detalle`;
  const criteria = activity.rubric;
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const scale = [...(criteria[0]?.levels ?? [])]
    .sort((a, b) => b.points - a.points)
    .map((level) => `${level.label} ${level.points}`)
    .join(', ');
  const open = criteria.find((criterion) => criterion.id === openId) ?? null;
  return (
    <section className="panel rubric-guide" aria-labelledby={`${guideId}-titulo`}>
      <h2 id={`${guideId}-titulo`} className="rubric-guide-title">
        {criteria.length} {criteria.length === 1 ? 'criterio' : 'criterios'}, nota sobre{' '}
        {plural(activity.maxPoints, 'punto')}
      </h2>
      <p className="rubric-guide-scale">
        {scale ? `${scale}. ` : ''}Pulsa un criterio para ver su explicación.
      </p>
      <div className="rubric-guide-criteria">
        {criteria.map((criterion, index) => (
          <button
            key={criterion.id}
            type="button"
            className="rubric-guide-criterion"
            aria-expanded={openId === criterion.id}
            aria-controls={detailId}
            onClick={() => setOpenId((current) => (current === criterion.id ? null : criterion.id))}
          >
            <span className="rubric-guide-number">{index + 1}</span>
            <span>{criterion.label}</span>
          </button>
        ))}
      </div>
      {open && (
        <div id={detailId} className="rubric-guide-detail">
          <h3>{open.label}</h3>
          <p>
            {COMPETENCY_GROUPS.find((group) => group.key === open.competency)?.label ??
              open.competency ??
              'Competencia pendiente'}
            {open.indicator ? `. Indicador: ${open.indicator}` : ''}
          </p>
          <p>
            Peso {round2(open.weight ?? 1)}, máximo{' '}
            {plural(
              round2(Math.max(...open.levels.map((level) => level.points)) * (open.weight ?? 1)),
              'punto',
            )}
          </p>
          <ul className="rubric-guide-levels">
            {open.levels
              .map((level, index) => ({ level, index }))
              .reverse()
              .map(({ level, index }) => (
                <li key={index} className={'rubric-guide-level rubric-guide-level-' + index}>
                  <strong>{level.label}</strong> <span>{level.points} pts</span>
                  <p>{level.description || 'Sin descriptor definido.'}</p>
                </li>
              ))}
          </ul>
        </div>
      )}
    </section>
  );
}
