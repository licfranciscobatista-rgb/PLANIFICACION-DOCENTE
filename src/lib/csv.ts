/**
 * Una celda de CSV. Excel ejecuta como fórmula un texto que empieza por `=`, `+`, `-` o `@`, así que
 * un nombre importado podría hacerlo: el apóstrofo lo deja como texto. Los números no cambian.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
