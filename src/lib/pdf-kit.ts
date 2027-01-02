import { rgb, type PDFDocument, type PDFPage } from 'pdf-lib';
import { formatReportTimestamp } from './school-clock';

/** Piezas comunes de los PDF: texto seguro, colores, encabezado, cifras y firmas. */
export type PdfFont = Awaited<ReturnType<PDFDocument['embedFont']>>;
export interface PdfFonts {
  regular: PdfFont;
  bold: PdfFont;
}

/** Carta vertical. */
export const PAGE_W = 612;
export const PAGE_H = 792;
export const M = 36;
export const CONTENT_W = PAGE_W - M * 2;

export const C_TEAL = rgb(0.09, 0.47, 0.43);
export const C_TEAL_LIGHT = rgb(0.9, 0.96, 0.95);
export const C_BLUE = rgb(0.22, 0.47, 0.72);
export const C_AMBER = rgb(0.76, 0.53, 0.14);
export const C_RED = rgb(0.78, 0.32, 0.28);
export const C_INK = rgb(0.11, 0.15, 0.17);
export const C_MUTED = rgb(0.39, 0.45, 0.48);
export const C_LINE = rgb(0.82, 0.86, 0.88);
export const C_BG = rgb(0.96, 0.97, 0.98);
export const C_WHITE = rgb(1, 1, 1);

export const shortDate = (value: string) => {
  const [year, month, day] = value.split('-');
  return day && month && year ? `${day}/${month}/${year}` : value;
};

/** Fecha y hora de emisión. Sin la zona, que no cabe en la columna del encabezado. */
export const issuedNow = () => `Emitido: ${formatReportTimestamp().replace(/ \(.*\)$/, '')}`;

/** Lo que Helvetica sabe escribir (Windows-1252). Con otro signo, pdf-lib se niega a dibujar. */
/** Nota al pie de las tablas que marcan con † un período recuperado. */
export const RECOVERED_NOTE =
  '† Con recuperación. La nota de antes está en la sábana anual y en la ficha del estudiante.';
const PRINTABLE = /[\x20-\x7E\xA0-\xFF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/;
const REPLACEMENTS: Record<string, string> = { '→': '->', '←': '<-', '≥': '>=', '≤': '<=' };

/**
 * El texto tal como puede salir en un PDF. Un signo que la letra no tiene se escribe sin su adorno
 * (ş como s) y, si ni así existe, se omite: un emoji en el nombre de un curso no debe impedir el PDF.
 */
export function pdfText(value: string): string {
  return [...value.normalize('NFC').replace(/\s+/g, ' ')]
    .map((char) => {
      if (PRINTABLE.test(char)) return char;
      if (REPLACEMENTS[char]) return REPLACEMENTS[char];
      const plain = char.normalize('NFKD').replace(/\p{M}/gu, '');
      return [...plain].every((item) => PRINTABLE.test(item)) ? plain : '';
    })
    .join('');
}

/** El texto en una sola línea; si no cabe, termina en puntos suspensivos. */
export function fitText(value: string, font: PdfFont, size: number, maxWidth: number): string {
  const clean = pdfText(value);
  if (font.widthOfTextAtSize(clean, size) <= maxWidth) return clean;
  let cut = clean;
  while (cut && font.widthOfTextAtSize(`${cut.trimEnd()}…`, size) > maxWidth)
    cut = cut.slice(0, -1);
  return cut ? `${cut.trimEnd()}…` : '';
}

/** El texto en varias líneas. Si no cabe todo, la última termina en puntos suspensivos. */
export function wrapText(
  value: string,
  font: PdfFont,
  size: number,
  maxWidth: number,
  maxLines = 3,
): string[] {
  const words = pdfText(value).split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const [index, word] of words.entries()) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (lines.length === maxLines - 1) {
      // Se pasa del ancho a propósito: así el recorte deja la marca de que falta texto.
      current = [current, ...words.slice(index)].join(' ');
      break;
    }
    lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  return lines.map((line) => fitText(line, font, size, maxWidth));
}

