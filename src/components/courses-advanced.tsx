'use client';

import { useEffect, useMemo, useState } from 'react';
import { plural } from '@/lib/plural';
import { ArrowLeft, Clock3, CopyCheck, LoaderCircle, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiGet, apiPost, errorText, useRemote } from '@/lib/client';
import {
  EDUCATION_LEVEL_KEYS,
  EDUCATION_LEVEL_SPECS,
  getEducationLevelSpec,
  type EducationLevelKey,
} from '@/lib/minerd';
import type { ClosingMetadata, Course, CourseHandovers, RecyclableCourse } from '@/lib/model';
import CourseHandoverPanel from '@/components/course-handover';
import { DocumentList, LifecycleActions, YearPicker } from '@/components/course-lifecycle';
import { hasOwnNumber } from '@/lib/student-identity';

export default function CoursesAdvancedPanel({
  courses,
  archivedCourses,
  closingArchives,
  activePeriod,
  startDate,
  endDate,
  year,
  schoolYears,
  onReload,
  onBackToSimple,
}: {
  courses: Course[];
  archivedCourses: Course[];
  closingArchives: ClosingMetadata[];
  activePeriod: string;
  startDate: string;
  endDate: string;
  year: string;
  schoolYears: string[];
  onReload: () => Promise<void>;
  onBackToSimple: () => void;
}) {
  const [recyclable, setRecyclable] = useState<RecyclableCourse[]>([]);
  const [loadingRecyclable, setLoadingRecyclable] = useState(false);
  const [sourceCourseId, setSourceCourseId] = useState('');
  const [selectedStudentIds, setSelectedStudentIds] = useState<Record<string, boolean>>({});
  const [extraStudentsText, setExtraStudentsText] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newGrade, setNewGrade] = useState('');
  const [newSection, setNewSection] = useState('');
  const [newSubject, setNewSubject] = useState('');
  const [newLevel, setNewLevel] = useState<EducationLevelKey>('primaria_c2');
  const [recycleBusy, setRecycleBusy] = useState(false);
  const [recycleError, setRecycleError] = useState('');
  const [recycleSuccess, setRecycleSuccess] = useState('');
  const handovers = useRemote<CourseHandovers>('handovers');
  const inHandover = new Set(
    (handovers.data?.outgoing ?? [])
      .filter((item) => item.status !== 'entregado')
      .map((item) => item.courseId),
  );

  async function loadRecyclable() {
    setLoadingRecyclable(true);
    try {
      const list = await apiGet<RecyclableCourse[]>('recyclable-courses');
      setRecyclable(list);
    } catch {
      // Fallback silencioso si falla la carga inicial; el usuario puede reintentar.
    } finally {
      setLoadingRecyclable(false);
    }
  }

  useEffect(() => {
    void loadRecyclable();
  }, [courses.length, archivedCourses.length, year]);

  const sourceCourse = useMemo(
    () => recyclable.find((c) => c.id === sourceCourseId) ?? null,
    [recyclable, sourceCourseId],
  );

  function selectSourceCourse(id: string) {
    setSourceCourseId(id);
    setRecycleError('');
    setRecycleSuccess('');
    const found = recyclable.find((c) => c.id === id);
    if (!found) {
      setSelectedStudentIds({});
      return;
    }
    const nextMap: Record<string, boolean> = {};
    for (const st of found.students) {
      nextMap[st.id] = st.active;
    }
    setSelectedStudentIds(nextMap);
    const level = found.educationLevel ?? 'primaria_c2';
    setNewLevel(level);
    setNewGrade(found.gradeLevel ?? '');
    setNewSection(found.section ?? '');
    setNewSubject(found.subject ?? '');
    setNewCode(`${found.code}-N`);
  }

  async function submitRecycle(event: React.FormEvent) {
    event.preventDefault();
    if (!sourceCourse) {
      setRecycleError('Selecciona primero un curso origen para reciclar su lista.');
      return;
    }
    const kept = sourceCourse.students
      .filter((s) => selectedStudentIds[s.id])
      // La matrícula identifica a la persona de un año a otro; la que inventó la app, no.
      .map((s) => ({ name: s.name, ...(hasOwnNumber(s) ? { externalId: s.externalId } : {}) }));
    const extras = extraStudentsText
      .split(/\r?\n|,/)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((name) => ({ name }));
    const recycledStudents = [...kept, ...extras];
    if (!recycledStudents.length) {
      setRecycleError('Marca al menos un estudiante o agrega un nombre nuevo para crear el curso.');
      return;
    }
    const levelSpec = getEducationLevelSpec(newLevel);
    const gradeLevel = newGrade.trim() || levelSpec?.grades[0] || '';
    const section = newSection.trim().toUpperCase();
    const subject = newSubject.trim();
    const name =
      `${gradeLevel}${section ? ' ' + section : ''}${subject ? ' · ' + subject : ''}`.trim();

    setRecycleBusy(true);
    setRecycleError('');
    setRecycleSuccess('');
    try {
      const created = await apiPost<Course>('course', {
        code: newCode.trim().toUpperCase(),
        name: name || newCode.trim().toUpperCase(),
        educationLevel: newLevel,
        gradeLevel,
        section,
        subject,
        startDate,
        endDate,
        recycledStudents,
      });
      setRecycleSuccess(
        `Curso ${created.code} creado con ${plural(recycledStudents.length, 'estudiante reciclado', 'estudiantes reciclados')} (sin notas ni asistencias viejas).`,
      );
      setSourceCourseId('');
      setSelectedStudentIds({});
      setExtraStudentsText('');
      setNewCode('');
      onReload();
    } catch (err) {
      setRecycleError(errorText(err));
    } finally {
      setRecycleBusy(false);
    }
  }

  const inactiveCourses = courses.filter((c) => c.isInactive);
  const selectedLevelSpec = getEducationLevelSpec(newLevel);

  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Doble ventana · Configuración avanzada</p>
          <h1>Ajustes avanzados de cursos</h1>
          <p className="muted">
            Administra años escolares, recicla listas de cursos anteriores, detecta cursos inactivos
            y controla cierres libres o actas inmutables.
          </p>
        </div>
        <div className="toolbar">
          <button type="button" className="button secondary" onClick={onBackToSimple}>
            <ArrowLeft size={16} /> Volver a Cursos (vista simple)
          </button>
        </div>
      </div>

      <YearPicker year={year} years={schoolYears} />
      <CourseHandoverPanel
        courses={courses}
        handovers={handovers.data}
        onChange={async () => {
          await Promise.all([handovers.refresh(), onReload()]);
        }}
      />

      {inactiveCourses.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>
                <Clock3 size={18} /> Cursos inactivos (+20 días sin clases ni asistencia)
              </h2>
              <p>
                Estos cursos llevan al menos 20 días en el reloj escolar sin clases impartidas ni
                asistencia registrada. Puedes archivarlos para que no confundan la programación
                diaria.
              </p>
            </div>
          </div>
          <div className="courses-overview-grid">
            {inactiveCourses.map((course) => (
              <article key={course.id} className="course-overview-card">
                <div className="course-overview-head">
                  <span className="course-code-badge">{course.code}</span>
                  <span className="pill-badge warning">
                    <ShieldAlert size={13} /> Inactivo · {plural(course.inactiveDays ?? 20, 'día')}
                  </span>
                </div>
                <h3>{course.name}</h3>
                <p className="muted-copy">
                  Último movimiento: {course.lastActivityDate || 'Sin registros'} ·{' '}
                  {plural(course.students.length, 'estudiante')}
                </p>
                <LifecycleActions
                  course={course}
                  activePeriod={activePeriod}
                  reload={onReload}
                  entries={closingArchives}
                />
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>
              <CopyCheck size={18} /> Reciclar curso viejo (reutilizar estudiantes)
            </h2>
            <p>
              Toma la lista de un curso activo, archivado o de otro año escolar (por ejemplo 5B),
              desmarca a los estudiantes que se fueron del centro y crea el curso nuevo limpio.
            </p>
          </div>
          <button
            type="button"
            className="button secondary compact"
            disabled={loadingRecyclable}
            onClick={() => void loadRecyclable()}
          >
            <RefreshCw size={14} /> Actualizar lista
          </button>
        </div>

        <form onSubmit={submitRecycle} className="recycle-form">
          <div className="field-grid">
            <label>
              Curso origen (incluye años anteriores y archivados)
              <select
                value={sourceCourseId}
                onChange={(e) => selectSourceCourse(e.target.value)}
                disabled={recycleBusy}
              >
                <option value="">Selecciona un curso...</option>
                {recyclable.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.schoolYear} · {item.code} — {item.name} (
                    {plural(item.students.length, 'estudiante')}
                    {item.archived ? ', archivado' : ''})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Código del curso nuevo
              <input
                type="text"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder="Ej. 6B"
                required
              />
            </label>
            <label>
              Nivel educativo
              <select
                value={newLevel}
                onChange={(e) => setNewLevel(e.target.value as EducationLevelKey)}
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
              <select value={newGrade} onChange={(e) => setNewGrade(e.target.value)}>
                {(selectedLevelSpec?.grades ?? []).map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Sección
              <input
                type="text"
                value={newSection}
                onChange={(e) => setNewSection(e.target.value)}
                placeholder="Ej. B"
              />
            </label>
            <label>
              Asignatura
              <input
                type="text"
                value={newSubject}
                onChange={(e) => setNewSubject(e.target.value)}
                placeholder="Ej. Matemática"
              />
            </label>
          </div>

          {sourceCourse && (
            <div className="recycle-checklist-box">
              <div className="table-toolbar">
                <strong>
                  Estudiantes de {sourceCourse.code} ({sourceCourse.schoolYear})
                </strong>
                <div className="toolbar">
                  <button
                    type="button"
                    className="button secondary compact"
                    onClick={() => {
                      const all: Record<string, boolean> = {};
                      for (const st of sourceCourse.students) all[st.id] = true;
                      setSelectedStudentIds(all);
                    }}
                  >
                    Marcar todos
                  </button>
                  <button
                    type="button"
                    className="button secondary compact"
                    onClick={() => setSelectedStudentIds({})}
                  >
                    Desmarcar todos
                  </button>
                </div>
              </div>
              <div className="recycle-student-grid">
                {sourceCourse.students.map((st) => (
                  <label key={st.id} className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={Boolean(selectedStudentIds[st.id])}
                      onChange={(e) =>
                        setSelectedStudentIds((prev) => ({ ...prev, [st.id]: e.target.checked }))
                      }
                    />
                    <span>
                      {st.number}. {st.name}
                      {!st.active ? ' (retirado)' : ''}
                    </span>
                  </label>
                ))}
              </div>
              <label style={{ marginTop: 10 }}>
                Agregar estudiantes nuevos (opcional, uno por línea o separados por coma)
                <textarea
                  rows={2}
                  value={extraStudentsText}
                  onChange={(e) => setExtraStudentsText(e.target.value)}
                  placeholder="Ej. Laura Gómez, Pedro Castillo"
                />
              </label>
            </div>
          )}

          {recycleError && <div className="notice error">{recycleError}</div>}
          {recycleSuccess && <div className="notice success">{recycleSuccess}</div>}

          <div className="toolbar" style={{ marginTop: 12 }}>
            <button
              type="submit"
              className="button primary"
              disabled={recycleBusy || !sourceCourse || !newCode.trim()}
            >
              {recycleBusy ? <LoaderCircle size={15} className="spin" /> : <CopyCheck size={15} />}{' '}
              Crear curso reciclado
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Control libre por períodos y cierre de cursos activos ({courses.length})</h2>
            <p>
              Cierra cualquier período o año escolar libremente (con o sin actividades), reabre
              períodos cerrados o archiva en solo lectura.
            </p>
          </div>
        </div>
        {courses.length ? (
          <div className="courses-overview-grid">
            {courses.map((course) => (
              <article key={course.id} className="course-overview-card">
                <div className="course-overview-head">
                  <span className="course-code-badge">{course.code}</span>
                  {course.isInactive ? (
                    <span className="pill-badge warning">Inactivo · {course.inactiveDays}d</span>
                  ) : (
                    <span className="pill-badge success">Activo</span>
                  )}
                </div>
                <h3>{course.name}</h3>
                <p className="muted-copy">
                  {plural(course.students.length, 'estudiante')} · {year}
                </p>
                <LifecycleActions
                  course={course}
                  activePeriod={activePeriod}
                  reload={onReload}
                  entries={closingArchives}
                />
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state compact">No hay cursos activos en este año escolar.</div>
        )}
      </section>

      {archivedCourses.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Cursos culminados / archivados en solo lectura ({archivedCourses.length})</h2>
              <p>
                Protegidos contra edición en el servidor. Puedes restaurarlos, generar respaldo o
                eliminarlos si cumplen la retención.
              </p>
            </div>
          </div>
          <div className="courses-overview-grid">
            {archivedCourses.map((course) => (
              <article key={course.id} className="course-overview-card is-archived">
                <div className="course-overview-head">
                  <span className="course-code-badge">{course.code}</span>
                  <span className="pill-badge">
                    {inHandover.has(course.id) ? 'En entrega' : 'Solo lectura'}
                  </span>
                </div>
                <h3>{course.name}</h3>
                <p className="muted-copy">
                  {inHandover.has(course.id)
                    ? 'Espera a que el otro docente lo reciba. Puedes cancelarlo arriba.'
                    : `${year} · Archivado`}
                </p>
                {!inHandover.has(course.id) && (
                  <LifecycleActions
                    course={course}
                    activePeriod={activePeriod}
                    reload={onReload}
                    entries={closingArchives}
                  />
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      <DocumentList entries={closingArchives} year={year} />
    </>
  );
}
