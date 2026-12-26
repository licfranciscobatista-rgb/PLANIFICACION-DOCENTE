import { expect, test } from '@playwright/test';
import { abrir, anotarErrores, infracciones, ponerTema } from './apoyo';
import { irAPantalla, PANTALLAS } from './lista-pantallas';

// Recorre cada pantalla de la demo: guarda una captura para detectar cambios visuales
// y revisa la accesibilidad (WCAG 2.2 AA) en el tema oscuro y en el claro.

for (const pantalla of PANTALLAS) {
  test(pantalla.archivo, async ({ page }) => {
    const errores: string[] = [];
    anotarErrores(page, errores);
    await abrir(page);
    const abierta = await irAPantalla(page, pantalla);
    test.skip(!abierta, 'La opción está desactivada en una base nueva.');

    await expect.soft(page).toHaveScreenshot(`${pantalla.archivo}.png`, { fullPage: true });
    expect.soft(await infracciones(page), 'accesibilidad · tema oscuro').toEqual([]);

    await ponerTema(page, 'light');
    expect.soft(await infracciones(page), 'accesibilidad · tema claro').toEqual([]);

    expect(errores, 'errores en la consola').toEqual([]);
  });
}
