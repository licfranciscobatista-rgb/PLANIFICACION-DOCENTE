import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Bootstrap } from '../../../src/lib/model';
import {
  abrir,
  api,
  crearActividad,
  crearCurso,
  EQUIPOS,
  ir,
  prepararSecuencia,
  recargar,
} from '../apoyo';

// Las tres ventanas de Actividades se usan completas con el teclado.

/** Dónde está el foco: dentro o fuera de la ventana, y si algo fijo lo tapa. */
const foco = (ventana: Locator) =>
  ventana.evaluate((element) => {
    const active = document.activeElement!;
    const box = active.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    // Una casilla propia puede ser transparente y mostrar su etiqueta en el mismo sitio.
    const label = active instanceof HTMLInputElement ? active.labels?.[0] : null;
    const name = active.getAttribute('aria-label') || active.textContent?.trim().slice(0, 40);
    return {
      dentro: element.contains(active),
      visible:
        active === element ||
        Boolean(top && (active.contains(top) || top.contains(active) || label?.contains(top))),
      control: `${active.tagName.toLowerCase()} «${name}»`,
    };
  });

async function usarConTeclado(page: Page, boton: Locator) {
  await boton.focus();
  await page.keyboard.press('Enter');
  const ventana = page.getByRole('dialog');
  await expect(ventana).toBeVisible();
  await expect.poll(async () => (await foco(ventana)).dentro, 'el foco entra al abrir').toBe(true);

  // Una vuelta completa hacia delante y unos pasos hacia atrás, sin salir ni quedar oculto.
  const vistos = new Set<string>();
  for (let paso = 1; paso <= 45; paso++) {
    await page.keyboard.press('Tab');
    const { dentro, visible, control } = await foco(ventana);
    expect(dentro, `Tab ${paso} sigue en la ventana, en ${control}`).toBe(true);
    expect(visible, `Tab ${paso}: ${control} no queda tapado`).toBe(true);
    vistos.add(control);
  }
  expect(vistos.size, 'recorre varios controles').toBeGreaterThan(3);
  const cerrar = ventana.getByRole('button', { name: 'Cerrar', exact: true });
  await cerrar.focus();
  await page.keyboard.press('Shift+Tab');
  expect((await foco(ventana)).dentro, 'Mayús+Tab desde el primero va al último').toBe(true);
  await expect(cerrar).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cerrar).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(ventana).toHaveCount(0);
  await expect(boton).toBeFocused();
}

for (const { equipo, width, height } of EQUIPOS)
  test.describe(`${equipo} ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });
    test.beforeEach(async ({ page }) => {
      await abrir(page);
    });

    test('nueva actividad', async ({ page }) => {
      await ir(page, 'Actividades', 'Mis actividades');
      await usarConTeclado(page, page.getByRole('button', { name: 'Crear actividad' }).first());
    });

    test('valoración de una actividad', async ({ page }) => {
      const titulo = `Práctica con rúbrica ${width}`;
      const course = await crearCurso(page, `VENT-${width}`, ['Ana Uno', 'Luis Dos']);
      await crearActividad(page, course, titulo, '2026-11-12', 'rubric', [
        ['Insuficiente', 1],
        ['Suficiente', 2],
        ['Bueno', 3],
        ['Excelente', 4],
      ]);
      await recargar(page);
      await ir(page, 'Actividades', 'Mis actividades');
      const fila = page.getByRole('row').filter({ hasText: titulo });
      await usarConTeclado(page, fila.getByRole('button', { name: 'Editar valoración' }));
    });

    test('elegir actividades de la secuencia', async ({ page }) => {
      await prepararSecuencia(page);
      await recargar(page);
      await ir(page, 'Actividades', 'Mis actividades');
      await usarConTeclado(page, page.getByRole('button', { name: /^Elegir actividades/ }));
      const { curriculumSequence } = await api<Bootstrap>(page, 'bootstrap');
      expect(curriculumSequence?.activities.length, 'cerrar no cambia la secuencia').toBe(4);
      await prepararSecuencia(page, false);
    });
  });
