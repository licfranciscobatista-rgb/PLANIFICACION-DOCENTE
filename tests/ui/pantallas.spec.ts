import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Recorre cada pantalla de la demo: guarda una captura para detectar cambios visuales
// y revisa la accesibilidad (WCAG 2.2 AA) en el tema oscuro y en el claro.

type Pantalla = {
  archivo: string;
  boton: string | RegExp;
  grupo?: string;
  /** Paso extra dentro de la pantalla, por ejemplo abrir un perfil desde una lista. */
  despues?: (page: Page) => Promise<void>;
};

const PANTALLAS: Pantalla[] = [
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

const NORMAS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function abrirApp(page: Page, errores: string[]) {
  page.on('pageerror', (error) => errores.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errores.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400)
      errores.push(
        `HTTP ${response.status()} ${decodeURIComponent(new URL(response.url()).search)}`,
      );
  });
  await page.clock.setFixedTime(new Date('2026-11-18T10:00:00-04:00'));
  await page.addInitScript(() => {
    try {
      localStorage.setItem('registro-docente-theme', 'dark');
    } catch {
      /* sin almacenamiento */
    }
  });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Secciones del registro' })).toBeVisible();
  // Sin transiciones: el cambio de tema se aplica al instante y axe mide los colores finales.
  await page.addStyleTag({
    content: '*,*::before,*::after{transition:none!important;animation:none!important}',
  });
  await esperarContenido(page);
}

async function esperarContenido(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.loading-state, [class*="skeleton"], [aria-busy="true"]')).toHaveCount(
    0,
    { timeout: 30_000 },
  );
}

async function irA(page: Page, pantalla: Pantalla): Promise<boolean> {
  const menu = page.getByRole('navigation', { name: 'Secciones del registro' });
  if (pantalla.grupo) {
    const grupo = menu.getByRole('button', { name: pantalla.grupo, exact: true });
    if ((await grupo.getAttribute('aria-expanded')) !== 'true') await grupo.click();
  }
  const boton =
    typeof pantalla.boton === 'string'
      ? menu.getByRole('button', { name: pantalla.boton, exact: true })
      : menu.getByRole('button', { name: pantalla.boton });
  if (await boton.isDisabled()) return false;
  await boton.click();
  await esperarContenido(page);
  if (pantalla.despues) {
    await pantalla.despues(page);
    await esperarContenido(page);
  }
  return true;
}

async function revisarAccesibilidad(page: Page) {
  const resultado = await new AxeBuilder({ page }).withTags(NORMAS).analyze();
  return resultado.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help} · ${v.nodes.length} elemento(s) · ${v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(' '))
        .join(' | ')}`,
  );
}

for (const pantalla of PANTALLAS) {
  test(pantalla.archivo, async ({ page }) => {
    const errores: string[] = [];
    await abrirApp(page, errores);
    const abierta = await irA(page, pantalla);
    test.skip(!abierta, 'La opción está desactivada en una base nueva.');

    await expect(page).toHaveScreenshot(`${pantalla.archivo}.png`, { fullPage: true });
    expect.soft(await revisarAccesibilidad(page), 'accesibilidad · tema oscuro').toEqual([]);

    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    expect.soft(await revisarAccesibilidad(page), 'accesibilidad · tema claro').toEqual([]);

    expect(errores, 'errores en la consola').toEqual([]);
  });
}
