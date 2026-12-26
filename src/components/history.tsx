'use client';

import { useState } from 'react';
import { Download, FileCheck2, LoaderCircle, RotateCcw, ShieldCheck } from 'lucide-react';
import type { BackupVerificationReport } from '@/lib/account-backup-bundle';
import type { RestoreBackupResult } from '@/lib/backup-restore';
import { errorText, uploadForm, useRemote, yearUrl } from '@/lib/client';
import type { AuditEntry } from '@/lib/model';
import Modal from './modal';

const OPERATIONS: Record<string, string> = {
  attendance: 'Asistencia y conducta',
  grades: 'Calificaciones',
  activity: 'Actividad',
  roster: 'Lista de estudiantes',
  'student-followup.created': 'Anotación de seguimiento',
  'student-followup.updated': 'Anotación de seguimiento editada',
  'student-followup.deleted': 'Anotación de seguimiento eliminada',
  'course.recoveries.saved': 'Recuperación y completivos',
  'student.final-grade.decided': 'Decisión sobre una nota final',
  'course.academic-configuration-updated': 'Datos del curso',
  'attendance.saved': 'Asistencia',
  'daily-assessment.saved': 'Valoración diaria',
  'grades.saved': 'Calificaciones',
  'course.handover.created': 'Entrega de curso emitida',
  'course.handover.cancelled': 'Entrega de curso cancelada',
  'course.handover.delivered': 'Curso entregado a otro docente',
  'course.received': 'Curso recibido de otro docente',
  'course.own-rules': 'Reglas propias en un curso recibido',
  'workspace.backup.restored': 'Respaldo completo restaurado',
};