export function drawHeader(
  page: PDFPage,
  regular: PdfFont,
  bold: PdfFont,
  eyebrow: string,
  title: string,
  subtitle: string,
  rightLines: string[],
  demo: boolean,
): number {
  const { width, height } = page.getSize();
  const contentWidth = width - M * 2;
  page.drawRectangle({ x: 0, y: height - 12, width, height: 12, color: C_TEAL });
  let y = height - 34;
  page.drawText(pdfText(eyebrow), { x: M, y, size: 7.5, font: bold, color: C_TEAL });
  if (demo) {
    page.drawText('MODO DEMOSTRACIÓN', {
      x: width - M - bold.widthOfTextAtSize('MODO DEMOSTRACIÓN', 7.5),
      y,
      size: 7.5,
      font: bold,
      color: C_AMBER,
    });
  }
  y -= 17;
  page.drawText(fitText(title, bold, 14, contentWidth * 0.62), {
    x: M,
    y,
    size: 14,
    font: bold,
    color: C_INK,
  });
  let ry = y + 3;
  // Un nombre largo pasa a otra línea: en algún documento es el único sitio donde aparece.
  for (const line of rightLines.flatMap((text) =>
    wrapText(text, regular, 8.2, contentWidth * 0.36, 2),
  )) {
    const w = regular.widthOfTextAtSize(line, 8.2);
    page.drawText(line, { x: width - M - w, y: ry, size: 8.2, font: regular, color: C_MUTED });
    ry -= 11;
  }
  // Una asignatura larga pasa a la segunda línea; la columna derecha ya deja ese espacio.
  y -= 13;
  for (const [index, line] of wrapText(subtitle, regular, 8.5, contentWidth * 0.62, 2).entries()) {
    y -= index * 11;
    page.drawText(line, { x: M, y, size: 8.5, font: regular, color: C_MUTED });
  }
  const lineY = Math.min(y - 10, ry - 2);
  page.drawLine({
    start: { x: M, y: lineY },
    end: { x: width - M, y: lineY },
    thickness: 0.8,
    color: C_LINE,
  });
  return lineY - 14;
}

export function drawKpiRow(
  page: PDFPage,
  regular: PdfFont,
  bold: PdfFont,
  yTop: number,
  items: { label: string; value: string; note?: string; accent?: ReturnType<typeof rgb> }[],
) {
  const gap = 8;
  const boxW = (CONTENT_W - gap * (items.length - 1)) / items.length;
  const boxH = 48;
  items.forEach((item, index) => {
    const x = M + index * (boxW + gap);
    page.drawRectangle({
      x,
      y: yTop - boxH,
      width: boxW,
      height: boxH,
      color: C_BG,
      borderColor: C_LINE,
      borderWidth: 0.7,
    });
    page.drawRectangle({
      x,
      y: yTop - 3,
      width: boxW,
      height: 3,
      color: item.accent ?? C_TEAL,
    });
    page.drawText(fitText(item.label, regular, 7.2, boxW - 12), {
      x: x + 6,
      y: yTop - 15,
      size: 7.2,
      font: regular,
      color: C_MUTED,
    });
    page.drawText(fitText(item.value, bold, 12, boxW - 12), {
      x: x + 6,
      y: yTop - 31,
      size: 12,
      font: bold,
      color: C_INK,
    });
    if (item.note) {
      page.drawText(fitText(item.note, regular, 6.6, boxW - 12), {
        x: x + 6,
        y: yTop - 42,
        size: 6.6,
        font: regular,
        color: C_MUTED,
      });
    }
  });
  return yTop - boxH - 14;
}

export function drawSignatures(
  page: PDFPage,
  regular: PdfFont,
  bold: PdfFont,
  yBottom: number,
  signers: { name: string; role: string }[],
) {
  const gap = 22;
  const w = (CONTENT_W - gap * (signers.length - 1)) / signers.length;
  signers.forEach((signer, index) => {
    const x = M + index * (w + gap);
    page.drawLine({
      start: { x, y: yBottom + 24 },
      end: { x: x + w, y: yBottom + 24 },
      thickness: 0.7,
      color: C_INK,
    });
    page.drawText(fitText(signer.name, bold, 8, w), {
      x,
      y: yBottom + 13,
      size: 8,
      font: bold,
      color: C_INK,
    });
    page.drawText(fitText(signer.role, regular, 7, w), {
      x,
      y: yBottom + 3,
      size: 7,
      font: regular,
      color: C_MUTED,
    });
  });
}
