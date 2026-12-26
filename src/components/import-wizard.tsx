'use client';
import { yearUrl } from '@/lib/client';

import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarCheck2,
  Check,
  ClipboardList,
  Download,
  ListChecks,
  ListOrdered,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import type { Course } from '@/lib/model';
import { AttendanceWorkbookImportPanel } from './attendance-workbook-import';
import { GradebookWorkbookImportPanel } from './gradebook-workbook-import';
import { RosterWorkbookImportPanel } from './students';

type ImportKind = 'roster' | 'attendance' | 'gradebook' | 'criteria' | 'sequence';
const KINDS: {
  id: ImportKind;
  label: string;
  detail: string;
  icon: LucideIcon;
  requirements: string[];
}[] = [
  {
    id: 'roster',
    label: 'Lista de estudiantes',
    detail: 'Números y nombres desde el Excel del curso',
    icon: UsersRound,
    requirements: [
      'Libro de Excel (.xlsx) con una hoja por curso.',
      'Una fila por estudiante con número y nombre completo.',
      'Antes de guardar verás quién se agrega y quién ya estaba.',
    ],
  },
  {
    id: 'attendance',
    label: 'Asistencia del registro oficial',
    detail: 'Marcas P, A, T, E y R del registro en Excel',
    icon: CalendarCheck2,
    requirements: [
      'El registro oficial de asistencia en Excel (.xlsx).',
      'Los estudiantes del archivo deben estar en la lista del curso.',
      'Se muestran las fechas y marcas antes de cargarlas.',
    ],
  },
  {
    id: 'gradebook',
    label: 'Calificaciones del libro en Excel',
    detail: 'Notas de actividades y recuperaciones desde el Libro (.xlsx)',
    icon: ClipboardList,
    requirements: [
      'El Libro de calificaciones (.xlsx) descargado del curso, incluso re-guardado en Excel.',
      'Respeta períodos cerrados, cursos archivados y preserva comentarios previos.',
      'Muestra cada celda modificada antes de aplicar los cambios.',
    ],
  },
  {
    id: 'criteria',
    label: 'Criterios de evaluación',
    detail: 'Plantillas de rúbrica desde una tabla',
    icon: ListChecks,
    requirements: [
      'Se importan desde Actividades › Plantillas de criterios.',
      'Pega la tabla con criterio, niveles y puntos.',
    ],
  },
  {
    id: 'sequence',
    label: 'Secuencia didáctica',
    detail: 'Actividades planificadas del período',
    icon: ListOrdered,
    requirements: [
      'Se importa desde Planificación › Secuencia didáctica.',
      'Pega o sube la secuencia con fechas y actividades.',
    ],
  },
];
const STEPS = ['Tipo de datos', 'Archivo y revisión', 'Listo'];

export default function ImportWizard({
  courses,
  onChange,
  onOpenCriteria,
  onOpenSequence,
  onOpenExports,
}: {
  courses: Course[];
  onChange: () => void;
  onOpenCriteria: () => void;
  onOpenSequence: () => void;
  onOpenExports: () => void;
}) {
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<ImportKind>('roster');
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const selected = KINDS.find((item) => item.id === kind)!;
  const course = courses.find((item) => item.id === courseId) ?? courses[0];
  const external = kind === 'criteria' || kind === 'sequence';

  return (
    <div className="import-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Importación de datos</h1>
          <p className="muted">
            Carga listas y registros desde Excel en tres pasos. Siempre verás una revisión antes de
            guardar.
          </p>
        </div>
      </div>

      <div className="import-layout">
        <section className="panel import-main" aria-label="Asistente de importación">
          <ol className="import-steps">
            {STEPS.map((label, index) => (
              <li
                key={label}
                className={index < step ? 'done' : index === step ? 'current' : undefined}
                aria-current={index === step ? 'step' : undefined}
              >
                <span aria-hidden="true">{index < step ? <Check size={14} /> : index + 1}</span>
                {label}
              </li>
            ))}
          </ol>

          {step === 0 && (
            <fieldset className="preferences-group">
              <legend>¿Qué quieres importar?</legend>
              <div className="import-kinds">
                {KINDS.map((item) => (
                  <label key={item.id} className="preferences-option">
                    <input
                      type="radio"
                      name="import-kind"
                      checked={kind === item.id}
                      onChange={() => setKind(item.id)}
                    />
                    <span className="preferences-option-title">
                      <item.icon size={16} aria-hidden="true" /> {item.label}
                    </span>
                    <small>{item.detail}</small>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {step === 1 && (
            <div className="import-step-body">
              <h2>{selected.label}</h2>
              {kind === 'roster' && (
                <RosterWorkbookImportPanel courses={courses} onChange={onChange} />
              )}
              {kind === 'attendance' && course && (
                <>
                  <label className="import-course">
                    Curso
                    <select value={course.id} onChange={(event) => setCourseId(event.target.value)}>
                      {courses.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.code}, {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <AttendanceWorkbookImportPanel
                    key={course.id}
                    course={course}
                    courses={courses}
                    onChange={onChange}
                  />
                </>
              )}
              {kind === 'gradebook' && course && (
                <>
                  <label className="import-course">
                    Curso
                    <select value={course.id} onChange={(event) => setCourseId(event.target.value)}>
                      {courses.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.code}, {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <GradebookWorkbookImportPanel
                    key={course.id}
                    course={course}
                    onChange={onChange}
                  />
                </>
              )}
              {external && (
                <div className="import-external">
                  <p>
                    {kind === 'criteria'
                      ? 'Los criterios se importan en la pantalla de plantillas, donde puedes revisarlos nivel por nivel.'
                      : 'La secuencia se importa en Planificación, junto a las fechas del período.'}
                  </p>
                  <button
                    type="button"
                    className="button primary"
                    onClick={kind === 'criteria' ? onOpenCriteria : onOpenSequence}
                  >
                    Ir al importador <ArrowRight size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="import-step-body import-done">
              <span className="screen-kpi-icon" aria-hidden="true">
                <Check size={20} />
              </span>
              <h2>Importación terminada</h2>
              <p className="muted">
                Si confirmaste la carga en el paso anterior, los datos ya están guardados en tu
                registro. Puedes importar otro archivo o revisar lo cargado en su pantalla.
              </p>
              <button type="button" className="button secondary" onClick={() => setStep(0)}>
                Importar otro archivo
              </button>
            </div>
          )}

          <div className="import-nav">
            <button
              type="button"
              className="button secondary"
              disabled={step === 0}
              onClick={() => setStep(step - 1)}
            >
              <ArrowLeft size={16} aria-hidden="true" /> Atrás
            </button>
            {step < 2 && (
              <button type="button" className="button primary" onClick={() => setStep(step + 1)}>
                {step === 0 ? 'Siguiente: elegir archivo' : 'Terminar'}{' '}
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        </section>

        <aside className="import-side">
          <section className="panel calendar-side-card" aria-labelledby="import-req">
            <h2 id="import-req">Requisitos del archivo</h2>
            <ul className="import-req">
              {selected.requirements.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
          <section className="panel calendar-side-card" aria-labelledby="import-export">
            <h2 id="import-export">Exportación rápida</h2>
            <a className="button secondary" href={yearUrl('/api/registro?action=export')} download>
              <Download size={16} aria-hidden="true" /> Respaldo completo
            </a>
            <button type="button" className="button secondary" onClick={onOpenExports}>
              Ver todas las descargas
            </button>
          </section>
        </aside>
      </div>
    </div>
  );
}