export default function HistoryPanel({ onRestored }: { onRestored?: () => unknown } = {}) {
  const remote = useRemote<AuditEntry[]>('audit');
  const [checking, setChecking] = useState(false);
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Trazabilidad</p>
          <h1>Historial y respaldo</h1>
          <p className="muted">
            Consulta las operaciones confirmadas y conserva una copia de los datos.
          </p>
        </div>
        <div className="toolbar">
          <button type="button" className="button secondary" onClick={() => setChecking(true)}>
            <FileCheck2 size={18} aria-hidden="true" /> Comprobar un respaldo
          </button>
          <a className="button primary" href={yearUrl('/api/registro/backup-bundle')} download>
            <Download size={18} aria-hidden="true" /> Descargar respaldo
          </a>
        </div>
      </div>
      <section className="panel">
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Operación</th>
                <th>Fecha y hora</th>
                <th>Comprobante</th>
                <th>Detalle</th>
              </tr>
            </thead>
            <tbody>
              {remote.data?.map((entry) => (
                <tr key={entry.id}>
                  <td>
                    <span className="pill">{OPERATIONS[entry.operation] ?? entry.operation}</span>
                  </td>
                  <td>{new Date(entry.createdAt).toLocaleString('es-DO')}</td>
                  <td className="mono">{entry.id.slice(0, 8)}</td>
                  <td>
                    <details>
                      <summary>Ver cambio</summary>
                      <pre
                        className="audit-detail"
                        tabIndex={0}
                        role="region"
                        aria-label="Detalle del cambio"
                      >
                        {JSON.stringify({ antes: entry.before, despues: entry.after }, null, 2)}
                      </pre>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {remote.loading ? (
          <div className="loading-state">
            <LoaderCircle className="spin" /> Cargando historial…
          </div>
        ) : remote.error ? (
          <div className="notice warning">{remote.error}</div>
        ) : (
          !remote.data?.length && (
            <div className="empty-state">
              Las operaciones aparecerán aquí después del primer guardado.
            </div>
          )
        )}
      </section>
      {checking && (
        <BackupCheck
          close={() => setChecking(false)}
          onRestored={() => {
            remote.reload();
            void onRestored?.();
          }}
        />
      )}
    </>
  );
}

const amount = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function nextSuggestedYear(baseYear: string | null | undefined): string {
  const start = Number((baseYear ?? '2026-2027').slice(0, 4));
  const next = Number.isFinite(start) ? start + 1 : 2027;
  return `${next}-${next + 1}`;
}

function BackupCheck({
  close,
  onRestored,
}: {
  close: () => void;
  onRestored?: () => void;
}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [report, setReport] = useState<BackupVerificationReport | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<'new-year' | 'current-empty'>('new-year');
  const [targetYear, setTargetYear] = useState('2027-2028');
  const [restoreResult, setRestoreResult] = useState<RestoreBackupResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function check(file: File | undefined) {
    if (!file) return;
    setSelectedFile(file);
    setBusy(true);
    setError('');
    setReport(null);
    setRestoreResult(null);
    try {
      const form = new FormData();
      form.set('file', file);
      const verified = await uploadForm<BackupVerificationReport>(
        '/api/registro/backup-bundle',
        form,
      );
      setReport(verified);
      setTargetYear(nextSuggestedYear(verified.schoolYear));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runRestore(dryRun: boolean) {
    if (!selectedFile) return;
    setBusy(true);
    setError('');
    setRestoreResult(null);
    try {
      const form = new FormData();
      form.set('file', selectedFile);
      const mode = dryRun
        ? 'sql-dry-run'
        : restoreTarget === 'new-year'
          ? 'restore-as-new-workspace'
          : 'restore-into-empty';
      form.set('mode', mode);
      if (!dryRun && restoreTarget === 'new-year') {
        form.set('targetSchoolYear', targetYear.trim());
      }
      const result = await uploadForm<RestoreBackupResult>('/api/registro/backup-restore', form);
      setRestoreResult(result);
      if (result.committed) {
        onRestored?.();
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function openSchoolYear(schoolYear: string) {
    const url = new URL(window.location.href);
    url.search = '';
    url.searchParams.set('schoolYear', schoolYear);
    window.location.assign(url);
  }

  const counts = report?.entityCounts;
  return (
    <Modal title="Comprobar o restaurar un respaldo" close={close} busy={busy}>
      <p>
        Confirma primero que un .zip descargado está íntegro. Si supera la verificación, puedes
        simular la carga en seco o restaurarlo sin sobrescribir cursos existentes.
      </p>
      <label className="handover-form">
        Archivo .zip del respaldo
        <input
          type="file"
          accept=".zip,application/zip"
          disabled={busy}
          onChange={(event) => void check(event.target.files?.[0])}
        />
      </label>
      {busy && <p role="status">Procesando paquete de respaldo…</p>}
      {error && (
        <p role="alert" className="notice warning">
          {error}
        </p>
      )}
      {report && (
        <div role="status" className={`notice ${report.valid ? 'success' : 'warning'}`}>
          {report.valid ? (
            <p>
              El respaldo de {report.schoolYear!.replace('-', '–')} está completo:{' '}
              {amount(counts!.courses, 'curso', 'cursos')},{' '}
              {amount(counts!.students, 'estudiante', 'estudiantes')},{' '}
              {amount(counts!.grades, 'nota', 'notas')},{' '}
              {amount(counts!.attendance, 'marca de asistencia', 'marcas de asistencia')} y{' '}
              {amount(counts!.closingArchives, 'acta', 'actas')}.
            </p>
          ) : (
            <>
              <p>Este archivo no es un respaldo confiable:</p>
              <ul>
                {report.issues.slice(0, 6).map((issue) => (
                  <li key={issue.code + issue.message}>{issue.message}</li>
                ))}
              </ul>
              {report.issues.length > 6 && <p>y {report.issues.length - 6} más.</p>}
            </>
          )}
        </div>
      )}

      {report?.valid && report.restorable && (
        <div className="handover-form" style={{ marginTop: 12 }}>
          <fieldset className="preferences-group">
            <legend>Destino de restauración</legend>
            <label className="preferences-option">
              <input
                type="radio"
                name="restore-target"
                checked={restoreTarget === 'new-year'}
                disabled={busy}
                onChange={() => setRestoreTarget('new-year')}
              />
              <span className="preferences-option-title">
                Restaurar como nuevo año escolar aislado
              </span>
              <small>No modifica tus años actuales y remapea todos los identificadores.</small>
            </label>
            {restoreTarget === 'new-year' && (
              <label style={{ marginTop: 6 }}>
                Año escolar destino (YYYY-YYYY)
                <input
                  type="text"
                  value={targetYear}
                  disabled={busy}
                  pattern="\d{4}-\d{4}"
                  onChange={(event) => setTargetYear(event.target.value)}
                />
              </label>
            )}
            <label className="preferences-option" style={{ marginTop: 6 }}>
              <input
                type="radio"
                name="restore-target"
                checked={restoreTarget === 'current-empty'}
                disabled={busy}
                onChange={() => setRestoreTarget('current-empty')}
              />
              <span className="preferences-option-title">
                Restaurar en el año escolar actual (solo si está vacío)
              </span>
              <small>Si ya tienes cursos creados en este año, se bloqueará para protegerlos.</small>
            </label>
          </fieldset>

          <div className="cycle-actions" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="button secondary compact"
              disabled={busy}
              onClick={() => void runRestore(true)}
            >
              <ShieldCheck size={15} aria-hidden="true" /> Simular SQL en seco (0 cambios)
            </button>
            <button
              type="button"
              className="button primary compact"
              disabled={busy}
              onClick={() => void runRestore(false)}
            >
              <RotateCcw size={15} aria-hidden="true" /> Restaurar respaldo
            </button>
          </div>
        </div>
      )}

      {restoreResult && (
        <div role="status" className="notice success" style={{ marginTop: 12 }}>
          {restoreResult.committed ? (
            <>
              <p>
                Respaldo restaurado en <strong>{restoreResult.schoolYear}</strong>:{' '}
                {amount(restoreResult.inserted.courses, 'curso', 'cursos')},{' '}
                {amount(restoreResult.inserted.students, 'estudiante', 'estudiantes')},{' '}
                {amount(restoreResult.inserted.grades, 'nota', 'notas')} y{' '}
                {amount(restoreResult.inserted.closingArchives, 'acta', 'actas')}.
              </p>
              {restoreResult.mode === 'restore-as-new-workspace' && (
                <button
                  type="button"
                  className="button secondary compact"
                  style={{ marginTop: 8 }}
                  onClick={() => openSchoolYear(restoreResult.schoolYear)}
                >
                  Abrir año escolar {restoreResult.schoolYear}
                </button>
              )}
            </>
          ) : (
            <p>
              Simulación SQL transaccional superada con éxito (SAVEPOINT revertido, 0 filas
              escritas): se validaron {amount(restoreResult.inserted.courses, 'curso', 'cursos')},{' '}
              {amount(restoreResult.inserted.students, 'estudiante', 'estudiantes')} y todas las
              restricciones de PostgreSQL.
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
