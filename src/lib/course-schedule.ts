const weekdays = [
  { value: 1, label: 'Lunes' },
  { value: 2, label: 'Martes' },
  { value: 3, label: 'Miércoles' },
  { value: 4, label: 'Jueves' },
  { value: 5, label: 'Viernes' },
  { value: 6, label: 'Sábado' },
  { value: 7, label: 'Domingo' },
] as const;

export const COURSE_WEEKDAYS = weekdays;

export function parseWeeklyCourseSchedule(input: Record<number, string>) {
  const schedule: { weekday: number; blocks: number[] }[] = [];

  for (const day of weekdays) {
    const text = (input[day.value] ?? '').trim();
    if (!text) continue;
    if (!/^\d+(?:\s*[,;]\s*\d+)*$/.test(text))
      throw new Error(`Escribe los bloques de ${day.label} separados por coma.`);

    const blocks = text.split(/[,;]/).map(Number);
    if (
      blocks.some((block) => !Number.isInteger(block) || block < 1 || block > 12) ||
      new Set(blocks).size !== blocks.length
    )
      throw new Error(`Revisa los bloques de ${day.label}: usa números únicos del 1 al 12.`);

    schedule.push({ weekday: day.value, blocks: blocks.sort((a, b) => a - b) });
  }

  return schedule;
}
