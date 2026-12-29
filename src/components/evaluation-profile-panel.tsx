'use client';
import { useState } from 'react';
import { Check, LoaderCircle, Save } from 'lucide-react';
import { apiPost, errorText } from '@/lib/client';
import type { ScoringMethod } from '@/lib/model';
import { EVIDENCE_LABELS, LEVEL_BANDS, PERIOD_GRADE_LABELS } from '@/lib/profile-grade';
import { plural, pluralWord } from '@/lib/plural';
import {
  EVALUATION_PROFILE_PRESETS,
  METHOD_LABELS,
  PRESET_LABELS,
  SCORING_METHODS,
  classifyPreset,
  describeEvaluationProfile,
  type EvaluationProfile,
  type EvaluationProfileConfig,
} from '@/lib/evaluation-profile';

type Preview = {
  period: string;
  students: number;
  changed: number;
  largest: {
    course: string;
    student: string;
    before: string;
    after: string;
    difference: number | null;
  }[];
};
const SCALE_LABELS = {
  number_100: 'Número sobre 100 (Secundaria / general)',
  minerd_desempeno:
    'MINERD Primaria 2.º ciclo: Destacado (90+), Logrado (80+), En proceso, Insuficiente',
  minerd_lpi: 'MINERD Inicial y Primaria 1.er ciclo: L (Logrado), P (En proceso), I (Iniciado)',
  letters_abc: 'Letras: A (90+), B (80+), C (aprobado), D (insuficiente)',
  levels: `Niveles: Superior (${LEVEL_BANDS[0].min}+), Alto (${LEVEL_BANDS[1].min}+), Básico y Bajo`,
} as const;

const PRESET_HINTS = {
  simple:
    'Solo puntos directos y la nota es la suma de los puntos. Para quien empieza o no usa competencias.',
  mixed:
    'Puntos directos, rúbrica, lista de cotejo o escala; eliges un método por actividad. La nota sale de las categorías del plan.',
} as const;

