'use client';

import { useState } from 'react';
import { Download, FileCheck2, LoaderCircle } from 'lucide-react';
import type { BackupVerificationReport } from '@/lib/account-backup-bundle';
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
};

export default function HistoryPanel() {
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
                      <pre className="audit-detail">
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
      {checking && <BackupCheck close={() => setChecking(false)} />}
    </>
  );
}

const amount = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function BackupCheck({ close }: { close: () => void }) {
  const [report, setReport] = useState<BackupVerificationReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function check(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError('');
    setReport(null);
    try {
      const form = new FormData();
      form.set('file', file);
      setReport(await uploadForm<BackupVerificationReport>('/api/registro/backup-bundle', form));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const counts = report?.entityCounts;
  return (
    <Modal title="Comprobar un respaldo" close={close} busy={busy}>
      <p>
        Confirma que un .zip descargado antes está completo y no cambió. No modifica tu registro.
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
      {busy && <p role="status">Comprobando cada archivo…</p>}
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
    </Modal>
  );
}
