'use client';

import { useState } from 'react';
import { Check, Download, LoaderCircle } from 'lucide-react';
import type { Course } from '@/lib/model';
import { apiPost, errorText } from '@/lib/client';
import { isGeneratedStudentId } from '@/lib/student-profile';
import { plural } from '@/lib/plural';

export default function StudentDirectory({
  courses,
  onOpenCourse,
  onOpenProfile,
  onReload,
}: {
  courses: Course[];
  onOpenCourse: (courseId: string) => void;
  onOpenProfile: (courseId: string, studentId: string) => void;
  onReload: () => void;
}) {
  const [query, setQuery] = useState('');
  const [courseFilter, setCourseFilter] = useState('all');
  const [addOpen, setAddOpen] = useState(false);
  const [newCourseId, setNewCourseId] = useState(() => courses[0]?.id ?? '');
  const [newName, setNewName] = useState('');
  const [newNumber, setNewNumber] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState('');
  const [addSuccess, setAddSuccess] = useState('');

  async function submitQuickStudent(event: React.FormEvent) {
    event.preventDefault();
    const target = courses.find((c) => c.id === newCourseId) ?? courses[0];
    if (!target) return;
    const cleanName = newName.trim();
    if (!cleanName) {
      setAddError('Escribe el nombre completo del estudiante.');
      return;
    }
    const maxNum = target.students.reduce((m, s) => Math.max(m, s.number), 0);
    const parsedNum = newNumber.trim() ? Number(newNumber) : maxNum + 1;
    if (!Number.isInteger(parsedNum) || parsedNum < 1) {
      setAddError('El número de lista debe ser un entero positivo.');
      return;
    }
    setAddBusy(true);
    setAddError('');
    setAddSuccess('');
    try {
      const autoId = `std-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      await apiPost('roster', {
        courseId: target.id,
        rows: [{ externalId: autoId, number: parsedNum, name: cleanName }],
      });
      setNewName('');
      setNewNumber('');
      setAddSuccess(`Se agregó a ${cleanName} (#${parsedNum}) en ${target.code}.`);
      onReload();
    } catch (cause) {
      setAddError(errorText(cause));
    } finally {
      setAddBusy(false);
    }
  }

  const rows = courses
    .flatMap((course) => course.students.map((student) => ({ course, student })))
    .filter(({ course }) => courseFilter === 'all' || course.id === courseFilter)
    .filter(({ course, student }) =>
      `${student.name} ${student.number} ${student.externalId} ${course.code}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
    )
    .sort(
      (a, b) =>
        a.course.code.localeCompare(b.course.code) ||
        a.student.number - b.student.number ||
        a.student.name.localeCompare(b.student.name),
    );
  const total = courses.reduce(
    (sum, course) => sum + course.students.filter((student) => student.active).length,
    0,
  );
  const listed = courses.reduce((sum, course) => sum + course.students.length, 0);
  const emptyCourses = courses.filter((course) => course.students.length === 0).length;
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Lista general de estudiantes</p>
          <h1>Estudiantes</h1>
          <p className="muted">
            Una identidad por curso. Desde aquí puedes agregar estudiantes, importar listas o abrir
            cada sección.
          </p>
        </div>
        <div className="toolbar">
          {courses.length > 0 && (
            <button
              type="button"
              className="button primary"
              aria-expanded={addOpen}
              onClick={() => {
                setAddOpen((current) => !current);
                setAddError('');
                setAddSuccess('');
                if (!newCourseId && courses[0]) setNewCourseId(courses[0].id);
              }}
            >
              {addOpen ? 'Cerrar formulario' : '+ Añadir estudiante'}
            </button>
          )}
          <button
            type="button"
            className="button secondary"
            onClick={() =>
              document
                .getElementById('roster-workbook-import-anchor')
                ?.scrollIntoView({ behavior: 'smooth' })
            }
          >
            <Download size={15} /> Importar Excel
          </button>
          <span className="pill">{plural(total, 'activo')}</span>
        </div>
      </div>
      {addOpen && courses.length > 0 && (
        <section className="panel quick-student-panel">
          <form onSubmit={submitQuickStudent} className="quick-student-form">
            <label>
              Curso
              <select
                value={newCourseId || courses[0]?.id || ''}
                onChange={(event) => setNewCourseId(event.target.value)}
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code}, {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Nombre completo del estudiante
              <input
                required
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Ej.: Pérez Gómez, Ana María"
              />
            </label>
            <label>
              N.º de lista (opcional)
              <input
                type="number"
                min={1}
                value={newNumber}
                onChange={(event) => setNewNumber(event.target.value)}
                placeholder="Automático"
              />
            </label>
            <button type="submit" className="button primary" disabled={addBusy}>
              {addBusy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Guardar
            </button>
          </form>
          <small className="muted">
            El identificador interno se genera automáticamente para mantener estable su historial.
          </small>
          {addError && (
            <div className="notice warning" role="alert">
              {addError}
            </div>
          )}
          {addSuccess && (
            <div className="notice ok" role="status">
              {addSuccess}
            </div>
          )}
        </section>
      )}
      <div className="metrics compact student-directory-summary">
        <div className="metric">
          <span>Cursos configurados</span>
          <strong>{courses.length}</strong>
        </div>
        <div className="metric">
          <span>Estudiantes cargados</span>
          <strong>{listed}</strong>
          <small>{plural(total, 'activo')}</small>
        </div>
        <div className="metric">
          <span>Listas pendientes</span>
          <strong>{emptyCourses}</strong>
          <small>{emptyCourses ? 'Cursos sin estudiantes' : 'Todos los cursos tienen lista'}</small>
        </div>
      </div>
      <section className="panel">
        <div className="table-toolbar">
          <div>
            <h2>Buscar en todas las listas</h2>
            <p className="muted">Cada fila indica a qué curso pertenece el estudiante.</p>
          </div>
          <div className="toolbar">
            <label className="search-field">
              <span className="sr-only">Buscar estudiante</span>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nombre, número o ID"
              />
            </label>
            <label className="course-filter-label">
              Curso
              <select
                aria-label="Filtrar lista general por curso"
                value={courseFilter}
                onChange={(event) => setCourseFilter(event.target.value)}
              >
                <option value="all">Todos</option>
                {courses.map((course) => (
                  <option value={course.id} key={course.id}>
                    {course.code}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Curso</th>
                <th>No.</th>
                <th>Estudiante</th>
                <th>ID de origen</th>
                <th>Estado</th>
                <th>Lista</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ course, student }) => (
                <tr key={`${course.id}:${student.id}`}>
                  <td>
                    <strong>{course.code}</strong>
                  </td>
                  <td>{student.number}</td>
                  <td>
                    <button
                      type="button"
                      className="text-button student-profile-link"
                      onClick={() => onOpenProfile(course.id, student.id)}
                      title={`Ver el perfil de ${student.name}`}
                    >
                      {student.name}
                    </button>
                  </td>
                  <td className="mono">
                    {isGeneratedStudentId(student.externalId) ? (
                      <span
                        className="muted"
                        title="Identificador creado al importar la lista desde Excel"
                      >
                        Automático
                      </span>
                    ) : (
                      student.externalId
                    )}
                  </td>
                  <td>
                    <span className={'pill ' + (student.active ? '' : 'provisional')}>
                      {student.active ? 'Activo' : 'Inactivo'}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => onOpenCourse(course.id)}
                    >
                      Abrir {course.code}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && (
            <div className="empty-state compact">
              {query
                ? 'No hay coincidencias para esa búsqueda.'
                : 'Aún no hay estudiantes. Entra en Cursos, crea un curso y agrega su lista.'}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
