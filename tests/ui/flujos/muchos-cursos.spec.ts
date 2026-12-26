import { expect, test } from '@playwright/test';
import type { Bootstrap } from '../../../src/lib/model';
import { abrir, api, crearCurso, elegirCurso, EQUIPOS, ir, recargar } from '../apoyo';

// Un docente de secundaria puede tener más de diez secciones.

for (const { equipo, width, height } of EQUIPOS)
  test(`${equipo} · con doce cursos se puede elegir el último`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await abrir(page);
    const { courses } = await api<Bootstrap>(page, 'bootstrap');
    for (let numero = courses.length + 1; numero <= 12; numero += 1)
      await crearCurso(page, `SEC${numero}`, ['Ana Uno']);
    await recargar(page);
    await ir(page, undefined, 'Informe por estudiante');
    const cursos = page.getByLabel('Seleccionar curso', { exact: true }).getByRole('button');
    const ultimo = (await cursos.last().innerText()).split(/\s/)[0]!;
    await elegirCurso(page, ultimo);
    await expect(cursos.last()).toHaveAttribute('aria-pressed', 'true');
    // La página no se ensancha para que quepan.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
