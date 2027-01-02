import type { AttendanceView } from '../../src/lib/model';
import { abrir, api, curso, evaluar, expect, ir, pasarLista, test } from './apoyo';

/** La copia de este equipo ya puede abrir la página: la guarda el trabajador al terminar de cargar. */
async function lista(page: import('@playwright/test').Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const saved = await caches.match('/', { cacheName: 'registro-copia:pagina' });
        return Boolean(saved && navigator.serviceWorker.controller);
      }),
    )
    .toBe(true);
}

test('cerrada y sin internet, la página vuelve a abrir, pasa lista y lo envía al volver', async ({
  page,
  context,
}) => {
  await abrir(page);
  const course = await curso(page, 'SINRED', ['Ana Uno', 'Luis Dos']);
  await pasarLista(page, course, '2026-11-16', () => 'P');
  await abrir(page);
  await lista(page);
  await context.setOffline(true);

  // Otra pestaña, como quien cerró la anterior: no queda nada en la memoria de la página.
  const again = await context.newPage();
  await page.close();
  const errores: string[] = [];
  again.on('pageerror', (error) => errores.push(error.message));
  await again.goto('/');
  await expect(again.getByText(/Ves lo último que se consultó en este equipo/)).toBeVisible();
  await expect(again.getByText('Sin conexión', { exact: true })).toBeVisible();

  await ir(again, 'Asistencia', 'Registro diario');
  await again
    .locator('.course-tabs')
    .getByRole('button', { name: /SINRED/ })
    .click();
  await again.getByLabel('Fecha').fill('2026-11-17');
  await again.getByRole('button', { name: 'Todos presentes' }).click();
  await again.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await again.getByRole('button', { name: /Confirmar asistencia|Confirmar con/ }).click();
  await expect(again.getByText(/guardada en este equipo/)).toBeVisible();

  // Se cierra otra vez con algo pendiente: al abrir sigue ahí, y la lista muestra lo marcado.
  await again.reload();
  await expect(again.getByText(/1 guardado pendiente/)).toBeVisible();
  await ir(again, 'Asistencia', 'Registro diario');
  await again
    .locator('.course-tabs')
    .getByRole('button', { name: /SINRED/ })
    .click();
  await again.getByLabel('Fecha').fill('2026-11-17');
  await expect(again.getByRole('row', { name: /Luis Dos Presente/ })).toBeVisible();
  await context.setOffline(false);
  await expect(again.getByText('Todo quedó guardado')).toBeVisible({ timeout: 20_000 });
  await expect(again.getByText(/Ves lo último que se consultó/)).toHaveCount(0);
  const view = await api<AttendanceView>(again, 'attendance', undefined, {
    courseId: course.id,
    date: '2026-11-17',
    block: '1',
  });
  expect(view.rows.map((row) => row.status)).toEqual(['P', 'P']);
  expect(errores).toEqual([]);
});

