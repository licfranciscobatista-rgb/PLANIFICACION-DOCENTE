/**
 * Redondeo de notas a dos decimales, con la mitad hacia arriba: 67.835 → 67.84.
 *
 * En binario, 67.835 × 100 da 6783.499999999999 y un `Math.round` directo baja una centésima. Se
 * descarta ese ruido, que aparece después de la cifra 12, antes de redondear.
 */
export function round2(value: number) {
  return Math.round(Number((value * 100).toPrecision(12))) / 100;
}

/** Nota escrita o pegada, con coma o punto decimal. `null` si no es un número corriente. */
export function parseScore(text: string) {
  const clean = text.trim();
  return /^\d+(?:[.,]\d+)?$/.test(clean) ? Number(clean.replace(',', '.')) : null;
}
