import type { Locator, Page } from '@playwright/test';
import { abrir, curso, evaluar, expect, ir, test } from './apoyo';

const NOMBRES = Array.from({ length: 18 }, (_, index) => `Estudiante ${index + 1}`);

/**
 * La barra de guardar queda fija abajo. Al llegar con el teclado a un control, el navegador lo trae a
 * la vista: no debe quedar escondido detrás de ella (WCAG 2.2, 2.4.11).
 */
async function sinTapar(page: Page, controls: Locator) {
  const hidden: string[] = [];
  for (const control of await controls.all()) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await control.focus();
    const covered = await control.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const bar = document.querySelector('.save-bar')!.getBoundingClientRect();
      const overlap = Math.min(box.bottom, bar.bottom) - Math.max(box.top, bar.top);
      return overlap > 0 || box.bottom > innerHeight || box.top < 0
        ? `${element.getAttribute('aria-label') ?? element.textContent}: ${Math.round(overlap)} px`
        : '';
    });
    if (covered) hidden.push(covered);
  }
  expect(hidden).toEqual([]);
}
/** Lo que ocupa la barra: en un teléfono no puede quedarse con la pantalla. */
const alto = (page: Page) =>
  page.locator('.save-bar').evaluate((bar) => bar.getBoundingClientRect().height / innerHeight);

for (const [equipo, width, height, maximo] of [
  ['1280×800', 1280, 800, 0.12],
  ['375×812', 375, 812, 0.12],
] as const)
  test(`la barra de guardar no tapa la lista (${equipo})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await abrir(page);
    const code = `BAR${width}`;
    const course = await curso(page, code, NOMBRES);
    await evaluar(page, course, `Examen ${code}`, '2026-11-12', () => 15);
    await abrir(page);
    await ir(page, 'Asistencia', 'Registro diario');
    const pestaña = page.getByRole('group', { name: 'Seleccionar curso' }).getByRole('button', {
      name: new RegExp(code),
    });
    await pestaña.click();
    await page.getByRole('button', { name: 'Todos presentes' }).click();
    await sinTapar(page, page.getByRole('button', { name: /^(Presente|Ausente) / }));
    expect(await alto(page)).toBeLessThan(maximo);

    await ir(page, 'Calificaciones', 'Calificar');
    await page.getByRole('button', { name: new RegExp(`Examen ${code}`) }).click();
    await sinTapar(page, page.locator('input.score-input:not(.bulk-score-input)'));
    expect(await alto(page)).toBeLessThan(maximo);
  });
