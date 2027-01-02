import { expect, test, type Page } from '@playwright/test';
import type { GradesView } from '../../../src/lib/model';
import {
  abrir,
  api,
  crearActividad,
  crearCurso,
  elegirCurso,
  guardar,
  ir,
  recargar,
  type Metodo,
} from '../apoyo';

// Cada modo de calificar: se escribe en pantalla, se guarda, se recarga y la nota sigue ahí.

const NOMBRES = ['Ana Uno', 'Luis Dos', 'Rosa Tres'];

async function abrirNotas(page: Page, code: string) {
  await ir(page, 'Calificaciones', 'Calificar');
  await elegirCurso(page, code);
  await page.getByRole('button', { name: new RegExp(`Práctica ${code}`) }).click();
}

async function preparar(page: Page, code: string, metodo: Metodo, niveles?: [string, number][]) {
  await abrir(page);
  const course = await crearCurso(page, code, NOMBRES);
  const { id } = await crearActividad(
    page,
    course,
    `Práctica ${code}`,
    '2026-11-12',
    metodo,
    niveles,
  );
  await recargar(page);
  await abrirNotas(page, code);
  return id;
}

async function guardarYRecargar(page: Page, id: string, code: string, notas: (number | null)[]) {
  await guardar(page, 'grades', page.getByRole('button', { name: 'Guardar notas del curso' }));
  const { rows } = await api<GradesView>(page, 'grades', undefined, { activityId: id });
  expect(rows.map((row) => row.score)).toEqual(notas);
  await recargar(page);
  await abrirNotas(page, code);
}

test('puntaje directo, con decimales y con cero', async ({ page }) => {
  const id = await preparar(page, 'PUNTOS', 'points');
  const nota = (nombre: string) => page.getByLabel(`Nota ${nombre}`, { exact: true });
  await nota('Ana Uno').fill('18.25');
  await nota('Luis Dos').fill('0');
  await guardarYRecargar(page, id, 'PUNTOS', [18.25, 0, null]);
  await expect(nota('Ana Uno')).toHaveValue('18.25');
  await expect(nota('Luis Dos')).toHaveValue('0');
  // Lo que no se calificó sigue pendiente: no se convierte en cero.
  await expect(nota('Rosa Tres')).toHaveValue('');
});

const MODOS: {
  nombre: string;
  metodo: Metodo;
  code: string;
  niveles: [string, number][];
  elegir: [string, string];
  nota: number;
}[] = [
  {
    nombre: 'rúbrica',
    metodo: 'rubric',
    code: 'RUBRICA',
    niveles: [
      ['Insuficiente', 1],
      ['Suficiente', 2],
      ['Bueno', 3],
      ['Excelente', 4],
    ],
    elegir: ['Bueno', 'Excelente'],
    nota: 17.5,
  },
  {
    nombre: 'lista de cotejo',
    metodo: 'checklist',
    code: 'COTEJO',
    niveles: [
      ['No', 0],
      ['Sí', 1],
    ],
    elegir: ['Sí', 'No'],
    nota: 10,
  },
  {
    nombre: 'escala estimativa',
    metodo: 'scale',
    code: 'ESCALA',
    niveles: [
      ['Nunca', 0],
      ['A veces', 5],
      ['Siempre', 10],
    ],
    elegir: ['A veces', 'Siempre'],
    nota: 15,
  },
];

for (const { nombre, metodo, code, niveles, elegir, nota } of MODOS)
  test(nombre, async ({ page }) => {
    const id = await preparar(page, code, metodo, niveles);
    const criterio = (index: number) =>
      page
        .getByRole('row')
        .filter({ hasText: 'Ana Uno' })
        .getByRole('button', { name: new RegExp(elegir[index]!) })
        .nth(index);
    await page.getByRole('tab', { name: 'Tabla completa' }).click();
    await criterio(0).click();
    await criterio(1).click();
    await guardarYRecargar(page, id, code, [nota, null, null]);
    await page.getByRole('tab', { name: 'Tabla completa' }).click();
    await expect(criterio(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(criterio(1)).toHaveAttribute('aria-pressed', 'true');
  });

test('captura rápida, sin preparar la actividad', async ({ page }) => {
  await abrir(page);
  await crearCurso(page, 'RAPIDA', NOMBRES);
  await recargar(page);
  const abrirCaptura = async () => {
    await ir(page, 'Calificaciones', 'Calificar');
    await elegirCurso(page, 'RAPIDA');
    await page.getByRole('tab', { name: /Captura directa/ }).click();
  };
  await abrirCaptura();
  await page.getByLabel('Qué evalúa el renglón 1').fill('Exposición oral');
  await page.getByLabel('Máximo del renglón 1').fill('10');
  while ((await page.getByLabel('Qué evalúa el renglón 2').count()) > 0)
    await page.getByRole('button', { name: 'Quitar renglón 2' }).click();
  await page.getByRole('button', { name: 'Guardar configuración y abrir matriz' }).click();
  await page.getByLabel('Ana Uno, Exposición oral').fill('9.5');
  await page.getByLabel('Luis Dos, Exposición oral').fill('0');
  await guardar(
    page,
    'quick-grade-cells',
    page.getByRole('button', { name: 'Guardar notas' }).first(),
  );
  await recargar(page);
  await abrirCaptura();
  await expect(page.getByLabel('Ana Uno, Exposición oral')).toHaveValue('9.5');
  await expect(page.getByLabel('Luis Dos, Exposición oral')).toHaveValue('0');
  await expect(page.getByLabel('Rosa Tres, Exposición oral')).toHaveValue('');
});
