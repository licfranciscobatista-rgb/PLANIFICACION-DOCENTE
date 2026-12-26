'use client';
import { yearUrl } from '@/lib/client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpenCheck,
  Check,
  ClipboardList,
  FileText,
  LoaderCircle,
  Plus,
  Save,
  Settings2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  COMPETENCY_GROUPS,
  type Activity,
  type ActivityCategoryKey,
  type ActivityIndicatorPoint,
  type Bootstrap,
  type CompetencyKey,
  type Course,
  type CourseSequencePlanView,
  type EvaluationCriterion,
  type EvaluationPeriodKey,
  type EvaluationPlan,
  type EvaluationPurpose,
  type IndicatorUsageRecord,
  type RubricCriterion,
  type RubricLevel,
  type ScoringMethod,
  type SequenceActivity,
  type SequenceIndicator,
  type SequencePlan,
  type SourceAssessmentInstrument,
  type SpecificCompetency,
} from '@/lib/model';
import { apiPost, errorText, formatDate, useRemote } from '@/lib/client';
import { proposeActivities, proposeSequenceFromPdfPages } from '@/lib/sequence-import';
import type { ImportedRubricCriterion } from '@/lib/rubric-import';
import { allocateRubricPoints } from '@/lib/rubric-allocation';
import {
  SCALE_PRESETS,
  presetLevels,
  scaleLevelScore,
  usesPreset,
  type ScalePreset,
} from '@/lib/scale-presets';
import { isActivityEvaluationReady } from '@/lib/evaluation-readiness';
import {
  allowedMethod,
  isMethodAllowed,
  METHOD_LABELS,
  SCORING_METHODS,
} from '@/lib/evaluation-profile';
import { defaultProfileForLevel } from '@/lib/minerd';
import { useEvaluationProfile } from './evaluation-profile-context';
import { ACTIVITY_CATEGORY_LABELS } from '@/lib/activity-labels';

