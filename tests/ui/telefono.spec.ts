import { expect, test } from '@playwright/test';
import { abrir, estrujados, infracciones, ponerTema, TEMAS } from './apoyo';
import { irAPantalla, PANTALLAS, PANTALLAS_SIN_CAPTURA } from './lista-pantallas';

// La misma revisión de accesibilidad en el teléfono: el menú, las tablas y las barras cambian de forma.
test.use({ viewport: { width: 375, height: 812 } });

for (const pantalla of [...PANTALLAS, ...PANTALLAS_SIN_CAPTURA])
  test(`teléfono · ${pantalla.archivo}`, async ({ page }) => {
    await abrir(page);
    const abierta = await irAPantalla(page, pantalla);
    test.skip(!abierta, 'La opción está desactivada en una base nueva.');
    for (const tema of TEMAS) {
      await ponerTema(page, tema);
      expect
        .soft(await infracciones(page, ['critical', 'serious']), `accesibilidad · tema ${tema}`)
        .toEqual([]);
    }
    expect(await estrujados(page), 'textos en una columna de menos de 90 px').toEqual([]);
  });
