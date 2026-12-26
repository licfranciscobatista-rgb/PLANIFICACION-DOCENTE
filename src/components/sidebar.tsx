'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import {
  Activity as ActivityIcon,
  BadgeCheck,
  BookOpenCheck,
  CalendarCheck2,
  ChartColumn,
  ChartNoAxesCombined,
  ChevronDown,
  ClipboardList,
  FileUp,
  GraduationCap,
  History,
  House,
  LogOut,
  MessagesSquare,
  NotebookPen,
  Settings,
  ShieldCheck,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { navGroupOf, type ActivitySection, type NavGroup, type View } from './app-views';

interface Entry {
  label: string;
  icon?: LucideIcon;
  view: View;
  /** Solo en «Actividades», que abre una de sus secciones. */
  section?: ActivitySection;
}
interface Group {
  id: NavGroup;
  label: string;
  icon: LucideIcon;
  /** Paso del recorrido inicial, si lo tiene. */
  phase?: string;
  entries: Entry[];
}

const COURSES: Group[] = [
  {
    id: 'courses',
    label: 'Cursos',
    icon: UsersRound,
    phase: '01',
    entries: [
      { label: 'Administrar cursos', view: 'courses' },
      { label: 'Configurar cursos', view: 'course-config' },
      { label: 'Ajustes avanzados', view: 'course-advanced' },
    ],
  },
  {
    id: 'students',
    label: 'Estudiantes',
    icon: UsersRound,
    entries: [{ label: 'Lista general', view: 'students-general' }],
  },
  {
    id: 'teacher',
    label: 'Docente',
    icon: UserRound,
    entries: [
      { label: 'Perfil docente', view: 'teacher-profile' },
      { label: 'Mi jornada', view: 'timetable' },
    ],
  },
];
const PLANNING: Group[] = [
  {
    id: 'activities',
    label: 'Actividades',
    icon: BookOpenCheck,
    phase: '02',
    entries: [
      { label: 'Mis actividades', view: 'activities', section: 'all' },
      { label: 'Tablero y entregas', view: 'activity-board' },
      { label: 'Plantillas de criterios', view: 'activities', section: 'criteria' },
    ],
  },
  {
    id: 'planning',
    label: 'Planificación por período',
    icon: CalendarCheck2,
    entries: [
      { label: 'Secuencia didáctica', view: 'activities', section: 'sequence' },
      { label: 'Indicadores de logro', view: 'activities', section: 'indicators' },
      { label: 'Configurar períodos (P1–P4)', view: 'settings' },
      { label: 'Calendario', view: 'calendar' },
      { label: 'Biblioteca de recursos', view: 'resources' },
    ],
  },
];
const REGISTER: Group[] = [
  {
    id: 'attendance',
    label: 'Asistencia',
    icon: CalendarCheck2,
    entries: [
      { label: 'Registro diario', view: 'attendance' },
      { label: 'Registro oficial mensual', view: 'attendance-summary' },
      { label: 'Resumen semanal', view: 'attendance-weekly' },
      { label: 'Participación en tarjetas', view: 'participation' },
    ],
  },
  {
    id: 'grades',
    label: 'Calificaciones',
    icon: ClipboardList,
    entries: [
      { label: 'Calificar', view: 'grades' },
      { label: 'Libro de calificaciones', view: 'general' },
      { label: 'Recuperación y cierre anual', view: 'recovery' },
    ],
  },
];
const HOME: Entry = { label: 'Inicio', view: 'home', icon: House };
const REPORTS: Entry[] = [
  { label: 'Informe por estudiante', view: 'reports', icon: ChartNoAxesCombined },
  {
    label: 'Reporte a Dirección',
    view: 'executive-report',
    icon: ShieldCheck,
  },
  { label: 'Estadísticas', view: 'statistics', icon: ChartColumn },
  { label: 'Observaciones', view: 'observations', icon: NotebookPen },
  { label: 'Comunicación con familias', view: 'family-messages', icon: MessagesSquare },
];
const TOOLS: Entry[] = [
  { label: 'Historial y respaldo', view: 'history', icon: History },
  { label: 'Configuración', view: 'preferences', icon: Settings },
  { label: 'Importación de datos', view: 'imports', icon: FileUp },
];
const ACCOUNTS: Entry = { label: 'Cuentas y pagos', view: 'accounts', icon: BadgeCheck };

/** En el teléfono los grupos se abren como una ventana flotante junto a la barra. */
const COMPACT = '(max-width: 800px)';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase() || 'D';

