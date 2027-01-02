import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { Course, PeriodSheetView, QuickGradeSheet } from '../../src/lib/model';
import { abrir, accesible, api, curso, expect, ir, test } from './apoyo';

const NOMBRES = ['Ana Uno', 'Luis Dos', 'Rosa Tres'];
const captura = (page: Page, course: Course) =>
  api<QuickGradeSheet>(page, 'quick-grades', undefined, { courseId: course.id, period: 'P2' });
const cuadro = (page: Page, course: Course) =>
  api<PeriodSheetView>(page, 'period-sheet', undefined, { courseId: course.id, period: 'P2' });

async function abrirDirecta(page: Page, code: string) {
  await ir(page, 'Calificaciones', 'Calificar');
  await page
    .getByRole('group', { name: 'Seleccionar curso' })
    .getByRole('button', { name: new RegExp(code) })
    .click();
  await page.getByRole('tab', { name: /Captura directa/ }).click();
}
async function conCaptura(page: Page, code: string) {
  await abrir(page);
  const course = await curso(page, code, NOMBRES, { conNivel: false });
  await api(page, 'quick-grade-create', {
    courseId: course.id,
    period: 'P2',
    title: 'Primera parte',
    partNumber: 1,
    columns: [
      { label: 'Examen', maxPoints: 15, category: 'exam', partNumber: 1 },
      { label: 'Libreta', maxPoints: 10, category: 'notebook', partNumber: 1 },
    ],
  });
  await abrir(page);
  await abrirDirecta(page, code);
  return course;
}

test('lo escrito en la captura directa no se pierde al cambiar de pantalla ni sin internet', async ({
  page,
  context,
}) => {
  const course = await conCaptura(page, 'TABLA1');
  const nota = (nombre: string, renglon: string) => page.getByLabel(`${nombre}, ${renglon}`);
  await nota('Ana Uno', 'Examen').fill('12.5');
  await expect(page.getByText('Sin guardar; se conserva en este equipo')).toBeVisible();
  await accesible(page);

  await ir(page, null, 'Inicio');
  await abrirDirecta(page, 'TABLA1');
  await expect(nota('Ana Uno', 'Examen')).toHaveValue('12.5');

  // Con la copia de este equipo lista, se va el internet: guarda, cierra y abre otra vez.
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          Boolean(await caches.match('/', { cacheName: 'registro-copia:pagina' })) &&
          Boolean(navigator.serviceWorker.controller),
      ),
    )
    .toBe(true);
  await context.setOffline(true);
  await nota('Luis Dos', 'Examen').fill('0');
  await page.getByRole('button', { name: 'Guardar notas' }).click();
  await expect(page.getByText(/Notas guardadas en este equipo/)).toBeVisible();
  await expect(nota('Luis Dos', 'Examen')).toHaveValue('0');
  await page.reload();
  await expect(page.getByText(/1 guardado pendiente/)).toBeVisible();
  await abrirDirecta(page, 'TABLA1');
  await expect(nota('Ana Uno', 'Examen')).toHaveValue('12.5');
  await nota('Ana Uno', 'Libreta').fill('8');
  await page.getByRole('button', { name: 'Guardar notas' }).click();
  await expect(page.getByText(/Notas guardadas en este equipo/)).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByText('Todo quedó guardado')).toBeVisible({ timeout: 20_000 });
  const { batches, students } = await captura(page, course);
  const [examen, libreta] = batches[0]!.columns.map((column) => column.id) as [string, string];
  const de = (name: string) => batches[0]!.scores[students.find((item) => item.name === name)!.id];
  expect(de('Ana Uno')).toEqual({ [examen]: 12.5, [libreta]: 8 });
  expect(de('Luis Dos')).toEqual({ [examen]: 0 });
  expect(de('Rosa Tres')).toBeUndefined();

  // Después de enviarlo, la misma pantalla puede cambiar la configuración sin recargar.
  await page.getByRole('button', { name: 'Añadir renglón a esta parte' }).click();
  await page.getByLabel('Qué evalúa este renglón').fill('Tarea');
  await page.getByRole('button', { name: 'Añadir renglón', exact: true }).click();
  await expect(page.getByText('Renglón añadido a la matriz.')).toBeVisible();
  await expect(nota('Ana Uno', 'Tarea')).toHaveValue('');
});

