'use client';

import { useId, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  FileSpreadsheet,
  LoaderCircle,
  Upload,
} from 'lucide-react';
import { ApiError, errorText, uploadForm, yearUrl } from '@/lib/client';
import type { GradebookImportApplyResult, GradebookImportPreview } from '@/lib/gradebook-import';
import type { Course } from '@/lib/model';
import { plural } from '@/lib/plural';

const RECOVERY_LABELS: Record<string, string> = {
  rp1: 'RP1',
  rp2: 'RP2',
  rp3: 'RP3',
  rp4: 'RP4',
  completivoExam: 'Ex. Completivo',
  extraordinarioExam: 'Ex. Extraordinario',
};

const VISIBLE_CHANGES = 40;
const VISIBLE_ISSUES = 10;

export function GradebookWorkbookImportPanel({
  course,
  onChange,
}: {
  course: Course;
  onChange: () => void;
}) {
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [allowClear, setAllowClear] = useState(false);
  const [preview, setPreview] = useState<GradebookImportPreview | null>(null);
  const [applied, setApplied] = useState<GradebookImportApplyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);

  async function runPreview(nextFile: File | null, nextAllowClear: boolean) {
    if (!nextFile) return;
    if (nextFile.size > 25 * 1024 * 1024) {
      setError('El libro Excel supera el límite de 25 MB.');
      return;
    }
    setBusy(true);
    setError('');
    setApplied(null);
    try {
      const form = new FormData();
      form.set('file', nextFile);
      form.set('courseId', course.id);
      form.set('mode', 'preview');
      if (nextAllowClear) form.set('allowClear', 'true');
      const data = await uploadForm<GradebookImportPreview>('/api/registro/gradebook-import', form);
      setPreview(data);
    } catch (cause) {
      setPreview(null);
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirmImport() {
    if (!file || !preview?.canApply) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('courseId', course.id);
      form.set('mode', 'import');
      // Solo se guarda lo que está en pantalla: si el registro cambió, el servidor pide revisar otra vez.
      form.set('previewHash', preview.previewHash);
      if (allowClear) form.set('allowClear', 'true');
      const res = await uploadForm<GradebookImportApplyResult>(
        '/api/registro/gradebook-import',
        form,
      );
      setApplied(res);
      setPreview(res.preview);
      onChange();
    } catch (cause) {
      const stale = cause instanceof ApiError && cause.code === 'IMPORT_PREVIEW_STALE';
      if (stale) await runPreview(file, allowClear);
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const downloadHref = yearUrl(
    `/api/registro/gradebook-workbook?${new URLSearchParams({ courseId: course.id })}`,
  );
  const totalChanges = (preview?.gradeChanges.length ?? 0) + (preview?.recoveryChanges.length ?? 0);
  const kinds = preview
    ? [
        preview.summary.addedGrades > 0 && plural(preview.summary.addedGrades, 'nueva'),
        preview.summary.updatedGrades > 0 && plural(preview.summary.updatedGrades, 'actualizada'),
        preview.summary.clearedGrades > 0 && plural(preview.summary.clearedGrades, 'borrada'),
        preview.summary.recoveryChanges > 0 &&
          plural(preview.summary.recoveryChanges, 'recuperación', 'recuperaciones'),
      ].filter(Boolean)
    : [];
  const changes = [
    ...(preview?.gradeChanges ?? []).map((diff) => ({
      key: `${diff.activityId}-${diff.studentId}`,
      student: `${diff.studentNumber}. ${diff.studentName}`,
      field: `${diff.period} · ${diff.activityTitle} (${diff.maxPoints}p)`,
      before: diff.previousScore ?? 'Pend.',
      after: diff.nextScore ?? 'Vacío',
    })),
    ...(preview?.recoveryChanges ?? []).map((diff) => ({
      key: `rec-${diff.studentId}-${diff.field}`,
      student: `${diff.studentNumber}. ${diff.studentName}`,
      field: `Sábana anual · ${RECOVERY_LABELS[diff.field] ?? diff.field}`,
      before: diff.previousValue ?? '—',
      after: diff.nextValue ?? 'Vacío',
    })),
  ];

  return (
    <div>
      <div className="cycle-row" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h3>
            <FileSpreadsheet size={18} aria-hidden="true" /> Libro de {course.code} — {course.name}
          </h3>
          <p className="muted">
            Descarga el libro del curso, edita notas o recuperaciones en Excel y vuelve a subirlo
            para comparar celda por celda antes de guardar.
          </p>
        </div>
        <a className="button secondary compact" href={downloadHref} download>
          <Download size={15} aria-hidden="true" /> Descargar libro actual (.xlsx)
        </a>
      </div>

      <div className="handover-form" style={{ marginTop: 14 }}>
        <label htmlFor={fileId}>
          Archivo Excel editado (.xlsx)
          <input
            id={fileId}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={busy}
            onChange={(event) => {
              const chosen = event.target.files?.[0] ?? null;
              setFile(chosen);
              setPreview(null);
              setApplied(null);
              if (chosen) void runPreview(chosen, allowClear);
            }}
          />
        </label>

        <label className="checkbox-inline" style={{ marginTop: 8 }}>
          <input
            type="checkbox"
            checked={allowClear}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.checked;
              setAllowClear(next);
              if (file) void runPreview(file, next);
            }}
          />
          <span>Permitir que una celda vacía borre una calificación ya registrada</span>
        </label>
      </div>

      {busy && (
        <p role="status" className="muted" style={{ marginTop: 12 }}>
          <LoaderCircle size={15} className="spin" aria-hidden="true" /> Analizando celdas del libro
          Excel…
        </p>
      )}

      {error && (
        <p role="alert" className="notice warning" style={{ marginTop: 12 }}>
          {error}
        </p>
      )}

      {applied && (
        <div role="status" className="notice success" style={{ marginTop: 12 }}>
          <Check size={16} aria-hidden="true" /> Guardado:{' '}
          {[
            applied.appliedGradeCells > 0 &&
              `${plural(applied.appliedGradeCells, 'calificación', 'calificaciones')} en ${plural(applied.appliedActivities, 'actividad', 'actividades')}`,
            applied.appliedRecoveryStudents > 0 &&
              `recuperaciones de ${plural(applied.appliedRecoveryStudents, 'estudiante')}`,
          ]
            .filter(Boolean)
            .join(' y ')}
          .
        </div>
      )}

      {preview && !applied && (
        <div style={{ marginTop: 14 }}>
          <div
            role="status"
            className={`notice ${preview.summary.blockedIssues > 0 ? 'warning' : 'success'}`}
          >
            <p>
              Estudiantes reconocidos: <strong>{preview.summary.matchedStudents}</strong> ·
              Actividades comparadas: <strong>{preview.summary.activitiesMatched}</strong> · Cambios
              detectados: <strong>{totalChanges}</strong>
              {kinds.length > 0 && ` (${kinds.join(', ')})`}.
            </p>
            {preview.summary.blockedIssues === 0 && totalChanges === 0 && (
              <p>
                El archivo coincide con las calificaciones actuales; no hay cambios por aplicar.
              </p>
            )}
          </div>

          {preview.issues.length > 0 && (
            <div className="notice warning" style={{ marginTop: 10 }}>
              <p>
                <AlertTriangle size={15} aria-hidden="true" />{' '}
                {plural(preview.issues.length, 'observación detectada', 'observaciones detectadas')}
                :
              </p>
              <ul>
                {preview.issues.slice(0, showAll ? undefined : VISIBLE_ISSUES).map((issue, idx) => (
                  <li key={`${issue.sheet}-${issue.row}-${issue.column}-${idx}`}>
                    <strong>
                      [{issue.severity === 'blocked' ? 'Bloqueo' : 'Aviso'} · {issue.sheet} fila{' '}
                      {issue.row}]
                    </strong>{' '}
                    {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {changes.length > 0 && (
            <div
              className="table-wrap"
              style={{ marginTop: 12 }}
              role="region"
              aria-label="Cambios del libro"
              tabIndex={0}
            >
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Estudiante</th>
                    <th>Período / Campo</th>
                    <th>Anterior</th>
                    <th>Nuevo</th>
                  </tr>
                </thead>
                <tbody>
                  {changes.slice(0, showAll ? undefined : VISIBLE_CHANGES).map((change) => (
                    <tr key={change.key}>
                      <td>{change.student}</td>
                      <td>{change.field}</td>
                      <td>{change.before}</td>
                      <td>
                        <strong>{change.after}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(changes.length > VISIBLE_CHANGES || preview.issues.length > VISIBLE_ISSUES) && (
            <button
              type="button"
              className="button secondary compact"
              style={{ marginTop: 10 }}
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
            >
              {showAll
                ? 'Ver menos'
                : `Ver todo: ${[
                    plural(changes.length, 'cambio'),
                    ...(preview.issues.length
                      ? [plural(preview.issues.length, 'observación', 'observaciones')]
                      : []),
                  ].join(' y ')}`}
            </button>
          )}

          {preview.canApply && (
            <div className="cycle-actions" style={{ marginTop: 14 }}>
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={() => void confirmImport()}
              >
                <Upload size={16} aria-hidden="true" /> Guardar{' '}
                {plural(totalChanges, 'cambio verificado', 'cambios verificados')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
