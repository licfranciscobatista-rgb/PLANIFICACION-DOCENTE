'use client';
import { useState } from 'react';
import { Check, LoaderCircle, Save } from 'lucide-react';
import { apiPost, errorText } from '@/lib/client';
import {
  EVALUATION_PROFILE_PRESETS, METHOD_LABELS, PRESET_LABELS, classifyPreset, describeEvaluationProfile,
  type EvaluationProfile, type EvaluationProfileConfig, type ScoringMethod,
} from '@/lib/evaluation-profile';

const PRESET_HINTS = {
  simple: 'Solo puntos directos. Para quien empieza o no usa competencias.',
  mixed: 'Puntos directos y competencias, cada actividad con el suyo. Así funcionaba el registro hasta ahora.',
} as const;

export function EvaluationProfilePanel({ profile, onSaved }: { profile: EvaluationProfile; onSaved: () => void }) {
  const [draft, setDraft] = useState<EvaluationProfileConfig>(profile.config);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const config = classifyPreset(draft);
  const dirty = JSON.stringify(config) !== JSON.stringify(classifyPreset(profile.config));

  function update(next: EvaluationProfileConfig) { setDraft(classifyPreset(next)); setSaved(false); setError(''); }
  function choosePreset(key: 'simple' | 'mixed') { update(structuredClone(EVALUATION_PROFILE_PRESETS[key])); }
  function toggleMethod(method: ScoringMethod) {
    const has = draft.grading.methods.includes(method);
    if (has && draft.grading.methods.length === 1) return;
    const methods = has ? draft.grading.methods.filter(item => item !== method) : (['points', 'rubric'] as ScoringMethod[]).filter(item => item === method || draft.grading.methods.includes(item));
    const defaultMethod = methods.includes(draft.grading.defaultMethod) ? draft.grading.defaultMethod : methods[0]!;
    update({ ...draft, preset: 'custom', grading: { methods, defaultMethod } });
  }
  async function save() {
    setBusy(true); setError('');
    try { await apiPost<EvaluationProfile>('evaluation-profile', { version: profile.version, config }); setSaved(true); onSaved(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  return <section className="panel evaluation-profile-panel">
    <div className="section-heading"><div><p className="eyebrow">PERFIL DE EVALUACIÓN · AÑO ESCOLAR {profile.schoolYear.replace('-', '–')}</p><h2>Cómo calificas</h2><p className="muted">{describeEvaluationProfile(config)}</p></div><span className="pill">{PRESET_LABELS[config.preset]}{profile.version ? ` · versión ${profile.version}` : ' · por defecto'}</span></div>
    <div className="grading-method-options" role="radiogroup" aria-label="Perfil">
      {(['simple', 'mixed'] as const).map(key => <button type="button" role="radio" key={key} aria-checked={config.preset === key} className={'grading-method-option' + (config.preset === key ? ' selected' : '')} onClick={() => choosePreset(key)}><strong>{PRESET_LABELS[key]}</strong><span>{PRESET_HINTS[key]}</span></button>)}
    </div>
    <details open={config.preset === 'custom'}>
      <summary>Ajustar los detalles</summary>
      <fieldset className="bare-fieldset">
        <legend><strong>1. ¿Cómo se califica una actividad?</strong></legend>
        {(['points', 'rubric'] as ScoringMethod[]).map(method => <label className="check-label" key={method}><input type="checkbox" checked={draft.grading.methods.includes(method)} disabled={draft.grading.methods.includes(method) && draft.grading.methods.length === 1} onChange={() => toggleMethod(method)} />{METHOD_LABELS[method]}</label>)}
        {draft.grading.methods.length === 2 && <label>Método marcado al crear una actividad<select value={draft.grading.defaultMethod} onChange={event => update({ ...draft, preset: 'custom', grading: { ...draft.grading, defaultMethod: event.target.value as ScoringMethod } })}>{draft.grading.methods.map(method => <option key={method} value={method}>{METHOD_LABELS[method]}</option>)}</select></label>}
      </fieldset>
      <fieldset className="bare-fieldset">
        <legend><strong>2. Formas rápidas de captura</strong></legend>
        <label className="check-label"><input type="checkbox" checked={draft.quickCapture.matrix} onChange={event => update({ ...draft, preset: 'custom', quickCapture: { ...draft.quickCapture, matrix: event.target.checked } })} />Captura directa: matriz de notas sin preparar la actividad</label>
        <label className="check-label"><input type="checkbox" checked={draft.quickCapture.categoryNotes} onChange={event => update({ ...draft, preset: 'custom', quickCapture: { ...draft.quickCapture, categoryNotes: event.target.checked } })} />Nota directa por categoría: participación, disciplina, examen o libreta</label>
      </fieldset>
      <p className="muted">La nota del período se sigue calculando con las categorías y pesos del plan de evaluación. Las actividades ya creadas conservan su método aunque cambies el perfil.</p>
    </details>
    {error && <div className="notice warning" role="alert">{error}</div>}
    {saved && !dirty && <div className="notice success" role="status"><Check size={17} />Perfil guardado.</div>}
    <div className="toolbar"><button type="button" className="button primary" disabled={busy || !dirty} onClick={() => void save()}>{busy ? <LoaderCircle className="spin" size={17} /> : <Save size={17} />} {busy ? 'Guardando…' : 'Guardar perfil'}</button></div>
  </section>;
}
