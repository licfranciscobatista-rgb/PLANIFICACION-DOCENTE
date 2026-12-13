import { z } from 'zod';
import type { ScoringMethod } from './model';

/**
 * An evaluation profile answers five questions about how a teacher grades.
 * Every answer is a closed option, so each combination can be tested.
 * Phase 2 applies decisions 1 (how an activity is graded) and 2 (quick
 * capture); the remaining answers are stored for the grade calculation.
 */
export const SCHOOL_YEAR = '2026-2027';

export type EvaluationProfilePreset = 'simple' | 'mixed' | 'custom';
export const SCORING_METHODS: ScoringMethod[] = ['points', 'rubric', 'checklist', 'scale'];

export const evaluationProfileConfigSchema = z.object({
  version: z.literal(1),
  preset: z.enum(['simple', 'mixed', 'custom']),
  grading: z
    .object({
      methods: z
        .array(z.enum(['points', 'rubric', 'checklist', 'scale']))
        .min(1)
        .max(4),
      defaultMethod: z.enum(['points', 'rubric', 'checklist', 'scale']),
    })
    .refine((value) => value.methods.includes(value.defaultMethod), {
      message: 'El método marcado por defecto debe estar entre los métodos permitidos.',
    })
    .refine((value) => new Set(value.methods).size === value.methods.length, {
      message: 'Un método no puede repetirse.',
    }),
  quickCapture: z.object({
    matrix: z.boolean(),
    categoryNotes: z.boolean(),
  }),
  periodGrade: z.enum([
    'points_sum',
    'weighted_categories',
    'by_competency',
    'specific_competencies',
  ]),
  competencyEvidence: z.enum(['average', 'latest', 'highest', 'decaying_average']),
  scale: z.object({
    type: z.enum(['number_100', 'minerd_desempeno', 'minerd_lpi', 'letters_abc', 'levels']),
    passingScore: z.number().finite().min(0).max(100),
  }),
});

export type EvaluationProfileConfig = z.infer<typeof evaluationProfileConfigSchema>;

export interface EvaluationProfile {
  schoolYear: string;
  /** 0 while the teacher has never saved a profile and the default applies. */
  version: number;
  config: EvaluationProfileConfig;
  updatedAt: string | null;
}

export const EVALUATION_PROFILE_PRESETS: Record<
  Exclude<EvaluationProfilePreset, 'custom'>,
  EvaluationProfileConfig
> = {
  simple: {
    version: 1,
    preset: 'simple',
    grading: { methods: ['points'], defaultMethod: 'points' },
    quickCapture: { matrix: true, categoryNotes: true },
    periodGrade: 'points_sum',
    competencyEvidence: 'average',
    scale: { type: 'number_100', passingScore: 70 },
  },
  mixed: {
    version: 1,
    preset: 'mixed',
    grading: { methods: [...SCORING_METHODS], defaultMethod: 'points' },
    quickCapture: { matrix: true, categoryNotes: true },
    periodGrade: 'weighted_categories',
    competencyEvidence: 'average',
    scale: { type: 'number_100', passingScore: 70 },
  },
};

export const PRESET_LABELS: Record<EvaluationProfilePreset, string> = {
  simple: 'Sencillo',
  mixed: 'Mixto',
  custom: 'Personalizado',
};

export const METHOD_LABELS: Record<ScoringMethod, string> = {
  points: 'Puntaje directo',
  rubric: 'Rúbrica por competencias',
  checklist: 'Lista de cotejo',
  scale: 'Escala de valoración',
};

/** Mixed preserves the original workflow and enables every assessment instrument. */
export function defaultEvaluationProfile(): EvaluationProfile {
  return {
    schoolYear: SCHOOL_YEAR,
    version: 0,
    config: structuredClone(EVALUATION_PROFILE_PRESETS.mixed),
    updatedAt: null,
  };
}

export function isMethodAllowed(config: EvaluationProfileConfig, method: ScoringMethod): boolean {
  return config.grading.methods.includes(method);
}

