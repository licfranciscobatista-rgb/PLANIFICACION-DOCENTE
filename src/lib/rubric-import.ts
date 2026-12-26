import type { RubricLevel } from './model';
import { openWorkbook } from './workbook-reader';

export interface ImportedRubricCriterion {
  label: string;
  levels: RubricLevel[];
}

export interface ImportedRubricWorkbook {
  sheetName: string;
  sheetVisibility: 'visible' | 'hidden' | 'veryHidden';
  criteria: ImportedRubricCriterion[];
}

const levelOrder = [
  { key: 'insuficiente', label: 'Insuficiente', points: 1 },
  { key: 'suficiente', label: 'Suficiente', points: 2 },
  { key: 'bueno', label: 'Bueno', points: 3 },
  { key: 'excelente', label: 'Excelente', points: 4 },
] as const;

function normalizeHeader(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export async function parseRubricWorkbook(
  input: ArrayBuffer | Uint8Array,
): Promise<ImportedRubricWorkbook> {
  const { sheets } = await openWorkbook(input);
  const criteriaSheet = sheets.find((item) => normalizeHeader(item.name) === 'criterios');
  if (!criteriaSheet) throw new Error('No encontré una hoja llamada «Criterios» en el libro.');
  const rows = await criteriaSheet.read();
  if (!rows) throw new Error('El archivo anuncia una hoja «Criterios» que no está incluida.');

  let headerRow = 0;
  let criterionColumn = 0;
  let levelColumns = new Map<string, number>();
  for (const [number, row] of rows) {
    const normalized = new Map([...row].map(([column, value]) => [column, normalizeHeader(value)]));
    const criterion = [...normalized].find(([, value]) =>
      ['criterio', 'criterios', 'queseevalua'].includes(value),
    );
    const levels = new Map(
      levelOrder.map((level) => [
        level.key,
        [...normalized].find(([, value]) => value === level.key)?.[0] ?? 0,
      ]),
    );
    if (criterion && [...levels.values()].every(Boolean)) {
      headerRow = number;
      criterionColumn = criterion[0];
      levelColumns = levels;
      break;
    }
  }
  if (!headerRow)
    throw new Error(
      'La hoja «Criterios» necesita columnas para Criterio, Excelente, Bueno, Suficiente e Insuficiente.',
    );

  const criteria: ImportedRubricCriterion[] = [];
  const labels = new Set<string>();
  for (const [number, row] of rows) {
    if (number <= headerRow) continue;
    const label = row.get(criterionColumn)?.trim() ?? '';
    if (!label) continue;
    if (label.length > 200)
      throw new Error(`El criterio de la fila ${number} supera los 200 caracteres.`);
    const key = normalizeHeader(label);
    if (labels.has(key))
      throw new Error(`El criterio «${label}» aparece más de una vez en la hoja «Criterios».`);
    const levels = levelOrder.map((level) => {
      const description = row.get(levelColumns.get(level.key) ?? 0)?.trim() ?? '';
      if (!description)
        throw new Error(`Falta el descriptor «${level.label}» para «${label}» (fila ${number}).`);
      if (description.length > 1000)
        throw new Error(`El descriptor «${level.label}» de «${label}» supera los 1000 caracteres.`);
      return { label: level.label, points: level.points, description };
    });
    labels.add(key);
    criteria.push({ label, levels });
    if (criteria.length > 50)
      throw new Error(
        'La hoja contiene más de 50 criterios; divide la importación para revisarla con claridad.',
      );
  }
  if (!criteria.length)
    throw new Error('La hoja «Criterios» no contiene criterios con sus cuatro descriptores.');

  return {
    sheetName: criteriaSheet.name,
    sheetVisibility: criteriaSheet.state,
    criteria,
  };
}
