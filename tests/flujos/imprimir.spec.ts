import { abrir, curso, evaluar, expect, ir, pasarLista, test } from './apoyo';

test('la vista para padres se imprime en claro, con la nota y la asistencia', async ({ page }) => {
  await abrir(page);
  const course = await curso(page, 'PAPEL', ['Ana Uno'], { conNivel: false });
  await pasarLista(page, course, '2026-11-11', () => 'P');
  await evaluar(page, course, 'Examen', '2026-11-12', () => 18);
  await page.evaluate(() => localStorage.setItem('registro-docente-theme', 'dark'));
  await page.reload();
  await ir(page, 'Estudiantes', 'Lista general');
  await page.getByRole('button', { name: 'Abrir PAPEL', exact: true }).first().click();
  await page.locator('.student-profile-chip').first().click();
  await page.getByRole('tab', { name: /Para padres/ }).click();
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');

  // Lo mismo que hace el navegador al imprimir: avisa a la página y aplica los estilos de papel.
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await page.emulateMedia({ media: 'print' });
  await expect(html).toHaveAttribute('data-theme', 'light');
  const resumen = page.getByRole('region', { name: 'Resumen del estudiante' });
  await expect(resumen.getByText('Promedio del período')).toBeVisible();
  await expect(resumen.getByText('100%')).toBeVisible();
  await expect(page.locator('.theme-toggle')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Comparar períodos' })).toBeHidden();

  await page.emulateMedia({ media: null });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(html).toHaveAttribute('data-theme', 'dark');
});
