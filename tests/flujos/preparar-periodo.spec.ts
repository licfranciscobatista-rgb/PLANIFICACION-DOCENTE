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

test('un período nuevo no se propone encima de otro, y si se cruzan se avisa', async ({ page }) => {
  await abrir(page);
  const { plans } = await api<Bootstrap>(page, 'bootstrap');
  test.skip(
    plans.some((item) => item.period === 'P3'),
    'La demo ya tiene P3.',
  );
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