type Section = 'all' | 'criteria' | 'indicators' | 'sequence';
type LevelDraft = { label: string; points: number; description: string };
type SelectedCriterionDraft = {
  id: string;
  label: string;
  levels: RubricLevel[];
  indicatorId: string;
  weight: number;
  originLabel?: string;
  templateId?: string;
  pointsInput?: string;
};
type ActivityEvaluationDraft = {
  scoringMode: ScoringMethod;
  instrument: string;
  manualIndicators: SequenceIndicator[];
  indicatorPoints: ActivityIndicatorPoint[];
  rubric: RubricCriterion[];
  courseIds?: string[];
  activeForGrading?: boolean;
  belongsToSequence?: boolean;
  sequenceCode?: string;
  competency?: CompetencyKey | null;
  specificCompetencyCode?: string;
  indicatorText?: string;
};
function fundamentalForCeCode(code: string): CompetencyKey {
  const upper = code.trim().toUpperCase();
  if (upper === 'C1' || upper === 'CE1') return 'comunicativa';
  if (upper === 'C2' || upper === 'CE2') return 'logico_matematica';
  if (upper === 'C3' || upper === 'CE3') return 'cientifica_tecnologica';
  if (upper === 'C4' || upper === 'CE4') return 'etica_ciudadana';
  return 'logico_matematica';
}
const LEVELS: LevelDraft[] = [
  { label: 'Insuficiente', points: 1, description: '' },
  { label: 'Suficiente', points: 2, description: '' },
  { label: 'Bueno', points: 3, description: '' },
  { label: 'Excelente', points: 4, description: '' },
];
const MINERD_4_LEVELS: LevelDraft[] = [
  { label: 'Insuficiente', points: 1, description: '' },
  { label: 'En proceso', points: 2, description: '' },
  { label: 'Logrado', points: 3, description: '' },
  { label: 'Destacado', points: 4, description: '' },
];
const MINERD_LPI_LEVELS: LevelDraft[] = [
  { label: 'Iniciado (I)', points: 1, description: '' },
  { label: 'En proceso (P)', points: 2, description: '' },
  { label: 'Logrado (L)', points: 3, description: '' },
];
const CATEGORY_LABELS: Record<ActivityCategoryKey, string> = ACTIVITY_CATEGORY_LABELS;
const METHOD_DESCRIPTIONS: Record<ScoringMethod, string> = {
  points: 'Registra una nota numérica sobre el máximo que definas.',
  rubric: 'Valora criterios con niveles y descriptores vinculados a competencias e indicadores.',
  checklist: 'Marca cada criterio como logrado o no logrado y distribuye los puntos.',
  scale: 'Define niveles ordenados de desempeño y el puntaje correspondiente.',
};
const PURPOSE_LABELS: Record<EvaluationPurpose, string> = {
  diagnostica: 'Diagnóstica',
  formativa: 'Formativa',
  sumativa: 'Sumativa',
  formativa_sumativa: 'Formativa y sumativa',
};
const newId = () => crypto.randomUUID();
function criterionKey(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]/g, '');
}
function preferredSourceIndicator(
  source: SequenceActivity | undefined,
  indicators: SequenceIndicator[],
): string {
  if (indicators.length === 1) return indicators[0]!.id;
  const related = criterionKey(source?.assessmentInstrument?.relatedIndicatorText ?? '');
  if (!related) return '';
  const matches = indicators.filter((item) => {
    const code = criterionKey(item.code);
    const label = criterionKey(item.label);
    return Boolean(
      (code && related.includes(code)) || (label.length > 18 && related.includes(label)),
    );
  });
  return matches.length === 1 ? matches[0]!.id : '';
}
function criterionMaximumPoints(item: Pick<SelectedCriterionDraft, 'levels' | 'weight'>) {
  return Math.max(0, ...item.levels.map((level) => level.points)) * (item.weight || 0);
}
function pointText(value: number) {
  return (Math.round((value + Number.EPSILON) * 100) / 100)
    .toFixed(2)
    .replace(/\.00$/, '')
    .replace(/(\.\d)0$/, '$1');
}
function distributeCriterionValues(
  items: SelectedCriterionDraft[],
  total: number,
): SelectedCriterionDraft[] {
  if (!items.length) return [];
  const totalCents = Math.max(0, Math.round((total + Number.EPSILON) * 100));
  const raw = items.map(criterionMaximumPoints);
  const rawTotal = raw.reduce((sum, value) => sum + value, 0);
  const exact = raw.map(
    (value) => totalCents * (rawTotal > 0 ? value / rawTotal : 1 / items.length),
  );
  const cents = exact.map(Math.floor);
  let remaining = totalCents - cents.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - cents[index]! }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const item of order) {
    if (remaining <= 0) break;
    cents[item.index] = cents[item.index]! + 1;
    remaining -= 1;
  }
  return items.map((item, index) => {
    const points = cents[index]! / 100;
    const maxLevel = Math.max(...item.levels.map((level) => level.points));
    return {
      ...item,
      weight: maxLevel > 0 ? points / maxLevel : 0,
      pointsInput: pointText(points),
    };
  });
}
function equalCriterionValues(
  items: SelectedCriterionDraft[],
  total: number,
): SelectedCriterionDraft[] {
  if (!items.length) return [];
  const totalCents = Math.max(0, Math.round((total + Number.EPSILON) * 100));
  const base = Math.floor(totalCents / items.length);
  let extra = totalCents - base * items.length;
  return items.map((item) => {
    const points = (base + (extra-- > 0 ? 1 : 0)) / 100;
    const maxLevel = Math.max(...item.levels.map((level) => level.points));
    return {
      ...item,
      weight: maxLevel > 0 ? points / maxLevel : 0,
      pointsInput: pointText(points),
    };
  });
}
function setCriterionValue(
  items: SelectedCriterionDraft[],
  criterionId: string,
  value: number,
  total: number,
): SelectedCriterionDraft[] {
  const targetIndex = items.findIndex((item) => item.id === criterionId);
  if (targetIndex < 0) return items;
  if (items.length === 1) return distributeCriterionValues(items, total);
  const centsTotal = Math.round((total + Number.EPSILON) * 100);
  const minCents = 1;
  const targetCents = Math.max(
    minCents,
    Math.min(
      centsTotal - minCents * (items.length - 1),
      Math.round((value + Number.EPSILON) * 100),
    ),
  );
  const otherIndexes = items.map((_, index) => index).filter((index) => index !== targetIndex);
  const raw = otherIndexes.map((index) => criterionMaximumPoints(items[index]!));
  const rawTotal = raw.reduce((sum, points) => sum + points, 0);
  const remainingCents = centsTotal - targetCents;
  const exact = raw.map(
    (points) => remainingCents * (rawTotal > 0 ? points / rawTotal : 1 / otherIndexes.length),
  );
  const cents = exact.map(Math.floor);
  let left = remainingCents - cents.reduce((sum, points) => sum + points, 0);
  const order = exact
    .map((points, index) => ({ index, remainder: points - cents[index]! }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const other of order) {
    if (left <= 0) break;
    cents[other.index] = cents[other.index]! + 1;
    left -= 1;
  }
  const next = items.map((item) => ({ ...item }));
  const values = new Map<number, number>([[targetIndex, targetCents / 100]]);
  otherIndexes.forEach((index, offset) => values.set(index, cents[offset]! / 100));
  return next.map((item, index) => {
    const points = values.get(index)!;
    const maxLevel = Math.max(...item.levels.map((level) => level.points));
    return {
      ...item,
      weight: maxLevel > 0 ? points / maxLevel : 0,
      pointsInput: pointText(points),
    };
  });
}
const CHECKLIST_LEVELS: RubricLevel[] = [
  { label: 'No logrado', points: 0 },
  { label: 'Logrado', points: 1 },
];
function instrumentCriteriaProblem(
  mode: 'checklist' | 'scale',
  criteria: SelectedCriterionDraft[],
  maximum: number,
): string | null {
  if (!criteria.length) return 'Añade al menos un criterio.';
  if (criteria.some((item) => !item.label.trim())) return 'Escribe el nombre de cada criterio.';
  if (mode === 'checklist') {
    if (
      criteria.some(
        (item) =>
          item.levels.length !== 2 || item.levels[0]?.points !== 0 || item.levels[1]?.points !== 1,
      )
    )
      return 'Cada criterio debe tener las opciones No logrado y Logrado.';
    const assigned = criteria.reduce((sum, item) => sum + criterionMaximumPoints(item), 0);
    if (Math.round(assigned * 100) / 100 !== Math.round(maximum * 100) / 100)
      return `Asigna los ${pointText(maximum)} puntos de la actividad entre los criterios. Ahora suman ${pointText(assigned)}.`;
    return null;
  }
  if (criteria.length !== 1) return 'La escala de valoración usa una sola escala por actividad.';
  const [criterion] = criteria;
  if (criterion!.levels.length < 2 || criterion!.levels.length > 6)
    return 'La escala necesita entre 2 y 6 niveles.';
  if (
    criterion!.levels.some(
      (level, index) =>
        !level.label.trim() ||
        !Number.isFinite(level.points) ||
        (index > 0 && level.points <= criterion!.levels[index - 1]!.points),
    )
  )
    return 'Cada nivel debe tener un nombre y un puntaje mayor que el anterior.';
  if (criterionMaximumPoints(criterion!) <= 0)
    return 'El nivel más alto debe tener un puntaje positivo.';
  return null;
}
function newAlternativeCriterion(
  mode: 'checklist' | 'scale',
  maximum: number,
): SelectedCriterionDraft {
  const levels =
    mode === 'checklist'
      ? CHECKLIST_LEVELS.map((level) => ({ ...level }))
      : LEVELS.map((level) => ({ ...level }));
  const maxLevel = Math.max(...levels.map((level) => level.points));
  return {
    id: `draft:${newId()}`,
    label: mode === 'scale' ? 'Desempeño de la actividad' : '',
    levels,
    indicatorId: '',
    weight: maxLevel > 0 ? maximum / maxLevel : 0,
    pointsInput: pointText(maximum),
  };
}
function prepareAlternativeCriteria(
  mode: 'checklist' | 'scale',
  criteria: SelectedCriterionDraft[],
  maximum: number,
  preserveScale: boolean,
): SelectedCriterionDraft[] {
  const base = criteria.length ? criteria : [newAlternativeCriterion(mode, maximum)];
  if (mode === 'checklist')
    return distributeCriterionValues(
      base.map((item) => ({
        ...item,
        indicatorId: '',
        levels: CHECKLIST_LEVELS.map((level) => ({ ...level })),
      })),
      maximum,
    );
  const item = base[0]!;
  const levels =
    preserveScale && item.levels.length >= 2 ? item.levels : LEVELS.map((level) => ({ ...level }));
  const highest = Math.max(...levels.map((level) => level.points));
  return [
    {
      ...item,
      label: item.label || 'Desempeño de la actividad',
      indicatorId: '',
      levels,
      weight: highest > 0 ? maximum / highest : 0,
    },
  ];
}
function AlternativeInstrumentEditor({
  mode,
  criteria,
  maximum,
  onChange,
}: {
  mode: 'checklist' | 'scale';
  criteria: SelectedCriterionDraft[];
  maximum: number;
  onChange: (criteria: SelectedCriterionDraft[]) => void;
}) {
  const problem = instrumentCriteriaProblem(mode, criteria, maximum);
  function update(id: string, patch: Partial<SelectedCriterionDraft>) {
    onChange(criteria.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }
  function updateLevel(
    criterion: SelectedCriterionDraft,
    index: number,
    patch: Partial<RubricLevel>,
  ) {
    const levels = criterion.levels.map((level, levelIndex) =>
      levelIndex === index ? { ...level, ...patch } : level,
    );
    const highest = Math.max(...levels.map((level) => level.points));
    onChange([
      {
        ...criterion,
        levels,
        weight: highest > 0 ? maximum / highest : 0,
      },
    ]);
  }
  function applyPreset(criterion: SelectedCriterionDraft, preset: ScalePreset) {
    const levels = presetLevels(preset);
    const highest = Math.max(...levels.map((level) => level.points));
    onChange([{ ...criterion, levels, weight: maximum / highest }]);
  }
  function addScaleLevel(criterion: SelectedCriterionDraft) {
    if (criterion.levels.length >= 6) return;
    const last = criterion.levels.length - 1;
    const previousPoints = criterion.levels[last - 1]!.points;
    const highestPoints = criterion.levels[last]!.points;
    const points = Math.round(((previousPoints + highestPoints) / 2) * 100) / 100;
    if (points <= previousPoints || points >= highestPoints) return;
    const levels = [...criterion.levels];
    levels.splice(last, 0, { label: 'Nuevo nivel', points, description: '' });
    onChange([{ ...criterion, levels, weight: maximum / highestPoints }]);
  }
  return (
    <section className="activity-design-section">
      <div className="activity-design-section-heading">
        <div>
          <span>2</span>
          <div>
            <h3>{mode === 'checklist' ? 'Criterios de la lista' : 'Escala de desempeño'}</h3>
            <p>
              {mode === 'checklist'
                ? 'Asigna puntos a cada criterio. Al calificar, cada uno se marca como logrado o no logrado.'
                : `Configura de 2 a 6 niveles; el resultado se convierte al máximo de ${pointText(maximum)} puntos de la actividad.`}
            </p>
          </div>
        </div>
        {mode === 'checklist' && (
          <strong>
            {pointText(criteria.reduce((sum, item) => sum + criterionMaximumPoints(item), 0))} /{' '}
            {pointText(maximum)} puntos
          </strong>
        )}
      </div>
      {mode === 'checklist' ? (
        <>
          {criteria.map((criterion, index) => (
            <div className="form-grid" key={criterion.id}>
              <label>
                Criterio {index + 1}
                <input
                  aria-label={`Criterio de cotejo ${index + 1}`}
                  maxLength={200}
                  value={criterion.label}
                  onChange={(event) => update(criterion.id, { label: event.target.value })}
                  placeholder="Ej.: Presenta el procedimiento completo"
                />
              </label>
              <label>
                Puntos si lo logra
                <input
                  aria-label={`Puntos del criterio de cotejo ${index + 1}`}
                  type="number"
                  min={0.01}
                  max={maximum}
                  step={0.01}
                  value={criterion.pointsInput ?? pointText(criterionMaximumPoints(criterion))}
                  onChange={(event) => update(criterion.id, { pointsInput: event.target.value })}
                  onBlur={() => {
                    const value = Number(criterion.pointsInput);
                    onChange(
                      Number.isFinite(value) && value > 0
                        ? setCriterionValue(criteria, criterion.id, value, maximum)
                        : distributeCriterionValues(criteria, maximum),
                    );
                  }}
                />
              </label>
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  onChange(
                    distributeCriterionValues(
                      criteria.filter((item) => item.id !== criterion.id),
                      maximum,
                    ),
                  )
                }
              >
                Quitar
              </button>
            </div>
          ))}
          <button
            type="button"
            className="button secondary"
            disabled={criteria.length >= 30 || maximum < criteria.length + 1}
            onClick={() =>
              onChange(
                equalCriterionValues(
                  [...criteria, newAlternativeCriterion('checklist', 1)],
                  maximum,
                ),
              )
            }
          >
            <Plus size={14} /> Añadir criterio
          </button>
        </>
      ) : (
        criteria.slice(0, 1).map((criterion) => (
          <article className="panel selected-rubric-criterion" key={criterion.id}>
            <label>
              Nombre de la escala
              <input
                aria-label="Nombre del criterio de escala"
                maxLength={200}
                value={criterion.label}
                onChange={(event) => update(criterion.id, { label: event.target.value })}
              />
            </label>
            <div className="scale-presets" role="group" aria-label="Escalas listas para usar">
              <span>Escalas listas:</span>
              {SCALE_PRESETS.map((preset) => {
                const active = usesPreset(criterion.levels, preset);
                return (
                  <button
                    type="button"
                    key={preset.key}
                    className={'scale-preset' + (active ? ' selected' : '')}
                    aria-pressed={active}
                    onClick={() => applyPreset(criterion, preset)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <p className="scale-preview">
              {SCALE_PRESETS.find((preset) => usesPreset(criterion.levels, preset))?.hint} Con{' '}
              {pointText(maximum)} puntos:{' '}
              {[...criterion.levels]
                .reverse()
                .map(
                  (level) =>
                    `${level.label || 'Nivel'} ${pointText(scaleLevelScore(level.points, criterion.levels, maximum))}`,
                )
                .join(', ')}
            </p>
            <div className="criterion-level-grid">
              {criterion.levels.map((level, index) => (
                <div className={`criterion-level level-${index}`} key={`${criterion.id}:${index}`}>
                  <label>
                    Nombre del nivel {index + 1}
                    <input
                      value={level.label}
                      maxLength={100}
                      onChange={(event) =>
                        updateLevel(criterion, index, { label: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Puntaje del nivel
                    <input
                      type="number"
                      min={0}
                      step={0.01}
                      value={level.points}
                      onChange={(event) =>
                        updateLevel(criterion, index, { points: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Descriptor (opcional)
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={level.description ?? ''}
                      onChange={(event) =>
                        updateLevel(criterion, index, { description: event.target.value })
                      }
                    />
                  </label>
                  {criterion.levels.length > 2 && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        const levels = criterion.levels.filter(
                          (_, levelIndex) => levelIndex !== index,
                        );
                        const highest = Math.max(...levels.map((item) => item.points));
                        onChange([{ ...criterion, levels, weight: maximum / highest }]);
                      }}
                    >
                      Quitar nivel
                    </button>
                  )}
                </div>
              ))}
            </div>
            <button
              type="button"
              className="button secondary"
              disabled={
                criterion.levels.length >= 6 ||
                criterion.levels.at(-1)!.points - criterion.levels.at(-2)!.points < 0.02
              }
              onClick={() => addScaleLevel(criterion)}
            >
              <Plus size={14} /> Añadir nivel
            </button>
          </article>
        ))
      )}
      {problem && (
        <div className="notice warning" role="status">
          {problem}
        </div>
      )}
    </section>
  );
}
function isUnscoredDiagnostic(
  item: Pick<SequenceActivity, 'evaluationPurpose' | 'plannedPoints' | 'plannedPercent'>,
) {
  return (
    item.evaluationPurpose === 'diagnostica' &&
    !(Number(item.plannedPoints) > 0 || Number(item.plannedPercent) > 0)
  );
}
function suggestedScoringMethod(item: SequenceActivity): ScoringMethod {
  const kind = item.assessmentInstrument?.kind;
  if (kind === 'checklist' || kind === 'scale' || kind === 'rubric') return kind;
  return sequenceHasEvaluationCriteria(item) ? 'rubric' : 'points';
}
function sequenceHasEvaluationCriteria(item: SequenceActivity) {
  return Boolean(item.assessmentInstrument?.criteria.length || item.evaluationCriteria?.length);
}
function assignedPeriods(sequence: SequencePlan, item: SequenceActivity): string[] {
  return sequence.periodAssignments === undefined
    ? item.period
      ? [item.period]
      : []
    : [
        ...new Set(
          sequence.periodAssignments
            .filter((row) => row.activityId === item.id)
            .map((row) => row.period),
        ),
      ];
}
function linkedEvaluations(item: SequenceActivity, activities: Activity[]): Activity[] {
  return activities.filter(
    (activity) =>
      activity.sequenceActivityId === item.id ||
      (!activity.sequenceActivityId && Boolean(item.code) && activity.sequenceCode === item.code),
  );
}
function sequenceEvaluationPeriods(item: SequenceActivity, activities: Activity[]): string[] {
  return [...new Set(linkedEvaluations(item, activities).map((activity) => activity.period))];
}
function sequenceDraftForPeriod(
  sequence: SequencePlan,
  period: string,
  activities: Activity[],
): SequenceActivity[] {
  if (!sequence.reviewed) return [];
  return sequence.activities.filter(
    (item) =>
      assignedPeriods(sequence, item).includes(period) &&
      !linkedEvaluations(item, activities).some((activity) => activity.period === period),
  );
}

async function extractText(
  file: File,
): Promise<{ text: string; pdfSequenceProposal?: ReturnType<typeof proposeSequenceFromPdfPages> }> {
  const extension = file.name.toLowerCase().split('.').pop();
  if (extension === 'txt') return { text: (await file.text()).slice(0, 80000) };
  if (extension === 'docx') {
    const mammoth = await import('mammoth');
    return {
      text: (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value
        .slice(0, 80000)
        .trim(),
    };
  }
  if (extension === 'pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages: string[] = [];
    const proposalPages: Array<Array<{ str: string; x: number; y: number }>> = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      pages.push(content.items.flatMap((item) => ('str' in item ? [item.str] : [])).join(' '));
      proposalPages.push(
        content.items.flatMap((item) =>
          'str' in item ? [{ str: item.str, x: item.transform[4], y: item.transform[5] }] : [],
        ),
      );
    }
    return {
      text: pages.join('\n').slice(0, 80000).trim(),
      pdfSequenceProposal: proposeSequenceFromPdfPages(proposalPages),
    };
  }
  throw new Error('Formato no compatible. Usa PDF, DOCX o TXT.');
}

export function ActivityWorkspace({
  courses,
  activities,
  plan,
  plans,
  curriculumSequence,
  criteriaCatalog,
  specificCompetencies = [],
  period,
  section,
  today,
  configureActivityId,
  courseScopeId,
  coursePlanToPrepare,
  onCoursePlanPrepared,
  onConsumeConfigureActivity,
  onPeriod,
  onSection,
  onConfigure,
  onChange,
  onGrade,
}: {
  courses: Bootstrap['courses'];
  activities: Activity[];
  plan: EvaluationPlan;
  plans: EvaluationPlan[];
  curriculumSequence: SequencePlan | null;
  criteriaCatalog: EvaluationCriterion[];
  specificCompetencies?: SpecificCompetency[];
  period: string;
  section: Section;
  today: string;
  configureActivityId?: string | null;
  courseScopeId?: string | null;
  coursePlanToPrepare?: CourseSequencePlanView | null;
  onCoursePlanPrepared?: () => void;
  onConsumeConfigureActivity?: () => void;
  onPeriod: (period: string) => void;
  onSection: (section: Section) => void;
  onConfigure: (period: string) => void;
  onChange: () => void;
  onGrade: (activityId: string, courseId: string) => void;
}) {
  const periodPlan = plans.find((item) => item.period === period);
  const scopedActivities = useMemo(
    () =>
      courseScopeId ? activities.filter((item) => item.courseId === courseScopeId) : activities,
    [activities, courseScopeId],
  );
  const scopedCourses = useMemo(
    () => (courseScopeId ? courses.filter((item) => item.id === courseScopeId) : courses),
    [courses, courseScopeId],
  );
  const selectedActivities = useMemo(() => {
    const seen = new Set<string>();
    return scopedActivities
      .filter((item) => item.period === period)
      .filter((item) => {
        const key = courseScopeId ? item.id : (item.sharedId ?? item.id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  }, [scopedActivities, period, courseScopeId]);
  const [showActivity, setShowActivity] = useState(false);
  const [assignmentPickerOpen, setAssignmentPickerOpen] = useState(false);
  const [showEvaluation, setShowEvaluation] = useState<Activity | null>(null);
  const [handledConfigureRequest, setHandledConfigureRequest] = useState<string | null>(null);
  const [showCriterionForm, setShowCriterionForm] = useState(false);
  const [activityBusy, setActivityBusy] = useState(false);
  const [activityError, setActivityError] = useState('');
  const [gradingBusyId, setGradingBusyId] = useState<string | null>(null);
  const [gradingError, setGradingError] = useState('');
  const [activityRequestId, setActivityRequestId] = useState(newId);
  const [pendingCreatedActivities, setPendingCreatedActivities] = useState<Activity[] | null>(null);
  const pendingCreatedActivity = pendingCreatedActivities?.[0] ?? null;
  const [title, setTitle] = useState('');
  const [activityCode, setActivityCode] = useState('MANUAL');
  const [activityDate, setActivityDate] = useState(today);
  const [activityEvidence, setActivityEvidence] = useState('');
  const [category, setCategory] = useState<ActivityCategoryKey>('sequence');
  const [maxPoints, setMaxPoints] = useState(10);
  const profile = useEvaluationProfile();
  const [activityScoringMode, setActivityScoringMode] = useState<ScoringMethod>(
    profile.grading.defaultMethod,
  );
  const [sequenceDraft, setSequenceDraft] = useState<SequencePlan>(
    () =>
      curriculumSequence ?? {
        source: 'manual',
        sourceName: '',
        sourceText: '',
        reviewed: false,
        periodAssignments: [],
        activities: [],
        indicators: [],
      },
  );
  const pendingSequenceActivities = useMemo(
    () => sequenceDraftForPeriod(sequenceDraft, period, scopedActivities),
    [sequenceDraft, period, scopedActivities],
  );
  const [sequenceMode, setSequenceMode] = useState<'start' | 'review' | 'summary'>(
    curriculumSequence?.reviewed
      ? 'summary'
      : curriculumSequence && curriculumSequence.planningMode !== 'manual'
        ? 'review'
        : 'start',
  );
  const [sequenceBusy, setSequenceBusy] = useState(false);
  const [sequenceError, setSequenceError] = useState('');
  const [sequenceNotice, setSequenceNotice] = useState('');
  const [periodAssignmentsDirty, setPeriodAssignmentsDirty] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [criteria, setCriteria] = useState<EvaluationCriterion[]>(() =>
    criteriaCatalog.filter((item) => item.active),
  );
  const [criteriaLoaded, setCriteriaLoaded] = useState(true);
  const [criterionId, setCriterionId] = useState('');
  const [criterionLabel, setCriterionLabel] = useState('');
  const [criterionLevels, setCriterionLevels] = useState<LevelDraft[]>(LEVELS);
  const [criterionBusy, setCriterionBusy] = useState(false);
  const [criterionError, setCriterionError] = useState('');
  const indicatorUsage = useRemote<IndicatorUsageRecord[]>(
    'indicator-usage',
    {},
    section === 'indicators',
  );
  const coursePlanId = coursePlanToPrepare?.id;
  const coursePlanSequenceActivityId = coursePlanToPrepare?.sequenceActivityId;
  const coursePlanEndDate = coursePlanToPrepare?.endDate;
  const coursePlanAssessmentCategory = coursePlanToPrepare?.assessmentCategory;
  const coursePlanAssessmentMethod = coursePlanToPrepare?.assessmentMethod;
  const allowedScoringMethods = profile.grading.methods;
  const defaultScoringMethod = profile.grading.defaultMethod;

  useEffect(() => {
    if (!configureActivityId || handledConfigureRequest === configureActivityId) return;
    const target = activities.find((item) => item.id === configureActivityId);
    if (!target) return;
    setShowEvaluation(target);
    setHandledConfigureRequest(configureActivityId);
    onConsumeConfigureActivity?.();
  }, [activities, configureActivityId, handledConfigureRequest, onConsumeConfigureActivity]);

  useEffect(() => {
    if (!coursePlanSequenceActivityId || !coursePlanEndDate) return;
    const source = curriculumSequence?.activities.find(
      (item) => item.id === coursePlanSequenceActivityId,
    );
    if (!source) return;
    setTitle(source.title);
    setActivityCode(source.id);
    setActivityDate(coursePlanEndDate);
    setActivityEvidence(source.evidence ?? '');
    setCategory(coursePlanAssessmentCategory ?? 'sequence');
    const wantedMethod = coursePlanAssessmentMethod;
    setActivityScoringMode(
      !wantedMethod || wantedMethod === 'pending' || !allowedScoringMethods.includes(wantedMethod)
        ? defaultScoringMethod
        : wantedMethod,
    );
    const plannedMaximum = source.plannedPoints ?? source.assessmentInstrument?.maxPoints;
    if (plannedMaximum && plannedMaximum > 0) setMaxPoints(plannedMaximum);
    else setMaxPoints(10);
    setActivityRequestId(newId());
    setActivityError('');
    setPendingCreatedActivities(null);
    setShowActivity(true);
  }, [
    coursePlanId,
    coursePlanSequenceActivityId,
    coursePlanEndDate,
    coursePlanAssessmentCategory,
    coursePlanAssessmentMethod,
    curriculumSequence,
    allowedScoringMethods,
    defaultScoringMethod,
  ]);

  useEffect(() => {
    setSequenceDraft(
      curriculumSequence ?? {
        source: 'manual',
        sourceName: '',
        sourceText: '',
        reviewed: false,
        periodAssignments: [],
        activities: [],
        indicators: [],
      },
    );
    setSequenceMode(
      curriculumSequence?.reviewed
        ? 'summary'
        : curriculumSequence && curriculumSequence.planningMode !== 'manual'
          ? 'review'
          : 'start',
    );
  }, [curriculumSequence]);
  useEffect(() => {
    setCriteria(criteriaCatalog.filter((item) => item.active));
    setCriteriaLoaded(true);
  }, [criteriaCatalog]);
  useEffect(() => {
    if (section !== 'criteria') return;
    void fetch(yearUrl('/api/registro?action=bootstrap'), { cache: 'no-store' })
      .then((response) => response.json())
      .then((body) => {
        if (!body.error) {
          setCriteria(
            (body.data?.criteriaCatalog ?? []).filter((item: EvaluationCriterion) => item.active),
          );
          setCriteriaLoaded(true);
        } else setCriterionError(body.error);
      })
      .catch((error) => setCriterionError(errorText(error)));
  }, [section, criteriaLoaded]);

  function resetActivity() {
    setTitle('');
    setActivityCode('MANUAL');
    setActivityDate(today);
    setActivityEvidence('');
    setCategory('sequence');
    setMaxPoints(10);
    setActivityScoringMode(profile.grading.defaultMethod);
    setActivityError('');
    setActivityRequestId(newId());
    setPendingCreatedActivities(null);
  }
  function selectSequenceCode(id: string) {
    setActivityCode(id);
    if (id === 'MANUAL') {
      setTitle('');
      setActivityError('');
      setMaxPoints(10);
      setActivityScoringMode(profile.grading.defaultMethod);
      return;
    }
    const item = sequenceDraft.activities.find((activity) => activity.id === id);
    if (item) {
      setTitle(item.title);
      setActivityScoringMode(allowedMethod(profile, suggestedScoringMethod(item)));
      setActivityError(
        isUnscoredDiagnostic(item)
          ? 'La secuencia marca esta actividad como diagnóstica sin ponderación. Consérvala en la secuencia; no la conviertas en una nota.'
          : '',
      );
      const plannedMaximum = item.plannedPoints ?? item.assessmentInstrument?.maxPoints;
      if (plannedMaximum !== undefined && plannedMaximum !== null)
        setMaxPoints(plannedMaximum > 0 ? plannedMaximum : 10);
    }
  }
  function prepareSequenceEvaluation(item: SequenceActivity) {
    if (isUnscoredDiagnostic(item)) return;
    setActivityError('');
    setActivityDate(today);
    setCategory('sequence');
    setActivityEvidence(item.evidence ?? '');
    setActivityCode(item.id);
    setActivityScoringMode(allowedMethod(profile, suggestedScoringMethod(item)));
    setTitle(item.title);
    const plannedMaximum = item.plannedPoints ?? item.assessmentInstrument?.maxPoints;
    setMaxPoints(plannedMaximum && plannedMaximum > 0 ? plannedMaximum : 10);
    setShowActivity(true);
  }
  function changePeriodAssignment(item: SequenceActivity, include: boolean) {
    const target = sequenceDraft.activePlanningPeriod;
    if (!target) return;
    const currentPeriods = assignedPeriods(sequenceDraft, item);
    const evaluatedPeriods = sequenceEvaluationPeriods(item, activities);
    if (include && currentPeriods.includes(target)) return;
    if (!include && evaluatedPeriods.includes(target)) return;
    if (include && evaluatedPeriods.some((value) => value !== target)) {
      const previous = evaluatedPeriods.join(', ');
      if (
        !window.confirm(
          `“${item.title}” ya se evaluó en ${previous}. ¿Quieres volver a evaluarla en ${target}? Se guardará como otra evaluación; la anterior no se moverá ni se borrará.`,
        )
      )
        return;
    }
    const base =
      sequenceDraft.periodAssignments ??
      sequenceDraft.activities.flatMap((activity) =>
        activity.period
          ? [{ activityId: activity.id, period: activity.period as 'P1' | 'P2' | 'P3' | 'P4' }]
          : [],
      );
    const next = include
      ? [...base, { activityId: item.id, period: target }]
      : base.filter((row) => !(row.activityId === item.id && row.period === target));
    const nextPeriods = next.filter((row) => row.activityId === item.id).map((row) => row.period);
    setSequenceDraft((current) => ({
      ...current,
      periodAssignments: next,
      activities: current.activities.map((activity) =>
        activity.id === item.id
          ? {
              ...activity,
              period:
                activity.period === target ? (nextPeriods[0] ?? '') : activity.period || target,
            }
          : activity,
      ),
    }));
    setPeriodAssignmentsDirty(true);
  }
  async function createActivity(event: React.FormEvent, evaluation: ActivityEvaluationDraft) {
    event.preventDefault();
    if (!periodPlan) return;
    setActivityBusy(true);
    setActivityError('');
    let activityBeingConfigured = pendingCreatedActivity;
    let expectedCopyCount =
      pendingCreatedActivities?.length ?? (courseScopeId ? 1 : courses.length);
    let copiesBeingConfigured = pendingCreatedActivities ?? [];
    try {
      const sourceActivity = sequenceDraft.reviewed
        ? sequenceDraft.activities.find((item) => item.id === activityCode)
        : undefined;
      if (sourceActivity && isUnscoredDiagnostic(sourceActivity))
        throw new Error(
          'La secuencia marca esta actividad como diagnóstica sin ponderación. Consérvala en la secuencia; no la conviertas en una nota.',
        );
      const belongsToSequence = Boolean(evaluation.belongsToSequence);
      const finalSequenceCode = belongsToSequence
        ? (evaluation.sequenceCode?.trim() || sourceActivity?.code || '')
        : '';
      if (belongsToSequence && !finalSequenceCode)
        throw new Error('Indica el número de actividad de la secuencia didáctica.');
      const draft = {
        category,
        title: title.trim(),
        date: activityDate,
        period: period as EvaluationPeriodKey,
        maxPoints,
        evidence: activityEvidence.trim(),
        description: sourceActivity?.description ?? '',
        sequenceCode: finalSequenceCode,
        ...(belongsToSequence && sourceActivity ? { sequenceActivityId: sourceActivity.id } : {}),
        purpose:
          coursePlanToPrepare?.assessmentFormat ||
          (sourceActivity?.evaluationPurpose
            ? PURPOSE_LABELS[sourceActivity.evaluationPurpose]
            : ''),
        instrument:
          evaluation.scoringMode === 'points'
            ? category === 'exam'
              ? 'Prueba escrita (calificación directa)'
              : 'Puntaje directo'
            : '',
        scoringMode: evaluation.scoringMode,
        competency: evaluation.competency ?? null,
        ...(evaluation.indicatorText ? { indicator: evaluation.indicatorText } : {}),
        rubric: [],
        activeForGrading: evaluation.activeForGrading ?? true,
        requestId: activityRequestId,
      };
      const targetCourseIds =
        evaluation.courseIds && evaluation.courseIds.length
          ? evaluation.courseIds
          : courseScopeId
            ? [courseScopeId]
            : courses.map((course) => course.id);
      const created =
        pendingCreatedActivities ??
        (targetCourseIds.length === 1
          ? [
              await apiPost<Activity>('activity', {
                ...draft,
                courseId: targetCourseIds[0]!,
                ...(coursePlanToPrepare && targetCourseIds[0] === courseScopeId
                  ? { coursePlanId: coursePlanToPrepare.id }
                  : {}),
              }),
            ]
          : await apiPost<Activity[]>('shared-activity', {
              courseIds: targetCourseIds,
              activity: draft,
            }));
      copiesBeingConfigured = created;
      const first = created[0];
      if (!first) throw new Error('No se pudo crear la actividad. Vuelve a intentarlo.');
      expectedCopyCount = created.length;
      if (evaluation.scoringMode !== 'points') {
        activityBeingConfigured = first;
        setPendingCreatedActivities(created);
        const rubric = evaluation.rubric.map((item, index) => ({
          ...item,
          id:
            evaluation.scoringMode === 'rubric' && item.id.startsWith('sequence:')
              ? item.id
              : `activity:${first.sharedId ?? first.id}:criterion:${index + 1}`,
        }));
        await apiPost('configure-activity', {
          requestId: newId(),
          activityId: first.id,
          revision: first.revision,
          scoringMode: evaluation.scoringMode,
          instrument: evaluation.instrument,
          manualIndicators: evaluation.scoringMode === 'rubric' ? evaluation.manualIndicators : [],
          indicatorPoints: evaluation.indicatorPoints,
          rubric,
          applyToActivityIds: created.slice(1).map((item) => item.id),
        });
      }
      if (evaluation.specificCompetencyCode) {
        for (const item of created) {
          const match = specificCompetencies.find(
            (ce) =>
              ce.courseId === item.courseId &&
              ce.code.trim().toUpperCase() ===
                evaluation.specificCompetencyCode!.trim().toUpperCase(),
          );
          if (match) {
            await apiPost('activity-specific-competency', {
              activityId: item.id,
              specificCompetencyId: match.id,
            });
          }
        }
      }
      setShowActivity(false);
      setPendingCreatedActivities(null);
      onChange();
      onCoursePlanPrepared?.();
      resetActivity();
    } catch (error) {
      if (activityBeingConfigured) {
        let latestCopies: Activity[] = [];
        try {
          const response = await fetch(yearUrl('/api/registro?action=bootstrap'), { cache: 'no-store' });
          if (response.ok) {
            const body = await response.json();
            const all = (body.data?.activities as Activity[] | undefined) ?? [];
            latestCopies = activityBeingConfigured.sharedId
              ? all.filter((item) => item.sharedId === activityBeingConfigured!.sharedId)
              : all.filter((item) => item.id === activityBeingConfigured!.id);
          }
        } catch {}
        const latest =
          latestCopies.find((item) => item.id === activityBeingConfigured!.id) ??
          activityBeingConfigured;
        if (
          latestCopies.length === expectedCopyCount &&
          latestCopies.every(isActivityEvaluationReady)
        ) {
          setShowActivity(false);
          setPendingCreatedActivities(null);
          setActivityError('');
          resetActivity();
          onChange();
          return;
        }
        const retryCopies = new Map(
          [...copiesBeingConfigured, ...latestCopies].map((item) => [item.id, item]),
        );
        retryCopies.set(latest.id, latest);
        setPendingCreatedActivities([
          latest,
          ...[...retryCopies.values()].filter((item) => item.id !== latest.id),
        ]);
        setActivityError(
          'La actividad quedó guardada. Confirma la misma matriz para todos los cursos antes de volver a calificar. ' +
            errorText(error),
        );
        onChange();
      } else setActivityError(errorText(error));
    } finally {
      setActivityBusy(false);
    }
  }

  async function setIncludedForGrading(activity: Activity, active: boolean) {
    setGradingBusyId(activity.id);
    setGradingError('');
    try {
      await apiPost<Activity>('activity-grading-state', {
        activityId: activity.id,
        revision: activity.revision,
        active,
        requestId: newId(),
      });
      onChange();
    } catch (error) {
      setGradingError(errorText(error));
    } finally {
      setGradingBusyId(null);
    }
  }

  async function importSequence(file?: File) {
    if (!file) return;
    setFileBusy(true);
    setSequenceError('');
    setSequenceNotice('');
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error('El archivo supera 20 MB.');
      const extracted = await extractText(file);
      const text = extracted.text;
      if (!text.trim())
        throw new Error(
          'No se encontró texto seleccionable. Si el PDF es una imagen escaneada, usa la captura manual y consulta el documento mientras completas la revisión.',
        );
      const structured = extracted.pdfSequenceProposal?.activities.length
        ? extracted.pdfSequenceProposal
        : null;
      const proposed: SequenceActivity[] = structured
        ? structured.activities.map((item) => ({
            id: newId(),
            code: item.code,
            theme: item.theme,
            title: item.title,
            lessonType: null,
            description: item.theme,
            evidence: '',
            indicatorIds: [],
            period: '',
            evaluationPurpose: item.evaluationPurpose,
            plannedPoints: item.plannedPoints,
            plannedPercent: item.plannedPercent,
            instrument: item.instrument,
            evaluationCriteria: item.evaluationCriteria,
            feedback: item.feedback,
            ...(item.assessmentInstrument
              ? { assessmentInstrument: item.assessmentInstrument }
              : {}),
          }))
        : proposeActivities(text).map((item) => ({
            id: newId(),
            code: item.code,
            theme: '',
            title: item.title,
            lessonType: null,
            description: '',
            evidence: '',
            indicatorIds: [],
            period: '',
          }));
      const importedIndicators =
        structured?.indicators.map((item) => ({
          id: newId(),
          code: item.code,
          label: item.label,
          competency: item.competency,
        })) ?? [];
      setSequenceDraft({
        source: 'uploaded',
        sourceName: file.name,
        sourceText: text,
        reviewed: false,
        activePlanningPeriod: null,
        periodAssignments: [],
        activities: proposed,
        indicators: importedIndicators,
        ...(structured?.finalAssessment ? { finalAssessment: structured.finalAssessment } : {}),
      });
      setSequenceMode('review');
      setSequenceNotice(
        proposed.length
          ? `Extraje ${proposed.length} actividades y ${importedIndicators.length} indicadores. Revisa solo el nombre y el contenido de cada actividad; los indicadores se administran aparte y no se asignan a una evaluación todavía.`
          : 'Extraje el texto. No detecté encabezados numerados con suficiente confianza; añade las actividades manualmente y conserva el texto como referencia.',
      );
    } catch (error) {
      setSequenceError(errorText(error));
    } finally {
      setFileBusy(false);
    }
  }
  function startManualSequence() {
    setSequenceDraft({
      source: 'manual',
      sourceName: '',
      sourceText: '',
      reviewed: false,
      planningMode: 'sequence',
      activePlanningPeriod: null,
      periodAssignments: [],
      activities: [],
      indicators: [],
    });
    setSequenceError('');
    setSequenceNotice('');
    setSequenceMode('review');
  }
  async function continueWithoutSequence() {
    setSequenceBusy(true);
    setSequenceError('');
    setSequenceNotice('');
    try {
      if (
        curriculumSequence &&
        (curriculumSequence.planningMode !== 'manual' ||
          curriculumSequence.activities.length ||
          curriculumSequence.indicators.length)
      ) {
        throw new Error(
          'Ya existe una secuencia guardada. Revísala antes de cambiar a captura manual para proteger sus datos.',
        );
      }
      const saved = await apiPost<SequencePlan>('curriculum-sequence', {
        source: 'manual',
        sourceName: '',
        sourceText: '',
        reviewed: false,
        planningMode: 'manual',
        activePlanningPeriod: null,
        periodAssignments: [],
        activities: [],
        indicators: [],
      });
      setSequenceDraft(saved);
      setSequenceMode('start');
      setSequenceNotice(
        'Captura manual activada. La secuencia no se usará; podrás crear actividades por período y definir sus indicadores al evaluarlas.',
      );
      onSection('all');
      onChange();
    } catch (error) {
      setSequenceError(errorText(error));
    } finally {
      setSequenceBusy(false);
    }
  }
  async function saveSequence(reviewed: boolean, reason?: 'indicators'): Promise<boolean> {
    const wasReviewed = sequenceDraft.reviewed;
    setSequenceBusy(true);
    setSequenceError('');
    setSequenceNotice('');
    try {
      if (reviewed) {
        if (!sequenceDraft.activities.length)
          throw new Error('Añade al menos una actividad antes de confirmar la revisión.');
        const missing = sequenceDraft.activities.find(
          (item) => !item.title.trim() || !(item.description.trim() || item.theme.trim()),
        );
        if (missing)
          throw new Error(
            `Completa el nombre y qué se trabajará en “${missing.title || 'la actividad'}”.`,
          );
      }
      const saved = await apiPost<SequencePlan>('curriculum-sequence', {
        ...sequenceDraft,
        reviewed,
      });
      setSequenceDraft(saved);
      setPeriodAssignmentsDirty(false);
      setSequenceMode(reviewed ? 'summary' : 'review');
      setSequenceNotice(
        reason === 'indicators'
          ? 'Catálogo de indicadores guardado sin asignarlos a evaluaciones.'
          : reviewed
            ? wasReviewed
              ? 'Distribución y período de planificación guardados.'
              : 'Revisión guardada. Activa un período para distribuir la secuencia.'
            : 'Borrador de secuencia guardado.',
      );
      if (reviewed && !wasReviewed && reason !== 'indicators') onSection('all');
      onChange();
      return true;
    } catch (error) {
      setSequenceError(errorText(error));
      return false;
    } finally {
      setSequenceBusy(false);
    }
  }
  function addSequenceActivity() {
    setSequenceDraft((current) => ({
      ...current,
      reviewed: false,
      activities: [
        ...current.activities,
        {
          id: newId(),
          code: '',
          theme: '',
          title: '',
          lessonType: null,
          description: '',
          evidence: '',
          indicatorIds: [],
          period: '',
        },
      ],
    }));
  }
  function updateSequenceActivity(id: string, patch: Partial<SequenceActivity>) {
    setSequenceDraft((current) => ({
      ...current,
      reviewed: false,
      activities: current.activities.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  }
  function activatePlanningPeriod(period: string) {
    setSequenceDraft((current) => ({
      ...current,
      activePlanningPeriod: period as 'P1' | 'P2' | 'P3' | 'P4',
    }));
    setPeriodAssignmentsDirty(true);
  }
  function addIndicator() {
    setSequenceDraft((current) => ({
      ...current,
      indicators: [
        ...current.indicators,
        { id: newId(), code: '', label: '', competency: 'logico_matematica' },
      ],
    }));
  }
  function updateIndicator(id: string, patch: Partial<SequenceIndicator>) {
    setSequenceDraft((current) => ({
      ...current,
      indicators: current.indicators.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  }
  async function saveCriterion(event: React.FormEvent) {
    event.preventDefault();
    setCriterionBusy(true);
    setCriterionError('');
    try {
      const saved = await apiPost<EvaluationCriterion>('criterion', {
        ...(criterionId ? { id: criterionId } : {}),
        label: criterionLabel,
        levels: criterionLevels,
      });
      setCriteria((current) =>
        [...current.filter((item) => item.id !== saved.id), saved].sort((a, b) =>
          a.label.localeCompare(b.label),
        ),
      );
      setCriterionId('');
      setCriterionLabel('');
      setCriterionLevels(LEVELS.map((item) => ({ ...item })));
      setShowCriterionForm(false);
      setCriteriaLoaded(true);
      onChange();
    } catch (error) {
      setCriterionError(errorText(error));
    } finally {
      setCriterionBusy(false);
    }
  }
  async function importCriteria(items: ImportedRubricCriterion[]) {
    const result = await apiPost<{
      criteria: EvaluationCriterion[];
      imported: number;
      unchanged: number;
    }>('criteria-import', { criteria: items });
    setCriteria(
      result.criteria.filter((item) => item.active).sort((a, b) => a.label.localeCompare(b.label)),
    );
    setCriteriaLoaded(true);
    return { imported: result.imported, unchanged: result.unchanged };
  }
  async function archiveCriterion(id: string) {
    if (
      !window.confirm(
        '¿Retirar este criterio del catálogo? Las actividades ya guardadas conservan su copia.',
      )
    )
      return;
    setCriterionBusy(true);
    setCriterionError('');
    try {
      await apiPost('archive-criterion', { id });
      setCriteria((current) => current.filter((item) => item.id !== id));
      onChange();
    } catch (error) {
      setCriterionError(errorText(error));
    } finally {
      setCriterionBusy(false);
    }
  }

  // The teacher must choose a sequence workflow or explicitly switch to manual capture before periods open.
  const canOpenPeriods =
    Boolean(courseScopeId) || sequenceDraft.reviewed || sequenceDraft.planningMode === 'manual';
  const canCreateInPeriod = Boolean(periodPlan);
  const visibleSection: Section = section;
  // Evaluation periods can differ from the sequence's planned periods when a topic runs late.
  const periodSequenceActivities = sequenceDraft.activities;
  const selectedCourseCode = scopedCourses[0]?.code;
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">
            {visibleSection === 'sequence'
              ? 'Actividades: origen y revisión'
              : visibleSection === 'criteria'
                ? 'Actividades: plantillas opcionales'
                : visibleSection === 'indicators'
                  ? 'Actividades: catálogo de indicadores'
                  : 'Actividades: períodos P1–P4'}
          </p>
          <h1>
            {visibleSection === 'sequence'
              ? 'Secuencia y revisión'
              : visibleSection === 'criteria'
                ? 'Plantillas de criterios'
                : visibleSection === 'indicators'
                  ? 'Indicadores de logro'
                  : 'Mis actividades'}
          </h1>
          <p className="muted">
            {visibleSection === 'sequence'
              ? 'Organiza tu secuencia didáctica, revisa sus contenidos y distribúyelos por período.'
              : visibleSection === 'criteria'
                ? 'Las plantillas son opcionales. Puedes reutilizarlas o crear criterios al momento de crear una actividad.'
                : visibleSection === 'indicators'
                  ? 'Administra los indicadores de logro de tu planificación por período.'
                  : 'Crea y administra las actividades de tus cursos. Las fechas y reglas de cada período (P1–P4) se configuran aparte en Planificación por período.'}
          </p>
        </div>
        {visibleSection === 'all' ? (
          <div className="activity-preparation-actions">
            <button
              className="button primary"
              disabled={!canCreateInPeriod}
              title={!periodPlan ? `Configura ${period} antes de crear actividades` : undefined}
              onClick={() => {
                resetActivity();
                setShowActivity(true);
              }}
            >
              <Plus size={17} /> Crear actividad
            </button>
          </div>
        ) : canOpenPeriods || visibleSection === 'criteria' || visibleSection === 'indicators' ? (
          <button type="button" className="button secondary" onClick={() => onSection('all')}>
            Ir a Mis actividades
          </button>
        ) : null}
      </div>
      {courseScopeId && (
        <div className="notice course-scope-notice">
          <div>
            <strong>Espacio de {selectedCourseCode ?? 'este curso'}.</strong> Prepara aquí sus
            actividades. En esta sección también decides si cada una se incluye en las
            calificaciones del curso.
          </div>
        </div>
      )}
      {visibleSection !== 'all' && (
        <ol className="activity-sequence-steps" aria-label="Flujo de actividades">
          <li
            className={
              visibleSection === 'sequence' && sequenceMode === 'start'
                ? 'current'
                : canOpenPeriods
                  ? 'complete'
                  : ''
            }
          >
            <span>1</span>
            <strong>Origen</strong>
            <small>Subir o manual</small>
          </li>
          <li
            className={
              visibleSection === 'sequence' && sequenceMode === 'review'
                ? 'current'
                : sequenceDraft.reviewed
                  ? 'complete'
                  : sequenceDraft.planningMode === 'manual'
                    ? 'skipped'
                    : ''
            }
          >
            <span>2</span>
            <strong>Revisión</strong>
            <small>Contenido e indicadores</small>
          </li>
          <li className="">
            <span>3</span>
            <strong>Períodos</strong>
            <small>P1–P4 en una vista</small>
          </li>
        </ol>
      )}
      {visibleSection === 'all' && (
        <section className="panel activity-preparation-card">
          <div className="activity-preparation-copy">
            <p className="eyebrow">
              {sequenceDraft.planningMode === 'manual' || sequenceDraft.activities.length === 0
                ? 'Modo manual'
                : 'Secuencia confirmada'}
            </p>
            <h2>
              {sequenceDraft.planningMode === 'manual' || sequenceDraft.activities.length === 0
                ? 'Actividades listas para crear'
                : `${sequenceDraft.activities.length} elementos revisados`}
            </h2>
            <p className="muted">
              {sequenceDraft.planningMode === 'manual' || sequenceDraft.activities.length === 0
                ? 'Crea una actividad o examen directo aquí. Si luego deseas cargar una secuencia didáctica, puedes hacerlo en Planificación por período.'
                : 'La secuencia está lista para distribuir. Si haces cambios, vuelve a revisar antes de usarla en una actividad.'}
            </p>
          </div>
          <div className="activity-preparation-actions">
            <button type="button" className="text-button" onClick={() => onSection('criteria')}>
              Plantillas opcionales
            </button>
          </div>
        </section>
      )}
      {visibleSection === 'sequence' && (
        <>
          {!sequenceDraft.reviewed && (
            <div className="notice">
              Primero eliges una secuencia didáctica o la preparas manualmente. La revisión conserva
              solo el nombre y el contenido previsto; después decides en qué período ubicar cada
              actividad.
            </div>
          )}
          <SequenceSection
            draft={sequenceDraft}
            mode={sequenceMode}
            setMode={setSequenceMode}
            busy={sequenceBusy}
            fileBusy={fileBusy}
            error={sequenceError}
            notice={sequenceNotice}
            allowManualOnly={
              !curriculumSequence ||
              (curriculumSequence.planningMode === 'manual' &&
                !curriculumSequence.activities.length &&
                !curriculumSequence.indicators.length)
            }
            onImport={importSequence}
            onCreateManual={startManualSequence}
            onContinueWithoutSequence={continueWithoutSequence}
            onAddActivity={addSequenceActivity}
            onUpdateActivity={updateSequenceActivity}
            onRemoveActivity={(id) =>
              setSequenceDraft((current) => ({
                ...current,
                reviewed: false,
                activities: current.activities.filter((item) => item.id !== id),
              }))
            }
            onSave={saveSequence}
          />
        </>
      )}
      {visibleSection === 'criteria' && (
        <CriteriaSection
          criteria={criteria}
          loaded={criteriaLoaded}
          showForm={showCriterionForm}
          setShowForm={setShowCriterionForm}
          id={criterionId}
          setId={setCriterionId}
          label={criterionLabel}
          setLabel={setCriterionLabel}
          levels={criterionLevels}
          setLevels={setCriterionLevels}
          busy={criterionBusy}
          error={criterionError}
          onSave={saveCriterion}
          onImport={importCriteria}
          onEdit={(item) => {
            setCriterionId(item.id);
            setCriterionLabel(item.label);
            setCriterionLevels(
              item.levels.map((level) => ({ ...level, description: level.description ?? '' })),
            );
            setShowCriterionForm(true);
          }}
          onArchive={archiveCriterion}
        />
      )}
      {visibleSection === 'indicators' && (
        <IndicatorsSection
          indicators={sequenceDraft.indicators}
          usage={indicatorUsage.data ?? []}
          usageLoading={indicatorUsage.loading}
          usageError={indicatorUsage.error}
          busy={sequenceBusy}
          error={sequenceError}
          notice={sequenceNotice}
          onAdd={addIndicator}
          onUpdate={updateIndicator}
          onRemove={(id) =>
            setSequenceDraft((current) => ({
              ...current,
              indicators: current.indicators.filter((item) => item.id !== id),
              activities: current.activities.map((item) => ({
                ...item,
                indicatorIds: item.indicatorIds.filter((value) => value !== id),
              })),
            }))
          }
          onSave={() => saveSequence(sequenceDraft.reviewed, 'indicators')}
        />
      )}
      {visibleSection === 'all' && (
        <>
          {!sequenceDraft.reviewed && (
            <div className="notice">
              No hay una secuencia confirmada. Puedes crear actividades manuales ahora; si luego
              revisas una secuencia, podrás vincular otras actividades a sus indicadores.
            </div>
          )}
          {sequenceDraft.reviewed && (
            <>
              {sequenceDraft.indicators.some((indicator) => !indicator.competency) && (
                <div className="notice warning" role="status">
                  Hay indicadores sin competencia asignada. Puedes distribuir el resto de la
                  secuencia, pero no los vincules a actividades ni los uses para calificar hasta
                  revisarlos.
                </div>
              )}
              <div className="period-workspace-heading">
                <div>
                  <p className="eyebrow">Planificación del contenido</p>
                  <h2>Elige el período para abrir su lista</h2>
                </div>
                <span>
                  {sequenceDraft.activePlanningPeriod
                    ? `${sequenceDraft.activities.filter((item) => assignedPeriods(sequenceDraft, item).includes(sequenceDraft.activePlanningPeriod!)).length} actividades en ${sequenceDraft.activePlanningPeriod}`
                    : 'Selecciona P1–P4'}
                </span>
              </div>
              {sequenceDraft.activities.length > 0 && (
                <section className="panel period-allocation-panel">
                  <div className="table-toolbar">
                    <div>
                      <h3>Actividades de la secuencia</h3>
                      <p className="muted">
                        Selecciona un período y asígnale actividades desde una lista. Una actividad
                        ya usada no se mueve: puedes decidir si la vuelves a evaluar en otro
                        período.
                      </p>
                    </div>
                    <div className="toolbar">
                      <button
                        type="button"
                        className="button secondary"
                        disabled={!sequenceDraft.activePlanningPeriod}
                        onClick={() => setAssignmentPickerOpen(true)}
                      >
                        <ClipboardList size={15} />
                        Elegir actividades
                        {sequenceDraft.activePlanningPeriod
                          ? ` para ${sequenceDraft.activePlanningPeriod}`
                          : ''}
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        disabled={!periodAssignmentsDirty || sequenceBusy}
                        onClick={() => void saveSequence(true)}
                      >
                        {sequenceBusy ? (
                          <LoaderCircle className="spin" size={15} />
                        ) : (
                          <Save size={15} />
                        )}{' '}
                        Guardar cambios
                      </button>
                    </div>
                  </div>
                  <div
                    className="planning-period-selector"
                    aria-label="Seleccionar período de la lista"
                  >
                    {(['P1', 'P2', 'P3', 'P4'] as const).map((value) => {
                      const count = sequenceDraft.activities.filter((item) =>
                        assignedPeriods(sequenceDraft, item).includes(value),
                      ).length;
                      return (
                        <button
                          type="button"
                          key={value}
                          className={sequenceDraft.activePlanningPeriod === value ? 'active' : ''}
                          aria-pressed={sequenceDraft.activePlanningPeriod === value}
                          onClick={() => activatePlanningPeriod(value)}
                        >
                          <strong>{value}</strong>
                          <span>
                            {sequenceDraft.activePlanningPeriod === value
                              ? 'Lista seleccionada'
                              : 'Abrir lista'}
                          </span>
                          <small>{count} actividades asignadas</small>
                        </button>
                      );
                    })}
                  </div>
                  {sequenceDraft.activePlanningPeriod && (
                    <div className="period-assigned-summary">
                      <strong>Lista de {sequenceDraft.activePlanningPeriod}</strong>
                      {sequenceDraft.activities
                        .filter((item) =>
                          assignedPeriods(sequenceDraft, item).includes(
                            sequenceDraft.activePlanningPeriod!,
                          ),
                        )
                        .map((item) => (
                          <span key={item.id}>
                            <b>{item.code || 'Sin código'}</b> {item.title}
                          </span>
                        ))}
                      {!sequenceDraft.activities.some((item) =>
                        assignedPeriods(sequenceDraft, item).includes(
                          sequenceDraft.activePlanningPeriod!,
                        ),
                      ) && (
                        <p className="muted">
                          Todavía no hay actividades en esta lista. Usa «Elegir actividades» para
                          agregarlas.
                        </p>
                      )}
                    </div>
                  )}
                  {sequenceError && (
                    <div className="notice warning" role="alert">
                      {sequenceError}
                    </div>
                  )}
                  {sequenceNotice && !periodAssignmentsDirty && (
                    <div className="notice success">{sequenceNotice}</div>
                  )}
                </section>
              )}
              {assignmentPickerOpen && sequenceDraft.activePlanningPeriod && (
                <SequenceAssignmentPicker
                  sequence={sequenceDraft}
                  period={sequenceDraft.activePlanningPeriod}
                  activities={activities}
                  busy={sequenceBusy}
                  onClose={() => setAssignmentPickerOpen(false)}
                  onToggle={changePeriodAssignment}
                  onSave={() => saveSequence(true)}
                />
              )}
            </>
          )}
          <PeriodNav period={period} plans={plans} onPeriod={onPeriod} />
          {plan.period !== period && !courseScopeId && (
            <div className="notice">
              Estás preparando evaluaciones para {period}. Guardarlas no cambia el período activo de
              captura: {plan.period}.
            </div>
          )}
          {periodPlan ? (
            <ActivityList
              activities={selectedActivities}
              courseActivities={scopedActivities.filter((item) => item.period === period)}
              evaluationHistory={scopedActivities}
              plannedActivities={pendingSequenceActivities}
              sequence={sequenceDraft}
              courses={scopedCourses}
              plan={periodPlan}
              criteria={criteria}
              sequenceReviewed={sequenceDraft.reviewed}
              gradingBusyId={gradingBusyId}
              gradingError={gradingError}
              onReviewSequence={() => onSection('sequence')}
              onConfigure={setShowEvaluation}
              onToggleGrading={(activity, active) => void setIncludedForGrading(activity, active)}
              onGrade={onGrade}
              onCreate={() => {
                if (!canCreateInPeriod) return;
                resetActivity();
                setShowActivity(true);
              }}
              onPrepareSequence={prepareSequenceEvaluation}
              onLoadCriteria={() => {
                if (!criteriaLoaded) {
                  void fetch(yearUrl('/api/registro?action=bootstrap'), { cache: 'no-store' })
                    .then((response) => response.json())
                    .then((body) => {
                      setCriteria(body.data?.criteriaCatalog ?? []);
                      setCriteriaLoaded(true);
                    });
                }
              }}
            />
          ) : (
            <section className="panel empty-state">
              <h2>Prepara {period}</h2>
              <p>
                Define sus fechas y distribución de puntos para llevar el registro de sus
                actividades.
              </p>
              <button className="button primary" onClick={() => onConfigure(period)}>
                <Settings2 size={16} /> Configurar {period}
              </button>
            </section>
          )}
        </>
      )}
      {showActivity && periodPlan && (
        <ActivityDrawer
          key={activityCode}
          period={period}
          plan={periodPlan}
          courses={courses}
          courseScopeId={courseScopeId}
          specificCompetencies={specificCompetencies}
          sequence={{ ...sequenceDraft, activities: periodSequenceActivities }}
          criteria={criteria}
          courseScopeCode={selectedCourseCode}
          date={activityDate}
          setDate={setActivityDate}
          evidence={activityEvidence}
          setEvidence={setActivityEvidence}
          title={title}
          setTitle={setTitle}
          code={activityCode}
          setCode={selectSequenceCode}
          category={category}
          setCategory={setCategory}
          max={maxPoints}
          setMax={setMaxPoints}
          scoringMode={allowedMethod(profile, activityScoringMode)}
          setScoringMode={setActivityScoringMode}
          busy={activityBusy}
          error={activityError}
          alreadyCreated={Boolean(pendingCreatedActivity)}
          onClose={() => {
            setShowActivity(false);
            if (pendingCreatedActivity) onChange();
          }}
          onSubmit={createActivity}
        />
      )}
      {showEvaluation && (
        <EvaluationDrawer
          key={showEvaluation.id + showEvaluation.revision}
          activity={showEvaluation}
          sequence={sequenceDraft}
          criteria={criteria}
          courseCode={
            courses.find((item) => item.id === showEvaluation.courseId)?.code ?? 'este curso'
          }
          linkedCourses={
            showEvaluation.sharedId
              ? activities
                  .filter(
                    (item) =>
                      item.sharedId === showEvaluation.sharedId && item.id !== showEvaluation.id,
                  )
                  .map((item) => ({
                    activityId: item.id,
                    courseId: item.courseId,
                    courseCode:
                      courses.find((course) => course.id === item.courseId)?.code ?? 'Otro curso',
                  }))
              : []
          }
          busy={activityBusy}
          setBusy={setActivityBusy}
          error={activityError}
          setError={setActivityError}
          onClose={() => {
            setShowEvaluation(null);
            onChange();
          }}
          onSaved={() => {
            setShowEvaluation(null);
            onSection('all');
            onChange();
          }}
        />
      )}
    </>
  );
}

function PeriodNav({
  period,
  plans,
  onPeriod,
}: {
  period: string;
  plans: EvaluationPlan[];
  onPeriod: (period: string) => void;
}) {
  return (
    <div className="period-tabs" role="tablist" aria-label="Período de actividades">
      {['P1', 'P2', 'P3', 'P4'].map((item) => (
        <button
          type="button"
          role="tab"
          aria-selected={period === item}
          className={period === item ? 'selected' : ''}
          key={item}
          onClick={() => onPeriod(item)}
        >
          <strong>{item}</strong>
          <small>
            {plans.some((saved) => saved.period === item) ? 'Plan guardado' : 'Configurar'}
          </small>
        </button>
      ))}
    </div>
  );
}

function SequenceAssignmentPicker({
  sequence,
  period,
  activities,
  busy,
  onClose,
  onToggle,
  onSave,
}: {
  sequence: SequencePlan;
  period: string;
  activities: Activity[];
  busy: boolean;
  onClose: () => void;
  onToggle: (item: SequenceActivity, include: boolean) => void;
  onSave: () => Promise<boolean>;
}) {
  async function save() {
    if (await onSave()) onClose();
  }
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="drawer sequence-assignment-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sequence-assignment-title"
      >
        <div className="drawer-heading">
          <div>
            <p className="eyebrow">Secuencia: lista de {period}</p>
            <h2 id="sequence-assignment-title">Elige las actividades</h2>
            <p className="muted">
              Las actividades se agregan a esta lista sin quitarlas de otros períodos. Si ya se
              calificó una, te preguntaremos antes de repetirla.
            </p>
          </div>
          <button
            type="button"
            aria-label="Cerrar"
            disabled={busy}
            className="icon-button"
            onClick={onClose}
          >
            <X />
          </button>
        </div>
        <div className="sequence-assignment-list">
          {sequence.activities.map((item) => {
            const periods = assignedPeriods(sequence, item);
            const evaluated = sequenceEvaluationPeriods(item, activities);
            const included = periods.includes(period) || evaluated.includes(period);
            const evaluatedHere = evaluated.includes(period);
            const criterionCount =
              item.assessmentInstrument?.criteria.length ?? item.evaluationCriteria?.length ?? 0;
            const buttonLabel = evaluatedHere
              ? `Ya evaluada en ${period}`
              : periods.includes(period)
                ? `Quitar de ${period}`
                : evaluated.length
                  ? `Volver a evaluar en ${period}`
                  : `Agregar a ${period}`;
            return (
              <article className="sequence-assignment-option" key={item.id}>
                <div>
                  <div className="toolbar">
                    <span className="pill">{item.code || 'Sin código'}</span>
                    {evaluated.length > 0 && (
                      <span className="pill provisional">Evaluada: {evaluated.join(', ')}</span>
                    )}
                  </div>
                  <strong>{item.title}</strong>
                  <p>{item.description || item.theme || 'Sin descripción de contenido.'}</p>
                  <small>
                    {item.indicatorIds.length} indicadores, {criterionCount} criterios fuente
                    {item.plannedPoints ? `, ${item.plannedPoints} puntos previstos` : ''}
                  </small>
                  {periods.length > 0 && <small>En las listas: {periods.join(', ')}</small>}
                </div>
                <button
                  type="button"
                  className={included ? 'button secondary' : 'button primary'}
                  disabled={busy || evaluatedHere || isUnscoredDiagnostic(item)}
                  aria-pressed={included}
                  onClick={() => onToggle(item, !periods.includes(period))}
                >
                  {isUnscoredDiagnostic(item) ? 'Diagnóstica, sin nota' : buttonLabel}
                </button>
              </article>
            );
          })}
        </div>
        <div className="sequence-save-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />} Guardar lista
            de {period}
          </button>
        </div>
      </section>
    </div>
  );
}

function SequenceSection({
  draft,
  mode,
  setMode,
  busy,
  fileBusy,
  error,
  notice,
  allowManualOnly,
  onImport,
  onCreateManual,
  onContinueWithoutSequence,
  onAddActivity,
  onUpdateActivity,
  onRemoveActivity,
  onSave,
}: {
  draft: SequencePlan;
  mode: 'start' | 'review' | 'summary';
  setMode: (mode: 'start' | 'review' | 'summary') => void;
  busy: boolean;
  fileBusy: boolean;
  error: string;
  notice: string;
  allowManualOnly: boolean;
  onImport: (file?: File) => void;
  onCreateManual: () => void;
  onContinueWithoutSequence: () => void;
  onAddActivity: () => void;
  onUpdateActivity: (id: string, patch: Partial<SequenceActivity>) => void;
  onRemoveActivity: (id: string) => void;
  onSave: (reviewed: boolean) => void;
}) {
  return (
    <section className="panel sequence-workspace">
      <div className="table-toolbar">
        <div>
          <h2>Contenido de la secuencia</h2>
          <p className="muted">
            Carga una fuente o crea la estructura a mano. La revisión guarda el nombre y qué se
            trabajará.
          </p>
        </div>
        <span className={'pill ' + (draft.reviewed ? '' : 'provisional')}>
          {draft.planningMode === 'manual'
            ? 'Modo manual'
            : draft.reviewed
              ? 'Revisada'
              : 'Borrador'}
        </span>
      </div>
      {mode === 'summary' ? (
        <section className="sequence-saved-summary">
          <div className="metrics compact">
            <div className="metric">
              <span>Actividades guardadas</span>
              <strong>{draft.activities.length}</strong>
            </div>
            <div className="metric">
              <span>Indicadores cargados</span>
              <strong>{draft.indicators.length}</strong>
            </div>
            <div className="metric">
              <span>Actividades asignadas a períodos</span>
              <strong>{draft.activities.filter((item) => Boolean(item.period)).length}</strong>
            </div>
          </div>
          <div className="table-toolbar">
            <div>
              <h3>Secuencia revisada</h3>
              <p className="muted">
                {draft.planningMode === 'manual'
                  ? 'Modo manual'
                  : 'Fuente: ' + (draft.sourceName || 'entrada manual')},{' '}
               {draft.reviewed ? 'confirmada' : 'borrador'}
              </p>
            </div>
            <button type="button" className="button secondary" onClick={() => setMode('review')}>
              <Settings2 size={15} /> Administrar secuencia
            </button>
          </div>
          <div className="sequence-saved-activities">
            {draft.activities.map((item, index) => (
              <article className="sequence-activity-card" key={item.id}>
                <div className="sequence-activity-heading">
                  <strong>
                    {item.code || `Actividad ${index + 1}`}, {item.title}
                  </strong>
                  <span className="pill">{item.period || 'Sin período'}</span>
                </div>
                <p>{item.description || item.theme || 'Contenido pendiente'}</p>
              </article>
            ))}
          </div>
          {!draft.activities.length && (
            <p className="muted">Aún no hay actividades en la secuencia.</p>
          )}
        </section>
      ) : mode === 'start' ? (
        <div className="sequence-source-grid">
          <article className="panel">
            <FileText />
            <h3>Subir secuencia</h3>
            <p>
              Extrae texto de PDF, Word o TXT y propone títulos numerados cuando los reconoce.
              Revisarás el nombre y el contenido de cada actividad.
            </p>
            <label className="button secondary">
              <Upload size={16} />
              {fileBusy ? 'Leyendo archivo…' : 'Elegir PDF, DOCX o TXT'}
              <input
                type="file"
                hidden
                accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                disabled={fileBusy}
                onChange={(event) => onImport(event.currentTarget.files?.[0])}
              />
            </label>
            <small>Los PDF escaneados como imagen necesitan completar la ficha manualmente.</small>
          </article>
          <article className="panel">
            <BookOpenCheck />
            <h3>Crear secuencia manual</h3>
            <p>
              Registra el nombre y el contenido de las actividades. Luego distribúyelas entre los
              períodos.
            </p>
            <button className="button secondary" onClick={onCreateManual}>
              Empezar en blanco
            </button>
          </article>
          {allowManualOnly && (
            <article className="panel manual-only-choice">
              <ClipboardList />
              <h3>Trabajar sin secuencia</h3>
              <p>
                Ve directamente a los períodos. Crearás las actividades por separado y definirás
                indicadores al preparar cada evaluación.
              </p>
              <button
                className="button secondary"
                disabled={busy}
                onClick={onContinueWithoutSequence}
              >
                {busy ? <LoaderCircle className="spin" size={15} /> : <ArrowRight size={15} />}
                Continuar manualmente
              </button>
            </article>
          )}
        </div>
      ) : (
        <>
          <div className="sequence-import-meta">
            <span>
              <strong>Origen:</strong>{' '}
              {draft.source === 'uploaded' ? 'Archivo cargado' : 'Entrada manual'}
            </span>
            {draft.sourceName && (
              <span>
                <strong>Archivo:</strong> {draft.sourceName}
              </span>
            )}
            <span>
              <strong>{draft.activities.length}</strong> actividades detectadas
            </span>
            <button type="button" className="text-button" onClick={() => setMode('start')}>
              Cambiar origen
            </button>
          </div>
          {draft.sourceText && (
            <details className="sequence-text">
              <summary>Ver el texto extraído para consultar</summary>
              <pre>{draft.sourceText}</pre>
            </details>
          )}
          <div className="table-toolbar">
            <div>
              <h3>Actividades de la secuencia</h3>
              <p className="muted">
                Los indicadores, el tipo y la evidencia se gestionan después, en apartados
                distintos.
              </p>
            </div>
            <button type="button" className="button secondary" onClick={onAddActivity}>
              <Plus size={14} /> Añadir actividad
            </button>
          </div>
          {draft.activities.map((item, index) => (
            <article className="sequence-activity-card" key={item.id}>
              <div className="sequence-activity-heading">
                <strong>Actividad {index + 1}</strong>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => onRemoveActivity(item.id)}
                >
                  Quitar
                </button>
              </div>
              <div className="form-grid">
                <label className="sequence-title-field">
                  Nombre de la actividad
                  <input
                    required
                    maxLength={250}
                    value={item.title}
                    onChange={(event) => onUpdateActivity(item.id, { title: event.target.value })}
                    placeholder="Ej.: Suma de vectores"
                  />
                </label>
                <label className="sequence-source-wide">
                  Qué se trabajará
                  <textarea
                    required
                    rows={3}
                    maxLength={4000}
                    value={item.description || item.theme}
                    onChange={(event) =>
                      onUpdateActivity(item.id, { description: event.target.value, theme: '' })
                    }
                    placeholder="Contenido, explicación, ejercicios o tema previsto"
                  />
                </label>
              </div>
            </article>
          ))}
          {!draft.activities.length && (
            <div className="empty-state compact">
              No se detectaron actividades todavía. Añádelas aquí o revisa el texto importado.
            </div>
          )}
          {error && (
            <div className="notice warning" role="alert">
              {error}
            </div>
          )}
          {notice && <div className="notice success">{notice}</div>}
          <div className="sequence-save-actions">
            <button className="button secondary" disabled={busy} onClick={() => onSave(false)}>
              <Save size={15} /> Guardar borrador
            </button>
            <button
              className="button primary"
              disabled={busy || !draft.activities.length}
              onClick={() => onSave(true)}
            >
              {busy ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />} Confirmar
              revisión
            </button>
          </div>
        </>
      )}
      {mode === 'start' && (error || notice) && (
        <div className={error ? 'notice warning' : 'notice success'}>{error || notice}</div>
      )}
    </section>
  );
}

function IndicatorsSection({
  indicators,
  usage,
  usageLoading,
  usageError,
  busy,
  error,
  notice,
  onAdd,
  onUpdate,
  onRemove,
  onSave,
}: {
  indicators: SequenceIndicator[];
  usage: IndicatorUsageRecord[];
  usageLoading: boolean;
  usageError: string;
  busy: boolean;
  error: string;
  notice: string;
  onAdd: () => void;
  onUpdate: (id: string, patch: Partial<SequenceIndicator>) => void;
  onRemove: (id: string) => void;
  onSave: () => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(indicators.length === 0);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (dirty || usageLoading) return;
    if (indicators.length) setEditing(false);
    else setEditing(usage.length === 0);
  }, [dirty, indicators.length, usage.length, usageLoading]);
  const summaries = useMemo(() => {
    type Assignment = {
      key: string;
      title: string;
      period: string;
      maxPoints: number;
      points: number;
      courses: Map<string, IndicatorUsageRecord>;
    };
    type Summary = {
      indicator: SequenceIndicator;
      inCatalog: boolean;
      assignments: Map<string, Assignment>;
    };
    const result = new Map<string, Summary>();
    for (const indicator of indicators)
      result.set(indicator.id, { indicator, inCatalog: true, assignments: new Map() });
    for (const item of usage) {
      let summary = result.get(item.indicatorId);
      if (!summary) {
        summary = {
          indicator: {
            id: item.indicatorId,
            code: item.code,
            label: item.label,
            competency: item.competency,
          },
          inCatalog: false,
          assignments: new Map(),
        };
        result.set(item.indicatorId, summary);
      }
      let assignment = summary.assignments.get(item.assignmentId);
      if (!assignment) {
        assignment = {
          key: item.assignmentId,
          title: item.title,
          period: item.period,
          maxPoints: item.maxPoints,
          points: item.points,
          courses: new Map(),
        };
        summary.assignments.set(item.assignmentId, assignment);
      }
      assignment.courses.set(item.courseId, item);
    }
    return [...result.values()].sort(
      (a, b) =>
        Number(b.assignments.size > 0) - Number(a.assignments.size > 0) ||
        a.indicator.code.localeCompare(b.indicator.code) ||
        a.indicator.label.localeCompare(b.indicator.label),
    );
  }, [indicators, usage]);
  const configuredEvaluations = new Set(usage.map((item) => item.assignmentId)).size;
  const linkedIndicators = summaries.filter(
    (item) => item.inCatalog && item.assignments.size > 0,
  ).length;
  async function save() {
    if (await onSave()) {
      setDirty(false);
      setEditing(false);
    }
  }
  function add() {
    setEditing(true);
    setDirty(true);
    onAdd();
  }
  const totalStudentsGraded = (summary: (typeof summaries)[number]) =>
    [...summary.assignments.values()]
      .flatMap((item) => [...item.courses.values()])
      .reduce((sum, item) => sum + item.gradedStudents, 0);
  const coursesWithGrades = (summary: (typeof summaries)[number]) =>
    new Set(
      [...summary.assignments.values()].flatMap((item) =>
        [...item.courses.values()]
          .filter((row) => row.gradedStudents > 0)
          .map((row) => row.courseId),
      ),
    ).size;
  return (
    <>
      {editing ? (
        <section className="panel sequence-workspace">
          <div className="table-toolbar">
            <div>
              <h2>Configurar indicadores</h2>
              <p className="muted">
                Confirma el código, el indicador y su competencia. Los puntos se asignan después,
                cuando lo vincules a una actividad.
              </p>
            </div>
            <div className="toolbar">
              {(indicators.length > 0 || usage.length > 0) && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={dirty}
                  title={
                    dirty ? 'Guarda los cambios antes de consultar las estadísticas.' : undefined
                  }
                  onClick={() => setEditing(false)}
                >
                  Ver estadísticas
                </button>
              )}
              <button type="button" className="button secondary" onClick={add}>
                <Plus size={15} /> Añadir indicador
              </button>
            </div>
          </div>
          {dirty && (
            <div className="notice warning">
              Hay cambios del catálogo sin guardar; las estadísticas muestran los datos guardados
              anteriormente.
            </div>
          )}
          {indicators.map((indicator, index) => (
            <div className="sequence-indicator-row" key={indicator.id}>
              <label>
                <small>Código</small>
                <input
                  maxLength={80}
                  value={indicator.code}
                  onChange={(event) => {
                    setDirty(true);
                    onUpdate(indicator.id, { code: event.target.value });
                  }}
                  placeholder={`I${index + 1}`}
                />
              </label>
              <label>
                <small>Indicador de logro</small>
                <input
                  maxLength={500}
                  value={indicator.label}
                  onChange={(event) => {
                    setDirty(true);
                    onUpdate(indicator.id, { label: event.target.value });
                  }}
                  placeholder="Describe el logro observable"
                />
              </label>
              <label>
                <small>Competencia</small>
                <select
                  value={indicator.competency ?? ''}
                  onChange={(event) => {
                    setDirty(true);
                    onUpdate(indicator.id, {
                      competency: event.target.value ? (event.target.value as CompetencyKey) : null,
                    });
                  }}
                >
                  <option value="">Sin asignar</option>
                  {COMPETENCY_GROUPS.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="icon-button"
                aria-label={`Quitar indicador ${indicator.code || index + 1}`}
                onClick={() => {
                  setDirty(true);
                  onRemove(indicator.id);
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          {!indicators.length && (
            <div className="empty-state compact">
              <h3>No hay indicadores cargados</h3>
              <p>
                Al importar una secuencia se guardarán aquí cuando el documento los incluya. También
                puedes agregarlos manualmente.
              </p>
            </div>
          )}
          {indicators.some((item) => !item.competency) && (
            <div className="notice warning" role="status">
              Hay indicadores pendientes de asociar con una competencia. Completa esa relación antes
              de usarlos para calificar.
            </div>
          )}
          {error && (
            <div className="notice warning" role="alert">
              {error}
            </div>
          )}
          {notice && (
            <div className="notice success" role="status">
              {notice}
            </div>
          )}
          <div className="sequence-save-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void save()}
            >
              {busy ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />} Guardar
              catálogo
            </button>
          </div>
        </section>
      ) : (
        <>
          <section className="metrics compact indicator-usage-metrics">
            <div className="metric">
              <span>Indicadores confirmados</span>
              <strong>{indicators.length}</strong>
            </div>
            <div className="metric">
              <span>Asignados a evaluaciones</span>
              <strong>{linkedIndicators}</strong>
            </div>
            <div className="metric">
              <span>Evaluaciones configuradas</span>
              <strong>{configuredEvaluations}</strong>
            </div>
            <div className="metric">
              <span>Sin asignación</span>
              <strong>{Math.max(0, indicators.length - linkedIndicators)}</strong>
            </div>
          </section>
          {dirty && (
            <div className="notice warning">
              Hay cambios del catálogo sin guardar; esta vista conserva las estadísticas de las
              asignaciones guardadas.
            </div>
          )}
          <section className="panel indicator-usage-panel">
            <div className="table-toolbar">
              <div>
                <h2>Uso por indicador</h2>
                <p className="muted">
                  El conteo distingue las actividades configuradas de las calificaciones realmente
                  guardadas en cada curso.
                </p>
              </div>
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setEditing(true);
                  setDirty(false);
                }}
              >
                <Settings2 size={15} /> Administrar indicadores
              </button>
            </div>
            {usageError && (
              <div className="notice warning" role="alert">
                No se pudieron cargar las estadísticas: {usageError}
              </div>
            )}
            {usageLoading ? (
              <div className="loading-state">
                <LoaderCircle className="spin" /> Cargando uso guardado…
              </div>
            ) : (
              <div className="indicator-usage-list">
                {summaries.map((summary) => {
                  const courseCount = coursesWithGrades(summary);
                  const gradedCount = totalStudentsGraded(summary);
                  const assignments = [...summary.assignments.values()].sort(
                    (a, b) => a.period.localeCompare(b.period) || a.title.localeCompare(b.title),
                  );
                  return (
                    <article className="indicator-usage-card" key={summary.indicator.id}>
                      <div className="indicator-usage-card-heading">
                        <div>
                          <div className="toolbar">
                            <span className="pill">{summary.indicator.code || 'Sin código'}</span>
                            {!summary.inCatalog && (
                              <span className="pill provisional">
                                Definido dentro de una actividad
                              </span>
                            )}
                          </div>
                          <h3>{summary.indicator.label}</h3>
                          <p>
                            {COMPETENCY_GROUPS.find(
                              (group) => group.key === summary.indicator.competency,
                            )?.label ?? 'Competencia pendiente'}
                          </p>
                        </div>
                        <div className="indicator-usage-counts">
                          <span>
                            <strong>{summary.assignments.size}</strong> evaluaciones
                          </span>
                          <span>
                            <strong>{courseCount}</strong> cursos con notas
                          </span>
                          <span>
                            <strong>{gradedCount}</strong> estudiantes calificados
                          </span>
                        </div>
                      </div>
                      {assignments.length ? (
                        <details className="indicator-assignment-details">
                          <summary>Ver puntos asignados y captura por curso</summary>
                          <div className="table-wrap">
                            <table className="data-table">
                              <thead>
                                <tr>
                                  <th>Período</th>
                                  <th>Actividad</th>
                                  <th>Puntos</th>
                                  <th>Captura de notas</th>
                                </tr>
                              </thead>
                              <tbody>
                                {assignments.map((item) => (
                                  <tr key={item.key}>
                                    <td>{item.period}</td>
                                    <td>
                                      <strong>{item.title}</strong>
                                    </td>
                                    <td>
                                      {item.points} / {item.maxPoints}
                                    </td>
                                    <td>
                                      {[...item.courses.values()]
                                        .sort((a, b) => a.courseCode.localeCompare(b.courseCode))
                                        .map((row) => (
                                          <small key={row.courseId}>
                                            {row.courseCode}: {row.gradedStudents}/
                                            {row.studentsInCourse} calificados,{' '}
                                            {row.studentsWithData} con algún dato
                                          </small>
                                        ))}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </details>
                      ) : (
                        <p className="muted indicator-unused">
                          Todavía no está asignado a una evaluación.
                        </p>
                      )}
                    </article>
                  );
                })}
                {summaries.length === 0 && (
                  <div className="empty-state">
                    <h3>El catálogo está vacío</h3>
                    <p>
                      Agrega los indicadores de la secuencia para que luego puedan asignarse a las
                      actividades y aparezcan aquí sus resultados de uso.
                    </p>
                    <button type="button" className="button primary" onClick={add}>
                      <Plus size={15} /> Añadir indicador
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

function AssessmentSourcePreview({ instrument }: { instrument: SourceAssessmentInstrument }) {
  const kindLabel = {
    checklist: 'Lista de cotejo',
    rubric: 'Rúbrica',
    scale: 'Escala de valoración',
    exam_guide: 'Guía del examen',
  }[instrument.kind];
  return (
    <details className="source-instrument-preview" data-annex={instrument.annexNumber}>
      <summary>
        Instrumento fuente. Anexo {instrument.annexNumber}, {kindLabel}
        {instrument.maxPoints !== null
          ? `, ${instrument.maxPoints} puntos`
          : instrument.scored
            ? ', evaluación final'
            : ', diagnóstico sin ponderación'}
        {instrument.relatedIndicatorText ? `. Indicador: ${instrument.relatedIndicatorText}` : ''}
      </summary>
      <div className="source-instrument-body">
        <strong>{instrument.title}</strong>
        {instrument.relatedIndicatorText && (
          <p className="source-related-indicator">
            <strong>Indicador relacionado en la fuente:</strong> {instrument.relatedIndicatorText}
          </p>
        )}
        {instrument.relatedCompetencyText && (
          <p className="source-related-competencies">
            <strong>Competencias mencionadas en la fuente:</strong>{' '}
            {instrument.relatedCompetencyText}
          </p>
        )}
        {instrument.scoringNote && <p className="muted">{instrument.scoringNote}</p>}
        {instrument.criteria.length > 0 && (
          <ol>
            {instrument.criteria.map((criterion, index) => (
              <li key={`${index}-${criterion}`}>{criterion}</li>
            ))}
          </ol>
        )}
        {instrument.levels.length > 0 && (
          <div className="source-instrument-levels" aria-label="Escala extraída del anexo">
            {instrument.levels.map((level) => (
              <div key={`${level.points}-${level.label}`}>
                <strong>
                  {level.label}, {level.points} pt{level.points === 1 ? '' : 's'}
                </strong>
                <span>{level.description}</span>
              </div>
            ))}
          </div>
        )}
        {!instrument.scored && (
          <p className="notice">
            Este anexo es diagnóstico. Registra observaciones; no crea una nota ni se suma al
            período.
          </p>
        )}
      </div>
    </details>
  );
}

function CriteriaSection({
  criteria,
  loaded,
  showForm,
  setShowForm,
  id,
  setId,
  label,
  setLabel,
  levels,
  setLevels,
  busy,
  error,
  onSave,
  onImport,
  onEdit,
  onArchive,
}: {
  criteria: EvaluationCriterion[];
  loaded: boolean;
  showForm: boolean;
  setShowForm: (value: boolean) => void;
  id: string;
  setId: (id: string) => void;
  label: string;
  setLabel: (label: string) => void;
  levels: LevelDraft[];
  setLevels: (levels: LevelDraft[]) => void;
  busy: boolean;
  error: string;
  onSave: (event: React.FormEvent) => void;
  onImport: (items: ImportedRubricCriterion[]) => Promise<{ imported: number; unchanged: number }>;
  onEdit: (item: EvaluationCriterion) => void;
  onArchive: (id: string) => void;
}) {
  const [filePreview, setFilePreview] = useState<{
    name: string;
    visibility: string;
    criteria: ImportedRubricCriterion[];
  } | null>(null);
  const [fileError, setFileError] = useState('');
  const [fileNotice, setFileNotice] = useState('');
  const [fileBusy, setFileBusy] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminStateInitialized, setAdminStateInitialized] = useState(false);
  useEffect(() => {
    if (!loaded || adminStateInitialized) return;
    setAdminOpen(criteria.length === 0);
    setAdminStateInitialized(true);
  }, [loaded, adminStateInitialized, criteria.length]);
  async function readWorkbook(file?: File) {
    setFileError('');
    setFileNotice('');
    setFilePreview(null);
    if (!file) return;
    try {
      const { parseRubricWorkbook } = await import('@/lib/rubric-import');
      const parsed = await parseRubricWorkbook(await file.arrayBuffer());
      setFilePreview({
        name: file.name,
        visibility: parsed.sheetVisibility,
        criteria: parsed.criteria,
      });
    } catch (error) {
      setFileError(errorText(error));
    }
  }
  async function saveWorkbookImport() {
    if (!filePreview) return;
    setFileBusy(true);
    setFileError('');
    setFileNotice('');
    try {
      const result = await onImport(filePreview.criteria);
      setFileNotice(
        `${result.imported} criterios importados; ${result.unchanged} ya estaban iguales en el catálogo.`,
      );
      setFilePreview(null);
    } catch (error) {
      setFileError(errorText(error));
    } finally {
      setFileBusy(false);
    }
  }
  return (
    <div className="criteria-workspace">
      <section className="panel">
        <div className="table-toolbar">
          <div>
            <h2>Plantillas reutilizables (opcional)</h2>
            <p className="muted">
              No necesitas prepararlas antes. Al crear una actividad por competencias puedes
              escribir sus criterios ahí mismo; estas plantillas solo sirven para copiar una base.
            </p>
            <p className="criteria-catalog-count">
              {loaded
                ? `${criteria.length} plantillas guardadas, ${criteria.filter((item) => item.levels.length === 4).length} con cuatro niveles completos`
                : 'Cargando plantillas…'}
            </p>
          </div>
          <button
            type="button"
            className="button secondary"
            aria-expanded={adminOpen}
            onClick={() => {
              if (!adminOpen) setAdminOpen(true);
              else if (!showForm) setAdminOpen(false);
            }}
            disabled={adminOpen && showForm}
          >
            <Settings2 size={15} />
            {adminOpen ? 'Administración abierta' : 'Administrar plantillas'}
          </button>
        </div>
        {error && (
          <div className="notice warning" role="alert">
            {error}
          </div>
        )}
        {adminOpen && (
          <div className="criteria-admin-workspace">
            <section className="panel criteria-import-card">
              <div className="criteria-import-header">
                <div>
                  <h3>Importar una matriz existente</h3>
                  <p className="muted">
                    Lee la hoja «Criterios» de un .xlsx o .xlsm, aunque esté oculta. Primero muestra
                    una vista previa; no importa nombres ni notas de estudiantes.
                  </p>
                </div>
                <label className="button secondary criteria-import-picker">
                  <Upload size={15} /> Elegir libro Excel
                  <input
                    aria-label="Libro de Excel con criterios"
                    type="file"
                    accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12"
                    disabled={fileBusy}
                    onChange={(event) => {
                      void readWorkbook(event.currentTarget.files?.[0]);
                      event.currentTarget.value = '';
                    }}
                  />
                </label>
              </div>
              {fileError && (
                <div className="notice warning" role="alert">
                  {fileError}
                </div>
              )}
              {fileNotice && (
                <div className="notice success" role="status">
                  {fileNotice}
                </div>
              )}
              {filePreview && (
                <div className="criteria-import-preview">
                  <div>
                    <strong>Vista previa, {filePreview.name}</strong>
                    <p className="muted">
                      Hoja «Criterios»,{' '}
                      {filePreview.visibility === 'visible'
                        ? 'visible'
                        : filePreview.visibility === 'veryHidden'
                          ? 'muy oculta'
                          : 'oculta'},{' '}
                     {filePreview.criteria.length} criterios
                    </p>
                  </div>
                  <details>
                    <summary>Revisar niveles y descriptores</summary>
                    <div className="criteria-import-list">
                      {filePreview.criteria.map((item) => (
                        <article key={item.label}>
                          <strong>{item.label}</strong>
                          <div>
                            {item.levels.map((level) => (
                              <p key={level.label}>
                                <b>
                                  {level.label}, {level.points}
                                </b>{' '}
                                {level.description}
                              </p>
                            ))}
                          </div>
                        </article>
                      ))}
                    </div>
                  </details>
                  <div className="toolbar">
                    <button
                      className="button secondary"
                      type="button"
                      disabled={fileBusy}
                      onClick={() => setFilePreview(null)}
                    >
                      Descartar
                    </button>
                    <button
                      className="button primary"
                      type="button"
                      disabled={fileBusy}
                      onClick={() => void saveWorkbookImport()}
                    >
                      {fileBusy ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}{' '}
                      Importar {filePreview.criteria.length} criterios
                    </button>
                  </div>
                </div>
              )}
            </section>
            <div className="table-toolbar criteria-admin-actions">
              <div>
                <h3>Administración del catálogo</h3>
                <p className="muted">
                  Editar los descriptores o retirar criterios que ya no se usarán.
                </p>
              </div>
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  setId('');
                  setLabel('');
                  setLevels(LEVELS.map((level) => ({ ...level })));
                  setShowForm(true);
                }}
              >
                <Plus size={16} /> Añadir criterio
              </button>
            </div>
            {showForm && (
              <form className="panel criterion-catalog-form" onSubmit={onSave}>
                <div className="table-toolbar">
                  <div>
                    <h3>{id ? 'Editar criterio' : 'Nuevo criterio'}</h3>
                    <p className="muted">
                      Valores del Excel: Insuficiente 1, Suficiente 2, Bueno 3 y Excelente 4.
                      Ajusta los demás valores según esta actividad.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Cerrar formulario"
                    onClick={() => setShowForm(false)}
                  >
                    <X size={17} />
                  </button>
                </div>
                <label>
                  Nombre del criterio
                  <input
                    required
                    maxLength={200}
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                    placeholder="Ej.: Explica y justifica el procedimiento"
                  />
                </label>
                <div className="criterion-level-grid">
                  {levels.map((level, index) => (
                    <label className={`criterion-level level-${index}`} key={level.label}>
                      <span>
                        {level.label}, {level.points} punto{level.points === 1 ? '' : 's'}
                      </span>
                      <textarea
                        required
                        rows={3}
                        maxLength={1000}
                        value={level.description}
                        onChange={(event) =>
                          setLevels(
                            levels.map((item, i) =>
                              i === index ? { ...item, description: event.target.value } : item,
                            ),
                          )
                        }
                        placeholder="Describe la evidencia que corresponde a este nivel"
                      />
                    </label>
                  ))}
                </div>
                <div className="toolbar">
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => setShowForm(false)}
                  >
                    Cancelar
                  </button>
                  <button className="button primary" disabled={busy}>
                    {busy ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}{' '}
                    Guardar criterio
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
        {criteria.length > 0 ? (
          <div className="criteria-catalog-list">
            {criteria.map((item) => (
              <article className="panel criterion-catalog-card" key={item.id}>
                <div className="table-toolbar">
                  <div>
                    <h3>{item.label}</h3>
                    <p className="muted">{item.levels.length} niveles de desempeño</p>
                  </div>
                  {adminOpen && (
                    <div className="toolbar">
                      <button className="button secondary" onClick={() => onEdit(item)}>
                        Editar
                      </button>
                      <button
                        className="text-button"
                        disabled={busy}
                        onClick={() => void onArchive(item.id)}
                      >
                        Retirar
                      </button>
                    </div>
                  )}
                </div>
                <details className="criterion-level-disclosure">
                  <summary>Ver descriptores de la rúbrica</summary>
                  <div className="criterion-catalog-levels">
                    {item.levels.map((level) => (
                      <div key={level.label}>
                        <strong>
                          {level.label}, {level.points}
                        </strong>
                        <p>{level.description}</p>
                      </div>
                    ))}
                  </div>
                </details>
              </article>
            ))}
          </div>
        ) : (
          loaded && (
            <div className="empty-state">
              <h3>Sin plantillas</h3>
              <p>
                Puedes empezar diseñando los criterios dentro de la actividad; guardar una plantilla
                es opcional.
              </p>
            </div>
          )
        )}
      </section>
    </div>
  );
}

function ActivityDrawer({
  period,
  plan,
  courses,
  courseScopeId,
  specificCompetencies,
  sequence,
  criteria,
  courseScopeCode,
  date,
  setDate,
  evidence,
  setEvidence,
  title,
  setTitle,
  code,
  setCode,
  category,
  setCategory,
  max,
  setMax,
  scoringMode,
  setScoringMode,
  busy,
  error,
  alreadyCreated,
  onClose,
  onSubmit,
}: {
  period: string;
  plan: EvaluationPlan;
  courses: Course[];
  courseScopeId?: string | null;
  specificCompetencies: SpecificCompetency[];
  sequence: SequencePlan;
  criteria: EvaluationCriterion[];
  courseScopeCode?: string;
  date: string;
  setDate: (value: string) => void;
  evidence: string;
  setEvidence: (value: string) => void;
  title: string;
  setTitle: (value: string) => void;
  code: string;
  setCode: (value: string) => void;
  category: ActivityCategoryKey;
  setCategory: (value: ActivityCategoryKey) => void;
  max: number;
  setMax: (value: number) => void;
  scoringMode: ScoringMethod;
  setScoringMode: (value: ScoringMethod) => void;
  busy: boolean;
  error: string;
  alreadyCreated: boolean;
  onClose: () => void;
  onSubmit: (event: React.FormEvent, evaluation: ActivityEvaluationDraft) => void;
}) {
  const profile = useEvaluationProfile();
  const isExamCategory = category === 'exam';
  const usesCompetencyGrading =
    profile.periodGrade === 'specific_competencies' || profile.periodGrade === 'by_competency';
  const [selectedCourseIds, setSelectedCourseIds] = useState<string[]>(() =>
    courseScopeId ? [courseScopeId] : courses[0] ? [courses[0].id] : [],
  );
  const [selectionCategory, setSelectionCategory] = useState<ActivityCategoryKey | ''>(() =>
    alreadyCreated || code !== 'MANUAL' ? category : '',
  );
  const [selectionMethod, setSelectionMethod] = useState<ScoringMethod | null>(() =>
    alreadyCreated ? scoringMode : null,
  );
  const [showEvaluationChoice, setShowEvaluationChoice] = useState(!alreadyCreated);
  const selectedTargetCourses = selectedCourseIds
    .map((id) => courses.find((item) => item.id === id))
    .filter((item): item is Course => Boolean(item));
  const targetProfiles = selectedTargetCourses.map(
    (course) =>
      course.evaluationProfile ??
      (course.educationLevel ? defaultProfileForLevel(course.educationLevel) : profile),
  );
  if (!targetProfiles.length) targetProfiles.push(profile);
  const methodAllowedForTargets = (method: ScoringMethod) =>
    targetProfiles.every((item) => isMethodAllowed(item, method));
  const allowedTargetMethods = SCORING_METHODS.filter(methodAllowedForTargets);
  const selectionMethods =
    selectionCategory === 'exam'
      ? (['points'] as ScoringMethod[])
      : allowedTargetMethods;
  const unavailableTargetCourseCodes = selectedTargetCourses
    .filter((course) => {
      const courseProfile =
        course.evaluationProfile ??
        (course.educationLevel ? defaultProfileForLevel(course.educationLevel) : profile);
      return !isMethodAllowed(courseProfile, scoringMode);
    })
    .map((course) => course.code);
  const scoringMethodAvailableForTargets = methodAllowedForTargets(scoringMode);
  useEffect(() => {
    if (isExamCategory && scoringMode !== 'points') {
      setScoringMode('points');
    }
  }, [isExamCategory, scoringMode, setScoringMode]);
  const [activeForGrading, setActiveForGrading] = useState(true);
  const options = plan.categories.map((item) => ({ key: item.key, label: item.label }));
  const linkedSequence = sequence.activities.find((item) => item.id === code);
  const [drawerMode, setDrawerMode] = useState<'simple' | 'advanced'>(() =>
    linkedSequence || alreadyCreated ? 'advanced' : 'simple',
  );
  useEffect(() => {
    if (
      drawerMode === 'simple' &&
      !alreadyCreated &&
      scoringMode !== 'points' &&
      isMethodAllowed(profile, 'points')
    ) {
      setScoringMode('points');
    }
  }, [drawerMode, alreadyCreated, scoringMode, profile, setScoringMode]);
  const [belongsToSequence, setBelongsToSequence] = useState<boolean>(() => Boolean(linkedSequence));
  const [sequenceNumber, setSequenceNumber] = useState<string>(() => linkedSequence?.code ?? '');
  const availableCeOptions = useMemo(() => {
    const seen = new Map<string, SpecificCompetency>();
    for (const item of specificCompetencies) {
      if (!selectedCourseIds.includes(item.courseId)) continue;
      const key = item.code.trim().toUpperCase();
      if (!seen.has(key)) seen.set(key, item);
    }
    return [...seen.values()].sort((a, b) => a.position - b.position);
  }, [specificCompetencies, selectedCourseIds]);
  const [selectedCeCode, setSelectedCeCode] = useState<string>(
    () => availableCeOptions[0]?.code ?? '',
  );
  const [selectedCompetency, setSelectedCompetency] = useState<CompetencyKey>(
    () =>
      (availableCeOptions[0]
        ? fundamentalForCeCode(availableCeOptions[0].code)
        : plan.categories.find((item) => item.key === category)?.competency) ?? 'logico_matematica',
  );
  const [selectedIndicatorIds, setSelectedIndicatorIds] = useState<string[]>(() =>
    linkedSequence?.indicatorIds?.length ? [...linkedSequence.indicatorIds] : [],
  );
  const selectedIndicatorText = useMemo(() => {
    if (!selectedIndicatorIds.length) return '';
    return sequence.indicators
      .filter((item) => selectedIndicatorIds.includes(item.id))
      .map((item) => `${item.code}: ${item.label}`)
      .join(', ')
      .slice(0, 500);
  }, [selectedIndicatorIds, sequence.indicators]);
  useEffect(() => {
    if (linkedSequence) {
      setBelongsToSequence(true);
      setSequenceNumber(linkedSequence.code || '');
      if (linkedSequence.indicatorIds?.length) {
        setSelectedIndicatorIds([...linkedSequence.indicatorIds]);
      }
    }
  }, [linkedSequence]);
  const sequenceIndicators = useMemo(
    () =>
      sequence.indicators.filter(
        (item) =>
          !linkedSequence ||
          !linkedSequence.indicatorIds.length ||
          linkedSequence.indicatorIds.includes(item.id),
      ),
    [sequence.indicators, linkedSequence],
  );
  const sourceInstrument = linkedSequence?.assessmentInstrument;
  const sourceLabels = linkedSequence
    ? sourceInstrument?.criteria.length
      ? sourceInstrument.criteria
      : (linkedSequence.evaluationCriteria ?? [])
    : [];
  const sourceCanScore = Boolean(
    sourceInstrument?.scored &&
    sourceInstrument.kind !== 'checklist' &&
    sourceInstrument.levels.length >= 2 &&
    sourceInstrument.criteria.length,
  );
  const suggestedIndicator = preferredSourceIndicator(linkedSequence, sequenceIndicators);
  const sourceRubricDraft = useMemo<SelectedCriterionDraft[]>(() => {
    if (!linkedSequence) return [];
    const labels = sourceInstrument?.criteria.length
      ? sourceInstrument.criteria
      : (linkedSequence.evaluationCriteria ?? []);
    return labels.map((label, index) => {
      const catalog = criteria.find((item) => criterionKey(item.label) === criterionKey(label));
      const sourceLevels = sourceInstrument?.levels ?? [];
      const useSource = Boolean(sourceCanScore && sourceInstrument?.criteria[index] === label);
      const levels = useSource
        ? sourceLevels.map((level) => {
            const matching = catalog?.levels.find(
              (item) => criterionKey(item.label) === criterionKey(level.label),
            );
            return { ...level, description: matching?.description ?? level.description ?? '' };
          })
        : (catalog?.levels.map((level) => ({ ...level, description: level.description ?? '' })) ??
          (sourceLevels.length >= 2
            ? sourceLevels.map((level) => ({ ...level }))
            : LEVELS.map((level) => ({ ...level }))));
      return {
        id: useSource ? `sequence:${linkedSequence.id}:${index + 1}` : `draft:${newId()}`,
        label,
        levels,
        indicatorId: suggestedIndicator,
        weight: 1,
        originLabel: useSource
          ? 'Anexo de la secuencia'
          : catalog
            ? 'Catálogo de criterios'
            : 'Secuencia',
      };
    });
    // Refresh source criteria when the selected sequence activity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, criteria]);
  const [selectedCriteria, setSelectedCriteria] = useState<SelectedCriterionDraft[]>(() => {
    const initial = distributeCriterionValues(sourceRubricDraft, max || 10);
    return scoringMode === 'checklist' || scoringMode === 'scale'
      ? prepareAlternativeCriteria(
          scoringMode,
          initial,
          max || 10,
          scoringMode === 'scale' && sourceInstrument?.kind === 'scale',
        )
      : initial;
  });
  const [manualIndicators, setManualIndicators] = useState<SequenceIndicator[]>([]);
  const [catalogPick, setCatalogPick] = useState('');
  const defaultCompetency =
    plan.categories.find((item) => item.key === category)?.competency ?? 'logico_matematica';
  useEffect(() => {
    const initial = distributeCriterionValues(sourceRubricDraft, max || 10);
    setSelectedCriteria(
      scoringMode === 'checklist' || scoringMode === 'scale'
        ? prepareAlternativeCriteria(
            scoringMode,
            initial,
            max || 10,
            scoringMode === 'scale' && sourceInstrument?.kind === 'scale',
          )
        : initial,
    );
  }, [sourceRubricDraft, scoringMode, sourceInstrument?.kind, max]);
  useEffect(() => {
    setSelectedCriteria((current) => distributeCriterionValues(current, max || 10));
  }, [max]);
  useEffect(() => {
    if (scoringMode === 'rubric' && !sequenceIndicators.length && !manualIndicators.length) {
      setManualIndicators([
        { id: `manual:${newId()}`, code: 'I1', label: '', competency: defaultCompetency },
      ]);
    }
  }, [scoringMode, sequenceIndicators.length, manualIndicators.length, defaultCompetency]);
  const availableIndicators = sequenceIndicators.length ? sequenceIndicators : manualIndicators;
  const activeCriteria = selectedCriteria;
  const criteriaValueTotal = activeCriteria.reduce(
    (sum, item) => sum + criterionMaximumPoints(item),
    0,
  );
  const catalogAvailable = criteria.filter(
    (item) => item.active && !selectedCriteria.some((selected) => selected.templateId === item.id),
  );
  const sourceAvailable = sourceRubricDraft.filter(
    (item) => !selectedCriteria.some((selected) => selected.id === item.id),
  );

  function chooseMode(next: ScoringMethod, categoryForMode: ActivityCategoryKey = category) {
    setScoringMode(next);
    const competencyForMode =
      plan.categories.find((item) => item.key === categoryForMode)?.competency ??
      'logico_matematica';
    if (next === 'rubric' && !sequenceIndicators.length && !manualIndicators.length)
      setManualIndicators([
        { id: `manual:${newId()}`, code: 'I1', label: '', competency: competencyForMode },
      ]);
    if (next === 'rubric' && !activeCriteria.length && criteria.length) {
      const item = criteria[0]!;
      setSelectedCriteria(
        equalCriterionValues(
          [
            {
              id: `draft:${newId()}`,
              templateId: item.id,
              label: item.label,
              levels: item.levels.map((level) => ({
                ...level,
                description: level.description ?? '',
              })),
              indicatorId:
                sequenceIndicators.length === 1 ? sequenceIndicators[0]!.id : suggestedIndicator,
              weight: 1,
              originLabel: 'Catálogo',
            },
          ],
          max || 10,
        ),
      );
    }
    if (next === 'checklist' || next === 'scale') {
      setSelectedCriteria((current) => {
        const base = current.length ? current : [newAlternativeCriterion(next, max || 10)];
        if (next === 'checklist')
          return distributeCriterionValues(
            base.map((item) => ({
              ...item,
              indicatorId: '',
              levels: CHECKLIST_LEVELS.map((level) => ({ ...level })),
            })),
            max || 10,
          );
        const item = base[0]!;
        const levels =
          scoringMode === 'scale' ? item.levels : LEVELS.map((level) => ({ ...level }));
        const highest = Math.max(...levels.map((level) => level.points));
        return [
          {
            ...item,
            label: item.label || 'Desempeño de la actividad',
            indicatorId: '',
            levels,
            weight: highest > 0 ? (max || 10) / highest : 0,
          },
        ];
      });
    }
  }
  function addCatalogCriterion(id: string) {
    const item = criteria.find((row) => row.id === id);
    if (!item) return;
    setSelectedCriteria((current) =>
      equalCriterionValues(
        [
          ...current,
          {
            id: `draft:${newId()}`,
            templateId: item.id,
            label: item.label,
            levels: item.levels.map((level) => ({
              ...level,
              description: level.description ?? '',
            })),
            indicatorId:
              sequenceIndicators.length === 1 ? sequenceIndicators[0]!.id : suggestedIndicator,
            weight: 1,
            originLabel: 'Catálogo',
          },
        ],
        max || 10,
      ),
    );
    setCatalogPick('');
  }
  function addNewCriterion(templateLevels: LevelDraft[] = LEVELS, origin = 'Nuevo') {
    setSelectedCriteria((current) =>
      equalCriterionValues(
        [
          ...current,
          {
            id: `draft:${newId()}`,
            label: '',
            levels: templateLevels.map((level) => ({ ...level })),
            indicatorId:
              sequenceIndicators.length === 1
                ? sequenceIndicators[0]!.id
                : manualIndicators.length === 1
                  ? manualIndicators[0]!.id
                  : suggestedIndicator,
            weight: 1,
            originLabel: origin,
          },
        ],
        max || 10,
      ),
    );
  }
  function restoreSourceCriterion(item: SelectedCriterionDraft) {
    setSelectedCriteria((current) => equalCriterionValues([...current, item], max || 10));
  }
  function removeCriterion(item: SelectedCriterionDraft) {
    setSelectedCriteria((current) =>
      distributeCriterionValues(
        current.filter((row) => row.id !== item.id),
        max || 10,
      ),
    );
  }
  function updateCriterion(id: string, patch: Partial<SelectedCriterionDraft>) {
    setSelectedCriteria((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  }
  function updateCriterionValue(id: string, value: number) {
    setSelectedCriteria((current) => setCriterionValue(current, id, value, max || 10));
  }
  function updateLevel(id: string, index: number, patch: Partial<RubricLevel>) {
    setSelectedCriteria((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        const previous = criterionMaximumPoints(item);
        const levels = item.levels.map((level, i) =>
          i === index ? { ...level, ...patch } : level,
        );
        const newMaximum = Math.max(...levels.map((level) => level.points));
        return { ...item, levels, weight: newMaximum > 0 ? previous / newMaximum : 0 };
      }),
    );
  }
  function addManualIndicator() {
    setManualIndicators((current) => [
      ...current,
      {
        id: `manual:${newId()}`,
        code: `I${current.length + 1}`,
        label: '',
        competency: defaultCompetency,
      },
    ]);
  }
  function updateManualIndicator(id: string, patch: Partial<SequenceIndicator>) {
    setManualIndicators((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  }
  function removeManualIndicator(id: string) {
    const remaining = manualIndicators.filter((item) => item.id !== id);
    const fallback = remaining[0]?.id ?? '';
    setManualIndicators(remaining);
    setSelectedCriteria((current) =>
      current.map((item) => (item.indicatorId === id ? { ...item, indicatorId: fallback } : item)),
    );
  }

  const effectiveManualIndicators = useMemo(
    () =>
      manualIndicators.map((item) => ({
        ...item,
        label: item.label.trim() || title.trim() || 'Indicador de la actividad',
        competency: item.competency ?? defaultCompetency,
      })),
    [manualIndicators, title, defaultCompetency],
  );
  const effectiveAvailableIndicators = sequenceIndicators.length
    ? sequenceIndicators
    : effectiveManualIndicators;
  const incompleteCriterion = activeCriteria.some(
    (item) =>
      !item.label.trim() ||
      !item.indicatorId ||
      !effectiveAvailableIndicators.some((indicator) => indicator.id === item.indicatorId) ||
      item.levels.length < 2 ||
      item.levels.length > 6 ||
      item.levels.some((level) => !level.label.trim() || !Number.isFinite(level.points)) ||
      item.levels.some(
        (level, index) => index > 0 && level.points <= item.levels[index - 1]!.points,
      ) ||
      criterionMaximumPoints(item) <= 0,
  );
  const effectiveAllocations =
    scoringMode === 'rubric'
      ? allocateRubricPoints(
          activeCriteria,
          effectiveAvailableIndicators.filter((indicator) =>
            activeCriteria.some((item) => item.indicatorId === indicator.id),
          ),
          max,
        )
      : [];
  const effectiveAllocationTotal = effectiveAllocations.reduce((sum, item) => sum + item.points, 0);
  const rubricProblem =
    scoringMode !== 'rubric'
      ? null
      : !activeCriteria.length
        ? 'Añade al menos un criterio (o usa la plantilla MINERD en 1 clic).'
        : incompleteCriterion
          ? 'Cada criterio necesita un nombre y valores de nivel crecientes.'
          : activeCriteria.some((item) => item.levels.some((level) => !level.description?.trim()))
            ? 'Completa el descriptor de cada nivel para guardar la rúbrica.'
            : Math.round(criteriaValueTotal * 100) / 100 !== Math.round(max * 100) / 100
              ? `Distribuye los ${max} puntos entre los criterios. Ahora suman ${pointText(criteriaValueTotal)}.`
              : !effectiveAllocations.length ||
                  Math.round(effectiveAllocationTotal * 100) / 100 !== Math.round(max * 100) / 100
                ? 'Revisa la distribución de puntos por indicador.'
                : null;
  const rubricReady = scoringMode === 'rubric' && !rubricProblem;
  const alternativeProblem =
    scoringMode === 'checklist' || scoringMode === 'scale'
      ? instrumentCriteriaProblem(scoringMode, activeCriteria, max)
      : null;
  const alternativeReady =
    (scoringMode === 'checklist' || scoringMode === 'scale') && !alternativeProblem;
  const instrument =
    sourceInstrument?.title || linkedSequence?.instrument || METHOD_LABELS[scoringMode];
  const selectedRubric: RubricCriterion[] = activeCriteria.map((item) => ({
    id: item.id,
    label: item.label,
    ...(scoringMode === 'rubric' ? { indicatorId: item.indicatorId } : {}),
    weight: item.weight,
    levels: item.levels.map((level) => ({
      ...level,
      description:
        level.description?.trim() ||
        (scoringMode === 'rubric' ? `${level.label} (${level.points} pts)` : ''),
    })),
  }));
  const submit = (event: React.FormEvent) =>
    onSubmit(event, {
      scoringMode,
      instrument,
      manualIndicators:
        scoringMode === 'rubric' && !sequenceIndicators.length ? effectiveManualIndicators : [],
      indicatorPoints: scoringMode === 'rubric' ? effectiveAllocations : [],
      rubric: scoringMode === 'points' ? [] : selectedRubric,
      courseIds: selectedCourseIds,
      activeForGrading,
      belongsToSequence,
      sequenceCode: belongsToSequence ? sequenceNumber.trim() : '',
      competency: selectedCompetency,
      specificCompetencyCode: selectedCeCode || undefined,
      indicatorText: selectedIndicatorText || undefined,
    });
  const close = () => {
    if (
      alreadyCreated &&
      !window.confirm(
        'La actividad ya quedó guardada, pero su matriz está pendiente. ¿Quieres salir y completarla después desde Actividades?',
      )
    )
      return;
    onClose();
  };

  function updateSelectionCategory(value: ActivityCategoryKey | '') {
    setSelectionCategory(value);
    setSelectionMethod(null);
  }

  function continueWithEvaluationChoice() {
    if (!selectionCategory || !selectionMethod || !methodAllowedForTargets(selectionMethod)) return;
    setCategory(selectionCategory);
    setSelectedCompetency(
      availableCeOptions[0]
        ? fundamentalForCeCode(availableCeOptions[0].code)
        : (plan.categories.find((item) => item.key === selectionCategory)?.competency ??
            'logico_matematica'),
    );
    chooseMode(selectionMethod, selectionCategory);
    setDrawerMode(selectionMethod === 'points' ? 'simple' : 'advanced');
    setShowEvaluationChoice(false);
  }

  function openAdvancedToAdjustCourses() {
    if (selectionCategory) setCategory(selectionCategory);
    if (selectionMethod) chooseMode(selectionMethod, selectionCategory || category);
    setDrawerMode('advanced');
    setShowEvaluationChoice(false);
  }

  if (showEvaluationChoice && !alreadyCreated) {
    return (
      <div className="modal-backdrop workflow-fullscreen-backdrop" role="presentation">
        <section
          className="drawer activity-drawer compact-activity-drawer workflow-fullscreen activity-design-workspace"
          role="dialog"
          aria-modal="true"
          aria-labelledby="activity-choice-title"
        >
          <div className="drawer-heading">
            <div>
              <p className="eyebrow">
                Diseño y valoración de actividades, {period}
                {courseScopeCode ? ` en ${courseScopeCode}` : ''}
              </p>
              <h2 id="activity-choice-title">¿Qué vas a evaluar y cómo?</h2>
              <p className="muted">
                Elige primero la categoría y la forma de calificar. Después verás los campos
                necesarios para ese instrumento.
              </p>
            </div>
            <button type="button" aria-label="Cerrar" className="icon-button" onClick={close}>
              <X />
            </button>
          </div>
          <div className="activity-choice-panel">
            {code !== 'MANUAL' && (
              <div className="notice">
                Esta actividad viene de una secuencia o plan de clase. Revisa la categoría propuesta
                y confirma la forma de calificar.
              </div>
            )}
            <label>
              ¿Qué tipo de actividad registrarás?
              <select
                value={selectionCategory}
                onChange={(event) =>
                  updateSelectionCategory(event.target.value as ActivityCategoryKey | '')
                }
              >
                <option value="">Selecciona una categoría…</option>
                {options.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
                <option value="extra">Puntos extra</option>
              </select>
              <small>
                La categoría organiza la nota del período. El vínculo con la secuencia didáctica se
                configura después.
              </small>
            </label>
            <div className="activity-method-picker">
              <div>
                <strong>¿Cómo vas a calificarla?</strong>
                <p className="muted">
                  {selectionCategory === 'exam'
                    ? 'Los exámenes se califican con puntaje directo según la regla MINERD aplicada por el sistema.'
                    : selectionCategory
                      ? selectionMethods.length
                        ? `Formas habilitadas para los cursos seleccionados: ${selectionMethods.map((method) => METHOD_LABELS[method].toLowerCase()).join(', ')}.`
                        : 'Los cursos seleccionados no comparten una forma de evaluación habilitada.'
                      : 'Selecciona una categoría para ver las formas disponibles.'}
                </p>
              </div>
              {selectionCategory && (
                <div
                  className="activity-method-cards"
                  role="radiogroup"
                  aria-label="Forma de evaluación"
                >
                  {selectionMethods.map((method) => (
                    <label
                      key={method}
                      className={
                        'activity-method-card' +
                        (selectionMethod === method ? ' selected' : '')
                      }
                    >
                      <span className="activity-method-card-heading">
                        <input
                          type="radio"
                          name="activity-evaluation-method"
                          value={method}
                          checked={selectionMethod === method}
                          onChange={() => setSelectionMethod(method)}
                        />
                        <strong>{METHOD_LABELS[method]}</strong>
                      </span>
                      <span>{METHOD_DESCRIPTIONS[method]}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            {selectionCategory === 'exam' && !methodAllowedForTargets('points') && (
              <div className="notice warning" role="alert">
                El puntaje directo no está habilitado para los cursos seleccionados. Revisa sus
                reglas de evaluación antes de continuar.
                <button type="button" className="text-button" onClick={openAdvancedToAdjustCourses}>
                  Revisar cursos
                </button>
              </div>
            )}
            {selectionCategory && selectionMethods.length === 0 && (
              <div className="notice warning" role="alert">
                No hay una forma de evaluación común para estos cursos. Vuelve al formulario para
                ajustar los cursos o sus reglas.
                <button type="button" className="text-button" onClick={openAdvancedToAdjustCourses}>
                  Revisar cursos
                </button>
              </div>
            )}
            {error && (
              <div className="notice warning" role="alert">
                {error}
              </div>
            )}
            <div className="sequence-save-actions">
              <button type="button" className="button secondary" onClick={close}>
                Cancelar
              </button>
              <button
                type="button"
                className="button primary"
                disabled={
                  !selectionCategory ||
                  !selectionMethod ||
                  !methodAllowedForTargets(selectionMethod)
                }
                onClick={continueWithEvaluationChoice}
              >
                Continuar con{' '}
                {selectionMethod
                  ? METHOD_LABELS[selectionMethod].toLowerCase()
                  : 'la evaluación'}
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div
      className="modal-backdrop workflow-fullscreen-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) close();
      }}
    >
      <section
        className="drawer activity-drawer compact-activity-drawer workflow-fullscreen activity-design-workspace"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-activity-title"
      >
        <div className="drawer-heading">
          <div>
            <p className="eyebrow">
              Diseño y valoración de actividades, {period}
              {courseScopeCode ? ` en ${courseScopeCode}` : ''}
            </p>
            <h2 id="new-activity-title">
              {linkedSequence
                ? 'Preparar evaluación'
                : selectedCourseIds.length === 1
                  ? `Nueva actividad, ${courses.find((c) => c.id === selectedCourseIds[0])?.code ?? courseScopeCode ?? ''}`
                  : 'Nueva actividad'}
            </h2>
            <p className="muted">
              {linkedSequence
                ? 'La secuencia aporta el nombre, los criterios y la escala disponible. Confirma qué evaluarás y guarda la matriz en este mismo formulario.'
                : 'Crea la actividad y deja definida aquí su forma de calificar. Las notas irán al mismo registro del período.'}{' '}
              {selectedCourseIds.length === 1
                ? `Esta actividad se guardará solo para ${courses.find((c) => c.id === selectedCourseIds[0])?.code ?? courseScopeCode ?? 'el curso seleccionado'}.`
                : `Esta actividad se guardará en ${selectedCourseIds.length} cursos seleccionados.`}
            </p>
          </div>
          <button
            type="button"
            aria-label="Cerrar"
            disabled={busy}
            className="icon-button"
            onClick={close}
          >
            <X />
          </button>
        </div>
        {alreadyCreated && (
          <div className="notice warning" role="status">
            La actividad ya está guardada. Termina o corrige su valoración para que aparezca lista
            para calificar.
          </div>
        )}
        <form onSubmit={submit}>
          <fieldset disabled={busy} className="bare-fieldset">
            <div className="activity-design-section">
              <div className="activity-design-section-heading">
                <div>
                  <span>1</span>
                  <div>
                    <h3>Actividad</h3>
                    <p>
                      {drawerMode === 'simple'
                        ? `Vista básica · ${METHOD_LABELS[scoringMode]}.`
                        : `Opciones avanzadas · ${METHOD_LABELS[scoringMode]}, cursos, indicadores y secuencia.`}
                    </p>
                  </div>
                </div>
                {!alreadyCreated && scoringMode === 'points' && (
                  <div className="mode-switch-tabs" role="tablist" aria-label="Detalle de la actividad">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={drawerMode === 'simple'}
                      className={drawerMode === 'simple' ? 'active' : ''}
                      onClick={() => setDrawerMode('simple')}
                    >
                      Básico
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={drawerMode === 'advanced'}
                      className={drawerMode === 'advanced' ? 'active' : ''}
                      onClick={() => setDrawerMode('advanced')}
                    >
                      Opciones avanzadas
                    </button>
                  </div>
                )}
              </div>
              {linkedSequence ? (
                <div className="linked-sequence-activity">
                  <span>{linkedSequence.code || 'Secuencia'}. Actividad seleccionada</span>
                  <strong>{linkedSequence.title}</strong>
                  <p>
                    {linkedSequence.description ||
                      linkedSequence.theme ||
                      'Contenido guardado en la secuencia.'}
                  </p>
                </div>
              ) : (
                <label>
                  Nombre de la actividad
                  <input
                    required
                    maxLength={250}
                    value={title}
                    disabled={alreadyCreated}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="Ej.: Suma de vectores"
                  />
                </label>
              )}
              <div className="activity-design-basics">
                <label>
                  Valor de la actividad
                  <input
                    aria-label="Máximo de puntos"
                    type="number"
                    min={0.01}
                    max={10000}
                    step={0.01}
                    value={max}
                    disabled={alreadyCreated}
                    required
                    onChange={(event) => setMax(Number(event.target.value))}
                  />
                  {!alreadyCreated && (
                    <div className="activity-point-chips" role="group" aria-label="Valores rápidos">
                      {[10, 15, 20, 25, 100].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={'rubric-level-pill' + (max === preset ? ' selected' : '')}
                          onClick={() => setMax(preset)}
                        >
                          {preset} pts
                        </button>
                      ))}
                    </div>
                  )}
                </label>
                <label>
                  Fecha propuesta
                  <input
                    aria-label="Fecha propuesta"
                    type="date"
                    value={date}
                    disabled={alreadyCreated}
                    required
                    onChange={(event) => setDate(event.target.value)}
                  />
                  <small>
                    Fecha orientativa: si el aula cambia, podrás postergarla desde Inicio con su
                    bitácora.
                  </small>
                </label>
                <div className="activity-choice-current">
                  <span>Tipo de actividad</span>
                  <strong>{CATEGORY_LABELS[category]}</strong>
                </div>
              </div>
              <div className="activity-choice-confirmation">
                <div>
                  <span>Forma de evaluación</span>
                  <strong>{METHOD_LABELS[scoringMode]}</strong>
                </div>
                {!alreadyCreated && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setSelectionCategory(category);
                      setSelectionMethod(scoringMode);
                      setShowEvaluationChoice(true);
                    }}
                  >
                    Cambiar selección
                  </button>
                )}
              </div>
              {isExamCategory && (
                <p className="muted">
                  <strong>Examen. Calificación directa</strong> (0 a {max} pts, sin rúbrica).{' '}
                  {usesCompetencyGrading
                    ? `El sistema convierte automáticamente el puntaje al avance de la competencia seleccionada en ${period}.`
                    : 'La nota entra directo al registro del período.'}
                </p>
              )}
              {drawerMode === 'advanced' && !courseScopeId && courses.length > 1 && !alreadyCreated && (
                <div className="activity-course-picker">
                  <div className="activity-course-picker-head">
                    <strong>¿Para qué cursos aplica?</strong>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setSelectedCourseIds(
                          selectedCourseIds.length === courses.length
                            ? [courses[0]!.id]
                            : courses.map((item) => item.id),
                        )
                      }
                    >
                      {selectedCourseIds.length === courses.length
                        ? 'Dejar solo el primero'
                        : 'Marcar todos'}
                    </button>
                  </div>
                  <div className="rubric-pill-group" role="group" aria-label="Cursos destino">
                    {courses.map((item) => {
                      const checked = selectedCourseIds.includes(item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={checked}
                          className={'rubric-level-pill' + (checked ? ' selected' : '')}
                          onClick={() =>
                            setSelectedCourseIds((current) => {
                              if (current.includes(item.id)) {
                                return current.length > 1
                                  ? current.filter((id) => id !== item.id)
                                  : current;
                              }
                              return [...current, item.id];
                            })
                          }
                        >
                          {item.code}
                          {item.subject ? `, ${item.subject}` : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {!alreadyCreated && !scoringMethodAvailableForTargets && (
                <div className="notice warning" role="status">
                  {isExamCategory
                    ? 'El perfil de evaluación de este curso no permite puntaje directo para el examen.'
                    : `${METHOD_LABELS[scoringMode]} no está habilitada en ${unavailableTargetCourseCodes.length ? unavailableTargetCourseCodes.join(', ') : 'los cursos seleccionados'}.`}{' '}
                  {isExamCategory ? (
                    <span>Ajusta las reglas del curso en Cursos → Configurar cursos.</span>
                  ) : (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setSelectionCategory(category);
                        setSelectionMethod(scoringMode);
                        setShowEvaluationChoice(true);
                      }}
                    >
                      Cambiar forma de evaluación
                    </button>
                  )}
                </div>
              )}
              {!alreadyCreated && (
                <div className="activity-competency-picker">
                  <span className="muted">
                    <strong>Competencia que alimenta esta actividad</strong> (el puntaje se convierte
                    automáticamente al avance de esta competencia)
                  </span>
                  {availableCeOptions.length > 0 && (
                    <div
                      className="rubric-pill-group"
                      role="radiogroup"
                      aria-label="Competencia específica del curso"
                    >
                      {availableCeOptions.map((ce) => {
                        const active = selectedCeCode === ce.code;
                        return (
                          <button
                            key={ce.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            title={ce.label}
                            className={'rubric-level-pill' + (active ? ' selected' : '')}
                            onClick={() => {
                              setSelectedCeCode(ce.code);
                              setSelectedCompetency(fundamentalForCeCode(ce.code));
                            }}
                          >
                            <strong>{ce.code}</strong>,{' '}
                            {ce.label.length > 36 ? `${ce.label.slice(0, 36)}…` : ce.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <label>
                    Competencia fundamental vinculada
                    <select
                      value={selectedCompetency}
                      onChange={(event) =>
                        setSelectedCompetency(event.target.value as CompetencyKey)
                      }
                    >
                      {COMPETENCY_GROUPS.map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <small className="muted">
                    {isExamCategory ? (
                      <>
                        Según la Ordenanza 04-2023 del MINERD, el examen se califica con{' '}
                        <strong>puntos directos</strong> ({max} pts), y su resultado tributa a{' '}
                        <strong>
                          {selectedCeCode ? `${selectedCeCode}, ` : ''}
                          {COMPETENCY_GROUPS.find((g) => g.key === selectedCompetency)?.label}
                        </strong>{' '}
                        en {period}.
                      </>
                    ) : (
                      <>
                        Cálculo automático: al calificar sobre <strong>{max} pts</strong>, el
                        puntaje obtenido (0–100 %) pasará directo al avance de{' '}
                        <strong>
                          {selectedCeCode ? `${selectedCeCode}, ` : ''}
                          {COMPETENCY_GROUPS.find((g) => g.key === selectedCompetency)?.label}
                        </strong>{' '}
                        en {period}.
                      </>
                    )}
                  </small>
                  {drawerMode === 'advanced' &&
                    (() => {
                      const validIndicators = sequence.indicators.filter(
                      (ind) => ind.code.trim() || ind.label.trim(),
                    );
                    return validIndicators.length > 0 ? (
                      <div className="activity-indicator-picker">
                        <span className="muted">
                          <strong>Indicador(es) de logro que evalúa</strong> (opcional, 1 clic)
                        </span>
                        <div
                          className="rubric-pill-group"
                          role="group"
                          aria-label="Indicadores de logro de la actividad"
                        >
                          {validIndicators.map((ind) => {
                            const active = selectedIndicatorIds.includes(ind.id);
                            const labelText = ind.label.trim();
                            const codeText = ind.code.trim();
                            return (
                              <button
                                key={ind.id}
                                type="button"
                                aria-pressed={active}
                                title={
                                  codeText && labelText
                                    ? `${codeText}: ${labelText}`
                                    : labelText || codeText
                                }
                                className={'rubric-level-pill' + (active ? ' selected' : '')}
                                onClick={() => {
                                  setSelectedIndicatorIds((current) =>
                                    current.includes(ind.id)
                                      ? current.filter((item) => item !== ind.id)
                                      : [...current, ind.id],
                                  );
                                  if (!active && ind.competency) {
                                    setSelectedCompetency(ind.competency);
                                  }
                                }}
                              >
                                {codeText ? <strong>{codeText}</strong> : null}
                                {codeText && labelText ? ', ' : ''}
                                {labelText.length > 42 ? `${labelText.slice(0, 42)}…` : labelText}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <small className="muted">
                        Si deseas etiquetar indicadores de logro aquí, regístralos una sola vez en{' '}
                        <strong>Planificación por período → Indicadores de logro</strong>.
                      </small>
                    );
                  })()}
                </div>
              )}
              {drawerMode === 'advanced' && !alreadyCreated && (
                <div className="activity-sequence-picker">
                  <span className="muted">
                    <strong>¿Pertenece a la secuencia didáctica?</strong>
                  </span>
                  <div
                    className="rubric-pill-group"
                    role="radiogroup"
                    aria-label="¿Pertenece a la secuencia didáctica?"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!belongsToSequence}
                      className={'rubric-level-pill' + (!belongsToSequence ? ' selected' : '')}
                      onClick={() => {
                        setBelongsToSequence(false);
                        setSequenceNumber('');
                        if (code !== 'MANUAL') setCode('MANUAL');
                      }}
                    >
                      No, es una actividad independiente
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={belongsToSequence}
                      className={'rubric-level-pill' + (belongsToSequence ? ' selected' : '')}
                      onClick={() => setBelongsToSequence(true)}
                    >
                      Sí, pertenece a la secuencia didáctica
                    </button>
                  </div>
                  {belongsToSequence && (
                    <div className="activity-design-basics">
                      <label>
                        Número de actividad de la secuencia
                        <input
                          required
                          maxLength={40}
                          value={sequenceNumber}
                          onChange={(event) => setSequenceNumber(event.target.value)}
                          placeholder="Ej.: 1, 2, Act. 3"
                        />
                        <small>Obligatorio cuando pertenece a la secuencia didáctica.</small>
                      </label>
                      {sequence.reviewed && sequence.activities.length > 0 && (
                        <label>
                          Seleccionar de la secuencia revisada (opcional)
                          <select
                            value={code || 'MANUAL'}
                            onChange={(event) => {
                              const pickedId = event.target.value;
                              setCode(pickedId);
                              const match = sequence.activities.find((a) => a.id === pickedId);
                              if (match?.code) setSequenceNumber(match.code);
                            }}
                          >
                            <option value="MANUAL">Escribir número manualmente</option>
                            {sequence.activities.map((item) => (
                              <option
                                key={item.id}
                                value={item.id}
                                disabled={isUnscoredDiagnostic(item)}
                              >
                                {item.code}, {item.title}
                                {isUnscoredDiagnostic(item) ? ', diagnóstica, sin nota' : ''}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              )}
              {!alreadyCreated && (
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={activeForGrading}
                    onChange={(event) => setActiveForGrading(event.target.checked)}
                  />
                  Incluir de inmediato en Calificar
                </label>
              )}
            </div>
            {drawerMode === 'advanced' && scoringMode === 'rubric' && (
              <section className="activity-design-section">
                <div className="activity-design-section-heading">
                  <div>
                    <span>2</span>
                    <div>
                      <h3>Matriz de evaluación</h3>
                      <p>
                        Los criterios se cargan desde la secuencia o el catálogo. Ajusta niveles y
                        valores solo si hace falta.
                      </p>
                    </div>
                  </div>
                  <strong>
                    {pointText(criteriaValueTotal)} / {pointText(max)} puntos
                  </strong>
                </div>
                {linkedSequence?.assessmentInstrument && (
                  <div className="activity-design-source">
                    <strong>{linkedSequence.assessmentInstrument.title}</strong>
                    <span>
                      {linkedSequence.assessmentInstrument.scoringNote ||
                        `${sourceLabels.length} criterios extraídos del anexo.`}
                    </span>
                    {linkedSequence.assessmentInstrument.relatedIndicatorText && (
                      <small>
                        Indicador relacionado:{' '}
                        {linkedSequence.assessmentInstrument.relatedIndicatorText}
                      </small>
                    )}
                  </div>
                )}
                {!sequenceIndicators.length && (
                  <div className="activity-design-manual-indicators">
                    <div className="table-toolbar">
                      <div>
                        <h4>Indicadores de esta actividad</h4>
                        <p className="muted">
                          Escribe el indicador que observarás y asígnalo a una competencia.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="button secondary"
                        onClick={addManualIndicator}
                      >
                        <Plus size={14} /> Añadir indicador
                      </button>
                    </div>
                    {manualIndicators.map((indicator, index) => (
                      <div className="activity-design-indicator-row" key={indicator.id}>
                    <label>
                      Indicador {index + 1} (opcional: si lo dejas vacío usa el nombre de la
                      actividad)
                      <input
                        maxLength={500}
                        value={indicator.label}
                        onChange={(event) =>
                          updateManualIndicator(indicator.id, { label: event.target.value })
                        }
                        placeholder={title || 'Ej.: Representa y compara vectores'}
                      />
                    </label>
                        <label>
                          Competencia
                          <select
                            required
                            value={indicator.competency ?? ''}
                            onChange={(event) =>
                              updateManualIndicator(indicator.id, {
                                competency: event.target.value as CompetencyKey,
                              })
                            }
                          >
                            <option value="">Seleccionar</option>
                            {COMPETENCY_GROUPS.map((item) => (
                              <option key={item.key} value={item.key}>
                                {item.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Quitar indicador ${index + 1}`}
                          disabled={manualIndicators.length === 1}
                          onClick={() => removeManualIndicator(indicator.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {sequenceIndicators.length > 0 && (
                  <div className="activity-design-indicator-summary">
                    <strong>Indicadores disponibles de la secuencia</strong>
                    {sequenceIndicators.map((item) => (
                      <span key={item.id}>
                        {item.code || 'Indicador'}, {item.label}
                      </span>
                    ))}
                  </div>
                )}
                <div className="activity-design-criterion-toolbar">
                  <div>
                    <strong>{activeCriteria.length} criterios incluidos</strong>
                    <small>
                      Al calificar solo aparecerán los criterios de esta matriz. La suma termina en{' '}
                      {max} puntos.
                    </small>
                  </div>
                  <div className="activity-design-criterion-actions">
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => addNewCriterion(MINERD_4_LEVELS, 'MINERD 4 niveles')}
                    >
                      <Plus size={14} /> Criterio MINERD (4 niveles)
                    </button>
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => addNewCriterion(MINERD_LPI_LEVELS, 'MINERD L/P/I')}
                    >
                      <Plus size={14} /> Criterio L / P / I
                    </button>
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => addNewCriterion()}
                    >
                      <Plus size={14} /> Crear criterio
                    </button>
                    <label className="activity-design-add-criterion">
                      Añadir criterio guardado
                      <select
                        aria-label="Añadir un criterio guardado"
                        disabled={!catalogAvailable.length}
                        value={catalogPick}
                        onChange={(event) =>
                          event.target.value && addCatalogCriterion(event.target.value)
                        }
                      >
                        <option value="">
                          {catalogAvailable.length
                            ? 'Seleccionar criterio…'
                            : 'Sin criterios guardados'}
                        </option>
                        {catalogAvailable.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
                {sourceAvailable.length > 0 && (
                  <div className="toolbar activity-design-restore">
                    <span>Criterios de la secuencia que no se incluirán:</span>
                    {sourceAvailable.map((item) => (
                      <button
                        className="text-button"
                        type="button"
                        key={item.id}
                        onClick={() => restoreSourceCriterion(item)}
                      >
                        <Plus size={13} />
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}
                {activeCriteria.length > 0 ? (
                  <div className="activity-design-criteria">
                    {activeCriteria.map((item, index) => {
                      const activeIndicator = availableIndicators.find(
                        (indicator) => indicator.id === item.indicatorId,
                      );
                      const indicatorLabel = COMPETENCY_GROUPS.find(
                        (group) => group.key === activeIndicator?.competency,
                      )?.label;
                      return (
                        <article className="activity-design-criterion" key={item.id}>
                          <div className="activity-design-criterion-heading">
                            <div>
                              <span>
                                Criterio {index + 1}{' '}
                                {item.originLabel && <small>{item.originLabel}</small>}
                              </span>
                              <input
                                aria-label={`Criterio ${index + 1}`}
                                required
                                maxLength={200}
                                value={item.label}
                                onChange={(event) =>
                                  updateCriterion(item.id, { label: event.target.value })
                                }
                                placeholder="Qué se observará"
                              />
                            </div>
                            <label className="activity-design-criterion-points">
                              Valor máximo
                              <input
                                aria-label={`Puntos máximos para ${item.label}`}
                                type="number"
                                min={activeCriteria.length === 1 ? max : 0.01}
                                max={
                                  activeCriteria.length === 1
                                    ? max
                                    : max - 0.01 * (activeCriteria.length - 1)
                                }
                                step={0.01}
                                value={item.pointsInput ?? pointText(criterionMaximumPoints(item))}
                                disabled={activeCriteria.length === 1}
                                onChange={(event) =>
                                  updateCriterionValue(item.id, Number(event.target.value))
                                }
                              />
                              <small>
                                {activeCriteria.length === 1
                                  ? 'Recibe el total'
                                  : `De ${max} puntos`}
                              </small>
                            </label>
                            <button
                              type="button"
                              className="text-button"
                              onClick={() => removeCriterion(item)}
                            >
                              Quitar
                            </button>
                          </div>
                          <label className="activity-design-criterion-indicator">
                            Indicador relacionado
                            <select
                              aria-label={`Indicador para ${item.label}`}
                              required
                              value={item.indicatorId}
                              onChange={(event) =>
                                updateCriterion(item.id, { indicatorId: event.target.value })
                              }
                            >
                              <option value="">Seleccionar indicador</option>
                              {availableIndicators.map((indicator) => (
                                <option key={indicator.id} value={indicator.id}>
                                  {indicator.code || '—'}, {indicator.label}
                                </option>
                              ))}
                            </select>
                            <small>
                              {indicatorLabel
                                ? `Competencia: ${indicatorLabel}`
                                : activeIndicator
                                  ? 'Asigna una competencia en la secuencia.'
                                  : 'Elige el indicador evaluado por este criterio.'}
                            </small>
                          </label>
                          <div className="activity-design-levels">
                            {item.levels.map((level, levelIndex) => (
                              <label
                                className={`criterion-level level-${levelIndex}`}
                                key={`${item.id}:${levelIndex}`}
                              >
                                <span>{level.label}</span>
                                <div className="activity-design-level-value">
                                  <small>Valor</small>
                                  <input
                                    aria-label={`${level.label}, puntos para ${item.label}`}
                                    type="number"
                                    min={0}
                                    max={10000}
                                    step={0.01}
                                    value={level.points}
                                    onChange={(event) =>
                                      updateLevel(item.id, levelIndex, {
                                        points: Number(event.target.value),
                                      })
                                    }
                                  />
                                </div>
                              </label>
                            ))}
                          </div>
                          <details
                            className="activity-level-descriptions"
                            open={item.levels.some((level) => Boolean(level.description?.trim()))}
                          >
                            <summary>
                              Completar descriptores por nivel (obligatorio para guardar la rúbrica)
                            </summary>
                            <div className="activity-design-levels">
                              {item.levels.map((level, levelIndex) => (
                                <label
                                  className={`criterion-level level-${levelIndex}`}
                                  key={`${item.id}:desc:${levelIndex}`}
                                >
                                  <span>{level.label}</span>
                                  <textarea
                                    aria-label={`${level.label}, descripción para ${item.label}`}
                                    rows={2}
                                    maxLength={1000}
                                    value={level.description ?? ''}
                                    onChange={(event) =>
                                      updateLevel(item.id, levelIndex, {
                                        description: event.target.value,
                                      })
                                    }
                                    placeholder="Describe qué muestra el estudiante en este nivel"
                                  />
                                </label>
                              ))}
                            </div>
                          </details>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <div className="empty-state compact">
                    <strong>Esta actividad todavía no tiene criterios.</strong>
                    <p>
                      Importa criterios desde el Excel o prepara la rúbrica en Plantillas. También
                      puedes vincularla a una actividad de la secuencia.
                    </p>
                  </div>
                )}
                {rubricProblem && (
                  <div className="notice warning" role="status">
                    {rubricProblem}
                  </div>
                )}
              </section>
            )}
            {drawerMode === 'advanced' &&
              (scoringMode === 'checklist' || scoringMode === 'scale') && (
                <AlternativeInstrumentEditor
                  mode={scoringMode}
                  criteria={activeCriteria}
                  maximum={max}
                  onChange={setSelectedCriteria}
                />
              )}
            {drawerMode === 'advanced' && (
              <details className="activity-advanced-options">
              <summary>Opciones adicionales: secuencia y consigna</summary>
              <div className="activity-advanced-grid">
                {!linkedSequence && (
                  <label>
                    Vínculo con la secuencia
                    <select
                      value={code || 'MANUAL'}
                      disabled={alreadyCreated}
                      onChange={(event) => setCode(event.target.value)}
                    >
                      <option value="MANUAL">Manual, sin vínculo con la secuencia</option>
                      {sequence.reviewed &&
                        sequence.activities.map((item) => (
                          <option
                            key={item.id}
                            value={item.id}
                            disabled={isUnscoredDiagnostic(item)}
                          >
                            {item.code}, {item.title}
                            {assignedPeriods(sequence, item).length
                              ? `, ${assignedPeriods(sequence, item).join(', ')}`
                              : ', sin período'}
                            {isUnscoredDiagnostic(item) ? ', diagnóstica, sin nota' : ''}
                          </option>
                        ))}
                    </select>
                    <small>
                      {sequence.reviewed
                        ? 'Al elegir una actividad de la secuencia, se cargan sus criterios disponibles.'
                        : 'La secuencia es opcional; puedes crear una actividad manual.'}
                    </small>
                  </label>
                )}
                <label className="sequence-source-wide">
                  Consigna o evidencia (opcional)
                  <textarea
                    rows={2}
                    maxLength={1000}
                    value={evidence}
                    disabled={alreadyCreated}
                    onChange={(event) => setEvidence(event.target.value)}
                    placeholder="Indicación breve o producto que presentará el estudiante"
                  />
                </label>
              </div>
            </details>
            )}
            <div className="notice">
              Guardar la actividad no registra asistencia ni confirma que la clase se impartió. La
              calificación y la asistencia se capturan en sus pantallas correspondientes.
            </div>
            {error && (
              <div className="notice warning" role="alert">
                {error}
              </div>
            )}
            <div className="sequence-save-actions">
              <button type="button" className="button secondary" disabled={busy} onClick={close}>
                Cancelar
              </button>
              <button
                className="button primary"
                disabled={
                  busy ||
                  !scoringMethodAvailableForTargets ||
                  (drawerMode === 'advanced' && belongsToSequence && !sequenceNumber.trim()) ||
                  (scoringMode === 'rubric' && !rubricReady) ||
                  ((scoringMode === 'checklist' || scoringMode === 'scale') && !alternativeReady)
                }
              >
                {busy ? (
                  <LoaderCircle className="spin" size={16} />
                ) : scoringMode === 'points' ? (
                  <Check size={16} />
                ) : (
                  <Save size={16} />
                )}{' '}
                {busy
                  ? 'Guardando…'
                  : alreadyCreated
                    ? 'Guardar matriz'
                    : scoringMode === 'points'
                      ? 'Crear actividad lista para calificar'
                      : `Guardar actividad y ${METHOD_LABELS[scoringMode].toLowerCase()}`}
              </button>
            </div>
          </fieldset>
        </form>
      </section>
    </div>
  );
}

function ActivityList({
  activities,
  courseActivities,
  evaluationHistory,
  plannedActivities,
  sequence,
  courses,
  plan,
  sequenceReviewed,
  gradingBusyId,
  gradingError,
  onReviewSequence,
  onConfigure,
  onToggleGrading,
  onGrade,
  onCreate,
  onPrepareSequence,
  onLoadCriteria,
}: {
  activities: Activity[];
  courseActivities: Activity[];
  evaluationHistory: Activity[];
  plannedActivities: SequenceActivity[];
  sequence: SequencePlan;
  courses: Bootstrap['courses'];
  plan: EvaluationPlan;
  criteria: EvaluationCriterion[];
  sequenceReviewed: boolean;
  gradingBusyId: string | null;
  gradingError: string;
  onReviewSequence: () => void;
  onConfigure: (activity: Activity) => void;
  onToggleGrading: (activity: Activity, active: boolean) => void;
  onGrade: (activityId: string, courseId: string) => void;
  onCreate: () => void;
  onPrepareSequence: (item: SequenceActivity) => void;
  onLoadCriteria: () => void;
}) {
  useEffect(onLoadCriteria, []);
  return (
    <section className="panel">
      <div className="table-toolbar">
        <div>
          <h2>Actividades del período</h2>
          <p className="muted">
            Prepara cada actividad para uno o varios cursos. Aquí ajustas su valoración y decides
            por curso si entra al libro; al calificar, la matriz incluye toda la lista del curso.
          </p>
        </div>
        <span className="pill">
          {activities.length} evaluaciones, {plannedActivities.length} por preparar
        </span>
      </div>
      {gradingError && (
        <div className="notice warning" role="alert">
          No se pudo actualizar su uso en calificaciones: {gradingError}
        </div>
      )}
      <div className="table-wrap">
        <table className="data-table activity-table">
          <thead>
            <tr>
              <th>Fecha de evaluación / secuencia</th>
              <th>Actividad y categoría</th>
              <th>Valoración</th>
              <th>Indicadores y criterios</th>
              <th>Uso por curso</th>
            </tr>
          </thead>
          <tbody>
            {activities.map((activity) => {
              const evaluationReady = isActivityEvaluationReady(activity);
              return (
                <tr key={activity.id}>
                  <td>
                    {formatDate(activity.date)}
                    <small>
                      {activity.createdAt
                        ? `Creada ${formatDate(activity.createdAt.slice(0, 10))}`
                        : 'Creación anterior no registrada'}
                    </small>
                    <small>{activity.sequenceCode || 'Sin código'}</small>
                    {activity.sequencePlannedPeriod && (
                      <small>
                        Planificada {activity.sequencePlannedPeriod}, evaluada {activity.period}
                      </small>
                    )}
                  </td>
                  <td>
                    <strong>{activity.title}</strong>
                    <small>{activityCategoryLabel(activity, plan)}</small>
                    <small>
                      {activity.purpose || activity.description || 'Sin consigna adicional'}
                    </small>
                  </td>
                  <td>
                    <span className={'pill ' + (evaluationReady ? '' : 'provisional')}>
                      {evaluationReady
                        ? activity.scoringMode === 'rubric'
                          ? 'Rúbrica lista'
                          : 'Puntaje directo listo'
                        : activity.scoringMode === 'rubric'
                          ? 'Rúbrica pendiente de configurar'
                          : activity.rubric.length
                            ? 'Criterios elegidos, valoración pendiente'
                            : 'Valoración pendiente'}
                    </span>
                    <small>Máximo {activity.maxPoints} puntos</small>
                  </td>
                  <td>
                    {activity.scoringMode === 'points' && !activity.indicatorPoints.length ? (
                      <small>Captura directa, máximo {activity.maxPoints}</small>
                    ) : activity.indicatorPoints.length ? (
                      activity.indicatorPoints.map((point) => (
                        <small key={point.indicatorId}>
                          {point.code || 'Indicador'}, {point.points} pts,{' '}
                          {point.competency.replaceAll('_', ' ')}
                        </small>
                      ))
                    ) : (
                      <small>
                        {activity.scoringMode === 'rubric'
                          ? 'Indicador y criterios pendientes'
                          : 'Sin reparto de puntos por indicador'}
                      </small>
                    )}
                    {activity.rubric.map((item) => (
                      <small key={item.id}>Criterio, {item.label}</small>
                    ))}
                  </td>
                  <td>
                    <div className="toolbar">
                      <button
                        type="button"
                        className="button secondary"
                        disabled={
                          !sequenceReviewed &&
                          (Boolean(activity.sequenceActivityId) || Boolean(activity.sequenceCode))
                        }
                        title={
                          !sequenceReviewed &&
                          (activity.sequenceActivityId || activity.sequenceCode)
                            ? 'Revisa la secuencia para configurar los indicadores vinculados'
                            : undefined
                        }
                        onClick={() => onConfigure(activity)}
                      >
                        <Settings2 size={14} />
                        {evaluationReady ? 'Editar valoración' : 'Configurar valoración'}
                      </button>
                      <div className="course-grade-actions">
                        {courses.map((course) => {
                          const target = courseActivities.find(
                            (item) =>
                              item.courseId === course.id &&
                              (activity.sharedId
                                ? item.sharedId === activity.sharedId
                                : item.id === activity.id),
                          );
                          const ready = target && isActivityEvaluationReady(target);
                          const included = target?.activeForGrading ?? true;
                          return (
                            <div className="activity-course-actions" key={course.id}>
                              {target ? (
                                <>
                                  <span className={'pill ' + (included ? '' : 'provisional')}>
                                    {included ? 'Incluida en notas' : 'Preparada, no incluida'}
                                  </span>
                                  <button
                                    type="button"
                                    className="text-button"
                                    aria-pressed={included}
                                    disabled={gradingBusyId === target.id || (!ready && !included)}
                                    title={
                                      !ready && !included
                                        ? 'Configura primero la valoración de esta actividad'
                                        : undefined
                                    }
                                    onClick={() => onToggleGrading(target, !included)}
                                  >
                                    {gradingBusyId === target.id
                                      ? 'Guardando…'
                                      : included
                                        ? `Quitar de ${course.code}`
                                        : `Incluir en ${course.code}`}
                                  </button>
                                  <button
                                    className="text-button"
                                    type="button"
                                    onClick={() => onGrade(target.id, course.id)}
                                    disabled={!ready || !included}
                                    title={
                                      !included
                                        ? 'Incluye la actividad en este curso antes de calificarla'
                                        : !ready
                                          ? 'Configura cómo se calificará antes de capturar notas'
                                          : undefined
                                    }
                                  >
                                    Calificar lista
                                  </button>
                                </>
                              ) : (
                                <span className="muted">No preparada para {course.code}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </td>
                </tr>
              );
            })}
            {plannedActivities.map((item) => {
              const periods = sequenceEvaluationPeriods(item, evaluationHistory);
              const sourceCriteria =
                item.assessmentInstrument?.criteria ?? item.evaluationCriteria ?? [];
              const linkedIndicators = sequence.indicators.filter((indicator) =>
                item.indicatorIds.includes(indicator.id),
              );
              const plannedPoints = item.plannedPoints ?? item.assessmentInstrument?.maxPoints;
              return (
                <tr className="planned-activity-row" key={`planned:${item.id}`}>
                  <td>
                    —<small>{item.code || 'Secuencia'}</small>
                    <small>Asignada a {plan.period}</small>
                    {periods.length > 0 && <small>Ya evaluada en {periods.join(', ')}</small>}
                  </td>
                  <td>
                    <strong>{item.title}</strong>
                    <small>Evaluación pendiente de preparar</small>
                    <small>{item.description || item.theme || 'Contenido de la secuencia'}</small>
                  </td>
                  <td>
                    <span className="pill provisional">
                      {isUnscoredDiagnostic(item)
                        ? 'Diagnóstica, sin nota'
                        : 'Pendiente de valoración'}
                    </span>
                    <small>
                      {plannedPoints !== null && plannedPoints !== undefined
                        ? `Valor previsto ${plannedPoints} puntos`
                        : 'Define el valor al preparar'}
                    </small>
                  </td>
                  <td>
                    {linkedIndicators.map((indicator) => (
                      <small key={indicator.id}>
                        {indicator.code || 'Indicador'}, {indicator.label}
                      </small>
                    ))}
                    {sourceCriteria.map((label, index) => (
                      <small key={`${item.id}:criterion:${index}`}>Criterio fuente, {label}</small>
                    ))}
                    {!linkedIndicators.length && !sourceCriteria.length && (
                      <small>Sin indicadores o criterios extraídos</small>
                    )}
                  </td>
                  <td>
                    {isUnscoredDiagnostic(item) ? (
                      <span className="muted">No se convierte en nota</span>
                    ) : (
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => onPrepareSequence(item)}
                      >
                        <Settings2 size={14} />
                        {periods.length > 0
                          ? `Volver a evaluar en ${plan.period}`
                          : 'Preparar evaluación'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!activities.length && !plannedActivities.length && (
          <div className="empty-state">
            <h2>No hay actividades en este período</h2>
            <p>
              {sequenceReviewed
                ? 'Elige actividades de la secuencia para este período o registra una manualmente.'
                : 'Puedes empezar con una actividad manual; la secuencia queda disponible para revisarla cuando la tengas lista.'}
            </p>
            <button className="button primary" onClick={onCreate}>
              <Plus size={15} /> Crear actividad
            </button>
            {!sequenceReviewed && (
              <button className="button secondary" onClick={onReviewSequence}>
                Revisar secuencia
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function activityCategoryLabel(activity: Activity, plan: EvaluationPlan) {
  const category = plan.categories.find((item) => item.key === activity.category);
  if (!category) return CATEGORY_LABELS[activity.category];
  return category.group ? `${category.label}. Se resume en ${category.group}` : category.label;
}

type LinkedEvaluationCourse = { activityId: string; courseId: string; courseCode: string };
export function ActivityEvaluationEditor({
  activity,
  sequence,
  criteria,
  courseCode,
  linkedCourses,
  onClose,
  onSaved,
}: {
  activity: Activity;
  sequence: SequencePlan;
  criteria: EvaluationCriterion[];
  courseCode: string;
  linkedCourses: LinkedEvaluationCourse[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <EvaluationDrawer
      key={`${activity.id}:${activity.revision}`}
      activity={activity}
      sequence={sequence}
      criteria={criteria}
      courseCode={courseCode}
      linkedCourses={linkedCourses}
      busy={busy}
      setBusy={setBusy}
      error={error}
      setError={setError}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function EvaluationDrawer({
  activity,
  sequence,
  criteria,
  courseCode,
  linkedCourses,
  busy,
  setBusy,
  error,
  setError,
  onClose,
  onSaved,
}: {
  activity: Activity;
  sequence: SequencePlan;
  criteria: EvaluationCriterion[];
  courseCode: string;
  linkedCourses: LinkedEvaluationCourse[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  error: string;
  setError: (value: string) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const matchingSequence =
    sequence.activities.find((item) => item.id === activity.sequenceActivityId) ??
    sequence.activities.find(
      (item) =>
        item.code === activity.sequenceCode &&
        item.period === (activity.sequencePlannedPeriod ?? activity.period),
    );
  const sourceCriteria = matchingSequence?.assessmentInstrument?.criteria.length
    ? matchingSequence.assessmentInstrument.criteria
    : (matchingSequence?.evaluationCriteria ?? []);
  const eligible = sequence.indicators.filter(
    (item) =>
      !matchingSequence ||
      matchingSequence.indicatorIds.length === 0 ||
      matchingSequence.indicatorIds.includes(item.id),
  );
  const sourceInstrument = matchingSequence?.assessmentInstrument;
  const canUseSourceRubric = Boolean(
    sourceInstrument?.scored &&
    sourceInstrument.kind !== 'checklist' &&
    sourceInstrument.levels.length >= 2 &&
    sourceInstrument.criteria.length > 0,
  );
  const criterionPrefix = `activity:${activity.sharedId ?? activity.id}:`;
  const defaultIndicatorId = eligible.length === 1 ? eligible[0]!.id : '';
  const sourceRubricDraft: SelectedCriterionDraft[] = matchingSequence
    ? sourceCriteria.map((label, index) => {
        const useSourceScale = Boolean(
          canUseSourceRubric && sourceInstrument?.criteria[index] === label,
        );
        const savedTemplate = criteria.find(
          (item) => criterionKey(item.label) === criterionKey(label),
        );
        const id = useSourceScale
          ? `sequence:${matchingSequence.id}:${index + 1}`
          : `${criterionPrefix}sequence-${index + 1}`;
        const levels = useSourceScale
          ? sourceInstrument!.levels.map((level) => ({
              ...level,
              description: level.description ?? '',
            }))
          : savedTemplate
            ? savedTemplate.levels.map((level) => ({
                ...level,
                description: level.description ?? '',
              }))
            : LEVELS.map((level) => ({ ...level, description: '' }));
        return {
          id,
          label,
          levels,
          indicatorId: defaultIndicatorId,
          weight: 1,
          originLabel: useSourceScale
            ? 'Anexo de la secuencia'
            : savedTemplate
              ? 'Plantilla de criterios'
              : 'Secuencia',
        };
      })
    : [];
  const directReady =
    activity.scoringMode === 'points' &&
    activity.instrument === 'Puntaje directo' &&
    activity.revision === 0;
  const modeWasSaved =
    Boolean(activity.evaluationConfigured) ||
    activity.indicatorPoints.length > 0 ||
    activity.rubric.length > 0 ||
    directReady;
  const profile = useEvaluationProfile();
  const [mode, setMode] = useState<ScoringMethod | null>(
    modeWasSaved
      ? activity.scoringMode
      : activity.scoringMode === 'rubric' && isMethodAllowed(profile, 'rubric')
        ? 'rubric'
        : profile.grading.methods.length === 1
          ? profile.grading.methods[0]!
          : null,
  );
  const [applyToActivityIds, setApplyToActivityIds] = useState<string[]>([]);
  const savedManualIndicators = activity.indicatorPoints.filter(
    (item) => !sequence.indicators.some((indicator) => indicator.id === item.indicatorId),
  );
  const usesManualIndicators =
    !sequence.reviewed || savedManualIndicators.length > 0 || eligible.length === 0;
  const [manualIndicators, setManualIndicators] = useState<SequenceIndicator[]>(() =>
    savedManualIndicators.length
      ? savedManualIndicators.map((item) => ({
          id: item.indicatorId,
          code: item.code,
          label: item.label,
          competency: item.competency,
        }))
      : [
          {
            id: `manual:${activity.id}`,
            code: '',
            label: activity.indicator || activity.title,
            competency: activity.competency ?? 'logico_matematica',
          },
        ],
  );
  const availableIndicators = usesManualIndicators ? manualIndicators : eligible;
  const [selectedCriteria, setSelectedCriteria] = useState<SelectedCriterionDraft[]>(() => {
    const saved = activity.rubric.map((item, index) => {
      const legacySource = item.id.match(/^sequence:[^:]+:(\d+)$/);
      const localSuffix = item.id.startsWith(`${criterionPrefix}sequence-`)
        ? item.id.slice(`${criterionPrefix}sequence-`.length)
        : '';
      const localSequence = /^\d+$/.test(localSuffix) ? localSuffix : undefined;
      const sequenceIndex = legacySource?.[1] ?? localSequence;
      const id = item.id.startsWith('sequence:')
        ? item.id
        : item.id.startsWith(criterionPrefix)
          ? item.id
          : sequenceIndex
            ? `${criterionPrefix}sequence-${sequenceIndex}`
            : `${criterionPrefix}saved-${index + 1}`;
      const levels = item.levels.map((level) => ({
        ...level,
        description: level.description ?? '',
      }));
      return {
        id,
        label: item.label,
        levels,
        indicatorId:
          item.indicatorId ?? (availableIndicators.length === 1 ? availableIndicators[0]!.id : ''),
        weight: item.weight ?? 1,
        ...(sequenceIndex ? { originLabel: 'Secuencia' } : {}),
      };
    });
    let initial = saved.length ? saved : sourceRubricDraft;
    if (!initial.length && mode === 'rubric') {
      const id = `${criterionPrefix}criterion:${newId()}`;
      initial = [
        {
          id,
          label: '',
          levels: LEVELS.map((level) => ({ ...level })),
          indicatorId: availableIndicators.length === 1 ? availableIndicators[0]!.id : '',
          weight: 1,
          originLabel: 'Nuevo',
        },
      ];
    }
    return distributeCriterionValues(initial, activity.maxPoints);
  });
  const activeCriteria = selectedCriteria;
  const criterionItems = criteria;
  const [instrument, setInstrument] = useState(
    activity.instrument || matchingSequence?.instrument || sourceInstrument?.title || '',
  );
  const selectedIndicators = availableIndicators.filter((indicator) =>
    activeCriteria.some((item) => item.indicatorId === indicator.id),
  );
  const criteriaValueTotal = activeCriteria.reduce(
    (sum, item) => sum + criterionMaximumPoints(item),
    0,
  );
  const canAddCriterion =
    activeCriteria.length < 30 && Math.round(activity.maxPoints * 100) >= activeCriteria.length + 1;
  const allocations =
    mode === 'rubric'
      ? allocateRubricPoints(activeCriteria, selectedIndicators, activity.maxPoints)
      : [];
  const total = allocations.reduce((sum, item) => sum + (Number(item.points) || 0), 0);
  function addManualIndicator() {
    const indicator: SequenceIndicator = {
      id: `manual:${newId()}`,
      code: `I${manualIndicators.length + 1}`,
      label: '',
      competency: activity.competency ?? 'logico_matematica',
    };
    setManualIndicators((current) => [...current, indicator]);
  }
  function addCriterion() {
    setSelectedCriteria((current) =>
      equalCriterionValues(
        [
          ...current,
          {
            id: `${criterionPrefix}criterion:${newId()}`,
            label: '',
            levels: LEVELS.map((level) => ({ ...level })),
            indicatorId: availableIndicators.length === 1 ? availableIndicators[0]!.id : '',
            weight: 1,
            originLabel: 'Nuevo',
          },
        ],
        activity.maxPoints,
      ),
    );
  }
  function chooseMode(next: ScoringMethod) {
    setMode(next);
    setInstrument(METHOD_LABELS[next]);
    if (next === 'rubric' && !activeCriteria.length) addCriterion();
    if (next === 'checklist' || next === 'scale')
      setSelectedCriteria((current) =>
        prepareAlternativeCriteria(next, current, activity.maxPoints, mode === next),
      );
  }
  function toggleCriterion(id: string) {
    setSelectedCriteria((current) => {
      const existing = current.find((item) => item.templateId === id);
      if (existing)
        return distributeCriterionValues(
          current.filter((item) => item.id !== existing.id),
          activity.maxPoints,
        );
      const item = criterionItems.find((row) => row.id === id);
      return item
        ? equalCriterionValues(
            [
              ...current,
              {
                id: `${criterionPrefix}criterion:${newId()}`,
                templateId: item.id,
                label: item.label,
                levels: item.levels.map((level) => ({
                  ...level,
                  description: level.description ?? '',
                })),
                indicatorId: availableIndicators.length === 1 ? availableIndicators[0]!.id : '',
                weight: 1,
                originLabel: 'Plantilla',
              },
            ],
            activity.maxPoints,
          )
        : current;
    });
  }
  function excludeCriterion(item: SelectedCriterionDraft) {
    setSelectedCriteria((current) =>
      distributeCriterionValues(
        current.filter((row) => row.id !== item.id),
        activity.maxPoints,
      ),
    );
  }
  function restoreSourceCriterion(item: SelectedCriterionDraft) {
    setSelectedCriteria((current) => equalCriterionValues([...current, item], activity.maxPoints));
  }
  function updateCriterion(id: string, patch: Partial<SelectedCriterionDraft>) {
    setSelectedCriteria((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  }
  function commitCriterionValue(id: string) {
    setSelectedCriteria((current) => {
      const target = current.find((item) => item.id === id);
      const parsed = Number(target?.pointsInput);
      return Number.isFinite(parsed) && parsed > 0
        ? setCriterionValue(current, id, parsed, activity.maxPoints)
        : distributeCriterionValues(current, activity.maxPoints);
    });
  }
  async function save() {
    if (!mode) return;
    setBusy(true);
    setError('');
    try {
      const rubric: RubricCriterion[] =
        mode === 'points'
          ? []
          : activeCriteria.map((selected) => ({
              id: selected.id,
              label: selected.label,
              ...(mode === 'rubric' ? { indicatorId: selected.indicatorId } : {}),
              weight: selected.weight,
              levels: selected.levels,
            }));
      await apiPost('configure-activity', {
        requestId: newId(),
        activityId: activity.id,
        revision: activity.revision,
        scoringMode: mode,
        instrument: instrument || METHOD_LABELS[mode],
        manualIndicators:
          mode === 'rubric' && usesManualIndicators && allocations.length ? selectedIndicators : [],
        indicatorPoints: allocations,
        rubric,
        applyToActivityIds,
      });
      onSaved();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  const criterionValuesMatch =
    Math.round(criteriaValueTotal * 100) / 100 === Math.round(activity.maxPoints * 100) / 100;
  const criterionValueEditPending = activeCriteria.some(
    (item) =>
      item.pointsInput !== undefined && Number(item.pointsInput) !== criterionMaximumPoints(item),
  );
  const allocationsValid =
    mode === 'rubric' &&
    criterionValuesMatch &&
    allocations.length > 0 &&
    allocations.every(
      (item) =>
        availableIndicators.some((indicator) => indicator.id === item.indicatorId) &&
        item.points > 0,
    ) &&
    Math.round(total * 100) / 100 === Math.round(activity.maxPoints * 100) / 100;
  const rubricValid =
    !criterionValueEditPending &&
    activeCriteria.length > 0 &&
    activeCriteria.every(
      (item) =>
        criterionMaximumPoints(item) > 0 &&
        item.label.trim() &&
        item.indicatorId &&
        availableIndicators.some((indicator) => indicator.id === item.indicatorId) &&
        item.levels.length >= 2 &&
        item.levels.length <= 6 &&
        item.levels.every((level) => level.description?.trim()) &&
        allocations.some((allocation) => allocation.indicatorId === item.indicatorId),
    ) &&
    selectedIndicators.every((item) => item.label.trim() && item.competency);
  const alternativeProblem =
    mode === 'checklist' || mode === 'scale'
      ? instrumentCriteriaProblem(mode, activeCriteria, activity.maxPoints)
      : null;
  const valid =
    mode === 'points' ||
    (mode === 'rubric' ? allocationsValid && rubricValid : !alternativeProblem);
  const rubricBlockReason =
    mode !== 'rubric'
      ? null
      : !activeCriteria.length
        ? 'Añade al menos un criterio para esta actividad.'
        : activeCriteria.some((item) => !item.label.trim())
          ? 'Escribe el nombre de cada criterio.'
          : activeCriteria.some(
                (item) =>
                  !item.indicatorId ||
                  !availableIndicators.some((indicator) => indicator.id === item.indicatorId),
              )
            ? 'Vincula cada criterio con un indicador de la actividad.'
            : selectedIndicators.some((item) => !item.label.trim())
              ? 'Escribe el nombre del indicador seleccionado.'
              : selectedIndicators.some((item) => !item.competency)
                ? 'Asigna una competencia a cada indicador usado.'
                : activeCriteria.some(
                      (item) =>
                        item.levels.length < 2 ||
                        item.levels.length > 6 ||
                        item.levels.some((level) => !level.description?.trim()),
                    )
                  ? 'Completa los niveles de desempeño de cada criterio.'
                  : activeCriteria.some((item) => criterionMaximumPoints(item) <= 0)
                    ? 'Asigna al menos 0.01 puntos a cada criterio.'
                    : criterionValueEditPending
                      ? 'Confirma el valor de puntos del criterio antes de guardar.'
                      : !criterionValuesMatch
                        ? `Asigna los ${activity.maxPoints} puntos entre los criterios. Ahora suman ${pointText(criteriaValueTotal)}.`
                        : !allocationsValid
                          ? 'Revisa los valores de los criterios para completar la distribución de la actividad.'
                          : null;
  return (
    <div
      className="modal-backdrop workflow-fullscreen-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="drawer evaluation-drawer workflow-fullscreen"
        role="dialog"
        aria-modal="true"
        aria-labelledby="evaluation-title"
      >
        <div className="drawer-heading">
          <div>
            <p className="eyebrow">
              Valoración de {courseCode.toUpperCase()}, máximo {activity.maxPoints} puntos
            </p>
            <h2 id="evaluation-title">{activity.title}</h2>
            <p className="muted">
              Elige el método para este curso. Si quieres usar la misma valoración en otro curso,
              podrás marcarlo antes de guardar.
            </p>
          </div>
          <button className="icon-button" aria-label="Cerrar" onClick={onClose}>
            <X />
          </button>
        </div>
        {matchingSequence &&
          (sourceCriteria.length ||
            matchingSequence.instrument ||
            matchingSequence.evaluationPurpose ||
            (matchingSequence.plannedPoints !== null &&
              matchingSequence.plannedPoints !== undefined) ||
            (matchingSequence.plannedPercent !== null &&
              matchingSequence.plannedPercent !== undefined) ||
            matchingSequence.feedback) && (
            <details className="sequence-source-evaluation grading-source">
              <summary>Referencia de evaluación de la secuencia</summary>
              <div className="source-evaluation-meta">
                {matchingSequence.instrument && (
                  <p>
                    <strong>Instrumento sugerido:</strong> {matchingSequence.instrument}
                  </p>
                )}
                {matchingSequence.evaluationPurpose && (
                  <p>
                    <strong>Propósito:</strong> {PURPOSE_LABELS[matchingSequence.evaluationPurpose]}
                  </p>
                )}
                {matchingSequence.plannedPoints !== null &&
                  matchingSequence.plannedPoints !== undefined && (
                    <p>
                      <strong>Ponderación fuente:</strong> {matchingSequence.plannedPoints} puntos
                    </p>
                  )}
                {matchingSequence.plannedPercent !== null &&
                  matchingSequence.plannedPercent !== undefined && (
                    <p>
                      <strong>Ponderación fuente:</strong> {matchingSequence.plannedPercent}%
                    </p>
                  )}
                {matchingSequence.feedback && (
                  <p>
                    <strong>Retroalimentación prevista:</strong> {matchingSequence.feedback}
                  </p>
                )}
              </div>
              {sourceCriteria.length > 0 && (
                <>
                  <strong>Criterios descritos en el plan</strong>
                  <ul>
                    {sourceCriteria.map((item, index) => (
                      <li key={`${index}-${item}`}>{item}</li>
                    ))}
                  </ul>
                  <p className="muted">
                    Estos criterios sirven de referencia; define los niveles de desempeño de la
                    rúbrica aquí abajo si la actividad se calificará con rúbrica.
                  </p>
                </>
              )}
            </details>
          )}
        {matchingSequence?.assessmentInstrument && (
          <AssessmentSourcePreview instrument={matchingSequence.assessmentInstrument} />
        )}
        <div className="evaluation-section">
          <div className="table-toolbar">
            <div>
              <h3>¿Cómo se calificará?</h3>
              <p className="muted">Elige un único método para esta actividad.</p>
            </div>
          </div>
          <div className="grading-method-options">
            {SCORING_METHODS.filter(
              (method) => isMethodAllowed(profile, method) || activity.scoringMode === method,
            ).map((method) => (
              <button
                key={method}
                type="button"
                className={'grading-method-option' + (mode === method ? ' selected' : '')}
                aria-pressed={mode === method}
                disabled={activity.gradingStarted}
                onClick={() => chooseMode(method)}
              >
                <strong>{METHOD_LABELS[method]}</strong>
                <span>
                  {method === 'points'
                    ? `Escribes la nota de cada estudiante sobre ${activity.maxPoints} puntos.`
                    : method === 'rubric'
                      ? 'Evalúas criterios con niveles y los vinculas a competencias.'
                      : method === 'checklist'
                        ? 'Evalúas criterios como logrados o no logrados, con puntos propios.'
                        : 'Cada estudiante recibe un nivel de una escala configurable.'}
                </span>
              </button>
            ))}
          </div>
        </div>
        {activity.gradingStarted && (
          <div className="notice warning" role="status">
            Ya comenzó la calificación. El instrumento y sus criterios están bloqueados para
            conservar las notas guardadas.
          </div>
        )}
        {mode === 'points' && sourceCriteria.length > 0 && (
          <div className="notice rubric-conversion-notice">
            <div>
              <strong>
                Esta actividad está guardada con puntos directos, aunque la secuencia contiene{' '}
                {sourceCriteria.length} criterios.
              </strong>
              <span>
                Si quieres que aparezcan la competencia, el indicador y los niveles
                Insuficiente–Excelente al calificar, cambia esta actividad a evaluación por
                competencias.
              </span>
            </div>
            <button
              type="button"
              className="button secondary"
              disabled={activity.gradingStarted}
              onClick={() => chooseMode('rubric')}
            >
              Cambiar a rúbrica
            </button>
          </div>
        )}
        {!mode && (
          <div className="notice">
            Elige cómo evaluar esta actividad. El método solo cambiará la forma de capturarla; el
            peso de la actividad en el plan del período no se modifica.
          </div>
        )}
        {(mode === 'checklist' || mode === 'scale') && !activity.gradingStarted && (
          <AlternativeInstrumentEditor
            mode={mode}
            criteria={activeCriteria}
            maximum={activity.maxPoints}
            onChange={setSelectedCriteria}
          />
        )}
        {mode === 'rubric' && usesManualIndicators && !activity.gradingStarted && (
          <div className="evaluation-section">
            <div className="table-toolbar">
              <div>
                <h3>Indicadores de esta actividad</h3>
                <p className="muted">
                  Agrega los indicadores que correspondan. Cada criterio se vincula con uno y sus
                  puntos se resumen por competencia.
                </p>
              </div>
              <button type="button" className="button secondary" onClick={addManualIndicator}>
                <Plus size={14} /> Añadir indicador
              </button>
            </div>
            {manualIndicators.map((indicator, index) => (
              <div className="evaluation-allocation" key={indicator.id}>
                <label>
                  Indicador de logro
                  <input
                    maxLength={500}
                    value={indicator.label}
                    onChange={(event) =>
                      setManualIndicators((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, label: event.target.value } : item,
                        ),
                      )
                    }
                    placeholder="Ej.: Representa los vectores y determina la resultante"
                  />
                  <small>Se propone el nombre de la actividad para que puedas ajustarlo.</small>
                </label>
                <label>
                  Competencia
                  <select
                    value={indicator.competency ?? ''}
                    onChange={(event) =>
                      setManualIndicators((current) =>
                        current.map((item, i) =>
                          i === index
                            ? {
                                ...item,
                                competency: event.target.value as SequenceIndicator['competency'],
                              }
                            : item,
                        ),
                      )
                    }
                  >
                    <option value="">Seleccionar</option>
                    {COMPETENCY_GROUPS.map((group) => (
                      <option key={group.key} value={group.key}>
                        {group.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Quitar indicador ${index + 1}`}
                  disabled={manualIndicators.length === 1}
                  onClick={() => {
                    const remaining = manualIndicators.filter((item) => item.id !== indicator.id);
                    const fallback = remaining[0]?.id ?? '';
                    setManualIndicators(remaining);
                    setSelectedCriteria((current) =>
                      current.map((item) =>
                        item.indicatorId === indicator.id
                          ? { ...item, indicatorId: fallback }
                          : item,
                      ),
                    );
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        {mode === 'rubric' && !activity.gradingStarted && (
          <>
            {canUseSourceRubric && (
              <div className="notice source-criteria-ready">
                <strong>
                  {sourceRubricDraft.length} criterios de la secuencia están listos para esta
                  actividad.
                </strong>{' '}
                Puedes editar sus descriptores y asignar los puntos antes de guardar.
              </div>
            )}
            {sourceCriteria.length > 0 && !canUseSourceRubric && (
              <div className="notice">
                Los criterios de la secuencia se copiaron aquí. Completa sus descriptores y revisa
                el valor de cada nivel para esta actividad.
              </div>
            )}
            <div className="evaluation-section">
              <div className="table-toolbar">
                <div>
                  <h3>Criterios de esta actividad</h3>
                  <p className="muted">
                    Deja aquí los criterios que sí evaluarás; solo esos aparecerán al calificar.
                    Puedes usar uno o varios. Un criterio recibe el valor completo de la actividad;
                    si usas varios, sus puntos se reparten por igual.
                  </p>
                </div>
                <div className="toolbar">
                  <span className="pill">
                    {pointText(criteriaValueTotal)} / {activity.maxPoints} pts asignados
                  </span>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={!canAddCriterion}
                    title={
                      !canAddCriterion
                        ? 'Una rúbrica admite hasta 30 criterios y cada uno necesita puntos positivos.'
                        : undefined
                    }
                    onClick={addCriterion}
                  >
                    <Plus size={14} /> Añadir criterio
                  </button>
                </div>
              </div>
              {!usesManualIndicators && (
                <div
                  className="toolbar rubric-indicator-summary"
                  aria-label="Indicadores de la actividad"
                >
                  {availableIndicators.map((indicator) => (
                    <span className="pill" key={indicator.id}>
                      {indicator.code || 'Indicador'}, {indicator.label}
                    </span>
                  ))}
                </div>
              )}
              <div className="evaluation-criteria-picks">
                {activeCriteria.map((selected, index) => {
                  const linkedIndicator = availableIndicators.find(
                    (indicator) => indicator.id === selected.indicatorId,
                  );
                  const competencyLabel = COMPETENCY_GROUPS.find(
                    (group) => group.key === linkedIndicator?.competency,
                  )?.label;
                  return (
                    <article className="panel selected-rubric-criterion" key={selected.id}>
                      <div className="table-toolbar">
                        <label className="criterion-name-field">
                          Criterio {index + 1}
                          <input
                            aria-label={`Nombre del criterio ${index + 1}`}
                            maxLength={200}
                            value={selected.label}
                            onChange={(event) =>
                              updateCriterion(selected.id, { label: event.target.value })
                            }
                            placeholder="Ej.: Representa correctamente los vectores"
                          />
                        </label>
                        <div className="toolbar">
                          {selected.originLabel && (
                            <span className="pill">{selected.originLabel}</span>
                          )}
                          <button
                            type="button"
                            className="text-button"
                            aria-label={`Quitar criterio ${index + 1}`}
                            onClick={() => excludeCriterion(selected)}
                          >
                            Quitar
                          </button>
                        </div>
                      </div>
                      <div className="form-grid">
                        <label>
                          Indicador de logro
                          <select
                            aria-label={`Indicador del criterio ${index + 1}`}
                            value={selected.indicatorId}
                            onChange={(event) =>
                              updateCriterion(selected.id, { indicatorId: event.target.value })
                            }
                          >
                            <option value="">Seleccionar indicador</option>
                            {availableIndicators.map((indicator) => (
                              <option key={indicator.id} value={indicator.id}>
                                {indicator.code || '—'}, {indicator.label}
                              </option>
                            ))}
                          </select>
                          <small>
                            {competencyLabel
                              ? `Competencia: ${competencyLabel}`
                              : 'Al elegir un indicador se mostrará su competencia.'}
                          </small>
                        </label>
                        <label>
                          Valor del criterio (puntos)
                          <input
                            aria-label={`Valor en puntos del criterio ${index + 1}`}
                            type="number"
                            min={activeCriteria.length === 1 ? activity.maxPoints : 0.01}
                            max={
                              activeCriteria.length === 1
                                ? activity.maxPoints
                                : activity.maxPoints - 0.01 * (activeCriteria.length - 1)
                            }
                            step="0.01"
                            disabled={activeCriteria.length === 1}
                            value={
                              selected.pointsInput ?? pointText(criterionMaximumPoints(selected))
                            }
                            onChange={(event) =>
                              updateCriterion(selected.id, { pointsInput: event.target.value })
                            }
                            onBlur={() => commitCriterionValue(selected.id)}
                          />
                          <small>
                            {activeCriteria.length === 1
                              ? 'Único criterio: recibe el valor completo de la actividad.'
                              : 'Al cambiarlo, los puntos restantes se reparten entre los demás criterios.'}
                          </small>
                        </label>
                      </div>
                      <div className="criterion-level-grid">
                        {selected.levels.map((level, levelIndex) => (
                          <label
                            className={`criterion-level level-${levelIndex}`}
                            key={`${selected.id}:${level.label}`}
                          >
                            <span>
                              {level.label}, {level.points} punto{level.points === 1 ? '' : 's'}
                            </span>
                            <textarea
                              required
                              rows={3}
                              maxLength={1000}
                              aria-label={`${level.label} para el criterio ${index + 1}`}
                              value={level.description ?? ''}
                              onChange={(event) =>
                                updateCriterion(selected.id, {
                                  levels: selected.levels.map((item, i) =>
                                    i === levelIndex
                                      ? { ...item, description: event.target.value }
                                      : item,
                                  ),
                                })
                              }
                              placeholder="Describe lo que observarás en este nivel"
                            />
                          </label>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
              {sourceRubricDraft.some(
                (item) => !selectedCriteria.some((selected) => selected.id === item.id),
              ) && (
                <details className="activity-advanced-options">
                  <summary>
                    Recuperar criterios de la secuencia (
                    {
                      sourceRubricDraft.filter(
                        (item) => !selectedCriteria.some((selected) => selected.id === item.id),
                      ).length
                    }
                    )
                  </summary>
                  <div className="catalog-rubric-picks">
                    {sourceRubricDraft
                      .filter(
                        (item) => !selectedCriteria.some((selected) => selected.id === item.id),
                      )
                      .map((item) => (
                        <button
                          className="button secondary"
                          type="button"
                          key={item.id}
                          onClick={() => restoreSourceCriterion(item)}
                        >
                          <Plus size={13} />
                          {item.label}
                        </button>
                      ))}
                  </div>
                </details>
              )}
              {criterionItems.length > 0 && (
                <details className="activity-advanced-options">
                  <summary>Usar una plantilla guardada (opcional)</summary>
                  <div className="catalog-rubric-picks">
                    <p className="muted">
                      La plantilla se copia aquí y puedes cambiar el nombre, los descriptores y su
                      valor solo para esta actividad.
                    </p>
                    {criterionItems.map((item) => {
                      const selected = selectedCriteria.some((row) => row.templateId === item.id);
                      return (
                        <label className="check-label panel" key={item.id}>
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleCriterion(item.id)}
                          />
                          <span>
                            <strong>{item.label}</strong>
                            <small>
                              {item.levels
                                .map((level) => `${level.label} ${level.points}`)
                                .join(', ')}
                            </small>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </details>
              )}
            </div>
            <details className="activity-advanced-options rubric-auto-allocation">
              <summary>Ver resumen por competencia</summary>
              <p className="muted">
                Los puntos que asignaste a cada criterio se agrupan aquí. La suma llega al mismo
                total de la actividad y al libro de notas.
              </p>
              <div className="toolbar">
                {allocations.map((item) => {
                  const indicator = availableIndicators.find(
                    (option) => option.id === item.indicatorId,
                  );
                  return (
                    <span className="pill" key={item.indicatorId}>
                      {indicator?.code || indicator?.label || 'Indicador'}: {item.points} pts
                    </span>
                  );
                })}
              </div>
              <strong>
                Total: {total} / {activity.maxPoints}
              </strong>
            </details>
          </>
        )}
        {mode === 'points' && (
          <div className="notice">
            La calificación directa no pide criterios ni reparto por indicador. En la captura
            escribirás la nota de cada estudiante sobre {activity.maxPoints}; quedará en el mismo
            libro del período.
          </div>
        )}
        {rubricBlockReason && (
          <div className="notice warning" role="status">
            {rubricBlockReason}
          </div>
        )}
        {error && (
          <div className="notice warning" role="alert">
            {error}
          </div>
        )}
        {linkedCourses.length > 0 && (
          <fieldset className="course-config-copy-options">
            <legend>¿Aplicar también en otros cursos?</legend>
            <p className="muted">
              Por defecto, solo cambia {courseCode}. Marca los cursos que deben recibir esta misma
              valoración.
            </p>
            <div>
              {linkedCourses.map((item) => (
                <label key={item.activityId}>
                  <input
                    type="checkbox"
                    checked={applyToActivityIds.includes(item.activityId)}
                    onChange={(event) =>
                      setApplyToActivityIds((current) =>
                        event.target.checked
                          ? [...current, item.activityId]
                          : current.filter((id) => id !== item.activityId),
                      )
                    }
                  />
                  <span>{item.courseCode}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="sequence-save-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || !valid || activity.gradingStarted}
            onClick={() => void save()}
          >
            {busy ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />} Guardar
            valoración
          </button>
        </div>
      </section>
    </div>
  );
}
