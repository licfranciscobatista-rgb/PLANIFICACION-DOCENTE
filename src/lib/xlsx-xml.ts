import { DOMParser } from '@xmldom/xmldom';

export function parseXlsxXml(
  source: string,
  part: string,
  errorPrefix = 'El archivo Excel tiene un XML inválido',
): Document {
  const doc = new DOMParser({
    errorHandler: { warning: () => undefined, error: () => undefined, fatalError: () => undefined },
  }).parseFromString(source, 'application/xml');
  if (!doc.documentElement || doc.getElementsByTagName('parsererror').length)
    throw new Error(`${errorPrefix} (${part}).`);
  return doc;
}

export function xlsxDescendants(node: Document | Element, localName: string): Element[] {
  return Array.from(node.getElementsByTagName('*')).filter(
    (element) => element.localName === localName,
  );
}

export function normalizeXlsxTarget(target: string): string {
  const absolute = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const parts: string[] = [];
  for (const part of absolute.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

export function xlsxColumnIndex(reference: string): number {
  const letters = reference.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? '';
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index;
}

export function xlsxCellText(cell: Element, sharedStrings: string[]): string {
  const type = cell.getAttribute('t');
  const value = xlsxDescendants(cell, 'v')[0];
  if (type === 's' && value) {
    const index = Number(value.textContent);
    return Number.isInteger(index) ? (sharedStrings[index] ?? '') : '';
  }
  if (type === 'inlineStr')
    return xlsxDescendants(cell, 't')
      .map((node) => node.textContent ?? '')
      .join('');
  return value?.textContent?.trim() ?? '';
}
