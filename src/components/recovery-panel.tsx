'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Download, LoaderCircle, Save, Search } from 'lucide-react';
import { round2 } from '@/lib/rounding';
import { apiPost, errorText, useRemote } from '@/lib/client';
import type { Course } from '@/lib/model';
import { getEducationLevelSpec } from '@/lib/minerd';
import {
  RECOVERY_PERIODS,
  buildAnnualRecoveryCsv,
  computeAnnualStudentRow,
  emptyRecoveryRecord,
  nearPassingStudents,
  sameRecovery,
  type AnnualStudentRow,
  type CourseAnnualRecoverySummary,
  type FinalStage,
  type RecoveryPeriodKey,
  type StudentRecoveryRecord,
} from '@/lib/recovery';
import { lpiCodeFromScore, lpiScoreFor, type LpiCode } from '@/lib/grade-capture-helpers';
import { useEvaluationProfile } from './evaluation-profile-context';
import LockNotice from './lock-notice';
import NearPassingPanel from './near-passing';

const fmt = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });

type RpField = 'rp1' | 'rp2' | 'rp3' | 'rp4';
const PERIOD_TO_FIELD: Record<RecoveryPeriodKey, RpField> = {
  P1: 'rp1',
  P2: 'rp2',
  P3: 'rp3',
  P4: 'rp4',
};

/** La nota elevada, si el docente la elevó en ese momento del año. */
const finalAt = (stage: FinalStage, row: AnnualStudentRow) =>
  row.nearPassing?.stage === stage && row.nearPassing.choice === 'raised' ? row.finalScore : null;
const RaisedNote = ({ stage, row }: { stage: FinalStage; row: AnnualStudentRow }) =>
  finalAt(stage, row) === null ? null : (
    <small className="raised-note">elevada; exacta {fmt.format(row.nearPassing!.exact)}</small>
  );

