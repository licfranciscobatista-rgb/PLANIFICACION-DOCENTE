import type { Bootstrap } from '../../src/lib/model';
import { abrir, accesible, api, curso, expect, ir, pasarLista, test } from './apoyo';

test('un examen creado en Mis actividades se califica enseguida', async ({ page }) => {
  await abrir(page);
  await curso(page, 'EXAM', ['Ana Uno', 'Luis Dos']);
  await page.reload();
  await ir(page, 'Actividades', 'Mis actividades');
  await page.getByRole('button', { name: 'Crear actividad', exact: true }).first().click();
  const ventana = page.getByRole('dialog');
  await ventana.getByLabel('Tipo de actividad').selectOption('notebook');
  // La libreta vale lo que dice el plan, y la ventana ya no propone otra cosa.
  await expect(ventana.getByLabel('Máximo de puntos')).toBeDisabled();
  await expect(ventana.getByLabel('Máximo de puntos')).toHaveValue('2');
  await ventana.getByLabel('Tipo de actividad').selectOption('exam');
  await ventana.getByLabel('Máximo de puntos').fill('20');
  await ventana.getByLabel(/^Nombre|^Título/).fill('Examen de vectores');
  await ventana.getByLabel('Fecha propuesta').fill('2026-11-12');
  await accesible(page);
  await ventana.getByRole('button', { name: /Crear actividad lista para calificar/ }).click();
  await expect(ventana).toHaveCount(0);
  const { activities, courses } = await api<Bootstrap>(page, 'bootstrap');
  const examen = activities.find((item) => item.title === 'Examen de vectores');
  const { code } = courses.find((item) => item.id === examen?.courseId)!;

  await ir(page, 'Calificaciones', 'Calificar');
  await page
    .getByRole('group', { name: 'Seleccionar curso' })
    .getByRole('button', { name: new RegExp(code) })
    .click();
  await expect(page.getByText(/todavía no aparece aquí porque falta configurarla/)).toHaveCount(0);
  await expect(page.getByText('Examen de vectores').first()).toBeVisible();
});

test('las actividades nacen en el período activo, no siempre en P2', async ({ page }) => {
  await abrir(page);
  const { plans } = await api<Bootstrap>(page, 'bootstrap');
  if (!plans.some((item) => item.period === 'P3')) {
    await api(page, 'plan', {
      ...plans.find((item) => item.period === 'P2')!,
      period: 'P3',
      startDate: '2027-02-01',
      endDate: '2027-03-31',
    });
  }
  await api(page, 'activate-plan', { period: 'P3' });
  await abrir(page);
  await ir(page, 'Actividades', 'Mis actividades');
  const crear = page.getByRole('button', { name: 'Crear actividad', exact: true }).first();
  const ventana = page.getByRole('dialog');
  const encabezado = (period: string) =>
    ventana.getByText(new RegExp(`Diseño y valoración de actividades, ${period}`));
  await crear.click();
  await expect(encabezado('P3')).toBeVisible();
  await ventana.getByRole('button', { name: 'Cerrar', exact: true }).click();

  // Otro período se puede elegir, y se mantiene entre las secciones de Actividades.
  await page
    .getByRole('tablist', { name: 'Período de actividades' })
    .getByRole('tab', { name: /^P2/ })
    .click();
  await ir(page, 'Actividades', 'Plantillas de criterios');
  await ir(page, 'Actividades', 'Mis actividades');
  await crear.click();
  await expect(encabezado('P2')).toBeVisible();
  await ventana.getByRole('button', { name: 'Cerrar', exact: true }).click();
  // Al volver desde otra pantalla se sigue en el activo.
  await ir(page, null, 'Inicio');
  await ir(page, 'Actividades', 'Mis actividades');
  await crear.click();
  await expect(encabezado('P3')).toBeVisible();
});

test('un período nuevo no se propone encima de otro, y si se cruzan se avisa', async ({ page }) => {
  // La base es común y otros recorridos crean los cuatro períodos: aquí la pantalla no los recibe.
  await page.route(/\/api\/registro\?action=bootstrap/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: Bootstrap };
    body.data.plans = body.data.plans.filter((item) => item.period === 'P2');
    await route.fulfill({ response, json: body });
  });
  await abrir(page);
  await ir(page, 'Planificación por período', 'Configurar períodos (P1–P4)');
  await page.getByRole('tab', { name: /^P3/ }).click();
  const inicio = page.getByRole('textbox', { name: 'Inicio' });
  const cruce = page.getByText(/se cruzan con las de P2/);
  await expect(inicio).toHaveValue(/^2027-/);
  await expect(cruce).toHaveCount(0);
  await inicio.fill('2026-11-15');
  await expect(cruce).toBeVisible();
  await accesible(page);
});

test('con el período cerrado, sus tablas se recorren con el teclado en el teléfono', async ({
  page,
}) => {
  await abrir(page);
  const course = await curso(page, 'CERRADO', ['Ana Uno', 'Luis Dos']);
  await pasarLista(page, course, '2026-11-11', () => 'P');
  const cierre = { courseId: course.id, period: 'P2', freeClose: true };
  const { previewHash } = await api<{ previewHash: string }>(page, 'preview-closing', cierre);
  await api(page, 'generate-closing-archive', { ...cierre, previewHash });
  await page.setViewportSize({ width: 375, height: 812 });
  await abrir(page);
  await ir(page, 'Asistencia', 'Registro diario');
  await page.getByLabel('Fecha', { exact: true }).fill('2026-11-11');
  const tabla = page.getByRole('region', { name: 'Asistencia de la clase' });
  await expect(tabla).toBeVisible();
  await tabla.focus();
  await expect(tabla).toBeFocused();
  await accesible(page);
});
