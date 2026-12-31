import { expect, type Page } from '@playwright/test';
import { esperarContenido, ir } from './apoyo';

export type Pantalla = {
  archivo: string;
  boton: string | RegExp;
  grupo?: string;
  /** Paso extra dentro de la pantalla, por ejemplo abrir un perfil desde una lista. */
  despues?: (page: Page) => Promise<void>;
};

export const PANTALLAS: Pantalla[] = [
  { archivo: 'inicio', boton: 'Inicio' },
  { archivo: 'cursos-administrar', grupo: 'Cursos', boton: 'Administrar cursos' },
  { archivo: 'cursos-configurar', grupo: 'Cursos', boton: 'Configurar cursos' },
  { archivo: 'estudiantes-lista', grupo: 'Estudiantes', boton: 'Lista general' },
  {
    archivo: 'estudiantes-curso',
    grupo: 'Estudiantes',
    boton: 'Lista general',
    despues: async (page) => {
      await page
        .getByRole('button', { name: /^Abrir / })
        .first()
        .click();
      await expect(page.locator('.student-profile-chip').first()).toBeVisible();
    },
  },
  {
    archivo: 'perfil-estudiante',
    grupo: 'Estudiantes',
    boton: 'Lista general',
    despues: async (page) => {
      await page.locator('.student-profile-link').first().click();
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    },
  },
  { archivo: 'perfil-docente', grupo: 'Docente', boton: 'Perfil docente' },
  { archivo: 'mi-jornada', grupo: 'Docente', boton: 'Mi jornada' },
  {
    archivo: 'actividades-secuencia',
    grupo: 'Planificación por período',
    boton: 'Secuencia didáctica',
  },
  {
    archivo: 'actividades-indicadores',
    grupo: 'Planificación por período',
    boton: 'Indicadores de logro',
  },
  { archivo: 'actividades-periodos', grupo: 'Actividades', boton: 'Mis actividades' },
  { archivo: 'actividades-plantillas', grupo: 'Actividades', boton: 'Plantillas de criterios' },
  { archivo: 'asistencia-diaria', grupo: 'Asistencia', boton: 'Registro diario' },
  { archivo: 'asistencia-mensual', grupo: 'Asistencia', boton: 'Registro oficial mensual' },
  { archivo: 'asistencia-semanal', grupo: 'Asistencia', boton: 'Resumen semanal' },
  { archivo: 'calificaciones-calificar', grupo: 'Calificaciones', boton: 'Calificar' },
  { archivo: 'calificaciones-libro', grupo: 'Calificaciones', boton: 'Libro de calificaciones' },
  { archivo: 'informe-estudiante', boton: 'Informe por estudiante' },
  { archivo: 'historial-respaldo', boton: 'Historial y respaldo' },
  { archivo: 'configuracion', boton: 'Configuración' },
  {
    archivo: 'plan-evaluacion',
    grupo: 'Planificación por período',
    boton: 'Configurar períodos (P1–P4)',
  },
];

/** Las demás opciones del menú. Se revisa su accesibilidad, pero no tienen captura de referencia. */
export const PANTALLAS_SIN_CAPTURA: Pantalla[] = [
  { archivo: 'cursos-avanzados', grupo: 'Cursos', boton: 'Ajustes avanzados' },
  { archivo: 'calendario', grupo: 'Planificación por período', boton: 'Calendario' },
  { archivo: 'recursos', grupo: 'Planificación por período', boton: 'Biblioteca de recursos' },
  { archivo: 'tablero', grupo: 'Actividades', boton: 'Tablero y entregas' },
  { archivo: 'tarjetas', grupo: 'Asistencia', boton: 'Participación en tarjetas' },
  { archivo: 'recuperacion', grupo: 'Calificaciones', boton: 'Recuperación y cierre anual' },
  { archivo: 'direccion', boton: /^Reporte (final )?a Dirección$/ },
  { archivo: 'estadisticas', boton: 'Estadísticas' },
  { archivo: 'observaciones', boton: 'Observaciones' },
  { archivo: 'familias', boton: 'Comunicación con familias' },
  { archivo: 'importacion', boton: 'Importación de datos' },
];

export async function irAPantalla(page: Page, pantalla: Pantalla): Promise<boolean> {
  if (!(await ir(page, pantalla.grupo, pantalla.boton))) return false;
  if (pantalla.despues) {
    await pantalla.despues(page);
    await esperarContenido(page);
  }
  return true;
}
