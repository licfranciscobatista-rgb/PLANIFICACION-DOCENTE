import { expect, test } from '@playwright/test';
import { abrir, EQUIPOS } from '../apoyo';

// El botón de tema no forma parte de la barra superior: es de toda la página y se coloca encima. Una
// regla de `.button` puede sacarlo de ahí sin que falle ninguna otra prueba.

for (const { equipo, width, height } of EQUIPOS)
  test(`${equipo} · el botón de tema está en la barra superior y no tapa nada`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await abrir(page, 'dark');
    const medidas = await page.evaluate(() => {
      const caja = (element: Element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const barra = document.querySelector('.topbar')!;
      const boton = caja(document.querySelector('.theme-toggle')!);
      return {
        boton,
        barra: caja(barra),
        tapados: [...barra.querySelectorAll('button, a, select, input')]
          .filter((control) => control.checkVisibility())
          .filter((control) => {
            const otro = caja(control);
            return (
              Math.min(boton.right, otro.right) > Math.max(boton.left, otro.left) &&
              Math.min(boton.bottom, otro.bottom) > Math.max(boton.top, otro.top)
            );
          })
          .map((control) => control.getAttribute('aria-label') || control.textContent),
      };
    });
    expect(medidas.boton.top, 'dentro de la barra').toBeGreaterThanOrEqual(medidas.barra.top);
    expect(medidas.boton.bottom, 'dentro de la barra').toBeLessThanOrEqual(medidas.barra.bottom);
    expect(medidas.boton.left, 'dentro de la pantalla').toBeGreaterThanOrEqual(0);
    expect(medidas.boton.right, 'dentro de la pantalla').toBeLessThanOrEqual(width);
    expect(medidas.tapados, 'controles tapados').toEqual([]);

    await page.locator('.theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });
