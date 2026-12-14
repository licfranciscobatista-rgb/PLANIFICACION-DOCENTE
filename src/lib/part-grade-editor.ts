/**
 * Cálculos del panel que corrige, desde el libro oficial, las columnas de una parte del período
 * para un estudiante. No dependen de React para poder probarlos por separado.
 */

export const PART_MAX_POINTS = 25;

export type PartSheetColumn = {
  id: string;
  label: string;
  maxPoints: number;
  activityId: string | null;
  /** Nombre vigente de la actividad a la que se unió la columna. */
  activityTitle?: string | null;
  /** La actividad es de puntos directos y cuenta: se corrige también desde el libro. */
  activityEditable?: boolean;
  category?: string | null;
  partNumber: number | null;
};

export type PartSheetBatch = {
  id: string;
  title: string;
  revision?: number;
  createdAt: string;
  columns: PartSheetColumn[];
  scores: Record<string, Record<string, number | null>>;
};

export type PartSheetActivity = {
  id: string;
  title: string;
  category: string;
  maxPoints: number;
  /** Estudiantes que ya tienen nota en la actividad. */
  graded?: number;
  /** La actividad ya recibió otra columna del libro. */
  linked?: boolean;
};

export type PartSheet = {
  students: { id: string; number: number; name: string }[];
  batches: PartSheetBatch[];
  activities?: PartSheetActivity[];
  categories?: { key: string; label: string }[];
  periodDates?: { start: string; end: string };
};

export type PartEditorColumn = {
  id: string;
  batchId: string;
  label: string;
  maxPoints: number;
  category: string | null;
  activityId: string | null;
  activityTitle: string | null;
  /** Su actividad usa rúbrica o no cuenta: se corrige desde la actividad, no aquí. */
  locked: boolean;
  value: number | null;
};

/**
 * Columnas de una parte para un estudiante, en un orden estable: primero las capturas más
 * antiguas y, dentro de cada una, el orden en que el docente creó las columnas.
 */
export function partEditorColumns(
  sheet: PartSheet,
  partNumber: number,
  studentId: string,
): PartEditorColumn[] {
  return [...sheet.batches]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .flatMap((batch) =>
      batch.columns
        .filter((column) => column.partNumber === partNumber)
        .map((column) => ({
          id: column.id,
          batchId: batch.id,
          label: column.label,
          maxPoints: column.maxPoints,
          category: column.category ?? null,
          activityId: column.activityId,
          activityTitle: column.activityId ? (column.activityTitle ?? null) : null,
          locked: Boolean(column.activityId) && !column.activityEditable,
          value: batch.scores[studentId]?.[column.id] ?? null,
        })),
    );
}

/** Texto que se muestra en la casilla para un valor guardado. */
export function scoreText(value: number | null): string {
  return value === null ? '' : String(value);
}

/** Lee lo que escribió el docente; acepta coma o punto decimal. Vacío significa sin nota. */
export function parseScore(text: string): number | null | 'invalid' {
  const clean = text.trim().replace(',', '.');
  if (!clean) return null;
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(clean)) return 'invalid';
  const value = Number(clean);
  return Number.isFinite(value) ? value : 'invalid';
}

/** Mensaje de error para una casilla, o null si el valor sirve. */
export function scoreError(text: string, maxPoints: number): string | null {
  const value = parseScore(text);
  if (value === 'invalid') return 'Escribe un número, por ejemplo 4 o 2.5.';
  if (value !== null && value > maxPoints) return `Esta columna admite hasta ${maxPoints} puntos.`;
  return null;
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Total de la parte tal como lo calcula el libro: si falta alguna nota queda pendiente, y la
 * parte nunca aporta más de 25 aunque las columnas sumen más.
 */
export function partTotal(values: (number | null)[]): {
  sum: number | null;
  counted: number | null;
  overCap: boolean;
} {
  if (!values.length || values.some((value) => value === null))
    return { sum: null, counted: null, overCap: false };
  const sum = round((values as number[]).reduce((total, value) => total + value, 0));
  return { sum, counted: Math.min(PART_MAX_POINTS, sum), overCap: sum > PART_MAX_POINTS };
}

export type PartCellChange = { columnId: string; before: number | null; score: number | null };

/** Celdas que cambiaron respecto a lo guardado; las bloqueadas nunca se envían. */
export function changedCells(
  columns: PartEditorColumn[],
  texts: Record<string, string>,
): PartCellChange[] {
  const changes: PartCellChange[] = [];
  for (const column of columns) {
    if (column.locked) continue;
    const parsed = parseScore(texts[column.id] ?? scoreText(column.value));
    if (parsed === 'invalid') continue;
    const same =
      parsed === null || column.value === null
        ? parsed === column.value
        : Math.abs(parsed - column.value) < 1e-9;
    if (!same) changes.push({ columnId: column.id, before: column.value, score: parsed });
  }
  return changes;
}

/** Las mismas celdas al revés, para deshacer el último guardado. */
export function undoCells(cells: PartCellChange[]): PartCellChange[] {
  return cells.map(({ columnId, before, score }) => ({ columnId, before: score, score: before }));
}

/**
 * Actividades planificadas que pueden recibir una columna calificada sin planificar: mismo
 * máximo, todavía sin notas y sin otra columna unida (el servidor exige lo mismo).
 */
export function assignableActivities(
  activities: PartSheetActivity[],
  maxPoints: number,
): PartSheetActivity[] {
  return activities.filter(
    (activity) =>
      Math.abs(activity.maxPoints - maxPoints) < 1e-9 && !activity.graded && !activity.linked,
  );
}

/** Estudiantes que todavía no tienen nota en una columna. */
export function missingScores(sheet: PartSheet, columnId: string): number {
  const batch = sheet.batches.find((item) => item.columns.some((column) => column.id === columnId));
  if (!batch) return 0;
  return sheet.students.filter((student) => (batch.scores[student.id]?.[columnId] ?? null) === null)
    .length;
}

const CATEGORY_HINTS: [RegExp, string][] = [
  [/libreta|cuaderno/i, 'notebook'],
  [/particip|disciplina|conducta/i, 'participation'],
  [/tarea|asignaci/i, 'homework'],
  [/extra/i, 'extra'],
];

/** Propuesta inicial para crear la actividad de una columna. */
export function activityDraft(
  column: Pick<PartEditorColumn, 'label' | 'category'>,
  part: number,
  period: string,
  categories: string[],
  dates: { start: string; end: string } | undefined,
  today: string,
): { title: string; category: string; date: string } {
  const guess =
    column.category ??
    CATEGORY_HINTS.find(([pattern]) => pattern.test(column.label))?.[1] ??
    'exam';
  const category =
    guess === 'extra' || categories.includes(guess) ? guess : (categories[0] ?? guess);
  const start = dates?.start || today,
    end = dates?.end || today;
  return {
    title: `${column.label} · ${part}.ª parte ${period}`,
    category,
    date: today < start ? start : today > end ? end : today,
  };
}
