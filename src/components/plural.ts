/** La palabra que corresponde a la cantidad, sin escribir la cantidad. */
export const pluralWord = (count: number, one: string, many = `${one}s`) =>
  count === 1 ? one : many;

/** La cantidad con su palabra: «1 estudiante», «2 estudiantes», «0 estudiantes». */
export const plural = (count: number, one: string, many?: string) =>
  `${count} ${pluralWord(count, one, many)}`;
