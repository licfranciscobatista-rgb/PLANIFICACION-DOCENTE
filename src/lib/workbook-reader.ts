import { openWorkbookArchive } from './workbook-archive';

/** Número de fila → número de columna (A = 1) → texto de la celda. */
export type SheetRows = Map<number, Map<number, string>>;

export interface WorkbookSheet {
  name: string;
  state: 'visible' | 'hidden' | 'veryHidden';
  /** Lee la hoja cuando se necesita; `null` si el libro la anuncia pero no la incluye. */
  read(): Promise<SheetRows | null>;
}
export interface Workbook {
  sheets: WorkbookSheet[];
  /** El libro cuenta las fechas desde 1904, como algunos creados en Mac. */
  date1904: boolean;
}

export const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024;
const MAX_ROWS = 50_000;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as const;
function decode(text: string) {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi,
    (all, hex, dec, name) => {
      if (name) return NAMED[name.toLowerCase() as keyof typeof NAMED];
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
}
/** Contenido de un nodo de texto, con o sin CDATA. */
function textOf(raw: string) {
  if (!raw.includes('<!')) return decode(raw);
  return raw
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->)/)
    .map((part) =>
      part.startsWith('<![CDATA[')
        ? part.slice(9, -3)
        : part.startsWith('<!--')
          ? ''
          : decode(part),
    )
    .join('');
}
function attribute(attributes: string, name: string) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
  return match ? decode(match[1] ?? match[2] ?? '') : null;
}

/**
 * Recorre las etiquetas pedidas en orden, sin construir el árbol del documento: una hoja de miles
 * de filas ocuparía decenas de veces su tamaño y detendría el servidor mientras se arma.
 */
function* tags(source: string, names: string) {
  const pattern = new RegExp(`<(/?)(?:[\\w.-]+:)?(${names})(?=[\\s/>])([^>]*?)(/?)>`, 'g');
  for (let match = pattern.exec(source); match; match = pattern.exec(source))
    yield {
      name: match[2]!,
      attributes: match[3]!,
      closes: match[1] === '/',
      empty: match[4] === '/',
      start: match.index,
      end: pattern.lastIndex,
    };
}

function readSharedStrings(source: string) {
  const strings: string[] = [];
  let current: string | null = null;
  let phonetic = false;
  let textFrom = -1;
  for (const tag of tags(source, 'si|t|rPh')) {
    if (tag.name === 'si') {
      if (tag.empty) strings.push('');
      else if (!tag.closes) current = '';
      else {
        strings.push(current ?? '');
        current = null;
      }
    } else if (tag.name === 'rPh') phonetic = !tag.closes && !tag.empty;
    else if (!tag.closes) textFrom = tag.empty ? -1 : tag.end;
    else if (textFrom >= 0) {
      if (current !== null && !phonetic) current += textOf(source.slice(textFrom, tag.start));
      textFrom = -1;
    }
  }
  return strings;
}

export function columnIndex(reference: string) {
  const letters = /^[A-Z]{1,3}/i.exec(reference)?.[0].toUpperCase() ?? '';
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index;
}
export function columnLetter(index: number) {
  let letters = '';
  for (let rest = index; rest > 0; rest = Math.floor((rest - 1) / 26))
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  return letters;
}

