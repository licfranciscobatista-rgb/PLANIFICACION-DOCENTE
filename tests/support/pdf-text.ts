import { decodePDFRawStream, PDFDocument, PDFRawStream } from 'pdf-lib';

/** El texto dibujado en un PDF, una línea por cada trazo. */
export async function pdfText(bytes: Uint8Array): Promise<string> {
  const document = await PDFDocument.load(bytes);
  const lines: string[] = [];
  for (const [, item] of document.context.enumerateIndirectObjects()) {
    if (!(item instanceof PDFRawStream)) continue;
    const content = Buffer.from(decodePDFRawStream(item).decode()).toString('latin1');
    for (const [, hex] of content.matchAll(/<([0-9A-Fa-f]*)> Tj/g))
      lines.push(new TextDecoder('windows-1252').decode(Buffer.from(hex!, 'hex')));
  }
  return lines.join('\n');
}
