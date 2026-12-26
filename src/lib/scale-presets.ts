import type { RubricLevel } from './model';
import { round2 } from './rounding';

/**
 * Escalas de valoración listas para usar. Los niveles van del más bajo al más alto y sus puntos
 * crecen, como exige el editor; al calificar, cada nivel se convierte al máximo de la actividad.
 */
export interface ScalePreset {
  key: 'desempeno' | 'excelente';
  label: string;
  hint: string;
  levels: RubricLevel[];
}

export const SCALE_PRESETS: ScalePreset[] = [
  {
    key: 'desempeno',
    label: 'Niveles de desempeño',
    hint: 'Preformal, Receptivo, Resolutivo, Autónomo y Estratégico valen de 1 a 5; «Sin evidencia» vale 0 para quien no la hizo.',
    levels: [
      { label: 'Sin evidencia', points: 0, description: 'No entregó o no realizó la actividad.' },
      {
        label: 'Preformal',
        points: 1,
        description: 'Se acerca al tema con nociones sueltas y necesita apoyo constante.',
      },
      {
        label: 'Receptivo',
        points: 2,
        description: 'Reconoce la información y la reproduce con ayuda; su desempeño es básico.',
      },
      {
        label: 'Resolutivo',
        points: 3,
        description: 'Resuelve tareas sencillas y aplica los procedimientos principales.',
      },
      {
        label: 'Autónomo',
        points: 4,
        description: 'Trabaja por su cuenta, argumenta y resuelve situaciones variadas.',
      },
      {
        label: 'Estratégico',
        points: 5,
        description: 'Propone estrategias propias, crea y analiza con sentido crítico.',
      },
    ],
  },
  {
    key: 'excelente',
    label: 'Insuficiente a Excelente',
    hint: 'Insuficiente vale 1, Suficiente 2, Bueno 3 y Excelente 4, como en las rúbricas del Excel.',
    levels: [
      { label: 'Insuficiente', points: 1, description: '' },
      { label: 'Suficiente', points: 2, description: '' },
      { label: 'Bueno', points: 3, description: '' },
      { label: 'Excelente', points: 4, description: '' },
    ],
  },
];

/** Copia los niveles de una escala para que el editor pueda cambiarlos sin tocar la plantilla. */
export function presetLevels(preset: ScalePreset): RubricLevel[] {
  return preset.levels.map((level) => ({ ...level }));
}

/** Indica si los niveles de la actividad son exactamente los de una escala lista. */
export function usesPreset(levels: RubricLevel[], preset: ScalePreset): boolean {
  return (
    levels.length === preset.levels.length &&
    levels.every(
      (level, index) =>
        level.label === preset.levels[index]!.label &&
        level.points === preset.levels[index]!.points,
    )
  );
}

/** Puntos que recibe el estudiante al quedar en un nivel, dentro del máximo de la actividad. */
export function scaleLevelScore(
  levelPoints: number,
  levels: RubricLevel[],
  maximum: number,
): number {
  const highest = Math.max(...levels.map((level) => level.points));
  if (!(highest > 0)) return 0;
  return round2((levelPoints / highest) * maximum);
}
