import type { TeacherLedgerSummary } from './model';
import { comparablePeriodScore } from './profile-grade';

export type LpiCode = 'L' | 'P' | 'I';

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** Convierte una calificación cualitativa MINERD (L/P/I) a puntos dentro del máximo de la actividad. */
export function lpiScoreFor(code: LpiCode, maxPoints: number): number {
  if (code === 'L') return round2(maxPoints);
  if (code === 'P') return round2(maxPoints * 0.65);
  return round2(maxPoints * 0.35);
}

/** Determina la letra MINERD (L/P/I) correspondiente a una puntuación dada. */
export function lpiCodeFromScore(score: number | null, maxPoints: number): LpiCode | null {
  if (score === null || maxPoints <= 0) return null;
  const pct = (score / maxPoints) * 100;
  if (pct >= 80) return 'L';
  if (pct >= 50) return 'P';
  return 'I';
}

export interface ColumnPasteResult {
  updates: { studentId: string; score: number | null }[];
  error?: string;
}

/**
 * Interpreta una columna pegada desde Excel o Google Sheets para una actividad de puntos directos.
 * Acepta decimales con coma o punto, celdas vacías (pendiente) y, en modo L/P/I, las letras L, P e I.
 */
export function parseScoreColumnPaste(
  text: string,
  startIndex: number,
  rows: { studentId: string }[],
  maxPoints: number,
  allowLpi = false,
): ColumnPasteResult {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) return { updates: [] };

  const updates: { studentId: string; score: number | null }[] = [];
  for (let offset = 0; offset < lines.length; offset++) {
    const target = rows[startIndex + offset];
    if (!target) break;
    const cell = (lines[offset] ?? '').split('\t')[0]?.trim() ?? '';
    if (cell === '' || cell === '-' || cell === '—') {
      updates.push({ studentId: target.studentId, score: null });
      continue;
    }
    const upper = cell.toUpperCase();
    if (allowLpi && (upper === 'L' || upper === 'P' || upper === 'I')) {
      updates.push({ studentId: target.studentId, score: lpiScoreFor(upper, maxPoints) });
      continue;
    }
    const parsed = Number(cell.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > maxPoints) {
      return {
        updates: [],
        error: `El valor «${cell}» en la fila ${offset + 1} no es válido (debe estar entre 0 y ${maxPoints}${allowLpi ? ' o ser L, P, I' : ''}).`,
      };
    }
    updates.push({ studentId: target.studentId, score: round2(parsed) });
  }
  return { updates };
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\r\n;]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Genera un CSV con BOM UTF-8 listo para abrirse en Excel con tildes y eñes correctas. */
export function buildLedgerCsv(
  summary: TeacherLedgerSummary,
  rows: TeacherLedgerSummary['rows'],
  passingScore: number,
): string {
  const grouped = new Map<string, TeacherLedgerSummary['categories']>();
  for (const category of summary.categories) {
    const label = category.group || category.label;
    grouped.set(label, [...(grouped.get(label) ?? []), category]);
  }
  const categoryGroups = [...grouped.entries()].map(([label, categories]) => ({
    label,
    categories,
    weight: categories.reduce((sum, item) => sum + item.weight, 0),
  }));

  const headers = [
    'Curso',
    'N.º',
    'Estudiante',
    ...categoryGroups.map((group) => `${group.label} (${group.weight})`),
    'Puntos extra',
    'Acumulado / 100',
    'Según perfil',
    'Situación',
    'Estado',
  ];

  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    const groupScores = categoryGroups.map((group) => {
      const scores = group.categories.map((item) =>
        row.categories.find((score) => score.key === item.key),
      );
      const hasAny = scores.some((score) => score?.points !== null && score?.points !== undefined);
      if (!hasAny) return '';
      return round2(scores.reduce((sum, score) => sum + (score?.points ?? 0), 0));
    });
    const effectiveScore = row.profileGrade?.score ?? row.weightedTotal;
    // A partial sum while the period runs is not compared with the passing score.
    const comparable = comparablePeriodScore(row);
    const situation =
      effectiveScore === null
        ? 'Pendiente'
        : comparable === null
          ? 'En proceso'
          : comparable >= passingScore
            ? 'Aprueba'
            : `En riesgo (< ${passingScore})`;
    const line = [
      row.course.code,
      row.student.number,
      row.student.name,
      ...groupScores,
      row.bonusPoints,
      row.weightedTotal ?? '',
      row.profileGrade?.score === null || row.profileGrade === undefined
        ? ''
        : row.profileGrade.label,
      situation,
      row.finalized ? 'Completo' : 'En proceso',
    ];
    lines.push(line.map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}
