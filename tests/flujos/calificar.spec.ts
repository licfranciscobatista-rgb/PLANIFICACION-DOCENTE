import type { Page } from '@playwright/test';
import type { GradesView, ScoringMethod } from '../../src/lib/model';
import { abrir, accesible, api, curso, expect, ir, test } from './apoyo';

const NOMBRES = ['Ana Uno', 'Luis Dos', 'Rosa Tres'];
const INDICADOR = {
  id: 'manual:resuelve',
  code: 'I1',
  label: 'Resuelve problemas del entorno',
  competency: 'logico_matematica',
};
const nivel = (label: string, points: number) => ({
  label,
  points,
  description: `Descriptor ${label}`,
});
const criterios = (levels: ReturnType<typeof nivel>[], weight = 1) =>
  ['Procedimiento', 'Presentación'].map((label) => ({
    id: crypto.randomUUID() as string,
    label,
    competency: 'logico_matematica',
    indicatorId: INDICADOR.id,
    weight,
    levels,
  }));

/** Una actividad lista para calificar con ese instrumento, abierta en «Calificar». */
async function preparar(
  page: Page,
  code: string,
  scoringMode: ScoringMethod,
  rubric: ReturnType<typeof criterios>,
) {
  await abrir(page);
  // Los criterios de una rúbrica salen del catálogo del docente.
  if (scoringMode === 'rubric')
    for (const criterion of rubric)
      criterion.id = (
        await api<{ id: string }>(page, 'criterion', {
          label: criterion.label,
          levels: criterion.levels,
        })
      ).id;
  const course = await curso(page, code, NOMBRES, { conNivel: false });
  const made = await api<{ id: string; revision: number }>(page, 'activity', {
    courseId: course.id,
    category: 'homework',
    title: `Práctica ${code}`,
    date: '2026-11-12',
    maxPoints: 20,
    competency: 'logico_matematica',
    activeForGrading: true,
    scoringMode,
    rubric,
  });
  await api(page, 'configure-activity', {
    requestId: crypto.randomUUID(),
    activityId: made.id,
    revision: made.revision,
    scoringMode,
    instrument: 'Instrumento de la prueba',
    // La rúbrica reparte la actividad entre indicadores; los demás instrumentos no los necesitan.
    ...(scoringMode === 'rubric'
      ? {
          manualIndicators: [INDICADOR],
          indicatorPoints: [{ indicatorId: INDICADOR.id, points: 20 }],
        }
      : { manualIndicators: [], indicatorPoints: [] }),
    rubric,
    applyToActivityIds: [],
  });
  await abrir(page);
  await abrirNotas(page, code);
  return made.id;
}
async function abrirNotas(page: Page, code: string) {
  await ir(page, 'Calificaciones', 'Calificar');
  await page
    .getByRole('group', { name: 'Seleccionar curso' })
    .getByRole('button', { name: new RegExp(code) })
    .click();
  await page.getByRole('button', { name: new RegExp(`Práctica ${code}`) }).click();
}
/** Guarda, recarga la página y comprueba en el servidor y en la pantalla. */
async function guardarYVolver(page: Page, id: string, code: string, notas: (number | null)[]) {
  await page.getByRole('button', { name: 'Guardar notas del curso' }).click();
  await expect(page.getByText(/Calificaciones guardadas/)).toBeVisible();
  const { rows } = await api<GradesView>(page, 'grades', undefined, { activityId: id });
  expect(rows.map((row) => row.score)).toEqual(notas);
  await abrir(page);
  await abrirNotas(page, code);
}

test('puntaje directo', async ({ page }) => {
  const id = await preparar(page, 'PUNTOS', 'points', []);
  const notas = page.locator('input.score-input:not(.bulk-score-input)');
  await notas.nth(0).fill('18.25');
  await notas.nth(1).fill('0');
  await accesible(page);
  await guardarYVolver(page, id, 'PUNTOS', [18.25, 0, null]);
  await expect(notas.nth(0)).toHaveValue('18.25');
  await expect(notas.nth(1)).toHaveValue('0');
  await expect(notas.nth(2)).toHaveValue('');
});

for (const [nombre, modo, code, levels, elegir, notas] of [
  [
    'rúbrica',
    'rubric',
    'RUBRICA',
    [nivel('Insuficiente', 1), nivel('Suficiente', 2), nivel('Bueno', 3), nivel('Excelente', 4)],
    ['Bueno', 'Excelente'],
    [17.5, null, null],
  ],
  [
    'lista de cotejo',
    'checklist',
    'COTEJO',
    [nivel('No', 0), nivel('Sí', 1)],
    ['Sí', 'No'],
    [10, null, null],
  ],
  [
    'escala estimativa',
    'scale',
    'ESCALA',
    [nivel('Nunca', 0), nivel('A veces', 5), nivel('Siempre', 10)],
    ['A veces', 'Siempre'],
    [15, null, null],
  ],
] as const)
  test(nombre, async ({ page }) => {
    const id = await preparar(
      page,
      code,
      modo,
      criterios([...levels], modo === 'checklist' ? 10 : 1),
    );
    await page.getByRole('tab', { name: 'Tabla completa' }).click();
    const fila = page.getByRole('row').filter({ hasText: 'Ana Uno' });
    const boton = (index: number) =>
      fila.getByRole('button', { name: new RegExp(elegir[index]!) }).nth(index);
    await boton(0).click();
    await boton(1).click();
    await accesible(page);
    await guardarYVolver(page, id, code, [...notas]);
    await page.getByRole('tab', { name: 'Tabla completa' }).click();
    await expect(boton(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(boton(1)).toHaveAttribute('aria-pressed', 'true');
  });

test('captura directa, sin preparar la actividad', async ({ page }) => {
  await abrir(page);
  const course = await curso(page, 'DIRECTA', NOMBRES, { conNivel: false });
  await abrir(page);
  await ir(page, 'Calificaciones', 'Calificar');
  await page
    .getByRole('group', { name: 'Seleccionar curso' })
    .getByRole('button', { name: /DIRECTA/ })
    .click();
  await page.getByRole('tab', { name: /Captura directa/ }).click();
  // Sin capturas guardadas, el formulario ya viene abierto.
  await page.getByLabel('Qué evalúa el renglón 1').fill('Exposición oral');
  await page.getByLabel('Máximo del renglón 1').fill('10');
  while ((await page.getByLabel('Qué evalúa el renglón 2').count()) > 0)
    await page.getByRole('button', { name: 'Quitar renglón 2' }).click();
  await page.getByRole('button', { name: 'Guardar configuración y abrir matriz' }).click();
  await page.getByLabel('Ana Uno, Exposición oral').fill('9.5');
  await page.getByLabel('Rosa Tres, Exposición oral').fill('7');
  await page.getByRole('button', { name: 'Guardar notas' }).first().click();
  await expect
    .poll(async () => {
      const sheet = await api<{ batches: { scores: Record<string, unknown> }[] }>(
        page,
        'quick-grades',
        undefined,
        { courseId: course.id, period: 'P2' },
      );
      return JSON.stringify(sheet).match(/9\.5/) !== null;
    })
    .toBe(true);
  await page.reload();
  await ir(page, 'Calificaciones', 'Calificar');
  await page
    .getByRole('group', { name: 'Seleccionar curso' })
    .getByRole('button', { name: /DIRECTA/ })
    .click();
  await page.getByRole('tab', { name: /Captura directa/ }).click();
  await expect(page.getByLabel('Ana Uno, Exposición oral')).toHaveValue('9.5');
  await expect(page.getByLabel('Luis Dos, Exposición oral')).toHaveValue('');
});
