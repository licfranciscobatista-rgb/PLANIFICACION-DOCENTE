import { expect, test } from '@playwright/test';
import type { GradesView } from '../../../src/lib/model';
import {
  abrir,
  api,
  calificar,
  crearActividad,
  crearCurso,
  elegirCurso,
  ir,
  recargar,
} from '../apoyo';

test('cierre libre: el período queda en solo lectura y sus notas no cambian', async ({ page }) => {
  await abrir(page);
  const course = await crearCurso(page, 'CIERRE', ['Ana Uno', 'Luis Dos']);
  const actividad = await crearActividad(page, course, 'Antes del cierre', '2026-11-12');
  // Falta una nota: por eso hace falta el cierre libre.
  await calificar(page, actividad, course, (index) => (index ? null : 15));
  await recargar(page);

  await ir(page, 'Cursos', 'Ajustes avanzados');
  const tarjeta = page.getByRole('article').filter({ hasText: 'Curso CIERRE' });
  await tarjeta.getByRole('button', { name: 'Cerrar período' }).click();
  const ventana = page.getByRole('dialog');
  await ventana.getByRole('combobox', { name: 'Período' }).selectOption('P2');
  const libre = ventana.getByLabel(/Cierre libre/);
  const confirmar = ventana.getByRole('button', { name: /Confirmar cierre de P2/ });
  // Sin cierre libre, las notas pendientes impiden cerrar.
  await libre.uncheck();
  await ventana.getByRole('button', { name: 'Revisar antes de cerrar' }).click();
  await expect(ventana.getByText(/activa «Cierre libre»/)).toBeVisible();
  await expect(confirmar).toHaveCount(0);
  await libre.check();
  await confirmar.click();
  await expect(tarjeta).toContainText('En solo lectura · P2');
  await recargar(page);

  // En pantalla la nota ya no se puede cambiar: o el campo está bloqueado, o el guardado se rechaza
  // con su explicación.
  await ir(page, 'Calificaciones', 'Calificar');
  await elegirCurso(page, 'CIERRE');
  await page.getByRole('button', { name: /Antes del cierre/ }).click();
  const nota = page.getByLabel('Nota Ana Uno', { exact: true });
  await expect(nota).toHaveValue('15');
  if (await nota.isEnabled()) {
    await nota.fill('20');
    await page.getByRole('button', { name: 'Guardar notas del curso' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /protegido|cerrado/ })).toBeVisible();
  }
  const { rows } = await api<GradesView>(page, 'grades', undefined, { activityId: actividad.id });
  expect(rows.map((row) => row.score)).toEqual([15, null]);
});

test('un curso archivado sale de la lista diaria, queda en solo lectura y se puede restaurar', async ({
  page,
}) => {
  await abrir(page);
  await crearCurso(page, 'ARCHIVO', ['Ana Uno']);
  await recargar(page);
  await ir(page, 'Cursos', 'Ajustes avanzados');
  const tarjeta = page.getByRole('article').filter({ hasText: 'Curso ARCHIVO' });
  const ventana = page.getByRole('dialog');
  await tarjeta.getByRole('button', { name: 'Archivar' }).click();
  await ventana.getByRole('button', { name: 'Archivar curso' }).click();
  await expect(tarjeta).toContainText('Solo lectura');

  await recargar(page);
  await ir(page, 'Asistencia', 'Registro diario');
  const cursos = page.getByLabel('Seleccionar curso', { exact: true });
  await expect(cursos.getByRole('button', { name: /^5A\b/ })).toBeVisible();
  await expect(cursos.getByRole('button', { name: /^ARCHIVO\b/ })).toHaveCount(0);

  await ir(page, 'Cursos', 'Ajustes avanzados');
  await tarjeta.getByRole('button', { name: 'Restaurar' }).click();
  await ventana.getByRole('button', { name: 'Restaurar curso' }).click();
  await expect(tarjeta).not.toContainText('Solo lectura');
});
