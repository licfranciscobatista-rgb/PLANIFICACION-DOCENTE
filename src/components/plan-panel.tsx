'use client';

import { Fragment, useState } from 'react';
import { Check, LoaderCircle, Settings2, ShieldCheck, X } from 'lucide-react';
import { COMPETENCY_GROUPS, PERIOD_START } from '@/lib/model';
import type { Category, CategoryKey, CompetencyKey, EvaluationPlan } from '@/lib/model';
import { apiPost, errorText } from '@/lib/client';
import { overlappingPeriods, proposedDates } from '@/lib/period-dates';

export default function PlanPanel({
  plan,
  plans,
  targetPeriod,
  onSelectPeriod,
  onChange,
}: {
  plan: EvaluationPlan;
  plans: EvaluationPlan[];
  targetPeriod?: string;
  onSelectPeriod: (period: string) => void;
  onChange: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<EvaluationPlan>(() =>
    targetPeriod
      ? {
          ...structuredClone(plan),
          ...proposedDates(targetPeriod, plans),
          period: targetPeriod,
          status: 'provisional',
          sequence: undefined,
          note: `Copia provisional de ${plan.period}. Define las fechas y revisa las reglas antes de guardar.`,
        }
      : structuredClone(plan),
  );
  /** El plan guardado del que salió este borrador; null si el período todavía no existe. */
  const [base, setBase] = useState<EvaluationPlan | null>(targetPeriod ? null : plan);
  const [editing, setEditing] = useState(Boolean(targetPeriod));
  const [planMode, setPlanMode] = useState<'simple' | 'advanced'>('simple');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const crossed = overlappingPeriods(draft, plans).map((item) => item.period);
  const total = draft.categories.reduce((n, c) => n + c.weight, 0);
  const dailyCategory = draft.categories.find((category) => category.key === 'participation');
  const dailyWeights = dailyCategory?.dailyWeights ?? null;
  const dailyShareTotal = dailyWeights
    ? dailyWeights.participation + dailyWeights.behavior + dailyWeights.discipline
    : 0;
  const dailyWeightsValid = Boolean(
    dailyWeights && Math.round(dailyShareTotal * 100) / 100 === 100,
  );
  function update(key: CategoryKey, patch: Partial<Category>) {
    setDraft((d) => ({
      ...d,
      categories: d.categories.map((c) => (c.key === key ? { ...c, ...patch } : c)),
    }));
    setSaved('');
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved('');
    try {
      const stored = await apiPost<EvaluationPlan>('plan', { ...draft, base });
      setDraft(stored);
      setBase(stored);
      setEditing(false);
      await onChange();
      setSaved('Plan guardado. Los informes se calcularán con estas reglas.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  function startEditing() {
    setSaved('');
    setError('');
    setEditing(true);
  }
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">PERÍODOS ESCOLARES, P1–P4</p>
          <h1>Configurar períodos, {draft.period}</h1>
          <p className="muted">
            Cambia de período en 1 clic o ajusta sus fechas y reglas de cálculo.
          </p>
        </div>
        <span className={'pill ' + (draft.status === 'confirmed' ? '' : 'provisional')}>
          {draft.status === 'confirmed' ? 'Plan confirmado' : 'Plan provisional'}
        </span>
      </div>
      <div className="period-tabs-bar" role="tablist" aria-label="Períodos P1 a P4">
        {(['P1', 'P2', 'P3', 'P4'] as const).map((periodKey) => {
          const exists = plans.some((item) => item.period === periodKey);
          const active = draft.period === periodKey;
          return (
            <button
              key={periodKey}
              type="button"
              role="tab"
              aria-selected={active}
              className={'period-tab-btn' + (active ? ' active' : '')}
              onClick={() => onSelectPeriod(periodKey)}
            >
              <strong>{periodKey}</strong>
              <small>{exists ? 'Configurado' : 'Crear'}</small>
            </button>
          );
        })}
      </div>
      {draft.note && <div className="notice warning">{draft.note}</div>}
      {crossed.length > 0 && (
        <div className="notice warning" role="status">
          Las fechas de {draft.period} se cruzan con las de {crossed.join(' y ')}: las clases de
          esos días cuentan en los dos períodos.
        </div>
      )}
      {editing && !draft.startDate && !draft.endDate && (
        <div className="notice warning" role="status">
          {draft.period} no cabe entre los períodos que ya tienes. Cambia primero las fechas del
          período vecino, o escribe las suyas sabiendo que los días repetidos contarán en los dos.
        </div>
      )}
      {saved && (
        <div className="notice success">
          <Check size={16} />
          {saved}
        </div>
      )}
      {editing ? (
        <form onSubmit={save} className="panel plan-editor">
          <div className="plan-editor-top">
            <div>
              <p className="eyebrow">Configuración editable</p>
              <h2>Período {draft.period}</h2>
              <p className="muted">
                {planMode === 'simple'
                  ? 'Define las fechas de inicio y cierre del período. Las categorías MINERD ya vienen listas.'
                  : 'Modo avanzado: ajusta pesos por categoría, máximos brutos y distribución diaria.'}
              </p>
            </div>
            <div className="toolbar">
              <div className="mode-switch-tabs" role="tablist" aria-label="Modo del plan">
                <button
                  type="button"
                  role="tab"
                  aria-selected={planMode === 'simple'}
                  className={planMode === 'simple' ? 'active' : ''}
                  onClick={() => setPlanMode('simple')}
                >
                  Modo fácil
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={planMode === 'advanced'}
                  className={planMode === 'advanced' ? 'active' : ''}
                  onClick={() => setPlanMode('advanced')}
                >
                  Modo avanzado
                </button>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Cancelar edición"
                onClick={() => {
                  setDraft(structuredClone(plan));
                  setEditing(false);
                  setError('');
                }}
              >
                <X size={18} />
              </button>
            </div>
          </div>
          <div className="form-grid period-fields">
            {planMode === 'advanced' && (
              <label>
                Nombre del período
                <input
                  maxLength={80}
                  required
                  value={draft.period}
                  onChange={(e) => setDraft((d) => ({ ...d, period: e.target.value }))}
                />
              </label>
            )}
            <label>
              Inicio
              <input
                type="date"
                required
                min={PERIOD_START}
                value={draft.startDate}
                onChange={(e) => setDraft((d) => ({ ...d, startDate: e.target.value }))}
              />
            </label>
            <label>
              Cierre
              <input
                type="date"
                required
                min={draft.startDate}
                value={draft.endDate}
                onChange={(e) => setDraft((d) => ({ ...d, endDate: e.target.value }))}
              />
            </label>
            <label>
              Estado de las reglas
              <select
                value={draft.status}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, status: e.target.value as EvaluationPlan['status'] }))
                }
              >
                <option value="provisional">Provisional</option>
                <option value="confirmed">Confirmado</option>
              </select>
            </label>
          </div>
          {planMode === 'advanced' && (
            <>
              <div
                className="table-wrap plan-edit-scroll"
                tabIndex={0}
                role="region"
                aria-label="Pesos del plan"
              >
                <table className="data-table plan-edit-table">
                  <thead>
                    <tr>
                      <th>Categoría</th>
                      <th>Peso / 100</th>
                      <th>Máximo bruto previsto</th>
                      <th>Máximo por clase</th>
                      <th>Base del cálculo</th>
                      <th>Competencia del resumen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.categories.map((c) => (
                      <Fragment key={c.key}>
                        <tr>
                          <td>
                            <strong>{c.label}</strong>
                            {c.group && (
                              <small className="muted cell-note">Se resume en: {c.group}</small>
                            )}
                          </td>
                          <td>
                            <input
                              aria-label={'Peso ' + c.label}
                              className="score-input"
                              type="number"
                              min={0}
                              max={100}
                              step={0.5}
                              value={c.weight}
                              onChange={(e) => update(c.key, { weight: Number(e.target.value) })}
                            />
                          </td>
                          <td>
                            {c.dailyMax !== null ? (
                              <span className="muted">Se calcula por clases</span>
                            ) : (
                              <input
                                aria-label={'Máximo bruto ' + c.label}
                                className="score-input"
                                type="number"
                                min={0.5}
                                step={0.5}
                                value={c.expectedRaw ?? ''}
                                onChange={(e) =>
                                  update(c.key, {
                                    expectedRaw:
                                      e.target.value === '' ? null : Number(e.target.value),
                                  })
                                }
                              />
                            )}
                          </td>
                          <td>
                            {c.dailyMax === null ? (
                              <span className="muted">Actividad</span>
                            ) : (
                              <input
                                aria-label={'Escala diaria ' + c.label}
                                className="score-input"
                                type="number"
                                min={0.5}
                                max={100}
                                step={0.5}
                                value={c.dailyMax}
                                onChange={(e) =>
                                  update(c.key, { dailyMax: Number(e.target.value) })
                                }
                              />
                            )}
                          </td>
                          <td>
                            {c.dailyMax === null ? (
                              <span className="muted">Máximo declarado</span>
                            ) : (
                              <span className="muted">Sesiones impartidas</span>
                            )}
                          </td>
                          <td>
                            <select
                              aria-label={'Competencia de ' + c.label}
                              value={c.competency ?? ''}
                              onChange={(e) =>
                                update(c.key, { competency: e.target.value as CompetencyKey })
                              }
                            >
                              {COMPETENCY_GROUPS.map((g) => (
                                <option key={g.key} value={g.key}>
                                  {g.label}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                        {c.key === 'participation' && (
                          <tr className="daily-allocation-row">
                            <td colSpan={6}>
                              <div className="daily-allocation-card">
                                <div>
                                  <strong>Reparte los {c.weight} puntos de todo el período</strong>
                                  <p>
                                    Define porcentajes internos. La suma debe ser 100%.
                                    Comportamiento y disciplina son un solo aspecto. La plataforma
                                    suma el aporte de las clases impartidas.
                                  </p>
                                </div>
                                <div className="daily-allocation-fields">
                                  {(
                                    [
                                      ['participation', 'Participación'],
                                      ['behavior', 'Comportamiento y disciplina'],
                                    ] as const
                                  ).map(([key, label]) => {
                                    const values = c.dailyWeights ?? {
                                      participation: 0,
                                      behavior: 0,
                                      discipline: 0,
                                    };
                                    // Conducta = comportamiento + disciplina (planes anteriores los separaban).
                                    const pct =
                                      key === 'behavior'
                                        ? values.behavior + values.discipline
                                        : values[key];
                                    return (
                                      <label key={key}>
                                        {label}
                                        <span className="daily-allocation-input">
                                          <input
                                            aria-label={label + ' porcentaje interno'}
                                            type="number"
                                            min={0}
                                            max={100}
                                            step={1}
                                            value={c.dailyWeights ? pct : ''}
                                            placeholder="%"
                                            onChange={(event) =>
                                              update(c.key, {
                                                dailyWeights: {
                                                  ...values,
                                                  [key]:
                                                    event.target.value === ''
                                                      ? 0
                                                      : Number(event.target.value),
                                                  ...(key === 'behavior' ? { discipline: 0 } : {}),
                                                },
                                              })
                                            }
                                          />
                                          <b>%</b>
                                        </span>
                                        <small>
                                          {((c.weight * pct) / 100).toFixed(2)} puntos del período
                                        </small>
                                      </label>
                                    );
                                  })}
                                </div>
                                <div
                                  className={
                                    'daily-allocation-total ' +
                                    (dailyWeightsValid ? 'balanced' : 'unbalanced')
                                  }
                                >
                                  Total: {dailyWeights ? dailyShareTotal : 0}% / 100%
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>Total</td>
                      <td
                        className={
                          Math.round(total * 100) / 100 === 100 ? 'balanced' : 'unbalanced'
                        }
                      >
                        {Math.round(total * 100) / 100} / 100
                      </td>
                      <td colSpan={4}>
                        Las categorías diarias se calculan sobre las sesiones impartidas.
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="muted">
                Las ausencias suman cero en participación; comportamiento y disciplina no se
                evalúan. Las clases no impartidas no entran al cálculo.
              </p>
              <label className="plan-note-label">
                Nota para recordar el criterio
                <textarea
                  maxLength={4000}
                  rows={3}
                  value={draft.note}
                  onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                />
              </label>
            </>
          )}
          {draft.status === 'confirmed' &&
            (Math.round(total * 100) / 100 !== 100 ||
              draft.categories.some((c) => c.dailyMax === null && c.expectedRaw === null) ||
              !dailyWeightsValid) && (
              <div className="notice warning">
                Para confirmar, las categorías deben sumar 100 puntos, las actividades deben tener
                su máximo bruto y la distribución diaria debe sumar 100%.
              </div>
            )}
          {error && (
            <div className="notice warning" role="alert">
              {error}
            </div>
          )}
          <div className="plan-edit-actions">
            <button
              type="button"
              className="button secondary"
              disabled={saving}
              onClick={() => {
                setDraft(structuredClone(plan));
                setEditing(false);
              }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={
                saving ||
                Math.round(total * 100) / 100 !== 100 ||
                (draft.status === 'confirmed' &&
                  (draft.categories.some((c) => c.dailyMax === null && c.expectedRaw === null) ||
                    !dailyWeightsValid))
              }
            >
              {saving ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{' '}
              {saving ? 'Guardando…' : 'Guardar plan'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="plan-actions">
            <div>
              <p>
                Puedes ajustar los pesos y las escalas del período. El plan conserva versiones
                anteriores en el historial.
              </p>
              <p className="muted">
                Los máximos y sesiones pendientes no se rellenan automáticamente; el total permanece
                provisional hasta confirmar las reglas.
              </p>
            </div>
            <button className="button secondary" onClick={startEditing}>
              <Settings2 size={16} /> Editar plan
            </button>
          </div>
          <section className="panel">
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Categorías del plan">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Categoría</th>
                    <th>Valor del período</th>
                    <th>Cómo se captura</th>
                    <th>Base para calcular</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.categories.map((c) => (
                    <tr key={c.key}>
                      <td>
                        <strong>{c.label}</strong>
                        {c.group && (
                          <small className="muted cell-note">Se resume en: {c.group}</small>
                        )}
                      </td>
                      <td>
                        {c.weight} puntos
                        {c.key === 'participation' && c.dailyWeights && (
                          <small>
                            {c.dailyWeights.participation}% participación y{' '}
                            {c.dailyWeights.behavior + c.dailyWeights.discipline}% comportamiento y
                            disciplina
                          </small>
                        )}
                      </td>
                      <td>
                        {c.dailyMax !== null
                          ? 'De 0 a ' + c.dailyMax + ' por clase'
                          : 'Puntos o rúbrica por actividad'}
                      </td>
                      <td>
                        {c.dailyMax !== null
                          ? 'Sesiones realmente impartidas'
                          : c.expectedRaw !== null
                            ? c.expectedRaw + ' puntos brutos previstos'
                            : 'Máximo por confirmar'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total del plan</td>
                    <td>
                      <strong
                        className={
                          Math.round(total * 100) / 100 === 100 ? 'balanced' : 'unbalanced'
                        }
                      >
                        {Math.round(total * 100) / 100} puntos
                      </strong>
                    </td>
                    <td colSpan={2}>Los pendientes siguen separados del cero.</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        </>
      )}
      <div className="panel calculation-note">
        <ShieldCheck size={25} />
        <div>
          <h2>Un resultado que se puede explicar</h2>
          <p>
            El informe conserva el puntaje original, su máximo y la regla usada. La nota final
            permanece provisional mientras falten actividades, calificaciones o sesiones previstas.
          </p>
          <p className="muted">
            El comportamiento se registra con lo que observas. Una ausencia no genera una valoración
            de conducta.
          </p>
        </div>
      </div>
    </>
  );
}
