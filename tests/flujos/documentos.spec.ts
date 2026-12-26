import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import { openWorkbook } from '../../src/lib/workbook-reader';
import { abrir, accesible, curso, evaluar, expect, ir, pasarLista, test } from './apoyo';

const NOMBRES = ['Zoë D’Óleo', 'Luis Peña', 'Rosa Marte'];

async function descargar(page: Page, name: RegExp) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name }).or(page.getByRole('button', { name })).click(),
  ]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

test('el curso se descarga en Excel, PDF y .zip, y cada archivo se abre', async ({ page }) => {
  await abrir(page);
  const course = await curso(page, 'DOCS', NOMBRES);
  await pasarLista(page, course, '2026-11-10', () => 'P');
  await evaluar(page, course, 'Ensayo', '2026-11-11', (index) => 12 + index);
  await page.reload();
  await ir(page, null, 'Reporte a Dirección');
  await page.getByRole('combobox', { name: 'Curso', exact: true }).selectOption(course.id);
  await expect(page.getByRole('heading', { name: /Sábana consolidada final, DOCS/ })).toBeVisible();

  for (const [name, expected] of [
    [/Reporte para Dirección/, /^reporte-final-direccion-docs-p2\.pdf$/],
    [/Cuadernillo de evidencias/, /^cuadernillo-evidencias-docs-p2\.pdf$/],
    [/Sábana anual para firmar/, /^sabana-anual-docs\.pdf$/],
  ] as const) {
    const file = await descargar(page, name);
    expect(file.name).toMatch(expected);
    expect(file.bytes.subarray(0, 5).toString()).toBe('%PDF-');
  }
  const zip = await JSZip.loadAsync((await descargar(page, /Boletines del curso/)).bytes);
  expect(Object.keys(zip.files)).toHaveLength(NOMBRES.length);
  const { sheets } = await openWorkbook((await descargar(page, /Libro de calificaciones/)).bytes);
  const load = [...(await sheets.find((sheet) => sheet.name === 'Carga')!.read())!.values()];
  expect(load.slice(1).map((row) => row.get(3))).toEqual(NOMBRES);

  await page.getByRole('button', { name: 'Ver el diagnóstico' }).click();
  await expect(page.getByRole('heading', { name: /volver a enseñar en DOCS/ })).toBeVisible();
  await accesible(page);
});

test('un respaldo descargado se comprueba, y uno alterado se detecta', async ({ page }) => {
  await abrir(page);
  await curso(page, 'RESP', NOMBRES);
  await ir(page, null, 'Historial y respaldo');
  const { bytes } = await descargar(page, /Descargar respaldo/);
  await page.getByRole('button', { name: 'Comprobar un respaldo' }).click();
  const file = page.getByLabel('Archivo .zip del respaldo');
  await file.setInputFiles({ name: 'respaldo.zip', mimeType: 'application/zip', buffer: bytes });
  await expect(page.getByText(/El respaldo de 2026–2027 está completo/)).toBeVisible();

  const altered = await JSZip.loadAsync(bytes);
  const path = 'backup/workspace-export.json';
  altered.file(path, (await altered.file(path)!.async('string')).replace('Luis Peña', 'Luis Otro'));
  await file.setInputFiles({
    name: 'alterado.zip',
    mimeType: 'application/zip',
    buffer: await altered.generateAsync({ type: 'nodebuffer' }),
  });
  await expect(page.getByText('Este archivo no es un respaldo confiable:')).toBeVisible();
});

test('un acta emitida se verifica, y con un cambio deja de ser auténtica', async ({ page }) => {
  await abrir(page);
  const course = await curso(page, 'ACTA', NOMBRES);
  await evaluar(page, course, 'Prueba final', '2026-11-11', () => 18);
  await page.reload();
  await ir(page, 'Cursos', 'Ajustes avanzados');
  await page.getByRole('button', { name: 'Entregar un curso' }).click();
  await page
    .getByRole('dialog')
    .getByRole('combobox', { name: 'Curso', exact: true })
    .selectOption(course.id);
  await page.getByLabel('Correo del docente que lo recibe').fill('relevo@escuela.do');
  await page.getByLabel('Motivo').fill('Reasignación del centro');
  await accesible(page);
  await page.getByRole('button', { name: 'Emitir acta y código' }).click();
  await expect(page.getByText('Entrega lista')).toBeVisible();
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByText('esperando a que lo reciban')).toBeVisible();

  await page.getByRole('button', { name: 'Ver acta' }).first().click();
  const pdf = await descargar(page, /PDF para firmar/);
  expect(pdf.name).toMatch(/^acta-acta-entrega-v1\.pdf$/);
  const markdown = (await descargar(page, /Descargar \.md/)).bytes.toString();
  await page.getByRole('button', { name: 'Cerrar ventana' }).click();

  await page.getByRole('button', { name: 'Verificar un acta', exact: true }).click();
  const verify = page.locator('.verifier input[type=file]');
  const upload = (name: string, text: string) =>
    verify.setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) });
  await upload('acta.md', markdown);
  await expect(page.locator('.verifier-result.is-authentic')).toBeVisible();
  await upload('acta-cambiada.md', markdown.replace('Luis Peña', 'Luis Otro'));
  await expect(page.locator('.verifier-result.is-altered')).toBeVisible();
  await accesible(page);
  await page.getByRole('button', { name: 'Cerrar ventana' }).click();

  // Mientras espera, el curso no se puede editar; al cancelar vuelve tal como estaba.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Cancelar entrega' }).first().click();
  await expect(page.getByText('esperando a que lo reciban')).toHaveCount(0);
});
