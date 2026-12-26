import JSZip from 'jszip';
import { columnLetter, openWorkbook } from '../../src/lib/workbook-reader';

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Edita celdas de un libro como lo haría el docente en Excel. `null` deja la celda vacía. */
export async function editWorkbook(
  bytes: Uint8Array,
  edits: { sheet: string; student?: string; column: RegExp; value: number | string | null }[],
) {
  const { sheets } = await openWorkbook(bytes);
  const zip = await JSZip.loadAsync(bytes);
  for (const { sheet, student, column, value } of edits) {
    const index = sheets.findIndex((item) => item.name === sheet);
    const rows = (await sheets[index]!.read())!;
    const [headerRow, header] = [...rows].find(([, cells]) =>
      [...cells.values()].includes('Estudiante'),
    )!;
    const at = [...header].find(([, text]) => column.test(text));
    const row = student
      ? [...rows].find(([, cells]) => [...cells.values()].includes(student))?.[0]
      : headerRow;
    if (!at || !row) throw new Error(`No está ${student ?? 'el encabezado'} en ${sheet} ${column}`);
    const reference = `${columnLetter(at[0])}${row}`;
    const path = `xl/worksheets/sheet${index + 1}.xml`;
    const xml = await zip.file(path)!.async('string');
    const cell = new RegExp(`<c r="${reference}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
    if (!cell.test(xml)) throw new Error(`Falta la celda ${reference} en ${sheet}`);
    const content =
      value === null
        ? ''
        : typeof value === 'number'
          ? `<v>${value}</v>`
          : `<is><t>${escapeXml(value)}</t></is>`;
    zip.file(
      path,
      xml.replace(
        cell,
        () =>
          `<c r="${reference}"${typeof value === 'string' ? ' t="inlineStr"' : ''}>${content}</c>`,
      ),
    );
  }
  return zip.generateAsync({ type: 'uint8array' });
}

/** Quita o cambia un dato de la hoja oculta `_meta`. */
export async function editMeta(bytes: Uint8Array, change: (xml: string) => string) {
  const { sheets } = await openWorkbook(bytes);
  const path = `xl/worksheets/sheet${sheets.findIndex((item) => item.name === '_meta') + 1}.xml`;
  const zip = await JSZip.loadAsync(bytes);
  zip.file(path, change(await zip.file(path)!.async('string')));
  return zip.generateAsync({ type: 'uint8array' });
}
