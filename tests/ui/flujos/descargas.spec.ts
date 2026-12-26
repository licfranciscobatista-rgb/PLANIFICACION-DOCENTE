import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { abrir, calificar, crearActividad, crearCurso, ir, pasarLista, recargar } from '../apoyo';

async function descargar(page: Page, nombre: RegExp) {
  const [archivo] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('link', { name: nombre })
      .or(page.getByRole('button', { name: nombre }))
      .click(),
  ]);
  return { nombre: archivo.suggestedFilename(), bytes: await readFile(await archivo.path()) };
}
const esPdf = (bytes: Uint8Array) => Buffer.from(bytes.subarray(0, 4)).toString() === '%PDF';

test('los boletines traen un PDF por estudiante activo, y el reporte es un PDF', async ({
  page,
}) => {
  await abrir(page);
  const course = await crearCurso(page, 'DOCS', ['Ana Uno', 'Luis Dos', 'Rosa Tres']);
  await pasarLista(page, course, '2026-11-10');
  const actividad = await crearActividad(page, course, 'Ensayo', '2026-11-11');
  await calificar(page, actividad, course, (index) => 12 + index);
  expect(course.students.every((student) => student.active)).toBe(true);
  await recargar(page);
  await ir(page, undefined, /^Reporte (final )?a Dirección$/);
  await page.getByRole('combobox', { name: 'Curso', exact: true }).selectOption(course.id);
  await expect(page.getByRole('heading', { name: /DOCS/ }).first()).toBeVisible();

  const reporte = await descargar(page, /Descargar PDF oficial|Reporte para Dirección/);
  expect(reporte.nombre).toMatch(/\.pdf$/);
  expect(esPdf(reporte.bytes)).toBe(true);

  const boletines = await descargar(page, /Boletines del curso/);
  expect(boletines.nombre).toMatch(/^boletines-docs-.*\.zip$/);
  const { files } = await JSZip.loadAsync(boletines.bytes);
  expect(Object.keys(files).sort()).toEqual([
    '01-ana-uno.pdf',
    '02-luis-dos.pdf',
    '03-rosa-tres.pdf',
  ]);
  for (const [nombre, file] of Object.entries(files))
    expect(esPdf(await file.async('uint8array')), `${nombre} es un PDF`).toBe(true);
});

test('el registro oficial de asistencia se descarga en PDF', async ({ page }) => {
  await abrir(page);
  const course = await crearCurso(page, 'ASIST', ['Ana Uno', 'Luis Dos']);
  await pasarLista(page, course, '2026-11-10');
  await recargar(page);
  await ir(page, undefined, 'Configuración');
  await page.getByRole('combobox', { name: 'Curso', exact: true }).selectOption(course.id);
  const [archivo] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('listitem')
      .filter({ hasText: 'Registro oficial de asistencia' })
      .getByRole('button', { name: 'Descargar' })
      .click(),
  ]);
  expect(esPdf(await readFile(await archivo.path()))).toBe(true);
});

test('el calendario se descarga en .ics con sus actividades', async ({ page }) => {
  await abrir(page);
  const course = await crearCurso(page, 'ICAL', ['Ana Uno']);
  await crearActividad(page, course, 'Entrega del proyecto', '2026-12-10');
  await recargar(page);
  await ir(page, 'Planificación por período', 'Calendario');
  const calendario = await descargar(page, /Descargar calendario|iCal|\.ics/);
  expect(calendario.nombre).toMatch(/\.ics$/);
  const texto = calendario.bytes.toString();
  expect(texto).toMatch(/^BEGIN:VCALENDAR\r\n/);
  expect(texto.match(/BEGIN:VEVENT/g)?.length ?? 0).toBeGreaterThanOrEqual(1);
  expect(texto).toContain('Entrega del proyecto');
  expect(texto.trimEnd()).toMatch(/END:VCALENDAR$/);
});
