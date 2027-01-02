import { z } from 'zod';
import type { EvaluationProfileConfig } from './evaluation-profile';

/**
 * Normativa MINERD (República Dominicana · Ordenanza 04-2023 y Adecuación Curricular).
 * Cada curso puede pertenecer a un nivel/ciclo/modalidad distinta, permitiendo que un
 * mismo docente imparta clases en Inicial, Primaria y Secundaria dentro de la misma cuenta.
 */
export const EDUCATION_LEVEL_KEYS = [
  'inicial',
  'primaria_c1',
  'primaria_c2',
  'secundaria_c1',
  'secundaria_c2_academica',
  'secundaria_c2_tecnico',
  'secundaria_c2_artes',
] as const;

export type EducationLevelKey = (typeof EDUCATION_LEVEL_KEYS)[number];
export const educationLevelKeySchema = z.enum(EDUCATION_LEVEL_KEYS);

export const SCHOOL_SHIFT_KEYS = [
  'matutina',
  'vespertina',
  'jornada_extendida',
  'nocturna',
  'sabatina',
] as const;

export type SchoolShiftKey = (typeof SCHOOL_SHIFT_KEYS)[number];
export const schoolShiftKeySchema = z.enum(SCHOOL_SHIFT_KEYS);

export const SCHOOL_SHIFT_LABELS: Record<SchoolShiftKey, string> = {
  matutina: 'Matutina',
  vespertina: 'Vespertina',
  jornada_extendida: 'Jornada Escolar Extendida (JEE)',
  nocturna: 'Nocturna',
  sabatina: 'Sabatina / PREPARA',
};

export const COMMON_MINERD_SUBJECTS = [
  'Lengua Española',
  'Matemática',
  'Ciencias Sociales',
  'Ciencias de la Naturaleza',
  'Lenguas Extranjeras (Inglés)',
  'Lenguas Extranjeras (Francés)',
  'Educación Física',
  'Educación Artística',
  'Formación Integral Humana y Religiosa',
  'Módulo Formativo (Técnico-Profesional)',
  'Todas las áreas / Desarrollo Integral',
] as const;

export interface DefaultCompetencyTemplate {
  code: string;
  label: string;
}

/** Cuatro bloques oficiales de competencias de la Adecuación Curricular del MINERD. */
export const MINERD_COMPETENCY_BLOCKS: DefaultCompetencyTemplate[] = [
  {
    code: 'C1',
    label: 'Comunicativa',
  },
  {
    code: 'C2',
    label: 'Pensamiento Lógico, Creativo y Crítico · Resolución de Problemas',
  },
  {
    code: 'C3',
    label: 'Científica y Tecnológica · Ambiental y de la Salud',
  },
  {
    code: 'C4',
    label: 'Ética y Ciudadana · Desarrollo Personal y Espiritual',
  },
];

/** Plantilla inicial de Resultados de Aprendizaje (RA) para Secundaria Técnico-Profesional. */
export const MINERD_TECHNICAL_RA_BLOCKS: DefaultCompetencyTemplate[] = [
  { code: 'RA1', label: 'Resultado de Aprendizaje 1' },
  { code: 'RA2', label: 'Resultado de Aprendizaje 2' },
  { code: 'RA3', label: 'Resultado de Aprendizaje 3' },
  { code: 'RA4', label: 'Resultado de Aprendizaje 4' },
];

export interface EducationLevelSpec {
  key: EducationLevelKey;
  label: string;
  shortLabel: string;
  group: 'Inicial' | 'Primaria' | 'Secundaria';
  grades: string[];
  qualitativeOnly: boolean;
  hasPedagogicalRecovery: boolean;
  hasCompletivoExtraordinario: boolean;
  usesLearningOutcomes: boolean;
  minAttendancePercent: number;
  passingScore: number;
  summary: string;
  defaultProfile: EvaluationProfileConfig;
  defaultCompetencies: DefaultCompetencyTemplate[];
}

