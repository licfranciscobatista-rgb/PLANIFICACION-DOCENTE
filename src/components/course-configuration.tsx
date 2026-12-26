'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, GraduationCap, RotateCcw, Save, UsersRound } from 'lucide-react';
import type { Bootstrap, Course } from '@/lib/model';
import {
  COMMON_MINERD_SUBJECTS,
  EDUCATION_LEVEL_KEYS,
  EDUCATION_LEVEL_SPECS,
  SCHOOL_SHIFT_KEYS,
  SCHOOL_SHIFT_LABELS,
  type EducationLevelKey,
  type SchoolShiftKey,
} from '@/lib/minerd';
import { apiPost, errorText } from '@/lib/client';
import { plural } from '@/lib/plural';

export default function CourseConfigurationPanel({
  courses,
  initialCourseId,
  onChange,
  onBackToCourses,
}: {
  courses: Bootstrap['courses'];
  initialCourseId?: string;
  onChange: () => void;
  onBackToCourses?: () => void;
}) {
  const [courseId, setCourseId] = useState(initialCourseId || courses[0]?.id || '');
  const course = courses.find((item) => item.id === courseId) ?? courses[0];
  const [educationLevel, setEducationLevel] = useState<EducationLevelKey | ''>(
    course?.educationLevel ?? '',
  );
  const [gradeLevel, setGradeLevel] = useState(course?.gradeLevel ?? '');
  const [section, setSection] = useState(course?.section ?? '');
  const [subject, setSubject] = useState(course?.subject ?? '');
  const [shift, setShift] = useState<SchoolShiftKey | ''>(course?.shift ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const spec = educationLevel ? EDUCATION_LEVEL_SPECS[educationLevel] : null;
  const gradeIsValid = Boolean(spec?.grades.includes(gradeLevel));
  const dirty = Boolean(
    course &&
    (educationLevel !== (course.educationLevel ?? '') ||
      gradeLevel !== (course.gradeLevel ?? '') ||
      section !== (course.section ?? '') ||
      subject !== (course.subject ?? '') ||
      shift !== (course.shift ?? '')),
  );
  function resetForm() {
    setEducationLevel(course?.educationLevel ?? '');
    setGradeLevel(course?.gradeLevel ?? '');
    setSection(course?.section ?? '');
    setSubject(course?.subject ?? '');
    setShift(course?.shift ?? '');
    setError('');
    setMessage('');
  }
  const configuredCount = courses.filter((item) => {
    const courseSpec = item.educationLevel ? EDUCATION_LEVEL_SPECS[item.educationLevel] : null;
    return Boolean(courseSpec?.grades.includes(item.gradeLevel ?? ''));
  }).length;

  useEffect(() => {
    if (initialCourseId && courses.some((item) => item.id === initialCourseId))
      setCourseId(initialCourseId);
  }, [initialCourseId, courses]);

  useEffect(() => {
    if (!courses.some((item) => item.id === courseId) && courses[0]) setCourseId(courses[0].id);
  }, [courseId, courses]);

  useEffect(() => {
    setEducationLevel(course?.educationLevel ?? '');
    setGradeLevel(course?.gradeLevel ?? '');
    setSection(course?.section ?? '');
    setSubject(course?.subject ?? '');
    setShift(course?.shift ?? '');
    setError('');
    setMessage('');
  }, [
    course?.id,
    course?.educationLevel,
    course?.gradeLevel,
    course?.section,
    course?.subject,
    course?.shift,
  ]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!course || !educationLevel || !gradeIsValid) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const updated = await apiPost<Course>('configure-course', {
        courseId: course.id,
        educationLevel,
        gradeLevel,
        section,
        subject,
        shift: shift || null,
      });
      setMessage(`Datos de ${updated.code} guardados.`);
      onChange();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  if (!courses.length)
    return (
      <section className="panel course-configuration-empty">
        <GraduationCap size={28} />
        <h1>Configurar cursos</h1>
        <p>
          Primero crea un curso en <strong>Administrar cursos</strong>. Aquí defines su nivel,
          grado, sección, asignatura y tanda.
        </p>
      </section>
    );

  return (
    <>
      <div className="section-heading course-config-heading">
        <div>
          <p className="eyebrow">Datos académicos del MINERD</p>
          <h1>Configurar cursos</h1>
          <p className="muted">
            Completa la ficha escolar de cada curso. La asistencia, las actividades y las notas se
            registran en sus apartados propios.
          </p>
        </div>
        <div className="toolbar">
          {onBackToCourses && (
            <button type="button" className="button secondary" onClick={onBackToCourses}>
              <ArrowLeft size={15} /> Volver a Administrar cursos
            </button>
          )}
          <span className="pill">
            <CheckCircle2 size={14} /> {configuredCount}/{courses.length} con nivel y grado
          </span>
        </div>
      </div>

      <section className="panel course-config-selector" aria-label="Cursos creados">
        <div className="table-toolbar">
          <div>
            <p className="eyebrow">Cursos creados</p>
            <h2>Selecciona un curso</h2>
          </div>
          <span className="pill">{plural(courses.length, 'curso')}</span>
        </div>
        <div className="course-config-course-tabs" role="tablist" aria-label="Cursos">
          {courses.map((item) => {
            const level = item.educationLevel
              ? EDUCATION_LEVEL_SPECS[item.educationLevel]?.shortLabel
              : '';
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={course?.id === item.id}
                className={course?.id === item.id ? 'selected' : ''}
                onClick={() => setCourseId(item.id)}
              >
                <span>{item.code}</span>
                <small>
                  {level && item.gradeLevel
                    ? `${level}, ${item.gradeLevel}${item.section ? ` ${item.section}` : ''}`
                    : 'Ficha pendiente'}
                </small>
              </button>
            );
          })}
        </div>
      </section>

      {course && (
        <section className="panel course-academic-settings" aria-labelledby="course-academic-title">
          <header className="course-config-section-heading">
            <div>
              <p className="eyebrow">Ficha escolar de {course.code}</p>
              <h2 id="course-academic-title">{course.name}</h2>
              <p className="muted">
                Estos datos identifican el curso en el registro y en sus informes. No modifican
                estudiantes ni calificaciones existentes.
              </p>
            </div>
            <span className="pill">
              <UsersRound size={14} />{' '}
              {plural(
                course.students.filter((student) => student.active).length,
                'estudiante activo',
                'estudiantes activos',
              )}
            </span>
          </header>

          <form onSubmit={save} className="course-academic-form">
            <div className="form-grid">
              <label>
                Nivel y ciclo, MINERD
                <select
                  required
                  value={educationLevel}
                  onChange={(event) => {
                    const next = event.target.value as EducationLevelKey | '';
                    setEducationLevel(next);
                    const nextSpec = next ? EDUCATION_LEVEL_SPECS[next] : null;
                    if (nextSpec && !nextSpec.grades.includes(gradeLevel))
                      setGradeLevel(nextSpec.grades[0] ?? '');
                  }}
                >
                  <option value="">Selecciona nivel y ciclo</option>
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
                  required
                  disabled={!spec}
                  value={gradeLevel}
                  onChange={(event) => setGradeLevel(event.target.value)}
                >
                  <option value="">Selecciona grado</option>
                  {spec?.grades.map((grade) => (
                    <option key={grade} value={grade}>
                      {grade}
                    </option>
                  ))}
                </select>
                {spec && (
                  <small>{spec.shortLabel}; los grados disponibles dependen del ciclo.</small>
                )}
                {course.gradeLevel && !spec?.grades.includes(course.gradeLevel) && (
                  <small className="course-legacy-grade-note">
                    Grado anterior guardado: {course.gradeLevel}. Selecciona uno válido para el
                    nivel.
                  </small>
                )}
              </label>
              <label>
                Sección
                <input
                  value={section}
                  maxLength={20}
                  onChange={(event) => setSection(event.target.value.toUpperCase())}
                  placeholder="Ej.: A"
                />
              </label>
              <label>
                Asignatura o área
                <input
                  list="minerd-subjects-config-list"
                  value={subject}
                  maxLength={120}
                  onChange={(event) => setSubject(event.target.value)}
                  placeholder="Ej.: Matemática"
                />
                <datalist id="minerd-subjects-config-list">
                  {COMMON_MINERD_SUBJECTS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </datalist>
              </label>
              <label>
                Tanda del curso
                <select
                  value={shift}
                  onChange={(event) => setShift(event.target.value as SchoolShiftKey | '')}
                >
                  <option value="">Sin especificar</option>
                  {SCHOOL_SHIFT_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {SCHOOL_SHIFT_LABELS[key]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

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
            <div className="course-academic-actions">
              <small>
                Puedes cambiar el nivel, grado o asignatura en cualquier momento; es 100 %
                reversible y conserva estudiantes y notas.
              </small>
              <div className="toolbar">
                {dirty && (
                  <button
                    type="button"
                    className="button secondary"
                    disabled={saving}
                    onClick={resetForm}
                  >
                    <RotateCcw size={15} /> Restablecer
                  </button>
                )}
                <button
                  type="submit"
                  className="button primary"
                  disabled={saving || !educationLevel || !gradeIsValid}
                >
                  {saving ? (
                    'Guardando…'
                  ) : (
                    <>
                      <Save size={16} /> Guardar datos del curso
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        </section>
      )}
    </>
  );
}