test('si otro equipo cambió la misma nota, dice cuál y deja elegir', async ({ page, errores }) => {
  const course = await conCaptura(page, 'TABLA2');
  const nota = (nombre: string) => page.getByLabel(`${nombre}, Examen`);
  await nota('Ana Uno').fill('12');
  await nota('Luis Dos').fill('9');
  const { batches, students } = await captura(page, course);
  await api(page, 'quick-grade-cells', {
    requestId: randomUUID(),
    courseId: course.id,
    period: 'P2',
    batchId: batches[0]!.id,
    cells: [
      { studentId: students[0]!.id, columnId: batches[0]!.columns[0]!.id, before: null, score: 14 },
    ],
  });
  const guardar = page.getByRole('button', { name: 'Guardar notas' });
  await guardar.click();
  await expect(
    page.getByText(/La nota de Ana Uno en «Examen» cambió en otra sesión: ahora es 14/),
  ).toBeVisible();
  await expect(nota('Ana Uno')).toHaveValue('12');
  // El navegador anota en la consola la respuesta 409: es lo que se está probando.
  expect(errores.filter((error) => !/status of 409/.test(error))).toEqual([]);
  errores.length = 0;
  await guardar.click();
  await expect(page.getByText(/^Notas guardadas\./)).toBeVisible();
  await expect(guardar).toBeDisabled();
  const { scores } = (await captura(page, course)).batches[0]!;
  expect(students.map((student) => Object.values(scores[student.id] ?? {})[0] ?? null)).toEqual([
    12,
    9,
    null,
  ]);

  await nota('Rosa Tres').fill('3');
  await page.getByRole('button', { name: 'Descartar cambios' }).click();
  await expect(nota('Rosa Tres')).toHaveValue('');
});

test('la nota directa de una categoría se guarda sin internet y no estorba a otro curso', async ({
  page,
  context,
  errores,
}) => {
  await abrir(page);
  const course = await curso(page, 'TABLA3', NOMBRES, { conNivel: false });
  const other = await curso(page, 'TABLA4', NOMBRES, { conNivel: false });
  await abrir(page);
  await abrirDirecta(page, 'TABLA3');
  await page.getByRole('tab', { name: 'Examen', exact: true }).click();
  await page.getByRole('button', { name: 'Iniciar Examen' }).click();
  const nota = (nombre: string) =>
    page
      .getByRole('region', { name: 'Notas directas del período' })
      .getByLabel(`${nombre}, Examen`);
  await nota('Ana Uno').fill('20');
  await ir(page, null, 'Inicio');
  // En otro curso del mismo período se guarda una nota: el borrador de este sigue ahí.
  const sheet = await cuadro(page, other);
  const columnId = sheet.plan.columns[0]!.id;
  await api(page, 'period-sheet-cells', {
    requestId: randomUUID(),
    courseId: other.id,
    period: 'P2',
    cells: [{ studentId: sheet.rows[0]!.student.id, columnId, before: null, score: 11 }],
  });
  await abrirDirecta(page, 'TABLA3');
  await page.getByRole('tab', { name: 'Examen', exact: true }).click();
  await expect(nota('Ana Uno')).toHaveValue('20');

  await context.setOffline(true);
  await nota('Luis Dos').fill('18.5');
  await page.getByRole('button', { name: 'Guardar Examen' }).click();
  await expect(page.getByText(/Examen guardada en este equipo/)).toBeVisible();
  // La conexión vuelve mientras escribe otra nota: se pone al día sin interrumpir.
  await nota('Rosa Tres').fill('1');
  await context.setOffline(false);
  await expect(page.getByText('Todo quedó guardado')).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await expect(nota('Rosa Tres')).toBeFocused();
  await page.keyboard.type('7');
  await expect(nota('Rosa Tres')).toHaveValue('17');
  const scores = async (target: Course) =>
    (await cuadro(page, target)).rows.map((row) => row.result.scores[columnId]);
  expect(await scores(course)).toEqual([20, 18.5, null]);
  expect(await scores(other)).toEqual([11, null, null]);

  // Mientras tanto, otro equipo puso la nota de Rosa.
  const rosa = (await cuadro(page, course)).rows[2]!.student.id;
  await api(page, 'period-sheet-cells', {
    requestId: randomUUID(),
    courseId: course.id,
    period: 'P2',
    cells: [{ studentId: rosa, columnId, before: null, score: 9 }],
  });
  const guardar = page.getByRole('button', { name: 'Guardar Examen' });
  await guardar.click();
  await expect(
    page.getByText(/La nota de Rosa Tres en «Examen» cambió en otra sesión: ahora es 9/),
  ).toBeVisible();
  expect(errores.filter((error) => !/status of 409/.test(error))).toEqual([]);
  errores.length = 0;
  await guardar.click();
  await expect(page.getByText(/^Examen guardada\. El libro/)).toBeVisible();
  expect(await scores(course)).toEqual([20, 18.5, 17]);
});