test('una calificación que ya se había abierto se puede seguir llenando sin internet', async ({
  page,
  context,
}) => {
  await abrir(page);
  const course = await curso(page, 'SINRED2', ['Ana Uno', 'Luis Dos']);
  await evaluar(page, course, 'Prueba guardada', '2026-11-12', (index) => (index ? null : 15));
  const abrirNotas = async () => {
    await ir(page, 'Calificaciones', 'Calificar');
    await page
      .locator('.course-tabs')
      .getByRole('button', { name: /SINRED2/ })
      .click();
    await page.getByRole('button', { name: /Prueba guardada/ }).click();
  };
  await abrir(page);
  await abrirNotas();
  const notas = page.locator('input.score-input:not(.bulk-score-input)');
  await expect(notas.first()).toHaveValue('15');
  await lista(page);
  await context.setOffline(true);
  await page.reload();
  await abrirNotas();
  await expect(notas.first()).toHaveValue('15');
  await notas.nth(1).fill('18');
  await page.getByRole('button', { name: 'Guardar notas del curso' }).click();
  await expect(page.getByText(/guardadas en este equipo/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('Todo quedó guardado')).toBeVisible({ timeout: 20_000 });
});

test('lo que se guardó con internet también se ve al abrir sin él', async ({ page, context }) => {
  await abrir(page);
  await curso(page, 'SINRED3', ['Ana Uno', 'Luis Dos']);
  await abrir(page);
  const abrirLista = async () => {
    await ir(page, 'Asistencia', 'Registro diario');
    await page
      .locator('.course-tabs')
      .getByRole('button', { name: /SINRED3/ })
      .click();
    await page.getByLabel('Fecha').fill('2026-11-18');
  };
  await abrirLista();
  await page.getByRole('button', { name: 'Todos presentes' }).click();
  await page
    .getByRole('button', { name: /^Ausente / })
    .first()
    .click();
  await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await page.getByRole('button', { name: /Confirmar asistencia|Confirmar con/ }).click();
  await expect(page.getByText(/Asistencia confirmada: 2 estudiantes/)).toBeVisible();
  await lista(page);
  await context.setOffline(true);
  await page.reload();
  await abrirLista();
  await expect(page.getByRole('row', { name: /Ana Uno Ausente/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Luis Dos Presente/ })).toBeVisible();
});

test('una pantalla que no se había abierto lo dice y deja seguir con las demás', async ({
  page,
  context,
  errores,
}) => {
  await abrir(page);
  await curso(page, 'SINRED4', ['Ana Uno', 'Luis Dos']);
  await abrir(page);
  await lista(page);
  await ir(page, null, 'Configuración');
  await expect(page.getByText(/Este equipo está listo/)).toBeVisible();
  await context.setOffline(true);
  await ir(page, null, 'Estadísticas');
  await expect(
    page.getByRole('heading', { name: 'Esta parte no terminó de cargar' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Volver a intentar' }).click();
  await expect(page.getByText('Todavía no hay conexión.')).toBeVisible();
  await ir(page, null, 'Inicio');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // Al volver la conexión, recargar la trae.
  await ir(page, null, 'Estadísticas');
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Volver a intentar' }).click();
  await page.waitForEvent('load');
  await ir(page, null, 'Estadísticas');
  await expect(page.getByRole('heading', { name: 'Esta parte no terminó de cargar' })).toHaveCount(
    0,
  );
  await expect(page.getByRole('heading', { level: 1, name: 'Estadísticas' })).toBeVisible();
  // El navegador anota en la consola el archivo que no llegó: es lo que se está probando.
  const ajenos = errores.filter(
    (error) => !/Failed to load (chunk|resource: net::ERR_FAILED)/.test(error),
  );
  expect(ajenos).toEqual([]);
  errores.length = 0;
});

test('mientras el servidor despierta se puede pasar lista con lo último que se vio', async ({
  page,
}) => {
  await abrir(page);
  const course = await curso(page, 'DORMIDO', ['Ana Uno', 'Luis Dos']);
  await abrir(page);
  let despertar = () => {};
  const despierto = new Promise<void>((resolve) => (despertar = resolve));
  await page.route(
    (url) => url.pathname === '/api/registro',
    async (route) => {
      await despierto;
      await route.continue();
    },
  );
  await page.reload();
  const aviso = page.getByText(/El servidor no responde. Ves lo último que se consultó/);
  await expect(aviso).toBeVisible({ timeout: 10_000 });
  await ir(page, 'Asistencia', 'Registro diario');
  await page
    .locator('.course-tabs')
    .getByRole('button', { name: /DORMIDO/ })
    .click();
  await page.getByLabel('Fecha').fill('2026-11-17');
  await expect(page.getByText(/esta clase no se había abierto/)).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Todos presentes' }).click();
  await page
    .getByRole('button', { name: /^Ausente / })
    .first()
    .click();

  // Responde a mitad del pase de lista: el aviso se va y lo marcado sigue ahí.
  despertar();
  await expect(aviso).toHaveCount(0);
  await expect(page.getByText(/esta clase no se había abierto/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Ausente / }).first()).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await page.getByRole('button', { name: /Confirmar asistencia|Confirmar con/ }).click();
  await expect(page.getByText(/Asistencia confirmada: 2 estudiantes/)).toBeVisible();
  const view = await api<AttendanceView>(page, 'attendance', undefined, {
    courseId: course.id,
    date: '2026-11-17',
    block: '1',
  });
  expect(view.rows.map((row) => row.status)).toEqual(['A', 'P']);
});

test('una pestaña abierta desde ayer propone la fecha de hoy', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-01-04T14:00:00Z') });
  await abrir(page);
  await curso(page, 'AYER', ['Ana Uno']);
  await abrir(page);
  await ir(page, 'Asistencia', 'Registro diario');
  const fecha = page.getByLabel('Fecha');
  const antes = await fecha.inputValue();
  await page.clock.setSystemTime(new Date('2027-01-05T12:30:00Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const siguiente = new Date(`${antes}T12:00:00Z`);
  siguiente.setUTCDate(siguiente.getUTCDate() + 1);
  await expect(fecha).toHaveValue(siguiente.toISOString().slice(0, 10));
});