export function EvaluationProfilePanel({
  profile,
  onSaved,
}: {
  profile: EvaluationProfile;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<EvaluationProfileConfig>(profile.config);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const config = classifyPreset(draft);
  const dirty = JSON.stringify(config) !== JSON.stringify(classifyPreset(profile.config));

  function update(next: EvaluationProfileConfig) {
    setDraft(classifyPreset(next));
    setSaved(false);
    setError('');
    setPreview(null);
  }
  async function loadPreview() {
    setPreviewBusy(true);
    setError('');
    try {
      setPreview(await apiPost<Preview>('evaluation-profile-preview', { config }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPreviewBusy(false);
    }
  }
  function choosePreset(key: 'simple' | 'mixed') {
    update(structuredClone(EVALUATION_PROFILE_PRESETS[key]));
  }
  function toggleMethod(method: ScoringMethod) {
    const has = draft.grading.methods.includes(method);
    if (has && draft.grading.methods.length === 1) return;
    const methods = has
      ? draft.grading.methods.filter((item) => item !== method)
      : SCORING_METHODS.filter((item) => item === method || draft.grading.methods.includes(item));
    const defaultMethod = methods.includes(draft.grading.defaultMethod)
      ? draft.grading.defaultMethod
      : methods[0]!;
    update({ ...draft, preset: 'custom', grading: { methods, defaultMethod } });
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      await apiPost<EvaluationProfile>('evaluation-profile', { version: profile.version, config });
      setSaved(true);
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel evaluation-profile-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">
            Perfil de evaluación del año escolar {profile.schoolYear.replace('-', '–')}
          </p>
          <h2>Cómo calificas</h2>
          <p className="muted">{describeEvaluationProfile(config)}</p>
        </div>
        <span className="pill">
          {PRESET_LABELS[config.preset]}
          {profile.version ? `, versión ${profile.version}` : ', por defecto'}
        </span>
      </div>
      <div className="grading-method-options" role="radiogroup" aria-label="Perfil">
        {(['simple', 'mixed'] as const).map((key) => (
          <button
            type="button"
            role="radio"
            key={key}
            aria-checked={config.preset === key}
            className={'grading-method-option' + (config.preset === key ? ' selected' : '')}
            onClick={() => choosePreset(key)}
          >
            <strong>{PRESET_LABELS[key]}</strong>
            <span>{PRESET_HINTS[key]}</span>
          </button>
        ))}
      </div>
      <details open={config.preset === 'custom'}>
        <summary>Ajustar los detalles</summary>
        <fieldset className="bare-fieldset">
          <legend>
            <strong>1. ¿Cómo se califica una actividad?</strong>
          </legend>
          {SCORING_METHODS.map((method) => (
            <label className="check-label" key={method}>
              <input
                type="checkbox"
                checked={draft.grading.methods.includes(method)}
                disabled={
                  draft.grading.methods.includes(method) && draft.grading.methods.length === 1
                }
                onChange={() => toggleMethod(method)}
              />
              {METHOD_LABELS[method]}
            </label>
          ))}
          {draft.grading.methods.length > 1 && (
            <label>
              Método marcado al crear una actividad
              <select
                value={draft.grading.defaultMethod}
                onChange={(event) =>
                  update({
                    ...draft,
                    preset: 'custom',
                    grading: {
                      ...draft.grading,
                      defaultMethod: event.target.value as ScoringMethod,
                    },
                  })
                }
              >
                {draft.grading.methods.map((method) => (
                  <option key={method} value={method}>
                    {METHOD_LABELS[method]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
        <fieldset className="bare-fieldset">
          <legend>
            <strong>2. Formas rápidas de captura</strong>
          </legend>
          <label className="check-label">
            <input
              type="checkbox"
              checked={draft.quickCapture.matrix}
              onChange={(event) =>
                update({
                  ...draft,
                  preset: 'custom',
                  quickCapture: { ...draft.quickCapture, matrix: event.target.checked },
                })
              }
            />
            Captura directa: matriz de notas sin preparar la actividad
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={draft.quickCapture.categoryNotes}
              onChange={(event) =>
                update({
                  ...draft,
                  preset: 'custom',
                  quickCapture: { ...draft.quickCapture, categoryNotes: event.target.checked },
                })
              }
            />
            Nota directa por categoría: participación, disciplina, examen o libreta
          </label>
        </fieldset>
        <fieldset className="bare-fieldset">
          <legend>
            <strong>3. ¿Cómo se forma la nota del período?</strong>
          </legend>
          <label>
            Cálculo
            <select
              value={draft.periodGrade}
              onChange={(event) =>
                update({
                  ...draft,
                  preset: 'custom',
                  periodGrade: event.target.value as EvaluationProfileConfig['periodGrade'],
                })
              }
            >
              {(Object.keys(PERIOD_GRADE_LABELS) as EvaluationProfileConfig['periodGrade'][]).map(
                (key) => (
                  <option key={key} value={key}>
                    {PERIOD_GRADE_LABELS[key]}
                  </option>
                ),
              )}
            </select>
          </label>
          <p className="muted">
            {draft.periodGrade === 'points_sum'
              ? 'Suma los puntos obtenidos en las actividades calificadas y los lleva a 100.'
              : draft.periodGrade === 'by_competency'
                ? 'Calcula una nota por cada competencia fundamental con las actividades vinculadas y promedia las competencias.'
                : draft.periodGrade === 'specific_competencies'
                  ? 'Como el registro oficial: cada curso tiene sus competencias específicas (CE1, CE2…), cada actividad pertenece a una CE y sus valores suman 100. La nota del período es el promedio de las CE. Después de guardar, define las CE y asigna las actividades más abajo.'
                  : 'Usa las categorías y pesos del plan de evaluación.'}
          </p>
        </fieldset>
        {draft.periodGrade === 'by_competency' && (
          <fieldset className="bare-fieldset">
            <legend>
              <strong>4. ¿Cómo se combinan las evidencias de una competencia?</strong>
            </legend>
            <label>
              Combinación
              <select
                value={draft.competencyEvidence}
                onChange={(event) =>
                  update({
                    ...draft,
                    preset: 'custom',
                    competencyEvidence: event.target
                      .value as EvaluationProfileConfig['competencyEvidence'],
                  })
                }
              >
                {(
                  Object.keys(EVIDENCE_LABELS) as EvaluationProfileConfig['competencyEvidence'][]
                ).map((key) => (
                  <option key={key} value={key}>
                    {EVIDENCE_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
        )}
        <fieldset className="bare-fieldset">
          <legend>
            <strong>
              {draft.periodGrade === 'by_competency' ? '5' : '4'}. ¿Cómo se expresa la nota?
            </strong>
          </legend>
          <label>
            Escala
            <select
              value={draft.scale.type}
              onChange={(event) =>
                update({
                  ...draft,
                  preset: 'custom',
                  scale: {
                    ...draft.scale,
                    type: event.target.value as EvaluationProfileConfig['scale']['type'],
                  },
                })
              }
            >
              {(Object.keys(SCALE_LABELS) as (keyof typeof SCALE_LABELS)[]).map((key) => (
                <option key={key} value={key}>
                  {SCALE_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Mínimo para aprobar
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              value={draft.scale.passingScore}
              onChange={(event) =>
                update({
                  ...draft,
                  preset: 'custom',
                  scale: {
                    ...draft.scale,
                    passingScore: Math.min(100, Math.max(0, Number(event.target.value) || 0)),
                  },
                })
              }
            />
          </label>
        </fieldset>
        <p className="muted">
          El cálculo por categorías del plan sigue visible como respaldo en el informe y el libro.
          Las actividades ya creadas conservan su método aunque cambies el perfil.
        </p>
      </details>
      {dirty && (
        <div className="toolbar">
          <button
            type="button"
            className="button secondary"
            disabled={previewBusy}
            onClick={() => void loadPreview()}
          >
            {previewBusy ? <LoaderCircle className="spin" size={17} /> : null}{' '}
            {previewBusy ? 'Calculando…' : 'Ver cómo cambian las notas'}
          </button>
        </div>
      )}
      {preview && (
        <div className="notice" role="status">
          <div>
            <strong>
              {preview.changed === 0
                ? `Ninguna nota de ${preview.period} cambia con este perfil.`
                : `${pluralWord(preview.changed, 'Cambia', 'Cambian')} ${preview.changed} de ${plural(preview.students, 'nota')} de ${preview.period}.`}
            </strong>
            {preview.largest.length > 0 && (
              <ul>
                {preview.largest.map((item) => (
                  <li key={item.course + item.student}>
                    {item.course}, {item.student}: {item.before} → {item.after}
                    {item.difference !== null
                      ? ` (${item.difference > 0 ? '+' : ''}${item.difference})`
                      : ''}
                  </li>
                ))}
              </ul>
            )}
            <span>Nada se guarda hasta que pulses «Guardar perfil».</span>
          </div>
        </div>
      )}
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      {saved && !dirty && (
        <div className="notice success" role="status">
          <Check size={17} />
          Perfil guardado.
        </div>
      )}
      <div className="toolbar">
        <button
          type="button"
          className="button primary"
          disabled={busy || !dirty}
          onClick={() => void save()}
        >
          {busy ? <LoaderCircle className="spin" size={17} /> : <Save size={17} />}{' '}
          {busy ? 'Guardando…' : 'Guardar perfil'}
        </button>
      </div>
    </section>
  );
}
