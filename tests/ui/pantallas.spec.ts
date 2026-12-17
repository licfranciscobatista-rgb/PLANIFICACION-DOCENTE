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
  { archivo: 'actividades-secuencia', grupo: 'Actividades', boton: 'Secuencia y revisión' },
  { archivo: 'actividades-indicadores', grupo: 'Actividades', boton: 'Indicadores de logro' },
  { archivo: 'actividades-periodos', grupo: 'Actividades', boton: /^Períodos/ },
  { archivo: 'actividades-plantillas', grupo: 'Actividades', boton: 'Plantillas opcionales' },
  { archivo: 'asistencia-diaria', grupo: 'Asistencia', boton: 'Registro diario' },
  { archivo: 'asistencia-mensual', grupo: 'Asistencia', boton: 'Registro oficial mensual' },
  { archivo: 'asistencia-semanal', grupo: 'Asistencia', boton: 'Resumen semanal' },
  { archivo: 'calificaciones-calificar', grupo: 'Calificaciones', boton: 'Calificar' },
  { archivo: 'calificaciones-libro', grupo: 'Calificaciones', boton: 'Libro de calificaciones' },
  { archivo: 'informe-estudiante', boton: 'Informe por estudiante' },
  { archivo: 'historial-respaldo', boton: 'Historial y respaldo' },
  { archivo: 'plan-evaluacion', grupo: 'Calificaciones', boton: 'Plan de evaluación' },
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

test('flujo diario: historial, sesión futura y asistencia antes de valorar', async ({ page }) => {
  const errores: string[] = [];
  await abrirApp(page, errores);

  const abierta = await irA(page, {
    archivo: 'asistencia-diaria',
    grupo: 'Asistencia',
    boton: 'Registro diario',
  });
  test.skip(!abierta, 'El registro diario está desactivado.');
  await expect
    .poll(() => page.evaluate(() => new URL(location.href).searchParams.get('view')))
    .toBe('attendance');

  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Tu clase comienza aquí.' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => new URL(location.href).searchParams.get('view')))
    .toBeNull();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Registro de la clase' })).toBeVisible();

  const courseLabel = await page.locator('.section-heading .eyebrow').innerText();
  const courseCode = courseLabel.split('·').at(-1)?.trim();
  expect(courseCode).toBeTruthy();

  const date = page.locator('input[type="date"]');
  await date.fill('2026-11-19');
  await expect(page.locator('.notice')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Todos presentes' })).toBeDisabled();
  await page.getByRole('tab', { name: /2 · Participación y comportamiento/ }).click();
  await expect(page.getByRole('spinbutton', { name: /Participación/ }).first()).toBeDisabled();

  await date.fill('2026-11-18');
  const changeBlock = page.getByRole('button', { name: 'Cambiar', exact: true });
  if (await changeBlock.isVisible()) await changeBlock.click();
  const block = page.getByRole('combobox', { name: `Bloque de ${courseCode}` });
  await block.selectOption('3');

  await page.getByRole('tab', { name: /1 · Asistencia/ }).click();
  await expect(page.getByRole('button', { name: 'Revisar y confirmar' })).toBeDisabled();
  await page.getByRole('button', { name: 'Todos presentes' }).click();
  await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await page.getByRole('button', { name: 'Confirmar asistencia' }).click();
  await expect(page.getByText(/^Asistencia confirmada ·/)).toBeVisible();

  await page.getByRole('tab', { name: /2 · Participación y comportamiento/ }).click();
  const participation = page.getByRole('spinbutton', { name: /Participación/ }).first();
  await expect(participation).toBeEnabled();
  const studentName = (await participation.getAttribute('aria-label'))?.replace(
    'Participación ',
    '',
  );
  expect(studentName).toBeTruthy();
  await participation.fill('8');
  await page.getByRole('spinbutton', { name: `Comportamiento ${studentName}` }).fill('9');
  await page.getByRole('spinbutton', { name: `Disciplina ${studentName}` }).fill('10');
  await expect(page.getByText('Guardado en la cuenta')).toBeVisible();

  expect(errores, 'errores en la consola').toEqual([]);
});

test('la selección de curso se conserva en las pantallas de trabajo y configuración', async ({
  page,
}) => {
  const errores: string[] = [];
  await abrirApp(page, errores);

  const abierta = await irA(page, {
    archivo: 'asistencia-diaria',
    grupo: 'Asistencia',
    boton: 'Registro diario',
  });
  test.skip(!abierta, 'El registro diario está desactivado.');

  const selector = page.getByRole('combobox', { name: 'Seleccionar curso' });
  const options = await selector.locator('option').evaluateAll((nodes) =>
    nodes.map((node) => ({
      value: (node as HTMLOptionElement).value,
      label: node.textContent?.trim() ?? '',
    })),
  );
  const selectedCourseId = await selector.inputValue();
  const nextCourse = options.find((option) => option.value !== selectedCourseId);
  test.skip(!nextCourse, 'La demo debe incluir más de un curso.');

  await selector.selectOption(nextCourse!.value);
  await expect
    .poll(() => page.evaluate(() => new URL(location.href).searchParams.get('course')))
    .toBe(nextCourse!.value);
  await expect(page.locator('.section-heading .eyebrow')).toContainText(
    nextCourse!.label.split(' · ')[0]!,
  );
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Seleccionar curso' })).toHaveValue(
    nextCourse!.value,
  );
  await expect(page.locator('.section-heading .eyebrow')).toContainText(
    nextCourse!.label.split(' · ')[0]!,
  );

  const configOpen = await irA(page, {
    archivo: 'cursos-configurar',
    grupo: 'Cursos',
    boton: 'Configurar cursos',
  });
  test.skip(!configOpen, 'La configuración de cursos está desactivada.');
  const courseTabs = page.locator('.course-config-course-tabs button');
  const targetIndex = options.findIndex((option) => option.value !== nextCourse!.value);
  await courseTabs.nth(targetIndex).click();
  const configCourseId = options[targetIndex]!.value;
  await expect
    .poll(() => page.evaluate(() => new URL(location.href).searchParams.get('course')))
    .toBe(configCourseId);
  await page.reload();
  await expect(
    page.locator('.course-config-course-tabs button[aria-selected="true"]'),
  ).toContainText(options[targetIndex]!.label.split(' · ')[0]!);
  expect(errores, 'errores en la consola').toEqual([]);
});

