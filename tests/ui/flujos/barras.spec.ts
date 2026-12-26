import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Bootstrap } from '../../../src/lib/model';
import {
  abrir,
  api,
  crearActividad,
  elegirCurso,
  EQUIPOS,
  esperarContenido,
  ir,
  pasarLista,
  recargar,
  sinTapar,
  TEMAS,
} from '../apoyo';

// Las barras fijas no pueden tapar los controles del último estudiante, ni al desplazarse ni al
// llegar a ellos con Tab (WCAG 2.4.11, el foco no queda oculto).

const DEMO = '5A';
const FECHA = '2026-11-11';

async function preparar(page: Page) {
  const { courses, activities } = await api<Bootstrap>(page, 'bootstrap');
  const course = courses.find((item) => item.code === DEMO)!;
  if (activities.some((item) => item.title === 'Práctica de barras')) return;
  await crearActividad(page, course, 'Práctica de barras', FECHA);
  await pasarLista(page, course, FECHA);
  for (const partNumber of [1, 2, 3, 4])
    await api(page, 'quick-grade-create', {
      courseId: course.id,
      period: 'P2',
      title: `Parte ${partNumber}`,
      partNumber,
      columns: ['Exposición', 'Cuaderno'].map((label) => ({
        label,
        maxPoints: 10,
        category: 'homework',
        partNumber,
      })),
    });
  await recargar(page);
}

/** Lleva cada control del último estudiante a la vista, con desplazamiento y con el teclado. */
async function revisarUltimo(page: Page, fila: Locator, barra: Locator, cual: string) {
  const controles = fila.locator('button:enabled, input:enabled, select:enabled');
  const total = await controles.count();
  expect(total, 'la última fila tiene controles').toBeGreaterThan(0);
  for (let index = 0; index < total; index++) {
    const control = controles.nth(index);
    await page.evaluate(() => scrollTo(0, 0));
    await control.evaluate((element) => element.scrollIntoView({ block: 'nearest' }));
    await sinTapar(control, barra, `${cual}, control ${index + 1} al desplazarse`);
  }
  // Con Tab, desde el último control de la fila anterior.
  const anterior = fila
    .locator('xpath=preceding-sibling::tr[1]')
    .locator('button:enabled, input:enabled, select:enabled')
    .last();
  await anterior.evaluate((element) => {
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'nearest' });
  });
  for (let index = 0; index < total; index++) {
    await page.keyboard.press('Tab');
    await expect(controles.nth(index)).toBeFocused();
    await sinTapar(controles.nth(index), barra, `${cual}, control ${index + 1} con Tab`);
  }
}

for (const { equipo, width, height } of EQUIPOS)
  for (const tema of TEMAS)
    test.describe(`${equipo} ${width}×${height}, tema ${tema}`, () => {
      test.use({ viewport: { width, height } });
      const barra = (page: Page) => page.locator('.save-bar');

      test.beforeEach(async ({ page }) => {
        await abrir(page, tema);
        await preparar(page);
      });

      test('la barra de asistencia no tapa al último estudiante', async ({ page }) => {
        await ir(page, 'Asistencia', 'Registro diario');
        await elegirCurso(page, DEMO);
        await revisarUltimo(page, page.locator('tbody tr').last(), barra(page), 'Asistencia');
      });

      test('la barra de participación no tapa al último estudiante', async ({ page }) => {
        await ir(page, 'Asistencia', 'Registro diario');
        await elegirCurso(page, DEMO);
        await page.getByLabel('Fecha').fill(FECHA);
        await esperarContenido(page);
        await page.getByRole('tab', { name: /Participación y comportamiento/ }).click();
        await revisarUltimo(page, page.locator('tbody tr').last(), barra(page), 'Participación');
      });

      test('la barra de calificar no tapa al último estudiante', async ({ page }) => {
        await ir(page, 'Calificaciones', 'Calificar');
        await elegirCurso(page, DEMO);
        await page.getByRole('button', { name: /Práctica de barras/ }).click();
        await esperarContenido(page);
        const fila = page.locator('tbody tr', { has: page.locator('input.score-input') }).last();
        await revisarUltimo(page, fila, barra(page), 'Calificar');
      });

      test('el panel de notas del libro no tapa la casilla que corrige', async ({ page }) => {
        await ir(page, 'Calificaciones', 'Libro de calificaciones');
        const filas = page.locator('tr', { has: page.locator('[data-part-cell]') });
        const panel = page.locator('#part-grade-panel');
        for (const fila of [filas.first(), filas.last()])
          for (const [index, parte] of ['1.ª', '2.ª', '3.ª', '4.ª'].entries()) {
            const casilla = fila.locator('[data-part-cell]').nth(index);
            // A media altura, donde el panel de escritorio puede caerle encima. Al abrirse, el libro
            // aparta la casilla por su cuenta: después de pulsar no se desplaza nada a mano.
            await casilla.evaluate((element) => element.scrollIntoView({ block: 'center' }));
            await casilla.click();
            await expect(panel.getByLabel('Exposición')).toBeFocused();
            await sinTapar(casilla, panel, `Libro, ${parte} parte`);
            await page.getByRole('button', { name: 'Cerrar la corrección' }).click();
            await expect(casilla).toBeFocused();
          }
      });
    });
