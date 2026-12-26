import { expect, test, type Page } from '@playwright/test';
import {
  abrir,
  crearActividad,
  crearCurso,
  EQUIPOS,
  infracciones,
  ir,
  ponerTema,
  prepararSecuencia,
  recargar,
  TEMAS,
} from '../apoyo';

// Accesibilidad con cada ventana abierta, en los dos tamaños y los dos temas.

const VENTANAS: {
  nombre: string;
  abrirla: (page: Page) => Promise<void>;
  alTerminar?: (page: Page) => Promise<void>;
}[] = [
  {
    nombre: 'salto rápido',
    abrirla: async (page) => {
      await page.keyboard.press('Control+K');
    },
  },
  {
    nombre: 'reloj escolar',
    abrirla: async (page) => {
      await page.locator('.school-clock-pill, button:has(.school-clock-time)').first().click();
    },
  },
  {
    nombre: 'actividades vencidas',
    abrirla: async (page) => {
      const course = await crearCurso(page, `VENCE${page.viewportSize()!.width}`, ['Ana Uno']);
      await crearActividad(page, course, 'Entrega atrasada', '2026-11-10');
      await recargar(page);
      await page.locator('.home-overdue-pill').first().click();
    },
  },
  {
    nombre: 'nueva actividad',
    abrirla: async (page) => {
      await ir(page, 'Actividades', 'Mis actividades');
      await page.getByRole('button', { name: 'Crear actividad' }).first().click();
    },
  },
  {
    nombre: 'valoración',
    abrirla: async (page) => {
      const course = await crearCurso(page, `VALORA${page.viewportSize()!.width}`, ['Ana Uno']);
      const titulo = `Rúbrica ${course.code}`;
      await crearActividad(page, course, titulo, '2026-11-12', 'rubric', [
        ['Insuficiente', 1],
        ['Suficiente', 2],
        ['Bueno', 3],
        ['Excelente', 4],
      ]);
      await recargar(page);
      await ir(page, 'Actividades', 'Mis actividades');
      await page
        .getByRole('row')
        .filter({ hasText: titulo })
        .getByRole('button', { name: 'Editar valoración' })
        .click();
    },
  },
  {
    nombre: 'elegir actividades de la secuencia',
    abrirla: async (page) => {
      await prepararSecuencia(page);
      await recargar(page);
      await ir(page, 'Actividades', 'Mis actividades');
      await page.getByRole('button', { name: /^Elegir actividades/ }).click();
    },
    alTerminar: (page) => prepararSecuencia(page, false),
  },
  {
    nombre: 'cerrar período',
    abrirla: async (page) => {
      await ir(page, 'Cursos', 'Ajustes avanzados');
      await page.getByRole('button', { name: 'Cerrar período' }).first().click();
    },
  },
  {
    nombre: 'año escolar nuevo',
    abrirla: async (page) => {
      await ir(page, 'Cursos', 'Ajustes avanzados');
      await page.getByRole('button', { name: 'Iniciar otro año' }).click();
    },
  },
];

for (const { equipo, width, height } of EQUIPOS)
  test.describe(`${equipo} ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const { nombre, abrirla, alTerminar } of VENTANAS)
      test(`accesible · ${nombre}`, async ({ page }) => {
        await abrir(page);
        await abrirla(page);
        await expect(page.getByRole('dialog')).toBeVisible();
        for (const tema of TEMAS) {
          await ponerTema(page, tema);
          expect
            .soft(await infracciones(page, ['critical', 'serious']), `accesibilidad · tema ${tema}`)
            .toEqual([]);
        }
        await alTerminar?.(page);
      });
  });
