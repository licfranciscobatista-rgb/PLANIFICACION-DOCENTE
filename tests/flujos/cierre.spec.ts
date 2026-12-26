import type { AttendanceView } from '../../src/lib/model';
import { abrir, accesible, api, curso, evaluar, expect, ir, pasarLista, test } from './apoyo';

test('un período cerrado se consulta sin poder cambiarlo, y al reabrirlo vuelve a editarse', async ({
  page,
}) => {
  await abrir(page);
  const course = await curso(page, 'CERR', ['Ana Uno', 'Luis Dos']);
  await pasarLista(page, course, '2026-11-11', () => 'P');
  await evaluar(page, course, 'Antes del cierre', '2026-11-12', () => 15);
  await page.reload();

  // Cierre libre, con su revisión previa.
  await ir(page, 'Cursos', 'Ajustes avanzados');
  const tarjeta = page.getByRole('article').filter({ hasText: 'Curso CERR' });
  await tarjeta.getByRole('button', { name: 'Cerrar período' }).click();
  const ventana = page.getByRole('dialog');
  await ventana.getByRole('combobox', { name: 'Período' }).selectOption('P2');
  await ventana.getByLabel(/Cierre libre/).check();
  await ventana.getByRole('button', { name: 'Revisar antes de cerrar' }).click();
  await accesible(page);
  await ventana.getByRole('button', { name: /Confirmar cierre de P2/ }).click();
  await expect(ventana).toHaveCount(0);
  await expect(tarjeta).toContainText('En solo lectura · P2');

  await ir(page, 'Asistencia', 'Registro diario');
  await page.locator('.course-tabs').getByRole('button', { name: /CERR/ }).click();
  await page.getByLabel('Fecha').fill('2026-11-11');
  const aviso = page.getByText('P2 está cerrado en CERR.');
  await expect(aviso).toBeVisible();
  await page.getByRole('tab', { name: '1. Asistencia' }).click();
  await expect(page.getByRole('button', { name: 'Todos presentes' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Ausente / }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Revisar y confirmar' })).toBeHidden();
  await accesible(page);

  await ir(page, 'Calificaciones', 'Calificar');
  await expect(aviso).toBeVisible();
  await page.getByRole('button', { name: /Antes del cierre/ }).click();
  const nota = page.locator('input.score-input:not(.bulk-score-input)').first();
  await expect(nota).toHaveValue('15');
  await expect(nota).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Guardar notas del curso' })).toBeHidden();

  // El aviso lleva a donde se reabre, con su motivo.
  await page.getByRole('button', { name: 'Ver el cierre' }).click();
  await tarjeta.getByRole('button', { name: 'Cerrar período' }).click();
  await ventana.getByRole('combobox', { name: 'Período' }).selectOption('P2');
  await ventana.getByLabel(/Motivo de la rectificación/).fill('Corregir la asistencia');
  await ventana.getByRole('button', { name: 'Reabrir P2' }).click();
  await expect(ventana).toHaveCount(0);

  await ir(page, 'Asistencia', 'Registro diario');
  await expect(aviso).toHaveCount(0);
  await page.getByRole('tab', { name: '1. Asistencia' }).click();
  await page
    .getByRole('button', { name: /^Ausente / })
    .first()
    .click();
  await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await page.getByRole('button', { name: 'Confirmar asistencia' }).click();
  await expect
    .poll(async () => {
      const view = await api<AttendanceView>(page, 'attendance', undefined, {
        courseId: course.id,
        date: '2026-11-11',
        block: '1',
      });
      return view.rows.map((row) => row.status).join('');
    })
    .toBe('AP');
});