export const EDUCATION_LEVEL_SPECS: Record<EducationLevelKey, EducationLevelSpec> = {
  inicial: {
    key: 'inicial',
    label: 'Nivel Inicial',
    shortLabel: 'Inicial',
    group: 'Inicial',
    grades: ['Párvulos', 'Prekínder', 'Kínder', 'Preprimario'],
    qualitativeOnly: true,
    hasPedagogicalRecovery: true,
    hasCompletivoExtraordinario: false,
    usesLearningOutcomes: false,
    minAttendancePercent: 80,
    passingScore: 70,
    summary:
      'Evaluación cualitativa por indicadores de logro: Logrado (L), En Proceso (P) e Iniciado (I). Sin nota numérica ni pruebas completivas.',
    defaultProfile: {
      version: 1,
      preset: 'custom',
      grading: { methods: ['rubric', 'points'], defaultMethod: 'rubric' },
      quickCapture: { matrix: true, categoryNotes: false },
      periodGrade: 'specific_competencies',
      competencyEvidence: 'latest',
      scale: { type: 'minerd_lpi', passingScore: 70 },
    },
    defaultCompetencies: MINERD_COMPETENCY_BLOCKS,
  },
  primaria_c1: {
    key: 'primaria_c1',
    label: 'Nivel Primario · 1.er Ciclo (1.º a 3.º)',
    shortLabel: 'Primaria 1.er Ciclo',
    group: 'Primaria',
    grades: ['1.º', '2.º', '3.º'],
    qualitativeOnly: true,
    hasPedagogicalRecovery: true,
    hasCompletivoExtraordinario: false,
    usesLearningOutcomes: false,
    minAttendancePercent: 80,
    passingScore: 65,
    summary:
      'Escala cualitativa MINERD (Ordenanza 04-2023): Logrado (L), En Proceso (P) e Iniciado (I) por competencias específicas (C1–C4) en P1–P4. Sin repitencia en 1.º y 2.º.',
    defaultProfile: {
      version: 1,
      preset: 'custom',
      grading: { methods: ['rubric', 'points'], defaultMethod: 'rubric' },
      quickCapture: { matrix: true, categoryNotes: true },
      periodGrade: 'specific_competencies',
      competencyEvidence: 'average',
      scale: { type: 'minerd_lpi', passingScore: 65 },
    },
    defaultCompetencies: MINERD_COMPETENCY_BLOCKS,
  },
  primaria_c2: {
    key: 'primaria_c2',
    label: 'Nivel Primario · 2.º Ciclo (4.º a 6.º)',
    shortLabel: 'Primaria 2.º Ciclo',
    group: 'Primaria',
    grades: ['4.º', '5.º', '6.º'],
    qualitativeOnly: false,
    hasPedagogicalRecovery: true,
    hasCompletivoExtraordinario: false,
    usesLearningOutcomes: false,
    minAttendancePercent: 80,
    passingScore: 65,
    summary:
      'Escala numérica 0–100 (mínimo 65 según Ordenanza 04-2023) con niveles MINERD (Destacado 89–100, Logrado 77–88, En proceso 65–76, Insuficiente <65), P1–P4, RP1–RP4 y bloques C1–C4.',
    defaultProfile: {
      version: 1,
      preset: 'custom',
      grading: { methods: ['points', 'rubric'], defaultMethod: 'points' },
      quickCapture: { matrix: true, categoryNotes: true },
      periodGrade: 'specific_competencies',
      competencyEvidence: 'average',
      scale: { type: 'minerd_desempeno', passingScore: 65 },
    },
    defaultCompetencies: MINERD_COMPETENCY_BLOCKS,
  },
  secundaria_c1: {
    key: 'secundaria_c1',
    label: 'Nivel Secundario · 1.er Ciclo (1.º a 3.º)',
    shortLabel: 'Secundaria 1.er Ciclo',
    group: 'Secundaria',
    grades: ['1.º', '2.º', '3.º'],
    qualitativeOnly: false,
    hasPedagogicalRecovery: true,
    hasCompletivoExtraordinario: true,
    usesLearningOutcomes: false,
    minAttendancePercent: 80,
    passingScore: 70,
    summary:
      'Escala numérica 0–100 (mínimo 70), P1–P4 + Recuperación Pedagógica (RP1–RP4), Calificación Final (CF), Completivo (50/50), Extraordinario (30/70) y 80 % de asistencia.',
    defaultProfile: {
      version: 1,
      preset: 'custom',
      grading: { methods: ['points', 'rubric'], defaultMethod: 'points' },
      quickCapture: { matrix: true, categoryNotes: true },
      periodGrade: 'specific_competencies',
      competencyEvidence: 'average',
      scale: { type: 'number_100', passingScore: 70 },
    },
    defaultCompetencies: MINERD_COMPETENCY_BLOCKS,
  },
  secundaria_c2_academica: {
    key: 'secundaria_c2_academica',
    label: 'Nivel Secundario · 2.º Ciclo · Modalidad Académica (4.º a 6.º)',
    shortLabel: 'Secundaria Académica',
    group: 'Secundaria',
    grades: ['4.º', '5.º', '6.º'],
    qualitativeOnly: false,
    hasPedagogicalRecovery: true,
    hasCompletivoExtraordinario: true,
    usesLearningOutcomes: false,
    minAttendancePercent: 80,
    passingScore: 70,
    summary:
      'Escala numérica 0–100 (mínimo 70), P1–P4 + RP1–RP4, Calificación Final (CF), Completivo, Extraordinario y 80 % de asistencia mínima.',
    defaultProfile: {
      version: 1,
      preset: 'custom',
      grading: { methods: ['points', 'rubric'], defaultMethod: 'points' },
      quickCapture: { matrix: true, categoryNotes: true },
      periodGrade: 'specific_competencies',
      competencyEvidence: 'average',
      scale: { type: 'number_100', passingScore: 70 },
    },
    defaultCompetencies: MINERD_COMPETENCY_BLOCKS,
  },
  secundaria_c2_tecnico: {
    key: 'secundaria_c2_tecnico',
    label: 'Nivel Secundario · 2.º Ciclo · Técnico-Profesional (4.º a 6.º)',
    shortLabel: 'Secundaria Técnico-Prof.',
    group: 'Secundaria',
    grades: ['4.º', '5.º', '6.º'],
    qualitativeOnly: false,
    hasPedagogicalRecovery: true,
    hasCompletivoExtraordinario: false,
    usesLearningOutcomes: true,
    minAttendancePercent: 80,
    passingScore: 70,
    summary:
      'Evaluación por Resultados de Aprendizaje (RA1–RA4) sobre 100 puntos (mínimo 70), recuperación por RA y 80 % de asistencia mínima.',
    defaultProfile: {
      version: 1,
      preset: 'custom',
      grading: { methods: ['points', 'rubric'], defaultMethod: 'points' },
      quickCapture: { matrix: true, categoryNotes: true },
      periodGrade: 'specific_competencies',
      competencyEvidence: 'average',
      scale: { type: 'number_100', passingScore: 70 },
    },
    defaultCompetencies: MINERD_TECHNICAL_RA_BLOCKS,
  },
  secundaria_c2_artes: {
    key: 'secundaria_c2_artes',
    label: 'Nivel Secundario · 2.º Ciclo · Modalidad en Artes (4.º a 6.º)',
    shortLabel: 'Secundaria Artes',
    group: 'Secundaria',
    grades: ['4.º', '5.º', '6.º'],
    qualitativeOnly: false,
    hasPedagogicalRecovery: true,
    hasCompletivoExtraordinario: true,
    usesLearningOutcomes: false,
    minAttendancePercent: 80,
    passingScore: 70,
    summary:
      'Escala numérica 0–100 (mínimo 70), competencias específicas (C1–C4), P1–P4 + RP1–RP4, Completivo, Extraordinario y 80 % de asistencia.',
    defaultProfile: {
      version: 1,
      preset: 'custom',
      grading: { methods: ['points', 'rubric'], defaultMethod: 'rubric' },
      quickCapture: { matrix: true, categoryNotes: true },
      periodGrade: 'specific_competencies',
      competencyEvidence: 'average',
      scale: { type: 'number_100', passingScore: 70 },
    },
    defaultCompetencies: MINERD_COMPETENCY_BLOCKS,
  },
};

