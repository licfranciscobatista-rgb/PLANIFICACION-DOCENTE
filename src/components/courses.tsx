'use client';

import { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Download,
  Eye,
  FileText,
  ListChecks,
  LoaderCircle,
  Pencil,
  Plus,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react';
import { PERIOD_START } from '@/lib/model';
import type { Course, CourseClosingArchive, TeacherProfile } from '@/lib/model';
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
  activePeriod = PERIOD_START,
  onCreated,
  teacherProfile,
  onConfigureCourse,
  onOpenRoster,
  onReload,
}: {
  courses: Course[];
  archivedCourses?: Course[];
  closingArchives?: CourseClosingArchive[];
  activePeriod?: string;
  onCreated: (course: Course) => void;
  teacherProfile: TeacherProfile;
  onConfigureCourse: (courseId: string) => void;
  onOpenRoster: (courseId: string) => void;
  onReload?: () => void;
}) {
  const [lifecycleBusy, setLifecycleBusy] = useState<string | null>(null);
  const [lifecycleNotice, setLifecycleNotice] = useState('');
  const [lifecycleError, setLifecycleError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Course | null>(null);
  const [deleteConfirmCode, setDeleteConfirmCode] = useState('');
  const [viewingArchive, setViewingArchive] = useState<CourseClosingArchive | null>(null);

  async function handleGenerateArchive(course: Course) {
    setLifecycleBusy(`archive-md-${course.id}`);
    setLifecycleError('');
    setLifecycleNotice('');
    try {
      const created = await apiPost<CourseClosingArchive>('generate-closing-archive', {
        courseId: course.id,
        period: activePeriod || PERIOD_START,
      });
      setLifecycleNotice(
        `Acta final .md generada para ${course.code} (SHA-256: ${created.sha256.slice(0, 12)}...).`,
      );
      setViewingArchive(created);
      onReload?.();
    } catch (err) {
      setLifecycleError(errorText(err));
    } finally {
      setLifecycleBusy(null);
    }
  }

  async function handleToggleArchive(course: Course, archived: boolean) {
    setLifecycleBusy(`toggle-${course.id}`);
    setLifecycleError('');
    setLifecycleNotice('');
    try {
      await apiPost<{ courseId: string; archived: boolean }>('archive-course', {
        courseId: course.id,
        archived,
      });
      setLifecycleNotice(
        archived
          ? `Curso ${course.code} archivado y congelado. Sus actas permanecen disponibles.`
          : `Curso ${course.code} restaurado a los cursos activos.`,
      );
      if (deleteTarget?.id === course.id) {
        setDeleteTarget(null);
        setDeleteConfirmCode('');
      }
      onReload?.();
    } catch (err) {
      setLifecycleError(errorText(err));
    } finally {
      setLifecycleBusy(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setLifecycleBusy(`delete-${deleteTarget.id}`);
    setLifecycleError('');
    setLifecycleNotice('');
    try {
      const res = await apiPost<{ courseId: string; code: string; deleted: true }>('delete-course', {
        courseId: deleteTarget.id,
        confirmCode: deleteConfirmCode.trim(),
      });
      setLifecycleNotice(
        `Curso ${res.code} eliminado de forma definitiva. Las actas .md previas se conservan intactas.`,
      );
      setDeleteTarget(null);
      setDeleteConfirmCode('');
      onReload?.();
    } catch (err) {
      setLifecycleError(errorText(err));
    } finally {
      setLifecycleBusy(null);
    }
  }

  function downloadMarkdownArchive(archive: CourseClosingArchive) {
    const blob = new Blob([archive.markdownContent], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `acta-${archive.courseCode}-${archive.period}.md`.replace(/[^a-zA-Z0-9._-]+/g, '_');
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }
  const [creating, setCreating] = useState(courses.length === 0);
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
          <p className="eyebrow">Administración de cursos</p>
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
            <div className="table-toolbar">
              <h2>
                <Plus size={18} /> Crear curso
              </h2>
              <div className="mode-switch-tabs" role="tablist" aria-label="Modo de creación de curso">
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
                        ? `, ${course.students.length - active} inactivos`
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

                  <div className="course-lifecycle-actions">
                    <button
                      type="button"
                      className="button secondary compact"
                      disabled={lifecycleBusy !== null}
                      onClick={() => void handleGenerateArchive(course)}
                      title="Generar acta final inmutable en Markdown (.md)"
                    >
                      <FileText size={14} />{' '}
                      {lifecycleBusy === `archive-md-${course.id}` ? 'Generando...' : 'Acta .md'}
                    </button>
                    <button
                      type="button"
                      className="button secondary compact"
                      disabled={lifecycleBusy !== null}
                      onClick={() => void handleToggleArchive(course, true)}
                      title="Congelar y archivar este curso al terminar el período"
                    >
                      <Archive size={14} />{' '}
                      {lifecycleBusy === `toggle-${course.id}` ? 'Archivando...' : 'Archivar'}
                    </button>
                    <button
                      type="button"
                      className="button danger-ghost compact"
                      disabled={lifecycleBusy !== null}
                      onClick={() => {
                        setDeleteTarget(course);
                        setDeleteConfirmCode('');
                        setLifecycleError('');
                      }}
                      title="Eliminar curso definitivamente"
                    >
                      <Trash2 size={14} /> Eliminar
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

        {lifecycleNotice && <p className="inline-note success-note">{lifecycleNotice}</p>}
        {lifecycleError && <p className="inline-note error-note">{lifecycleError}</p>}

        {deleteTarget && (
          <div className="course-delete-confirm" role="alertdialog" aria-label="Confirmar eliminación de curso">
            <div className="course-delete-confirm-head">
              <strong>
                Eliminar definitivamente {deleteTarget.code} — {deleteTarget.name}
              </strong>
              <button
                type="button"
                className="icon-button"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteConfirmCode('');
                }}
                aria-label="Cancelar eliminación"
              >
                <X size={15} />
              </button>
            </div>
            <p className="muted-copy">
              Esta acción borra en transacción los estudiantes, asistencia, actividades, calificaciones y
              recuperaciones de este curso. Si ya generaste un Acta .md, esa acta inmutable se conserva.
            </p>
            <div className="course-delete-confirm-row">
              <label className="field-inline">
                <span>
                  Escribe <code>{deleteTarget.code}</code> para confirmar:
                </span>
                <input
                  type="text"
                  value={deleteConfirmCode}
                  onChange={(e) => setDeleteConfirmCode(e.target.value)}
                  placeholder={deleteTarget.code}
                />
              </label>
              <button
                type="button"
                className="button danger"
                disabled={
                  lifecycleBusy !== null ||
                  deleteConfirmCode.trim().toUpperCase() !== deleteTarget.code.trim().toUpperCase()
                }
                onClick={() => void handleConfirmDelete()}
              >
                <Trash2 size={14} />{' '}
                {lifecycleBusy === `delete-${deleteTarget.id}` ? 'Eliminando...' : 'Confirmar eliminación'}
              </button>
            </div>
          </div>
        )}
      </section>

      {archivedCourses.length > 0 && (
        <section className="panel">
          <details className="course-archived-details">
            <summary>
              <strong>Cursos archivados / congelados ({archivedCourses.length})</strong>
              <span className="muted-copy">
                Cursos cerrados fuera de la vista diaria. Puedes restaurarlos o eliminarlos.
              </span>
            </summary>
            <div className="courses-overview-grid" style={{ marginTop: 14 }}>
              {archivedCourses.map((course) => (
                <article key={course.id} className="course-overview-card is-archived">
                  <div className="course-overview-head">
                    <span className="course-code-badge">{course.code}</span>
                    <span className="pill-badge">Archivado</span>
                  </div>
                  <h3>{course.name}</h3>
                  <p className="muted-copy">
                    Período {activePeriod} · Estado: congelado
                  </p>
                  <div className="course-lifecycle-actions">
                    <button
                      type="button"
                      className="button secondary compact"
                      disabled={lifecycleBusy !== null}
                      onClick={() => void handleToggleArchive(course, false)}
                    >
                      <ArchiveRestore size={14} /> Restaurar
                    </button>
                    <button
                      type="button"
                      className="button danger-ghost compact"
                      disabled={lifecycleBusy !== null}
                      onClick={() => {
                        setDeleteTarget(course);
                        setDeleteConfirmCode('');
                        setLifecycleError('');
                      }}
                    >
                      <Trash2 size={14} /> Eliminar
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </details>
        </section>
      )}

      {closingArchives.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Actas finales de cierre (.md)</h2>
              <p>
                Registros inmutables de solo lectura generados al cerrar un período o antes de eliminar un curso.
              </p>
            </div>
          </div>
          <div className="closing-archives-grid">
            {closingArchives.map((archive) => (
              <article key={archive.id} className="closing-archive-card">
                <div className="course-overview-head">
                  <span className="course-code-badge">{archive.courseCode}</span>
                  <span className="pill-badge">Período {archive.period}</span>
                </div>
                <h3>{archive.courseName}</h3>
                <p className="muted-copy">
                  {archive.studentCount} estudiantes · Cerrado: {new Date(archive.closedAt).toLocaleString('es-DO')}
                </p>
                <p className="archive-hash-line">
                  SHA-256: <code>{archive.sha256.slice(0, 18)}...</code>
                </p>
                <div className="course-lifecycle-actions">
                  <button
                    type="button"
                    className="button secondary compact"
                    onClick={() => setViewingArchive(archive)}
                  >
                    <Eye size={14} /> Ver acta
                  </button>
                  <button
                    type="button"
                    className="button secondary compact"
                    onClick={() => downloadMarkdownArchive(archive)}
                  >
                    <Download size={14} /> Descargar .md
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {viewingArchive && (
        <div className="closing-archive-backdrop" role="dialog" aria-modal="true" aria-label="Acta final .md">
          <div className="closing-archive-modal">
            <div className="closing-archive-modal-head">
              <div>
                <h3>
                  Acta final: {viewingArchive.courseCode} — {viewingArchive.courseName}
                </h3>
                <p className="muted-copy">
                  Documento de solo lectura · SHA-256: <code>{viewingArchive.sha256}</code>
                </p>
              </div>
              <div className="course-lifecycle-actions">
                <button
                  type="button"
                  className="button secondary compact"
                  onClick={() => downloadMarkdownArchive(viewingArchive)}
                >
                  <Download size={14} /> Descargar .md
                </button>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setViewingArchive(null)}
                  aria-label="Cerrar acta"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <pre className="closing-archive-pre">{viewingArchive.markdownContent}</pre>
          </div>
        </div>
      )}
    </>
  );
}
