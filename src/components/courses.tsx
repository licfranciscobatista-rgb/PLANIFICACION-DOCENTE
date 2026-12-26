'use client';

import { useState } from 'react';
import {
  LayoutGrid,
  List,
  ListChecks,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  UsersRound,
} from 'lucide-react';
import { PERIOD_START } from '@/lib/model';
import type { Course, ClosingMetadata, TeacherProfile } from '@/lib/model';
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
import { apiPost, errorText } from '@/lib/client';

import { LifecycleActions } from './course-lifecycle';

/** Nivel, asignatura y tanda en una sola línea, para identificar el curso. */
function courseIdentity(course: Course) {
  return [
    getEducationLevelSpec(course.educationLevel)?.shortLabel,
    course.subject,
    course.shift ? SCHOOL_SHIFT_LABELS[course.shift] : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Administrar cursos: crear cursos y verlos todos. Sus datos se editan en Configurar cursos y
 * sus listas en Estudiantes; la asistencia y las calificaciones tienen su propio menú.
 */
export default function CoursesPanel({
  courses,
  archivedCourses = [],
  closingArchives = [],
  activePeriod = 'P2',
  onCreated,
  teacherProfile,
  onConfigureCourse,
  onOpenRoster,
  onOpenAdvanced,
  onReload,
}: {
  courses: Course[];
  archivedCourses?: Course[];
  closingArchives?: ClosingMetadata[];
  schoolYears?: string[];
  activePeriod?: string;
  onCreated: (course: Course) => void;
  teacherProfile: TeacherProfile;
  onConfigureCourse: (courseId: string) => void;
  onOpenRoster: (courseId: string) => void;
  onOpenAdvanced?: () => void;
  onReload?: () => void;
}) {
  const year = teacherProfile.schoolYear;
  const startDefault = year === '2026-2027' ? PERIOD_START : year.slice(0, 4) + '-08-01';
  const endDefault = year.slice(5) + '-06-30';
  const [creating, setCreating] = useState(courses.length === 0 && !archivedCourses.length);
  const [formMode, setFormMode] = useState<'simple' | 'advanced'>('simple');
  const defaultSubject = teacherProfile.subject || 'Matemática';
  const [educationLevel, setEducationLevel] = useState<EducationLevelKey>('primaria_c2');
  const [gradeLevel, setGradeLevel] = useState('5.º');
  const [section, setSection] = useState('A');
  const [subject, setSubject] = useState(defaultSubject);
  const [code, setCode] = useState(() => suggestCourseCode('5.º', 'A', 'primaria_c2'));
  const [name, setName] = useState(() => `5.º A, ${defaultSubject}`);
  const [shift, setShift] = useState<SchoolShiftKey>('jornada_extendida');
  const [copyRosterFromCourseId, setCopyRosterFromCourseId] = useState('');
  const [startDate, setStartDate] = useState(startDefault);
  const [endDate, setEndDate] = useState(endDefault);
  const [noClassText, setNoClassText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [courseFilter, setCourseFilter] = useState<'active' | 'attention' | 'completed' | 'all'>(
    'active',
  );
  const [courseQuery, setCourseQuery] = useState('');
  const [courseSort, setCourseSort] = useState<'code' | 'recent'>('code');
  const [courseView, setCourseView] = useState<'cards' | 'list'>('cards');
  const levelSpec = EDUCATION_LEVEL_SPECS[educationLevel];
  const allTeacherCourses = [...courses, ...archivedCourses];
  const isCompleted = (item: Course) =>
    Boolean(item.archived || item.closedPeriods?.includes('ANUAL'));
  const needsAttention = (item: Course) =>
    !isCompleted(item) && (!item.students.length || item.isInactive);
  const courseCounts = {
    active: allTeacherCourses.filter((item) => !isCompleted(item)).length,
    attention: allTeacherCourses.filter(needsAttention).length,
    completed: allTeacherCourses.filter(isCompleted).length,
    all: allTeacherCourses.length,
  };
  const visibleCourses = allTeacherCourses
    .filter((item) => {
      const completed = isCompleted(item);
      const matchesFilter =
        courseFilter === 'all' ||
        (courseFilter === 'active' && !completed) ||
        (courseFilter === 'attention' && needsAttention(item)) ||
        (courseFilter === 'completed' && completed);
      const searchable = [
        item.code,
        item.name,
        item.subject,
        item.gradeLevel,
        item.section,
        item.schoolYear,
        item.students.map((student) => `${student.number} ${student.name}`).join(' '),
      ]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase();
      return matchesFilter && searchable.includes(courseQuery.trim().toLocaleLowerCase());
    })
    .sort((a, b) =>
      courseSort === 'recent'
        ? (b.lastActivityDate ?? '').localeCompare(a.lastActivityDate ?? '') ||
          a.code.localeCompare(b.code)
        : a.code.localeCompare(b.code),
    );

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
    if (labelParts.length) setName(labelParts.join(', '));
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
  const hasLoadedCalendar =
    year === '2026-2027' && ['5A', '5B', '5C'].includes(code.trim().toUpperCase());
  const totalStudents = courses.reduce((sum, course) => sum + course.students.length, 0);
  const activeStudents = courses.reduce(
    (sum, course) => sum + course.students.filter((student) => student.active).length,
    0,
  );
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Administración de cursos</p>
          <h1>Cursos</h1>
          <p className="muted">
            Crea tus cursos y míralos todos juntos. Sus datos se cambian en Configurar cursos y sus
            listas en Estudiantes.
          </p>
        </div>
        <div className="toolbar">
          {onOpenAdvanced && (
            <button type="button" className="button secondary" onClick={onOpenAdvanced}>
              <SlidersHorizontal size={16} /> Ajustes avanzados
            </button>
          )}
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
            <div className="table-toolbar">
              <h2>
                <Plus size={18} /> Crear curso
              </h2>
              <div
                className="mode-switch-tabs"
                role="tablist"
                aria-label="Modo de creación de curso"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={formMode === 'simple'}
                  className={formMode === 'simple' ? 'active' : ''}
                  onClick={() => setFormMode('simple')}
                >
                  Modo fácil
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={formMode === 'advanced'}
                  className={formMode === 'advanced' ? 'active' : ''}
                  onClick={() => setFormMode('advanced')}
                >
                  Modo avanzado
                </button>
              </div>
            </div>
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
              {formMode === 'advanced' && (
                <>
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
                      placeholder="Ej.: 5.º A, Matemática"
                    />
                  </label>
                  <label>
                    Desde
                    <input
                      type="date"
                      required
                      min={year.slice(0, 4) + '-07-01'}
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
                      max={year.slice(5) + '-08-31'}
                      value={endDate}
                      onChange={(event) => setEndDate(event.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            {formMode === 'simple' && (
              <p className="muted course-calendar-note">
                Se creará como <strong>{code || 'CURSO'}</strong>,{' '}
                <strong>{name || 'Nuevo curso'}</strong> con las reglas oficiales MINERD de{' '}
                <strong>{levelSpec.shortLabel}</strong> (mínimo {levelSpec.passingScore}). Si
                necesitas editar el código o fechas sin clase, cambia a{' '}
                <strong>Modo avanzado</strong>.
              </p>
            )}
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
                          {item.code}, {item.name} ({item.students.length} estudiantes)
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
            {formMode === 'advanced' && (
              <>
                {hasLoadedCalendar && (
                  <p className="muted course-calendar-note">
                    Si el rango incluye fechas del calendario de este curso, se cargarán sus
                    sesiones diarias exactas. Los datos precargados llegan hasta el 20 de enero de
                    2027; no se inventan sesiones posteriores.
                  </p>
                )}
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
              </>
            )}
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
            <p className="eyebrow">Selección de curso</p>
            <h2>Tus cursos</h2>
            <p className="muted">Encuentra el curso que necesitas preparar, atender o revisar.</p>
          </div>
          <span className="pill">
            {courseCounts.active} en funcionamiento · {courseCounts.completed} cerrados o archivados
          </span>
        </div>
        {allTeacherCourses.length ? (
          <>
            <div className="course-manager-controls">
              <div className="course-manager-filters" role="group" aria-label="Filtrar cursos">
                {(
                  [
                    ['active', 'En funcionamiento'],
                    ['attention', 'Requieren atención'],
                    ['completed', 'Cerrados / archivados'],
                    ['all', 'Todos'],
                  ] as const
                ).map(([filter, label]) => (
                  <button
                    key={filter}
                    type="button"
                    className={courseFilter === filter ? 'selected' : ''}
                    aria-pressed={courseFilter === filter}
                    onClick={() => setCourseFilter(filter)}
                  >
                    {label} <span>{courseCounts[filter]}</span>
                  </button>
                ))}
              </div>
              <div className="course-manager-tools">
                <label className="course-manager-search">
                  <Search size={16} aria-hidden="true" />
                  <span className="sr-only">Buscar cursos</span>
                  <input
                    type="search"
                    value={courseQuery}
                    onChange={(event) => setCourseQuery(event.target.value)}
                    placeholder="Código, curso, asignatura…"
                    aria-label="Buscar por código, curso, asignatura o estudiante"
                  />
                </label>
                <label className="course-manager-sort">
                  <span>Ordenar</span>
                  <select
                    value={courseSort}
                    onChange={(event) => setCourseSort(event.target.value as 'code' | 'recent')}
                    aria-label="Ordenar cursos"
                  >
                    <option value="code">Código</option>
                    <option value="recent">Última clase</option>
                  </select>
                </label>
                <div className="course-manager-view" role="group" aria-label="Vista de cursos">
                  <button
                    type="button"
                    aria-label="Vista de tarjetas"
                    aria-pressed={courseView === 'cards'}
                    className={courseView === 'cards' ? 'selected' : ''}
                    onClick={() => setCourseView('cards')}
                  >
                    <LayoutGrid size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label="Vista de lista"
                    aria-pressed={courseView === 'list'}
                    className={courseView === 'list' ? 'selected' : ''}
                    onClick={() => setCourseView('list')}
                  >
                    <List size={16} />
                  </button>
                </div>
              </div>
            </div>
            <p className="course-manager-result-count" role="status">
              {visibleCourses.length} de {allTeacherCourses.length}{' '}
              {allTeacherCourses.length === 1 ? 'curso' : 'cursos'}
            </p>
          </>
        ) : null}
        {visibleCourses.length ? (
          <div
            className="course-manage-grid"
            data-view={courseView}
            role="list"
            aria-label="Cursos del docente"
          >
            {visibleCourses.map((course) => {
              const active = course.students.filter((student) => student.active).length;
              const archived = Boolean(course.archived);
              const annualClosed = Boolean(course.closedPeriods?.includes('ANUAL'));
              const completed = archived || annualClosed;
              const attention = needsAttention(course);
              const statusLabel = archived
                ? 'Archivado · solo lectura'
                : annualClosed
                  ? 'Año culminado'
                  : !course.students.length
                    ? 'Lista pendiente'
                    : course.isInactive
                      ? `Revisar actividad · ${course.inactiveDays ?? 20} días`
                      : 'En funcionamiento';
              return (
                <article
                  className={
                    'course-manage-card course-overview-card' +
                    (archived ? ' is-archived' : '') +
                    (attention ? ' needs-attention' : '')
                  }
                  key={course.id}
                  role="listitem"
                >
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
                      {course.schoolYear && <small className="muted">{course.schoolYear}</small>}
                    </div>
                  </div>
                  <div className="course-overview-stats">
                    <strong>{course.students.length}</strong>
                    <span>estudiantes</span>
                    <small>
                      {active} activos
                      {course.students.length > active
                        ? `, ${course.students.length - active} inactivos`
                        : ''}
                    </small>
                  </div>
                  <span
                    className={
                      'course-manager-status' +
                      (completed ? ' completed' : attention ? ' attention' : ' active')
                    }
                  >
                    {statusLabel}
                  </span>
                  <div className="course-overview-actions">
                    {completed ? (
                      <button
                        type="button"
                        className="button secondary"
                        onClick={onOpenAdvanced}
                        disabled={!onOpenAdvanced}
                        aria-label={`Administrar cierre o archivo de ${course.code}`}
                      >
                        <SlidersHorizontal size={15} /> Administrar cierre
                      </button>
                    ) : (
                      <>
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
                      </>
                    )}
                  </div>
                  {!completed && (
                    <LifecycleActions
                      course={course}
                      activePeriod={activePeriod}
                      reload={onReload}
                      entries={closingArchives}
                      simpleMode
                    />
                  )}
                </article>
              );
            })}
          </div>
        ) : allTeacherCourses.length ? (
          <div className="empty-state compact course-manager-empty">
            <strong>No hay cursos en este filtro.</strong>
            <span>Prueba otro estado o cambia la búsqueda.</span>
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