export function getEducationLevelSpec(
  level: EducationLevelKey | null | undefined,
): EducationLevelSpec | null {
  return level ? (EDUCATION_LEVEL_SPECS[level] ?? null) : null;
}

/**
 * Grados en los que nadie repite: todo el Nivel Inicial, y 1.º y 2.º de Primaria. Quien no llega a lo
 * esperado pasa de grado igual y recibe acompañamiento.
 */
export const hasNoRetention = (
  level: EducationLevelKey | null | undefined,
  gradeLevel: string | null | undefined,
) => level === 'inicial' || (level === 'primaria_c1' && /^\s*[12](?!\d)/.test(gradeLevel ?? ''));

export function defaultProfileForLevel(level: EducationLevelKey): EvaluationProfileConfig {
  return structuredClone(EDUCATION_LEVEL_SPECS[level].defaultProfile);
}

/** Abreviaturas de los grados de Inicial: distintas entre sí, para que no choquen dos cursos. */
const INITIAL_GRADE_CODES: Record<string, string> = {
  PARVULOS: 'PAR',
  PREKINDER: 'PREK',
  KINDER: 'KIN',
  PREPRIMARIO: 'PREP',
};

/** Deja solo letras sin tilde y dígitos, que es lo que acepta el código de un curso. */
function codeCharacters(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/** Sugiere un código corto y legible a partir de grado, sección y nivel (máx. 12 caracteres). */
export function suggestCourseCode(
  gradeLevel: string,
  section: string,
  level: EducationLevelKey | null,
): string {
  const cleanGrade = gradeLevel.trim();
  const cleanSection = codeCharacters(section);
  if (!cleanGrade) return '';
  const digit = cleanGrade.match(/\d+/)?.[0];
  const gradeLetters = codeCharacters(cleanGrade);
  const base = digit ?? INITIAL_GRADE_CODES[gradeLetters] ?? gradeLetters.slice(0, 3);
  if (!base) return '';
  const suffix =
    level === 'inicial'
      ? 'I'
      : level === 'primaria_c1' || level === 'primaria_c2'
        ? 'P'
        : level === 'secundaria_c2_tecnico'
          ? 'T'
          : level === 'secundaria_c2_artes'
            ? 'AR'
            : level === 'secundaria_c1' || level === 'secundaria_c2_academica'
              ? 'S'
              : '';
  return `${base}${cleanSection}${suffix ? '-' + suffix : ''}`.slice(0, 12);
}
