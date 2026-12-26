'use client';

import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Course } from '@/lib/model';
import type { ActivitySection, View } from './app-views';
import { Popup } from './modal';

interface Target {
  group: string;
  label: string;
  hint?: string;
  view: View;
  section?: ActivitySection;
}
const TARGETS: Target[] = [
  {
    group: 'Hub central',
    label: 'Inicio',
    hint: 'Clases de hoy y alertas vencidas',
    view: 'home',
  },
  {
    group: 'Planificación › Actividades',
    label: 'Mis actividades',
    hint: 'Crear actividad o examen',
    view: 'activities',
    section: 'all',
  },
  {
    group: 'Planificación › Actividades',
    label: 'Plantillas de criterios',
    hint: 'Criterios reutilizables para rúbricas',
    view: 'activities',
    section: 'criteria',
  },
  {
    group: 'Planificación por período',
    label: 'Secuencia didáctica',
    view: 'activities',
    section: 'sequence',
  },
  {
    group: 'Planificación por período',
    label: 'Indicadores de logro',
    view: 'activities',
    section: 'indicators',
  },
  {
    group: 'Planificación por período',
    label: 'Configurar períodos (P1–P4)',
    hint: 'Períodos, pesos y competencias específicas',
    view: 'settings',
  },
  {
    group: 'Registro › Asistencia',
    label: 'Asistencia › Registro diario',
    view: 'attendance',
  },
  {
    group: 'Registro › Asistencia',
    label: 'Asistencia › Registro oficial mensual',
    view: 'attendance-summary',
  },
  {
    group: 'Registro › Asistencia',
    label: 'Asistencia › Resumen semanal',
    view: 'attendance-weekly',
  },
  {
    group: 'Registro › Calificaciones',
    label: 'Calificar',
    hint: 'Captura rápida de notas',
    view: 'grades',
  },
  {
    group: 'Registro › Calificaciones',
    label: 'Libro de calificaciones',
    hint: 'Consolidado y exportar Excel (CSV)',
    view: 'general',
  },
  {
    group: 'Registro › Calificaciones',
    label: 'Recuperación y cierre anual',
    hint: 'RP1–RP4, CF, Completivo y Extraordinario',
    view: 'recovery',
  },
  { group: 'Cursos y Estudiantes', label: 'Administrar cursos', view: 'courses' },
  { group: 'Cursos y Estudiantes', label: 'Configurar cursos', view: 'course-config' },
  {
    group: 'Cursos y Estudiantes',
    label: 'Ajustes avanzados de cursos',
    hint: 'Años escolares, cierres, actas y entrega a otro docente',
    view: 'course-advanced',
  },
  {
    group: 'Cursos y Estudiantes',
    label: 'Estudiantes › Lista general',
    view: 'students-general',
  },
  { group: 'Docente', label: 'Perfil docente', view: 'teacher-profile' },
  { group: 'Docente', label: 'Mi jornada (horario)', view: 'timetable' },
  { group: 'Informes', label: 'Informe por estudiante', view: 'reports' },
  { group: 'Informes', label: 'Reporte a Dirección', view: 'executive-report' },
  { group: 'Herramientas', label: 'Historial y respaldo', view: 'history' },
  { group: 'Herramientas', label: 'Configuración', view: 'preferences' },
  { group: 'Informes', label: 'Estadísticas', view: 'statistics' },
  { group: 'Informes', label: 'Observaciones', view: 'observations' },
  { group: 'Informes', label: 'Comunicación con familias', view: 'family-messages' },
  { group: 'Planificación', label: 'Calendario', view: 'calendar' },
  { group: 'Planificación', label: 'Biblioteca de recursos', view: 'resources' },
  { group: 'Actividades', label: 'Tablero y entregas', view: 'activity-board' },
  { group: 'Asistencia', label: 'Participación en tarjetas', view: 'participation' },
  { group: 'Herramientas', label: 'Importación de datos', view: 'imports' },
];

/** Botón «Ir rápido…» y su ventana, que también se abre con Ctrl+K. */
export default function QuickJump({
  courses,
  onOpen,
  onSelectCourse,
}: {
  courses: Course[];
  onOpen: (view: View, section?: ActivitySection) => void;
  onSelectCourse: (courseId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return (
    <>
      <button
        type="button"
        className="quick-jump-trigger"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        title="Salto rápido a cualquier módulo o curso (Ctrl+K)"
      >
        <Search size={14} />
        <span>Ir rápido…</span>
        <kbd>Ctrl+K</kbd>
      </button>
      {open && (
        <QuickJumpDialog
          close={() => setOpen(false)}
          items={[
            ...TARGETS.map(({ view, section, ...item }) => ({
              ...item,
              id: section ? `${view}:${section}` : view,
              run: () => onOpen(view, section),
            })),
            ...courses.map((course) => ({
              id: `course:${course.id}`,
              group: 'Cambiar a curso',
              label: `${course.code}, ${course.name}`,
              hint: `${course.students.length} ${course.students.length === 1 ? 'estudiante' : 'estudiantes'}`,
              run: () => onSelectCourse(course.id),
            })),
          ]}
        />
      )}
    </>
  );
}

function QuickJumpDialog({
  items,
  close,
}: {
  items: { id: string; group: string; label: string; hint?: string; run: () => void }[];
  close: () => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const found = needle
    ? items.filter((item) =>
        `${item.label} ${item.group} ${item.hint ?? ''}`.toLowerCase().includes(needle),
      )
    : items;
  const choose = (run: () => void) => {
    close();
    run();
  };
  return (
    <Popup className="quick-jump-modal" label="Salto rápido a módulos y cursos" close={close}>
      <div className="quick-jump-head">
        <Search size={16} />
        <input
          type="text"
          className="quick-jump-input"
          aria-label="Buscar un módulo o un curso"
          placeholder="Ir a un módulo o curso… (ej. Calificar, Examen, Recuperación, 2.º A)"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && found[0]) {
              event.preventDefault();
              choose(found[0].run);
            }
          }}
        />
        <button
          type="button"
          className="icon-button"
          aria-label="Cerrar salto rápido"
          onClick={close}
        >
          <X size={16} />
        </button>
      </div>
      <div className="quick-jump-list">
        {found.map((item) => (
          <button
            key={item.id}
            type="button"
            className="quick-jump-item"
            onClick={() => choose(item.run)}
          >
            <div>
              <strong>{item.label}</strong>
              {item.hint && <small>{item.hint}</small>}
            </div>
            <span className="quick-jump-group">{item.group}</span>
          </button>
        ))}
        {!found.length && (
          <p className="muted quick-jump-empty" role="status">
            No hay módulos o cursos que coincidan con «{query}».
          </p>
        )}
      </div>
    </Popup>
  );
}
