import { abrir, accesible, curso, expect, ir, test } from './apoyo';

test('el salto rápido se usa con el teclado y devuelve el foco', async ({ page }) => {
  await abrir(page);
  const boton = page.locator('.quick-jump-trigger');
  await boton.focus();
  await page.keyboard.press('Enter');
  const buscar = page.getByRole('textbox', { name: 'Buscar un módulo, un curso o un estudiante' });
  await expect(buscar).toBeFocused();
  await accesible(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(boton).toBeFocused();

  await page.keyboard.press('Control+K');
  await buscar.fill('secuencia');
  await page.keyboard.press('Enter');
  await expect(page.locator('.breadcrumb')).toContainText('Planificación por período › Secuencia');
  await expect(
    page.getByRole('button', { name: 'Planificación por período', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
});

test('el salto rápido encuentra a un estudiante sin escribir sus tildes', async ({ page }) => {
  await abrir(page);
  await curso(page, 'SALTO', ['José Ramón Núñez', 'Ana Peña']);
  await abrir(page);
  await page.keyboard.press('Control+K');
  await page.keyboard.type('jose ramon nun');
  await page.keyboard.press('Enter');
  await expect(page.locator('.breadcrumb')).toContainText('Perfil del estudiante');
  await expect(page.getByRole('heading', { name: /José Ramón Núñez/ }).first()).toBeVisible();
});

test('en el teléfono el menú se cierra al elegir, con Escape y al tocar fuera', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await abrir(page);
  const grupo = page
    .getByRole('navigation', { name: 'Secciones del registro' })
    .getByRole('button', { name: 'Asistencia', exact: true });
  await grupo.click();
  await page.keyboard.press('Escape');
  await expect(grupo).toHaveAttribute('aria-expanded', 'false');
  await expect(grupo).toBeFocused();
  await grupo.click();
  await page.locator('.workspace').click({ position: { x: 100, y: 5 } });
  await expect(grupo).toHaveAttribute('aria-expanded', 'false');
  await ir(page, 'Asistencia', 'Resumen semanal');
  await expect(grupo).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.breadcrumb')).toContainText('Resumen semanal');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

for (const [equipo, width] of [
  ['escritorio', 1280],
  ['teléfono', 375],
] as const)
  test(`con catorce cursos se puede elegir cualquiera (${equipo})`, async ({ page, errores }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.route(/action=bootstrap/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const [first] = body.data.courses;
      body.data.courses = Array.from({ length: 14 }, (_, index) => ({
        ...first,
        id: index ? `${first.id.slice(0, -2)}${10 + index}` : first.id,
        code: `SEC-${index + 1}`,
      }));
      await route.fulfill({ response, json: body });
    });
    // Los cursos añadidos no existen en el servidor: solo interesa poder elegirlos.
    await page.route(/action=attendance&/, (route) =>
      route.fulfill({ status: 404, json: { error: 'No existe en la prueba.' } }),
    );
    await abrir(page);
    await ir(page, 'Asistencia', 'Registro diario');
    const cursos = page.getByRole('group', { name: 'Seleccionar curso' });
    for (const code of ['SEC-14', 'SEC-7', 'SEC-1']) {
      const curso = cursos.getByRole('button', { name: new RegExp(`^${code}\\b`) });
      await curso.click();
      await expect(curso).toHaveAttribute('aria-pressed', 'true');
      await expect(curso).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    for (const error of errores.splice(0)) expect(error).toContain('404');
  });

test('un docente sin cursos puede recibir el primero', async ({ page }) => {
  await page.route(/action=bootstrap/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.data, { courses: [], archivedCourses: [], activities: [] });
    await route.fulfill({ response, json: body });
  });
  await abrir(page);
  await expect(page.locator('.breadcrumb')).toContainText('Cursos');
  await ir(page, 'Cursos', 'Ajustes avanzados');
  await page.getByRole('button', { name: 'Recibir un curso' }).click();
  await expect(page.getByLabel('Código de entrega')).toBeVisible();
  await accesible(page);
});