function readRows(source: string, shared: string[], sheetName: string): SheetRows {
  const rows: SheetRows = new Map();
  let rowNumber = 0;
  let column = 0;
  let cells: Map<number, string> | null = null;
  let cell: { type: string | null; value: string; inline: string } | null = null;
  let textFrom = -1;
  const finishCell = () => {
    if (!cell || !cells) return;
    const index = Number(cell.value);
    const text =
      cell.type === 's'
        ? cell.value && Number.isInteger(index)
          ? (shared[index] ?? '')
          : ''
        : cell.type === 'inlineStr'
          ? cell.inline
          : cell.value;
    cells.set(column, text.trim());
    cell = null;
  };
  for (const tag of tags(source, 'row|c|v|t')) {
    if (tag.name === 'row') {
      if (tag.closes) {
        cells = null;
        continue;
      }
      // Algunos programas omiten la referencia: la fila es la siguiente a la anterior.
      const given = attribute(tag.attributes, 'r');
      const number = given === null ? rowNumber + 1 : Number(given);
      cells = null;
      column = 0;
      if (!Number.isInteger(number) || number < 1) continue;
      rowNumber = number;
      if (tag.empty) continue;
      cells = rows.get(number) ?? new Map<number, string>();
      rows.set(number, cells);
      if (rows.size > MAX_ROWS)
        throw new Error(`La hoja «${sheetName}» supera el límite de ${MAX_ROWS} filas.`);
    } else if (tag.name === 'c') {
      if (tag.closes) {
        finishCell();
        continue;
      }
      if (!cells) continue;
      const given = attribute(tag.attributes, 'r');
      const index = given === null ? column + 1 : columnIndex(given);
      if (!index) continue;
      column = index;
      cell = { type: attribute(tag.attributes, 't'), value: '', inline: '' };
      if (tag.empty) finishCell();
    } else if (!tag.closes) textFrom = tag.empty ? -1 : tag.end;
    else if (textFrom >= 0) {
      if (cell) {
        const text = textOf(source.slice(textFrom, tag.start));
        if (tag.name === 'v') cell.value ||= text.trim();
        else cell.inline += text;
      }
      textFrom = -1;
    }
  }
  return rows;
}

function partPath(target: string) {
  const parts: string[] = [];
  for (const part of (target.startsWith('/') ? target.slice(1) : `xl/${target}`).split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/** Abre un .xlsx o .xlsm. Las hojas se leen una a una, con los límites de `openWorkbookArchive`. */
export async function openWorkbook(input: ArrayBuffer | Uint8Array): Promise<Workbook> {
  if (!input.byteLength) throw new Error('Selecciona un libro de Excel que no esté vacío.');
  if (input.byteLength > MAX_WORKBOOK_BYTES) throw new Error('El libro supera el límite de 25 MB.');
  const archive = await openWorkbookArchive(input);
  const book = await archive.text('xl/workbook.xml');
  const relationships = await archive.text('xl/_rels/workbook.xml.rels');
  if (book === null || relationships === null)
    throw new Error('El archivo no contiene una estructura de libro Excel compatible.');
  const targets = new Map<string, string>();
  for (const tag of tags(relationships, 'Relationship')) {
    const id = attribute(tag.attributes, 'Id');
    const target = attribute(tag.attributes, 'Target');
    if (id && target) targets.set(id, target);
  }
  let shared: Promise<string[]> | undefined;
  const sharedStrings = () =>
    (shared ??= archive.text('xl/sharedStrings.xml').then((text) => readSharedStrings(text ?? '')));

  const sheets: WorkbookSheet[] = [];
  let date1904 = false;
  for (const tag of tags(book, 'workbookPr|sheet')) {
    if (tag.closes) continue;
    if (tag.name === 'workbookPr') {
      date1904 = ['1', 'true'].includes(attribute(tag.attributes, 'date1904') ?? '');
      continue;
    }
    const name = attribute(tag.attributes, 'name');
    const target = targets.get(attribute(tag.attributes, '[\\w.-]+:id') ?? '');
    if (!name) continue;
    const state = attribute(tag.attributes, 'state');
    sheets.push({
      name,
      state: state === 'hidden' || state === 'veryHidden' ? state : 'visible',
      async read() {
        const text = target ? await archive.text(partPath(target)) : null;
        if (text === null) return null;
        if (!/<(?:[\w.-]+:)?worksheet[\s>]/.test(text))
          throw new Error(`El archivo tiene una hoja inválida («${name}»).`);
        return readRows(text, await sharedStrings(), name);
      },
    });
  }
  return { sheets, date1904 };
}