export default function Sidebar({
  view,
  section,
  usesRubrics,
  isAdmin,
  demo,
  teacherName,
  onOpen,
  onSignOut,
}: {
  view: View;
  section: ActivitySection;
  usesRubrics: boolean;
  isAdmin: boolean;
  demo: boolean;
  teacherName: string;
  onOpen: (view: View, section?: ActivitySection) => void;
  onSignOut: () => void;
}) {
  const [openGroup, setOpenGroup] = useState<NavGroup | null>(() => navGroupOf(view, section));
  const [popoverTop, setPopoverTop] = useState(120);
  const settle = (target: View, targetSection: ActivitySection) =>
    setOpenGroup(window.matchMedia(COMPACT).matches ? null : navGroupOf(target, targetSection));
  useEffect(() => settle(view, section), [view, section]);
  useEffect(() => {
    const query = window.matchMedia(COMPACT);
    const collapse = () => {
      if (query.matches) setOpenGroup(null);
    };
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest('.sidebar nav')) collapse();
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !query.matches) return;
      const trigger = document.querySelector<HTMLButtonElement>(
        '.nav-group-button[aria-expanded="true"]',
      );
      if (trigger) {
        collapse();
        trigger.focus();
      }
    };
    query.addEventListener('change', collapse);
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      query.removeEventListener('change', collapse);
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, []);

  function open({ view: target, section: targetSection }: Entry) {
    settle(target, targetSection ?? section);
    onOpen(target, targetSection);
  }
  function toggle(group: NavGroup, trigger: HTMLButtonElement) {
    if (window.matchMedia(COMPACT).matches) {
      const buttonTop = trigger.getBoundingClientRect().top;
      setPopoverTop(Math.max(8, Math.min(buttonTop, window.innerHeight - 110)));
    }
    setOpenGroup(openGroup === group ? null : group);
  }
  const isCurrent = (entry: Entry) =>
    entry.section
      ? view === 'activities' && section === entry.section
      : view === entry.view || (entry.view === 'grades' && view === 'quick-grades');

  const link = (entry: Entry) => {
    const Icon = entry.icon!;
    const current = view === entry.view;
    return (
      <button
        key={entry.view}
        type="button"
        aria-label={entry.label}
        title={entry.label}
        className={'nav-item' + (current ? ' active' : '')}
        onClick={() => open(entry)}
      >
        <Icon size={19} />
        <span>{entry.label}</span>
        {current && <span className="active-dot" />}
      </button>
    );
  };
  const group = ({ id, label, icon: Icon, phase, entries }: Group) => {
    const expanded = openGroup === id;
    return (
      <div className="nav-group" key={id}>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={
            'nav-item nav-group-button' + (navGroupOf(view, section) === id ? ' active' : '')
          }
          aria-expanded={expanded}
          aria-controls={`${id}-nav-submenu`}
          onClick={(event) => toggle(id, event.currentTarget)}
        >
          <Icon size={19} />
          <span>{label}</span>
          {phase && <small className="nav-phase" aria-hidden="true" data-phase={phase}></small>}
          <ChevronDown size={15} className={expanded ? 'nav-chevron open' : 'nav-chevron'} />
        </button>
        {expanded && (
          <div
            id={`${id}-nav-submenu`}
            className="nav-submenu"
            style={{ '--nav-popover-top': `${popoverTop}px` } as CSSProperties}
          >
            {entries
              .filter((entry) => entry.section !== 'criteria' || usesRubrics)
              .map((entry) => (
                <button
                  key={entry.label}
                  type="button"
                  aria-current={isCurrent(entry) ? 'page' : undefined}
                  className={'nav-subitem' + (isCurrent(entry) ? ' active' : '')}
                  onClick={() => open(entry)}
                >
                  {entry.label}
                </button>
              ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <button
        type="button"
        className="brand brand-button"
        title="Ir a Inicio"
        onClick={() => open(HOME)}
      >
        <span className="brand-icon" aria-hidden="true">
          <GraduationCap size={25} />
        </span>
        <span>
          Registro <span className="brand-light">docente</span>
        </span>
        <span className="sr-only">Ir a Inicio</span>
      </button>
      <div className="sidebar-section-label">Menú principal</div>
      <nav aria-label="Secciones del registro">
        {link(HOME)}
        <div className="nav-divider-label nav-workflow-label">Cursos y estudiantes</div>
        {COURSES.map(group)}
        <div className="nav-divider-label">Planificación</div>
        {PLANNING.map(group)}
        <div className="nav-divider-label">Registro</div>
        {REGISTER.map(group)}
        <div className="nav-divider-label">Informes</div>
        {REPORTS.map(link)}
        <div className="nav-divider-label">Herramientas</div>
        {TOOLS.map(link)}
        {isAdmin && link(ACCOUNTS)}
      </nav>
      <div className="sidebar-bottom">
        <div className="subject-icon">
          <ActivityIcon size={19} />
        </div>
        <div>
          <strong>Registro docente</strong>
          <small>Espacio privado</small>
        </div>
      </div>
      <div className="teacher">
        <button
          type="button"
          className={'teacher-account' + (view === 'account' ? ' active' : '')}
          onClick={() => open({ label: 'Cuenta', view: 'account' })}
          disabled={demo}
          aria-current={view === 'account' ? 'page' : undefined}
          title={
            demo ? 'La cuenta no está disponible en la vista de prueba' : 'Cuenta y contraseña'
          }
        >
          <span className="avatar" aria-hidden="true">
            {initials(teacherName)}
          </span>
          <span className="teacher-account-text">
            <strong>{teacherName}</strong>
            <small>Cuenta del docente</small>
          </span>
        </button>
        {!demo && (
          <button
            type="button"
            aria-label="Cerrar sesión"
            title="Cerrar sesión"
            className="icon-button"
            onClick={onSignOut}
          >
            <LogOut size={17} />
          </button>
        )}
      </div>
    </aside>
  );
}
