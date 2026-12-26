/** Las pantallas de la aplicación, su nombre y el grupo del menú al que pertenecen. */
export const VIEW_LABELS = {
  home: 'Inicio',
  general: 'Libro de calificaciones',
  courses: 'Cursos',
  'course-config': 'Configurar cursos',
  'course-advanced': 'Ajustes avanzados de cursos',
  timetable: 'Mi jornada',
  'teacher-profile': 'Perfil docente',
  'students-general': 'Lista general',
  'student-profile': 'Perfil del estudiante',
  attendance: 'Registro diario',
  behavior: 'Registro diario',
  'attendance-summary': 'Registro oficial mensual',
  'attendance-weekly': 'Resumen semanal',
  grades: 'Calificar, actividad preparada',
  'quick-grades': 'Calificar, captura directa',
  recovery: 'Recuperación y cierre anual',
  activities: 'Actividades',
  students: 'Lista del curso',
  reports: 'Informe por estudiante',
  'executive-report': 'Reporte final a Dirección',
  history: 'Historial y respaldo',
  settings: 'Plan de evaluación',
  account: 'Cuenta',
  preferences: 'Configuración',
  statistics: 'Estadísticas',
  calendar: 'Calendario',
  'activity-board': 'Tablero de actividades',
  observations: 'Observaciones',
  'family-messages': 'Comunicación con familias',
  resources: 'Biblioteca de recursos',
  imports: 'Importación de datos',
  participation: 'Participación en tarjetas',
  accounts: 'Cuentas y pagos',
} as const;
export type View = keyof typeof VIEW_LABELS;
export type ActivitySection = 'all' | 'criteria' | 'indicators' | 'sequence';

export const NAV_GROUP_VIEWS = {
  courses: ['courses', 'course-config', 'course-advanced'],
  students: ['students-general', 'students', 'student-profile'],
  teacher: ['teacher-profile', 'timetable'],
  activities: ['activity-board'],
  planning: ['settings', 'calendar', 'resources'],
  attendance: ['attendance', 'attendance-summary', 'attendance-weekly', 'participation'],
  grades: ['grades', 'quick-grades', 'general', 'recovery'],
} as const satisfies Record<string, readonly View[]>;
export type NavGroup = keyof typeof NAV_GROUP_VIEWS;

/** «Actividades» se reparte entre dos grupos: preparar actividades y planificar el período. */
export function navGroupOf(view: View, section: ActivitySection): NavGroup | null {
  if (view === 'activities')
    return section === 'sequence' || section === 'indicators' ? 'planning' : 'activities';
  const groups = Object.entries(NAV_GROUP_VIEWS) as [NavGroup, readonly View[]][];
  return groups.find(([, views]) => views.includes(view))?.[0] ?? null;
}

export function breadcrumbLabel(view: View, section: ActivitySection): string {
  if (view === 'activities')
    return {
      sequence: 'Planificación por período › Secuencia',
      indicators: 'Planificación por período › Indicadores',
      criteria: 'Actividades › Plantillas de criterios',
      all: 'Mis actividades',
    }[section];
  if (view === 'settings') return 'Planificación por período › Configurar períodos (P1–P4)';
  return VIEW_LABELS[view];
}
