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

export default function HistoryPanel({
  onRestored,
  years,
  emptyYear,
}: {
  onRestored?: () => unknown;
  /** Los años escolares de la cuenta. */
  years: string[];
  /** El año abierto, si todavía no tiene cursos. */
  emptyYear: string | null;
}) {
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
          years={years}
          emptyYear={emptyYear}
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

/**
 * Un año anterior a los que ya tiene la cuenta. La copia no debe ocupar el lugar de un año por venir:
 * después no se podría abrir vacío.
 */
function freeYear(years: string[], backupYear: string) {
  if (!years.includes(backupYear)) return backupYear;
  const first = Number([...years].sort()[0]!.slice(0, 4));
  return `${first - 1}-${first}`;
}

function BackupCheck({
  years,
  emptyYear,
  close,
  onRestored,
}: {
  years: string[];
  emptyYear: string | null;
  close: () => void;
  onRestored?: () => void;
}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [report, setReport] = useState<BackupVerificationReport | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<'new-year' | 'current-empty'>('new-year');
  const [targetYear, setTargetYear] = useState('');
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
      setTargetYear(freeYear(years, verified.schoolYear ?? ''));
      setRestoreTarget(verified.schoolYear === emptyYear ? 'current-empty' : 'new-year');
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
      // La prueba usa el mismo destino: así avisa si el año ya existe, tiene cursos o pasa del límite.
      form.set(
        'mode',
        restoreTarget === 'new-year' ? 'restore-as-new-workspace' : 'restore-into-empty',
      );
      if (restoreTarget === 'new-year') form.set('targetSchoolYear', targetYear.trim());
      if (dryRun) form.set('dryRun', 'true');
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
  const restorable = report?.valid && report.restorable;
  const caveats = restoreResult && (
    <>
      {restoreResult.uncertifiedArchives > 0 && (
        <p>
          {restoreResult.uncertifiedArchives === 1
            ? '1 acta vuelve sin certificar: no se puede demostrar que la emitió el sistema.'
            : `${restoreResult.uncertifiedArchives} actas vuelven sin certificar: no se puede demostrar que las emitió el sistema.`}{' '}
          Se pueden leer y descargar igual.
        </p>
      )}
      {restoreResult.olderFormat && (
        <p>
          Este respaldo es de una versión anterior y no incluye todo, como la participación y la
          disciplina de cada día. Descarga uno nuevo cuando termines.
        </p>
      )}
      <p>
        El historial de cambios y las entregas de curso no se restauran; quedan guardados en el
        .zip.
      </p>
    </>
  );
  return (
    <Modal title="Comprobar o restaurar un respaldo" close={close} busy={busy}>
      <p>
        Elige un .zip que descargaste antes. Primero se comprueba que está completo; después puedes
        restaurarlo en un año escolar sin cursos. Nunca se escribe encima de lo que tienes.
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
      {error && !restorable && (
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
            <div>
              <p>Este archivo no es un respaldo confiable:</p>
              <ul>
                {report.issues.slice(0, 6).map((issue) => (
                  <li key={issue.code + issue.message}>{issue.message}</li>
                ))}
              </ul>
              {report.issues.length > 6 && <p>Y hay más problemas.</p>}
            </div>
          )}
        </div>
      )}

      {restorable && !restoreResult?.committed && (
        <div className="handover-form" style={{ marginTop: 12 }}>
          <fieldset className="preferences-group">
            <legend>Dónde restaurarlo</legend>
            <label className="preferences-option">
              <input
                type="radio"
                name="restore-target"
                checked={restoreTarget === 'new-year'}
                disabled={busy}
                onChange={() => setRestoreTarget('new-year')}
              />
              <span className="preferences-option-title">En otro año escolar, como copia</span>
              <small>Tus años actuales quedan como están.</small>
            </label>
            {restoreTarget === 'new-year' && (
              <label style={{ marginTop: 6 }}>
                Año escolar de la copia
                <input
                  type="text"
                  value={targetYear}
                  disabled={busy}
                  pattern="\d{4}-\d{4}"
                  onChange={(event) => setTargetYear(event.target.value)}
                />
                <small>
                  Usa un año que no tengas. Las fechas de las clases no cambian; solo es el nombre
                  con que la encontrarás.
                </small>
              </label>
            )}
            <label
              className={`preferences-option${report.schoolYear === emptyYear ? '' : ' unavailable'}`}
              style={{ marginTop: 6 }}
            >
              <input
                type="radio"
                name="restore-target"
                checked={restoreTarget === 'current-empty'}
                disabled={busy || report.schoolYear !== emptyYear}
                onChange={() => setRestoreTarget('current-empty')}
              />
              <span className="preferences-option-title">En el año escolar que tienes abierto</span>
              <small>
                {report.schoolYear === emptyYear
                  ? 'Todavía no tiene cursos. Sus períodos, escala, horario y perfil pasan a ser los del respaldo.'
                  : 'Solo cuando es el mismo año del respaldo y todavía no tiene cursos.'}
              </small>
            </label>
          </fieldset>

          {error && (
            <p role="alert" className="notice warning">
              {error}
            </p>
          )}
          {restoreResult && (
            <div role="status" className="notice success">
              <div>
                <p>
                  La prueba salió bien y no se guardó nada: se pueden restaurar{' '}
                  {amount(restoreResult.inserted.courses, 'curso', 'cursos')} y{' '}
                  {amount(restoreResult.inserted.students, 'estudiante', 'estudiantes')}.
                </p>
                {caveats}
              </div>
            </div>
          )}
          <div className="cycle-actions" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="button secondary compact"
              disabled={busy}
              onClick={() => void runRestore(true)}
            >
              <ShieldCheck size={15} aria-hidden="true" /> Probar sin guardar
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

      {restoreResult?.committed && (
        <div role="status" className="notice success" style={{ marginTop: 12 }}>
          <div>
            <p>
              Respaldo restaurado en <strong>{restoreResult.schoolYear}</strong>:{' '}
              {amount(restoreResult.inserted.courses, 'curso', 'cursos')},{' '}
              {amount(restoreResult.inserted.students, 'estudiante', 'estudiantes')},{' '}
              {amount(restoreResult.inserted.grades, 'nota', 'notas')} y{' '}
              {amount(restoreResult.inserted.closingArchives, 'acta', 'actas')}.
            </p>
            {caveats}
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
          </div>
        </div>
      )}
    </Modal>
  );
}
