import type { Bootstrap } from '../../src/lib/model';
import { abrir, accesible, api, curso, expect, ir, test } from './apoyo';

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
  const { activities } = await api<Bootstrap>(page, 'bootstrap');
  expect(activities.find((item) => item.title === 'Examen de vectores')).toBeTruthy();

  await ir(page, 'Calificaciones', 'Calificar');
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
