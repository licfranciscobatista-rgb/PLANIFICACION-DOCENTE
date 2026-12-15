'use client';

import { useState } from 'react';
import { ListChecks, LoaderCircle, Pencil, Plus, UsersRound } from 'lucide-react';
import { PERIOD_START } from '@/lib/model';
import type { Course, TeacherProfile } from '@/lib/model';
import {
  COMMON_MINERD_SUBJECTS,
  EDUCATION_LEVEL_KEYS,
  EDUCATION_LEVEL_SPECS,
  SCHOOL_SHIFT_KEYS,
  SCHOOL_SHIFT_LABELS,
  defaultProfileForLevel,
  getEducationLevelSpec,
  suggestCourseCode,
  type EducationLevelKey,
  type SchoolShiftKey,
} from '@/lib/minerd';
import { COURSE_WEEKDAYS, parseWeeklyCourseSchedule } from '@/lib/course-schedule';
import { apiPost, errorText } from '@/lib/client';

const startDefault = PERIOD_START;
const endDefault = '2027-06-30';

/** Nivel, asignatura y tanda en una sola línea, para identificar el curso. */
function courseIdentity(course: Course) {
  return [
    getEducationLevelSpec(course.educationLevel)?.shortLabel,
    course.subject,
    course.shift ? SCHOOL_SHIFT_LABELS[course.shift] : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Administrar cursos: crear cursos y verlos todos. Sus datos se editan en Configurar cursos y
 * sus listas en Estudiantes; la asistencia y las calificaciones tienen su propio menú.
 */
export default function CoursesPanel({
  courses,
  onCreated,
  teacherProfile,
  onConfigureCourse,
  onOpenRoster,
}: {
  courses: Course[];
  onCreated: (course: Course) => void;
  teacherProfile: TeacherProfile;
  onConfigureCourse: (courseId: string) => void;
  onOpenRoster: (courseId: string) => void;
}) {
  const [creating, setCreating] = useState(courses.length === 0);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [educationLevel, setEducationLevel] = useState<EducationLevelKey>('primaria_c2');
  const [gradeLevel, setGradeLevel] = useState('5.º');
  const [section, setSection] = useState('A');
  const [subject, setSubject] = useState(teacherProfile.subject || 'Matemática');
  const [shift, setShift] = useState<SchoolShiftKey>('jornada_extendida');
  const [copyRosterFromCourseId, setCopyRosterFromCourseId] = useState('');
  const [startDate, setStartDate] = useState(startDefault);
  const [endDate, setEndDate] = useState(endDefault);
  const [noClassText, setNoClassText] = useState('');
  const [weeklyBlocks, setWeeklyBlocks] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const levelSpec = EDUCATION_LEVEL_SPECS[educationLevel];

  function applySuggestedIdentity(
    nextLevel: EducationLevelKey,
    nextGrade: string,
    nextSection: string,
    nextSubject: string,
  ) {
    const suggestedCode = suggestCourseCode(nextGrade, nextSection, nextLevel);
    const labelParts = [
      `${nextGrade}${nextSection ? ' ' + nextSection : ''}`.trim(),
      nextSubject.trim(),
    ].filter(Boolean);
    if (suggestedCode) setCode(suggestedCode);
    if (labelParts.length) setName(labelParts.join(' · '));
  }

  function handleLevelChange(nextLevel: EducationLevelKey) {
    const spec = EDUCATION_LEVEL_SPECS[nextLevel];
    const nextGrade = spec.grades.includes(gradeLevel) ? gradeLevel : (spec.grades[0] ?? '');
    setEducationLevel(nextLevel);
    setGradeLevel(nextGrade);
    applySuggestedIdentity(nextLevel, nextGrade, section, subject);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const noClassDates = noClassText
        .split(/[\n,;]/)
        .map((value) => value.trim())
        .filter(Boolean);
      const weekly = parseWeeklyCourseSchedule(weeklyBlocks);
      const course = await apiPost<Course>('course', {
        code,
        name,
        educationLevel,
        gradeLevel,
        section,
        subject,
        shift,
        evaluationProfile: defaultProfileForLevel(educationLevel),
        // Las competencias del nivel quedan listas para cuando se configure la calificación.
        preloadCompetencies: true,
        ...(copyRosterFromCourseId ? { copyRosterFromCourseId } : {}),
        startDate,
        endDate,
        noClassDates,
        ...(weekly.length ? { weekly } : {}),
      });
      setSuccess(
        course.students.length
          ? `${course.code} quedó creado con ${course.students.length} estudiantes copiados.`
          : `${course.code} quedó creado. Su lista aún está pendiente: ábrela con «Lista de estudiantes».`,
      );
      setCode('');
      setName('');
      setCopyRosterFromCourseId('');
      setCreating(false);
      onCreated(course);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const hasLoadedCalendar = ['5A', '5B', '5C'].includes(code.trim().toUpperCase());
  const totalStudents = courses.reduce((sum, course) => sum + course.students.length, 0);
  const activeStudents = courses.reduce(
    (sum, course) => sum + course.students.filter((student) => student.active).length,
    0,
  );
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">ADMINISTRACIÓN DE CURSOS</p>
          <h1>Cursos</h1>
          <p className="muted">
            Crea tus cursos y míralos todos juntos. Sus datos se cambian en Configurar cursos y sus
            listas en Estudiantes.
          </p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            className="button secondary"
            aria-expanded={creating}
            aria-controls="create-course-form"
            disabled={busy}
            onClick={() => setCreating(!creating)}
          >
            <Plus size={16} />
            {creating ? 'Cerrar formulario' : 'Crear curso'}
          </button>
        </div>
      </div>
      {courses.length > 0 && (
        <div className="metrics compact course-summary-metrics">
          <div className="metric">
            <span>
              <UsersRound size={16} /> Cursos creados
            </span>
            <strong>{courses.length}</strong>
            <small>Cada uno con su propia lista</small>
          </div>
          <div className="metric">
            <span>Estudiantes en las listas</span>
            <strong>{totalStudents}</strong>
            <small>{activeStudents} activos</small>
          </div>
          <div className="metric">
            <span>Listas por completar</span>
            <strong>{courses.filter((course) => course.students.length === 0).length}</strong>
            <small>Cursos sin estudiantes cargados</small>
          </div>
        </div>
      )}
      {!creating && success && (
        <div className="notice success" role="status">
          {success}
        </div>
      )}
      {creating && (
        <section id="create-course-form" className="panel course-setup-panel">
          <form onSubmit={submit}>
            <h2>
              <Plus size={18} /> Crear curso
            </h2>
            <div className="form-grid">
              <label>
                Nivel y modalidad (MINERD)
                <select
                  value={educationLevel}
                  onChange={(event) => handleLevelChange(event.target.value as EducationLevelKey)}
                >
                  {EDUCATION_LEVEL_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {EDUCATION_LEVEL_SPECS[key].label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Grado
                <select
                  value={gradeLevel}
                  onChange={(event) => {
                    setGradeLevel(event.target.value);
                    applySuggestedIdentity(educationLevel, event.target.value, section, subject);
                  }}
                >
                  {levelSpec.grades.map((grade) => (
                    <option key={grade} value={grade}>
                      {grade}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Sección
                <input
                  maxLength={20}
                  value={section}
                  onChange={(event) => {
                    const next = event.target.value.toUpperCase();
                    setSection(next);
                    applySuggestedIdentity(educationLevel, gradeLevel, next, subject);
                  }}
                  placeholder="Ej.: A"
                />
              </label>
              <label>
                Asignatura o área
                <input
                  list="minerd-subjects-list"
                  maxLength={120}
                  value={subject}
                  onChange={(event) => {
                    setSubject(event.target.value);
                    applySuggestedIdentity(educationLevel, gradeLevel, section, event.target.value);
                  }}
                  placeholder="Ej.: Matemática, Lengua Española"
                />
                <datalist id="minerd-subjects-list">
                  {COMMON_MINERD_SUBJECTS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </datalist>
              </label>
              <label>
                Tanda
                <select
                  value={shift}
                  onChange={(event) => setShift(event.target.value as SchoolShiftKey)}
                >
                  {SCHOOL_SHIFT_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {SCHOOL_SHIFT_LABELS[key]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Código del curso
                <input
                  required
                  maxLength={12}
                  pattern="[A-Za-z0-9_\-]+"
                  title="Solo letras sin tilde, números, guion y guion bajo."
                  value={code}
                  onChange={(event) => setCode(event.target.value.toUpperCase())}
                  placeholder="Ej.: 5A-P"
                />
              </label>
              <label>
                Nombre visible
                <input
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Ej.: 5.º A · Matemática"
                />
              </label>
              <label>
                Desde
                <input
                  type="date"
                  required
                  min={PERIOD_START}
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </label>
              <label>
                Hasta
                <input
                  type="date"
                  required
                  min={startDate}
                  max="2028-06-30"
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </label>
            </div>
            <div className="form-grid">
              {courses.length > 0 && (
                <label>
                  Copiar lista de estudiantes desde otro curso (opcional)
                  <select
                    value={copyRosterFromCourseId}
                    onChange={(event) => setCopyRosterFromCourseId(event.target.value)}
                  >
                    <option value="">Empezar con lista vacía</option>
                    {courses
                      .filter((item) => item.students.length > 0)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.code} · {item.name} ({item.students.length} estudiantes)
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
            <p className="muted course-calendar-note">
              {hasLoadedCalendar
                ? 'Se cargarán las sesiones diarias exactas disponibles hasta el 20 de enero de 2027. Para fechas posteriores, indica abajo tu patrón semanal; no se generan clases sin esa confirmación.'
                : 'No hay un calendario diario precargado para este código. Indica abajo los días y bloques para programar las clases.'}
            </p>
            <fieldset className="course-weekly-schedule">
              <legend>Clases recurrentes por semana (opcional)</legend>
              <p className="muted">
                Escribe los bloques del 1 al 12 separados por coma. En cursos con calendario
                precargado, el patrón solo completa fechas posteriores al 20 de enero de 2027.
              </p>
              <div className="form-grid">
                {COURSE_WEEKDAYS.map((day) => (
                  <label key={day.value}>
                    {day.label} · bloques
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={35}
                      placeholder="Ej.: 2, 4"
                      aria-label={`${day.label} · bloques`}
                      value={weeklyBlocks[day.value] ?? ''}
                      onChange={(event) =>
                        setWeeklyBlocks((current) => ({
                          ...current,
                          [day.value]: event.target.value,
                        }))
                      }
                    />
                  </label>
                ))}
              </div>
            </fieldset>
            <label>
              Fechas sin clase (opcional)
              <textarea
                rows={2}
                value={noClassText}
                onChange={(event) => setNoClassText(event.target.value)}
                placeholder="Una fecha por línea: 2026-12-25"
              />
              <small>Estas fechas se excluyen del calendario cargado.</small>
            </label>
            {error && (
              <div className="notice warning" role="alert">
                {error}
              </div>
            )}
            {success && <div className="notice success">{success}</div>}
            <button className="button primary" disabled={busy}>
              {busy ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />} Crear curso
            </button>
          </form>
        </section>
      )}
      <section className="panel course-overview-panel">
        <div className="table-toolbar">
          <div>
            <p className="eyebrow">SELECCIÓN DE CURSO</p>
            <h2>Tus cursos</h2>
            <p className="muted">Cada curso con sus datos y su lista de estudiantes.</p>
          </div>
          <span className="pill">{courses.length} cursos</span>
        </div>
        {courses.length ? (
          <div className="course-manage-grid">
            {courses.map((course) => {
              const active = course.students.filter((student) => student.active).length;
              return (
                <article className="course-manage-card course-overview-card" key={course.id}>
                  <div className="course-overview-identity">
                    <span className="course-overview-icon">
                      <UsersRound size={19} />
                    </span>
                    <div>
                      <h3>{course.code}</h3>
                      <p>{course.name}</p>
                      {courseIdentity(course) && (
                        <small className="muted">{courseIdentity(course)}</small>
                      )}
                    </div>
                  </div>
                  <div className="course-overview-stats">
                    <strong>{course.students.length}</strong>
                    <span>estudiantes</span>
                    <small>
                      {active} activos
                      {course.students.length > active
                        ? ` · ${course.students.length - active} inactivos`
                        : ''}
                    </small>
                  </div>
                  <span
                    className={
                      'course-list-status ' + (course.students.length ? 'ready' : 'pending')
                    }
                  >
                    {course.students.length ? 'Lista cargada' : 'Lista pendiente'}
                  </span>
                  <div className="course-overview-actions">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => onOpenRoster(course.id)}
                      aria-label={`Lista de estudiantes de ${course.code}`}
                    >
                      <ListChecks size={15} /> Lista de estudiantes
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => onConfigureCourse(course.id)}
                      aria-label={`Datos de ${course.code}`}
                    >
                      <Pencil size={15} /> Datos
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="empty-state compact">
            Todavía no hay cursos. Crea uno para comenzar y luego carga su lista de estudiantes.
          </div>
        )}
      </section>
    </>
  );
}