test('la bitácora permite guardar y resolver un seguimiento docente', async ({ page }) => {
  const errores: string[] = [];
  await abrirApp(page, errores);

  const abierta = await irA(page, {
    archivo: 'estudiantes-lista',
    grupo: 'Estudiantes',
    boton: 'Lista general',
  });
  test.skip(!abierta, 'La lista de estudiantes está desactivada.');
  await page.locator('.student-profile-link').first().click();
  await expect(
    page.getByRole('heading', { name: 'Bitácora de seguimiento pedagógico' }),
  ).toBeVisible();

  const title = 'Seguimiento docente de prueba';
  await page.getByRole('button', { name: 'Añadir seguimiento' }).click();
  await page.getByLabel('Tipo de seguimiento').selectOption('plan_refuerzo');
  await expect(page.getByLabel('Visibilidad')).toHaveValue('docente');
  await page.getByLabel('Título', { exact: true }).fill(title);
  await page.getByLabel('Observación o acuerdo').fill('Revisar el avance en la próxima clase.');
  await page.getByLabel('Objetivo').fill('Completar ejercicios de fracciones.');
  await page.getByLabel('Acción o apoyo acordado').fill('Práctica guiada semanal.');
  await page.getByLabel('Fecha de revisión').fill('2026-11-19');
  await page.getByRole('button', { name: 'Guardar seguimiento' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  const studentName = await page.locator('#student-profile-title').innerText();
  await page
    .getByRole('navigation', { name: 'Secciones del registro' })
    .getByRole('button', { name: 'Inicio' })
    .click();
  const reminder = page.getByRole('button', { name: `Abrir seguimiento de ${studentName}` });
  await expect(reminder).toBeVisible();
  await reminder.click();
  await expect(
    page.getByRole('heading', { name: 'Bitácora de seguimiento pedagógico' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => new URL(location.href).searchParams.get('returnView')))
    .toBe('home');
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Bitácora de seguimiento pedagógico' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();

  await page.getByRole('button', { name: `Cerrar con resultado: ${title}` }).click();
  await page.getByLabel('Resultado de revisión').fill('Completó los ejercicios con apoyo.');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('button', { name: `Reabrir: ${title}` })).toBeVisible();
  await expect(page.getByText('Seguimiento cerrado con resultado.')).toBeVisible();
  await page.getByRole('button', { name: 'Volver a la lista' }).click();
  await expect
    .poll(() => page.evaluate(() => new URL(location.href).searchParams.get('view')))
    .toBe('home');
  await expect(page.getByRole('heading', { name: 'Seguimiento pedagógico' })).toBeVisible();
  expect(errores, 'errores en la consola').toEqual([]);
});

test('la búsqueda rápida filtra con y sin tilde y navega con el teclado', async ({ page }) => {
  const errores: string[] = [];
  await abrirApp(page, errores);

  expect(await revisarAccesibilidad(page), 'accesibilidad · acceso rápido').toEqual([]);
  await page.keyboard.press('Control+k');
  const search = page.getByRole('searchbox', { name: 'Buscar secciones o cursos' });
  await expect(search).toBeFocused();
  expect(await revisarAccesibilidad(page), 'accesibilidad · búsqueda rápida').toEqual([]);
  await search.fill('plan de evaluacion');
  const result = page.getByRole('option', { name: /Plan de evaluación/ });
  await expect(result).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(result).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();

  await search.fill('registro');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.evaluate(() => new URL(location.href).searchParams.get('view')))
    .toBe('attendance-summary');
  expect(errores, 'errores en la consola').toEqual([]);
});
