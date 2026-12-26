import { expect, test } from '@playwright/test';
import { abrir, infracciones, ponerTema, TEMAS } from './apoyo';
import { irAPantalla, PANTALLAS_SIN_CAPTURA } from './lista-pantallas';

// `pantallas.spec.ts` compara capturas y solo cubre parte del menú. Aquí va el resto, sin captura.

for (const pantalla of PANTALLAS_SIN_CAPTURA)
  test(`sin captura · ${pantalla.archivo}`, async ({ page }) => {
    await abrir(page);
    expect(await irAPantalla(page, pantalla), 'la opción está activa').toBe(true);
    for (const tema of TEMAS) {
      await ponerTema(page, tema);
      expect.soft(await infracciones(page), `accesibilidad · tema ${tema}`).toEqual([]);
    }
  });
