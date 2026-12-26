import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { Page } from '@playwright/test';
import { abrir, accesible, curso, evaluar, expect, ir, test } from './apoyo';

const NOMBRES = ['Camila Ureña', 'Diego Peña', 'Elena Soto'];

async function descargar(page: Page, name: RegExp) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name }).or(page.getByRole('button', { name })).click(),
  ]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

test('un respaldo .zip se prueba sin guardar y se restaura como copia en otro año escolar', async ({
  page,
  errores,
}) => {
  await abrir(page);
  await curso(page, 'REST1', NOMBRES);
  await ir(page, null, 'Historial y respaldo');

  const { bytes } = await descargar(page, /Descargar respaldo/);
  await page.getByRole('button', { name: 'Comprobar un respaldo' }).click();

  const fileInput = page.getByLabel('Archivo .zip del respaldo');
  await fileInput.setInputFiles({
    name: 'respaldo-rest1.zip',
    mimeType: 'application/zip',
    buffer: bytes,
  });
  await expect(page.getByText(/El respaldo de 2026–2027 está completo/)).toBeVisible();
  await accesible(page);

  // El año abierto tiene cursos: solo se ofrece una copia, y nunca en un año por venir.
  await expect(page.getByLabel(/En el año escolar que tienes abierto/)).toBeDisabled();
  const year = page.getByLabel('Año escolar de la copia');
  await expect(year).toHaveValue('2025-2026');
  await accesible(page);
  await year.fill('2040-2041');
  await page.getByRole('button', { name: 'Probar sin guardar' }).click();
  await expect(page.getByText(/2040-2041 todavía no ha empezado en tu cuenta/)).toBeVisible();
  // El navegador anota en la consola la respuesta 409, que aquí es la esperada.
  expect(errores.splice(0)).toEqual([expect.stringContaining('409')]);

  await year.fill('2023-2024');
  await page.getByRole('button', { name: 'Probar sin guardar' }).click();
  await expect(page.getByText(/se pueden restaurar \d+ cursos? y \d+ estudiantes/)).toBeVisible();
  await page.getByRole('button', { name: 'Restaurar respaldo' }).click();
  await expect(page.getByText(/Respaldo restaurado en/)).toBeVisible();
  await accesible(page);

  await page.getByRole('button', { name: 'Abrir año escolar 2023-2024' }).click();
  await expect(page.locator('.year-pill')).toHaveText('2023–2024');
  await page.waitForLoadState('networkidle');
  await page.keyboard.press('Control+K');
  await page.keyboard.type('camila ure');
  await page.keyboard.press('Enter');
  await expect(page.locator('.breadcrumb')).toContainText('Perfil del estudiante');
  await expect(page.getByRole('heading', { name: /Camila Ureña/ }).first()).toBeVisible();
});

test('el Libro Excel .xlsx se descarga, se edita offline y se reimporta con vista previa celda por celda', async ({
  page,
}) => {
  await abrir(page);
  const course = await curso(page, 'XLS1', NOMBRES);
  await evaluar(page, course, 'Taller Funciones', '2026-11-12', (idx) => 14 + idx);
  await page.reload();

  await ir(page, null, 'Importación de datos');
  await page
    .locator('label.preferences-option', { hasText: 'Calificaciones del libro en Excel' })
    .click();
  await page.getByRole('button', { name: /Siguiente: elegir archivo/ }).click();

  await page
    .locator('.import-step-body')
    .getByRole('combobox', { name: 'Curso' })
    .selectOption(course.id);

  const { bytes: xlsxBytes } = await descargar(page, /Descargar libro actual/);

  // Editar en la hoja del período donde se creó Act.1 la calificación del primer estudiante (fila 5, columna E -> 19)
  const zip = await JSZip.loadAsync(xlsxBytes);
  let targetSheetPath = 'xl/worksheets/sheet3.xml';
  for (const idx of [2, 3, 4, 5]) {
    const candidate = `xl/worksheets/sheet${idx}.xml`;
    const xml = await zip.file(candidate)?.async('string');
    if (xml?.includes('Act.1:')) {
      targetSheetPath = candidate;
      break;
    }
  }
  const sheetXml = await zip.file(targetSheetPath)!.async('string');
  const doc = new DOMParser().parseFromString(sheetXml, 'application/xml');
  const rows = Array.from(doc.getElementsByTagName('*')).filter((el) => el.localName === 'row');
  const row5 = rows.find((r) => Number(r.getAttribute('r')) === 5)!;
  const cellE5 = Array.from(row5.getElementsByTagName('*')).find(
    (c) => c.localName === 'c' && c.getAttribute('r') === 'E5',
  )!;
  while (cellE5.firstChild) cellE5.removeChild(cellE5.firstChild);
  cellE5.removeAttribute('t');
  const vNode = doc.createElement('v');
  vNode.appendChild(doc.createTextNode('19'));
  cellE5.appendChild(vNode);
  zip.file(targetSheetPath, new XMLSerializer().serializeToString(doc));
  const editedBuffer = await zip.generateAsync({ type: 'nodebuffer' });

  await page.getByLabel('Archivo Excel editado (.xlsx)').setInputFiles({
    name: 'libro-editado.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: editedBuffer,
  });

  await expect(page.getByText(/Cambios detectados:/)).toBeVisible();
  await expect(page.getByRole('cell', { name: /Camila Ureña/ })).toBeVisible();
  await accesible(page);

  await page.getByRole('button', { name: /Guardar 1 cambio verificado/ }).click();
  await expect(page.getByText('Guardado: 1 calificación en 1 actividad.')).toBeVisible();
});