export default function RecoveryPanel({
  course,
  onConfigureCourse,
  onOpenClosing,
  onOpenStudent,
}: {
  course: Course;
  onConfigureCourse?: () => void;
  onOpenClosing: () => void;
  onOpenStudent: (courseId: string, studentId: string) => void;
}) {
  const profile = useEvaluationProfile();
  const remote = useRemote<CourseAnnualRecoverySummary>('annual-recovery', {
    courseId: course.id,
  });
  const [drafts, setDrafts] = useState<Record<string, StudentRecoveryRecord>>({});
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [search, setSearch] = useState('');
  const [onlyRisk, setOnlyRisk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!remote.data) return;
    const map: Record<string, StudentRecoveryRecord> = {};
    for (const row of remote.data.rows) map[row.student.id] = { ...row.recovery };
    setDrafts(map);
    setSavedSnapshot(JSON.stringify(map));
  }, [remote.data]);

  const dirty = Boolean(remote.data) && JSON.stringify(drafts) !== savedSnapshot;

  const liveSummary = useMemo<CourseAnnualRecoverySummary | null>(() => {
    if (!remote.data) return null;
    const rows = remote.data.rows.map((row) => {
      const recovery =
        drafts[row.student.id] ?? row.recovery ?? emptyRecoveryRecord(row.student.id);
      const periodScores: Record<RecoveryPeriodKey, number | null> = {
        P1: row.periods[0]?.original ?? null,
        P2: row.periods[1]?.original ?? null,
        P3: row.periods[2]?.original ?? null,
        P4: row.periods[3]?.original ?? null,
      };
      const periodsInProgress = Object.fromEntries(
        // `partial`, not `inProgress`: clearing a saved RP here brings the partial sum back.
        row.periods.map((cell) => [cell.period, cell.partial]),
      ) as Record<RecoveryPeriodKey, boolean>;
      const periodCompetencies = Object.fromEntries(
        row.periods.map((cell) => [
          cell.period,
          (cell.competencies ?? []).map((item) => ({
            key: item.key,
            label: item.label,
            score: item.original,
          })),
        ]),
      ) as Record<RecoveryPeriodKey, { key: string; label: string; score: number | null }[]>;
      return computeAnnualStudentRow({
        student: row.student,
        periodScores,
        periodsInProgress,
        periodCompetencies,
        recovery,
        attendancePercent: row.attendancePercent,
        profile,
        educationLevel: remote.data!.course.educationLevel,
        gradeLevel: remote.data!.course.gradeLevel,
      });
    });
    return { ...remote.data, rows };
  }, [remote.data, drafts, profile]);

  const visibleRows = useMemo(() => {
    if (!liveSummary) return [];
    const q = search.trim().toLowerCase();
    return liveSummary.rows.filter((row) => {
      if (onlyRisk && !row.needsAttention) return false;
      if (!q) return true;
      return `${row.student.number} ${row.student.name}`.toLowerCase().includes(q);
    });
  }, [liveSummary, search, onlyRisk]);

  function patchRow(studentId: string, patch: Partial<StudentRecoveryRecord>) {
    setDrafts((current) => {
      const prev = current[studentId] ?? emptyRecoveryRecord(studentId);
      return { ...current, [studentId]: { ...prev, ...patch } };
    });
    setMessage('');
    setError('');
  }

  function parseInputNumber(value: string): number | null {
    if (value.trim() === '') return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return null;
    return Math.min(100, Math.max(0, round2(parsed)));
  }

  async function save() {
    if (!liveSummary) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      // Solo lo que cambió, con lo que había al abrir: así no se pisa lo que otra ventana guardó.
      const rows = (remote.data?.rows ?? []).flatMap(({ student, recovery: before }) => {
        const draft = drafts[student.id];
        return draft && !sameRecovery(draft, before) ? [{ ...draft, before }] : [];
      });
      if (!rows.length) {
        setMessage('No hay cambios por guardar.');
        return;
      }
      await apiPost<CourseAnnualRecoverySummary>('save-recoveries', {
        courseId: course.id,
        rows,
      });
      setMessage('Recuperaciones y calificaciones de cierre guardadas correctamente.');
      remote.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  const closed = course.closedPeriods ?? [];
  const yearClosed = closed.includes('ANUAL');
  const nearPassing = liveSummary ? nearPassingStudents(liveSummary) : [];
  const levelSpec = getEducationLevelSpec(course.educationLevel);
  const riskCount = liveSummary?.rows.filter((row) => row.needsAttention).length ?? 0;
  const promotedCount =
    liveSummary?.rows.filter(
      (row) =>
        row.status === 'promovido' ||
        row.status === 'promovido_completivo' ||
        row.status === 'promovido_extraordinario',
    ).length ?? 0;
  const attendanceAlertCount = liveSummary?.rows.filter((row) => row.attendanceWarning).length ?? 0;

  return (
    <section aria-labelledby="recovery-panel-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">
            Recuperación pedagógica y cierre anual de {course.code}
            {levelSpec ? `, ${levelSpec.shortLabel}` : ''}
          </p>
          <h1 id="recovery-panel-title">Recuperación y sábana anual (P1–P4, CF)</h1>
          <p className="muted">
            {liveSummary?.hasCompletivoExtraordinario
              ? 'Registra RP1–RP4 (0–100), Completivo (50% CF + 50% examen) y Extraordinario (30% CF + 70% examen). Como en el Excel, la RP se aplica a cada competencia bajo 70: nota + RP × (100 − nota) / 100; la CF promedia las competencias.'
              : liveSummary?.qualitativeOnly
                ? 'Seguimiento cualitativo por período (L, P, I) y recuperación pedagógica sin nota numérica.'
                : 'Registra la Recuperación Pedagógica (RP1–RP4, 0–100). Como en el Excel, se aplica a cada competencia bajo el mínimo: nota + RP × (100 − nota) / 100; la CF promedia las competencias.'}
          </p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            className="button secondary"
            disabled={!liveSummary || !liveSummary.rows.length}
            onClick={() => {
              if (!liveSummary) return;
              const csv = buildAnnualRecoveryCsv(liveSummary);
              const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `sabana-anual-${course.code.toLowerCase()}.csv`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Download size={16} /> Exportar Sábana (Excel CSV)
          </button>
          <button
            type="button"
            className="button primary"
            disabled={saving || !dirty}
            onClick={() => void save()}
          >
            {saving ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}{' '}
            {saving ? 'Guardando…' : 'Guardar recuperaciones'}
          </button>
        </div>
      </div>

      {!course.educationLevel && (
        <div className="notice warning" role="status">
          <span>
            Este curso aún no tiene nivel MINERD asignado (Inicial, Primaria o Secundaria). Asígnalo
            para aplicar automáticamente su mínimo oficial (65 en Primaria, 70 en Secundaria), su
            escala y las columnas de Completivo y Extraordinario cuando corresponda.
          </span>
          {onConfigureCourse && (
            <button type="button" className="button secondary" onClick={onConfigureCourse}>
              Configurar nivel del curso
            </button>
          )}
        </div>
      )}
      {remote.loading && !liveSummary && (
        <div className="loading-state">
          <LoaderCircle className="spin" /> Calculando sábana anual de {course.code}…
        </div>
      )}
      {remote.error && (
        <div className="notice warning" role="alert">
          {remote.error}
        </div>
      )}
      {error && (
        <div className="notice warning" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="notice success" role="status">
          <Check size={16} /> {message}
        </div>
      )}

      {yearClosed && (
        <LockNotice period="ANUAL" courseCode={course.code} onOpenClosing={onOpenClosing} />
      )}

      {liveSummary && (
        <>
          <NearPassingPanel
            students={yearClosed ? [] : nearPassing}
            blocked={
              dirty
                ? 'Guarda primero lo que cambiaste en la sábana: la nota de un estudiante puede ser otra.'
                : ''
            }
            onDecided={() => remote.refresh()}
            onOpenStudent={onOpenStudent}
          />
          <div className="metrics compact">
            <div className="metric">
              <span>Estudiantes</span>
              <strong>{liveSummary.rows.length}</strong>
              <small>Mínimo aprobatorio: {liveSummary.passingScore}</small>
            </div>
            <div className="metric">
              <span>En recuperación / riesgo</span>
              <strong>{riskCount}</strong>
              <small>Algún período &lt; {liveSummary.passingScore} o alerta</small>
            </div>
            <div className="metric">
              <span>Promovidos</span>
              <strong>{promotedCount}</strong>
              <small>Con cierre anual aprobado</small>
            </div>
            <div className="metric">
              <span>Alerta de asistencia</span>
              <strong>{attendanceAlertCount}</strong>
              <small>Por debajo de {liveSummary.minAttendancePercent} %</small>
            </div>
          </div>

          <section className="panel">
            <div className="table-toolbar grade-quick-toolbar">
              <div className="search-field">
                <Search size={17} />
                <input
                  aria-label="Buscar estudiante en recuperación"
                  placeholder="Buscar estudiante…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="toolbar">
                <button
                  type="button"
                  className={'button ' + (onlyRisk ? 'primary' : 'secondary')}
                  aria-pressed={onlyRisk}
                  onClick={() => setOnlyRisk((v) => !v)}
                >
                  Solo en recuperación / riesgo ({riskCount})
                </button>
              </div>
            </div>

            <div
              className="table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Sábana anual y recuperación"
            >
              <table className="data-table recovery-table">
                <thead>
                  <tr>
                    <th>N.º</th>
                    <th>Estudiante</th>
                    {RECOVERY_PERIODS.map((p) => (
                      <th key={p} colSpan={2}>
                        {p}, R{p}
                      </th>
                    ))}
                    <th>CF</th>
                    {liveSummary.hasCompletivoExtraordinario && (
                      <>
                        <th>
                          Completivo<small>50% CF + 50% Ex.</small>
                        </th>
                        <th>
                          Extraordinario<small>30% CF + 70% Ex.</small>
                        </th>
                      </>
                    )}
                    <th>Asistencia</th>
                    <th>Situación</th>
                    <th>Observación</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => {
                    const rec = drafts[row.student.id] ?? row.recovery;
                    return (
                      <tr key={row.student.id}>
                        <td className="row-number">
                          {String(row.student.number).padStart(2, '0')}
                        </td>
                        <td className="student-name">{row.student.name}</td>
                        {row.periods.map((cell) => {
                          const field = PERIOD_TO_FIELD[cell.period];
                          const val = rec[field];
                          const locked = yearClosed || closed.includes(cell.period);
                          const activeLpi = lpiCodeFromScore(val, 100);
                          return (
                            <td key={cell.period} colSpan={2} className="recovery-period-cell">
                              <div className="recovery-pair">
                                <span
                                  className={
                                    'recovery-orig ' +
                                    (cell.original !== null &&
                                    !cell.inProgress &&
                                    cell.original < liveSummary.passingScore
                                      ? 'is-risk'
                                      : '')
                                  }
                                  title={
                                    cell.inProgress
                                      ? `${cell.period} sigue en curso: todavía no tiene la nota del período`
                                      : `Nota original de ${cell.period}`
                                  }
                                >
                                  {cell.original === null
                                    ? cell.inProgress
                                      ? 'En curso'
                                      : '—'
                                    : cell.inProgress
                                      ? `${fmt.format(cell.original)}, en curso`
                                      : liveSummary.qualitativeOnly
                                        ? (lpiCodeFromScore(cell.original, 100) ?? '—')
                                        : fmt.format(cell.original)}
                                </span>
                                {liveSummary.qualitativeOnly ? (
                                  <div
                                    className="lpi-pill-group"
                                    role="group"
                                    aria-label={`Recuperación ${cell.period} de ${row.student.name}`}
                                  >
                                    {(['L', 'P', 'I'] as LpiCode[]).map((code) => {
                                      const selected = activeLpi === code;
                                      return (
                                        <button
                                          key={code}
                                          type="button"
                                          aria-pressed={selected}
                                          disabled={locked}
                                          className={`lpi-pill lpi-${code.toLowerCase()}${selected ? ' selected' : ''}`}
                                          onClick={() =>
                                            patchRow(row.student.id, {
                                              [field]: selected ? null : lpiScoreFor(code, 100),
                                            })
                                          }
                                        >
                                          {code}
                                        </button>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <input
                                    className="score-input score-input-compact"
                                    type="number"
                                    min={0}
                                    max={100}
                                    step={0.5}
                                    disabled={locked}
                                    title={
                                      locked && !yearClosed
                                        ? `${cell.period} está cerrado. Reábrelo para corregir su recuperación.`
                                        : undefined
                                    }
                                    placeholder={`R${cell.period}`}
                                    aria-label={`Recuperación ${cell.period} de ${row.student.name}`}
                                    value={val ?? ''}
                                    onChange={(e) =>
                                      patchRow(row.student.id, {
                                        [field]: parseInputNumber(e.target.value),
                                      })
                                    }
                                  />
                                )}
                              </div>
                            </td>
                          );
                        })}
                        <td>
                          {row.annualAverage === null ? (
                            <span className="pending-label">—</span>
                          ) : (
                            <div className="grade-result-cell">
                              <strong>
                                {liveSummary.qualitativeOnly
                                  ? row.finalLabel
                                  : fmt.format(finalAt('CF', row) ?? row.annualAverage)}
                              </strong>
                              <RaisedNote stage="CF" row={row} />
                              {row.annualProvisional && (
                                <small className="muted">provisional</small>
                              )}
                              {!liveSummary.qualitativeOnly &&
                                row.competencyFinals.length > 0 &&
                                (row.competencyFinals.some((item) => item.score !== null) ? (
                                  <small className="muted" title="Nota final de cada competencia">
                                    {row.competencyFinals
                                      .map(
                                        (item) =>
                                          `${item.label} ${item.score === null ? '—' : fmt.format(item.score)}`,
                                      )
                                      .join(', ')}
                                  </small>
                                ) : (
                                  <small
                                    className="muted"
                                    title="Algún período se calificó con las cuatro partes o con el cuadro directo, que no separan competencias."
                                  >
                                    promedio de los períodos
                                  </small>
                                ))}
                            </div>
                          )}
                        </td>
                        {liveSummary.hasCompletivoExtraordinario && (
                          <>
                            <td>
                              <div className="grade-result-cell">
                                <input
                                  className="score-input score-input-compact"
                                  type="number"
                                  min={0}
                                  max={100}
                                  step={0.5}
                                  disabled={yearClosed}
                                  placeholder="Ex."
                                  aria-label={`Examen completivo de ${row.student.name}`}
                                  value={rec.completivoExam ?? ''}
                                  onChange={(e) =>
                                    patchRow(row.student.id, {
                                      completivoExam: parseInputNumber(e.target.value),
                                    })
                                  }
                                />
                                {row.completivoFinal !== null && (
                                  <small className="muted">
                                    CC:{' '}
                                    <strong>
                                      {fmt.format(finalAt('CC', row) ?? row.completivoFinal)}
                                    </strong>
                                  </small>
                                )}
                                <RaisedNote stage="CC" row={row} />
                              </div>
                            </td>
                            <td>
                              <div className="grade-result-cell">
                                <input
                                  className="score-input score-input-compact"
                                  type="number"
                                  min={0}
                                  max={100}
                                  step={0.5}
                                  disabled={yearClosed}
                                  placeholder="Ex."
                                  aria-label={`Examen extraordinario de ${row.student.name}`}
                                  value={rec.extraordinarioExam ?? ''}
                                  onChange={(e) =>
                                    patchRow(row.student.id, {
                                      extraordinarioExam: parseInputNumber(e.target.value),
                                    })
                                  }
                                />
                                {row.extraordinarioFinal !== null && (
                                  <small className="muted">
                                    CE:{' '}
                                    <strong>
                                      {fmt.format(finalAt('CE', row) ?? row.extraordinarioFinal)}
                                    </strong>
                                  </small>
                                )}
                                <RaisedNote stage="CE" row={row} />
                              </div>
                            </td>
                          </>
                        )}
                        <td>
                          {row.attendancePercent === null ? (
                            <span className="muted">—</span>
                          ) : (
                            <span
                              className={
                                'pill ' +
                                (row.attendanceWarning ? 'grade-risk-pill' : 'grade-pass-pill')
                              }
                            >
                              {fmt.format(row.attendancePercent)} %
                            </span>
                          )}
                        </td>
                        <td>
                          <span
                            className={
                              'pill ' +
                              (row.status === 'promovido' ||
                              row.status === 'promovido_completivo' ||
                              row.status === 'promovido_extraordinario'
                                ? 'grade-pass-pill'
                                : row.needsAttention
                                  ? 'grade-risk-pill'
                                  : 'provisional')
                            }
                          >
                            {row.statusLabel}
                          </span>
                        </td>
                        <td>
                          <input
                            aria-label={`Observación de recuperación de ${row.student.name}`}
                            maxLength={500}
                            disabled={yearClosed}
                            placeholder="Opcional"
                            value={rec.notes}
                            onChange={(e) => patchRow(row.student.id, { notes: e.target.value })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {!visibleRows.length && (
                    <tr>
                      <td
                        colSpan={liveSummary.hasCompletivoExtraordinario ? 16 : 14}
                        className="empty-state"
                      >
                        {onlyRisk
                          ? 'No hay estudiantes en recuperación o riesgo en este curso.'
                          : 'No hay estudiantes en este curso todavía.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </section>
  );
}