/** The method to use when the wanted one is not allowed by the profile. */
export function allowedMethod(
  config: EvaluationProfileConfig,
  wanted: ScoringMethod,
): ScoringMethod {
  return isMethodAllowed(config, wanted) ? wanted : config.grading.defaultMethod;
}

export function quickCaptureEnabled(config: EvaluationProfileConfig): boolean {
  return config.quickCapture.matrix || config.quickCapture.categoryNotes;
}

/** Marks a config as custom when it no longer equals the preset it claims. */
export function normalizePreset(config: EvaluationProfileConfig): EvaluationProfileConfig {
  if (config.preset === 'custom') return config;
  const preset = EVALUATION_PROFILE_PRESETS[config.preset];
  const sameMethods =
    preset.grading.methods.length === config.grading.methods.length &&
    preset.grading.methods.every((method) => config.grading.methods.includes(method));
  const same =
    sameMethods &&
    preset.grading.defaultMethod === config.grading.defaultMethod &&
    preset.quickCapture.matrix === config.quickCapture.matrix &&
    preset.quickCapture.categoryNotes === config.quickCapture.categoryNotes &&
    preset.periodGrade === config.periodGrade &&
    preset.competencyEvidence === config.competencyEvidence &&
    preset.scale.type === config.scale.type &&
    preset.scale.passingScore === config.scale.passingScore;
  return same ? config : { ...config, preset: 'custom' };
}

/** Names the preset a config matches, or custom. */
export function classifyPreset(config: EvaluationProfileConfig): EvaluationProfileConfig {
  for (const key of ['simple', 'mixed'] as const) {
    if (normalizePreset({ ...config, preset: key }).preset === key)
      return { ...config, preset: key };
  }
  return { ...config, preset: 'custom' };
}

/** One sentence that tells the teacher what the profile does. */
export function describeEvaluationProfile(config: EvaluationProfileConfig): string {
  const methods =
    config.grading.methods.length === 1
      ? `Calificas solo con ${METHOD_LABELS[config.grading.methods[0]!].toLowerCase()}`
      : `Puedes calificar con ${config.grading.methods.map((method) => METHOD_LABELS[method].toLowerCase()).join(', ')} (marcado: ${METHOD_LABELS[config.grading.defaultMethod].toLowerCase()})`;
  const quick =
    config.quickCapture.matrix && config.quickCapture.categoryNotes
      ? 'puedes usar la captura directa y la nota directa por categoría'
      : config.quickCapture.matrix
        ? 'puedes usar la captura directa, sin nota directa por categoría'
        : config.quickCapture.categoryNotes
          ? 'puedes usar la nota directa por categoría, sin matriz de captura directa'
          : 'sin captura directa';
  const grade =
    config.periodGrade === 'points_sum'
      ? 'la nota del período es la suma de puntos'
      : config.periodGrade === 'by_competency'
        ? 'la nota del período sale de tus competencias'
        : config.periodGrade === 'specific_competencies'
          ? 'la nota del período sale de las competencias específicas (CE) de cada curso'
          : 'la nota del período sale de las categorías del plan';
  const scale =
    config.scale.type === 'minerd_lpi'
      ? 'se expresa en escala cualitativa MINERD (L · Logrado, P · En proceso, I · Iniciado)'
      : config.scale.type === 'minerd_desempeno'
        ? `se expresa en niveles MINERD (Destacado, Logrado, En proceso, Insuficiente · aprueba desde ${config.scale.passingScore})`
        : config.scale.type === 'letters_abc'
          ? `se expresa en letras A/B/C/D (aprueba desde ${config.scale.passingScore})`
          : config.scale.type === 'levels'
            ? `se expresa en niveles (aprueba desde ${config.scale.passingScore})`
            : `se expresa sobre 100 (aprueba desde ${config.scale.passingScore})`;
  return `${methods}; ${quick}. ${grade[0]!.toUpperCase()}${grade.slice(1)} y ${scale}.`;
}
