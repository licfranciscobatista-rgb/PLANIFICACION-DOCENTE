'use client';
import { useState } from 'react';
import { Archive, CalendarDays, Download, FileCheck2, FileText } from 'lucide-react';
import { apiGet, apiPost, errorText, useRemote, yearUrl } from '@/lib/client';
import type {
  Course,
  ClosingMetadata,
  CourseClosingArchive as Doc,
  DocumentVerification,
} from '@/lib/model';
import type { NearPassingStudent } from '@/lib/recovery';
import DocumentVerifier from './document-verifier';
import Modal from './modal';
import NearPassingPanel from './near-passing';
import { plural } from '@/lib/plural';

type Review = {
  document: Doc;
  active: number;
  pending: number;
  previewHash: string;
  warnings: string[];
  nearPassing: NearPassingStudent[];
};
const VISIBLE_WARNINGS = 6;
type Impact = {
  counts: Record<string, number>;
  hasData: boolean;
  blocked: string;
  backupId: string | null;
};
const stamp = (a: ClosingMetadata) =>
  new Date(a.closedAt).toLocaleString('es-DO', { timeZone: 'America/Santo_Domingo' });
const title = (a: ClosingMetadata) =>
  a.courseCode +
  ' · ' +
  (a.archiveType === 'backup'
    ? 'Respaldo preventivo'
    : a.archiveType === 'handover'
      ? 'Entrega parcial'
      : a.period) +
  ' · v' +
  a.version;
/** Volvió de un respaldo sin poder demostrar que la emitió el sistema. */
const restored = (a: ClosingMetadata) => a.integritySignature?.startsWith('restored:');
const nameOf = (a: ClosingMetadata) =>
  [a.schoolYear, a.courseCode, a.period, 'v' + a.version, a.id]
    .join('-')
    .replace(/[^A-Za-z0-9._-]/g, '_');
const download = (blob: Blob, name: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
export function YearPicker({ year, years }: { year: string; years: string[] }) {
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const options = years.length ? years : [year],
    last = Number([...options].sort().at(-1)?.slice(0, 4)),
    next = last + 1 + '-' + (last + 2);
  function go(value: string) {
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('schoolYear', value);
    location.assign(url);
  }
  async function start() {
    try {
      setBusy(true);
      await apiPost('start-school-year', next);
      go(next);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <div className="cycle-row panel">
      <label>
        <CalendarDays size={16} /> Año escolar{' '}
        <select value={year} onChange={(e) => go(e.target.value)}>
          {options.map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
      </label>
      <button type="button" className="button secondary compact" onClick={() => setConfirm(true)}>
        Iniciar otro año
      </button>
      {confirm && (
        <Modal title={'Nuevo año escolar ' + next} close={() => setConfirm(false)} busy={busy}>
          <p>
            Se abrirá un registro vacío con tu perfil docente y las horas de los bloques. Podrás
            repetir los códigos de tus cursos. Los años anteriores seguirán disponibles, con sus
            notas y horarios intactos.
          </p>
          <p>El calendario inicial es provisional. Revisa las fechas antes de registrar clases.</p>
          {error && <p role="alert">{error}</p>}
          <button className="button primary" disabled={busy} onClick={start}>
            Crear {next}
          </button>
        </Modal>
      )}
    </div>
  );
}
function Verified({ doc }: { doc: Doc }) {
  return (
    <>
      <p>
        {stamp(doc)} · {doc.schoolYear} · {plural(doc.studentCount, 'estudiante')}
      </p>
      <div className="cycle-row">
        <button
          className="button secondary compact"
          onClick={() =>
            download(
              new Blob([doc.markdownContent], { type: 'text/markdown;charset=utf-8' }),
              nameOf(doc) + '.md',
            )
          }
        >
          <Download size={15} /> Descargar .md
        </button>
        <a
          className="button secondary compact"
          href={yearUrl(`/api/registro/closing-pdf?${new URLSearchParams({ archiveId: doc.id })}`)}
          download
        >
          <Download size={15} /> PDF para firmar
        </a>
      </div>
      <pre className="cycle-text" tabIndex={0} role="region" aria-label="Texto del acta">
        {doc.markdownContent}
      </pre>
      <p className="cycle-hash">
        {restored(doc) ? 'Restaurada de un respaldo, sin certificar' : 'SHA-256 verificado'} ·{' '}
        {doc.sha256}
        {doc.integritySignature?.startsWith('hmac:') ? ' · HMAC verificado' : ''}
      </p>
    </>
  );
}
/** Abre un acta por su identificador, ya comprobada por el servidor. */
export function DocumentDialog({ id, close }: { id: string; close: () => void }) {
  const { data, error } = useRemote<Doc>('closing-document', { id });
  return (
    <Modal title={data ? title(data) : 'Acta'} close={close}>
      {data ? <Verified doc={data} /> : <p role="status">{error || 'Abriendo el acta…'}</p>}
    </Modal>
  );
}
export function DocumentList({ entries, year }: { entries: ClosingMetadata[]; year: string }) {
  const [doc, setDoc] = useState<Doc | null>(null),
    [verifying, setVerifying] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function open(id?: string) {
    setError('');
    setBusy(true);
    try {
      if (id) {
        setDoc(await apiGet<Doc>('closing-document', { id }));
        return;
      }
      const Zip = (await import('jszip')).default,
        zip = new Zip();
      const docs = await apiGet<Doc[]>('closing-documents');
      for (const d of docs) {
        const base = nameOf(d);
        zip.file(base + '.md', d.markdownContent);
        zip.file(base + '.sha256', d.sha256 + '  ' + base + '.md\n');
        zip.file(base + '.json', JSON.stringify({ ...d, markdownContent: undefined }, null, 2));
      }
      download(
        await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }),
        'actas-' + year + '.zip',
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel cycle-list">
      <div className="cycle-row">
        <h2>Actas y respaldos · {year}</h2>
        <div className="cycle-actions">
          <button
            type="button"
            className="button secondary compact"
            onClick={() => setVerifying(true)}
          >
            <FileCheck2 size={15} /> Verificar un acta
          </button>
          {entries.length > 0 && (
            <button disabled={busy} className="button secondary compact" onClick={() => open()}>
              <Download size={15} /> Descargar año (.zip)
            </button>
          )}
        </div>
      </div>
      <p>
        {entries.length
          ? 'Solo lectura. Conserva los archivos en un lugar privado. Los respaldos preventivos pueden incluir notas pendientes.'
          : 'Las actas aparecen aquí al cerrar un período o el año.'}
      </p>
      {error && <p role="alert">{error}</p>}
      {entries.map((a) => (
        <div className="cycle-row" key={a.id}>
          <div>
            <strong>
              {title(a)} {a.archiveType === 'legacy' ? '· Histórico' : ''}
              {restored(a) ? ' · Restaurada, sin certificar' : ''}
            </strong>
            <br />
            <small>
              {a.courseName} · {stamp(a)}
            </small>
          </div>
          <button disabled={busy} className="button secondary compact" onClick={() => open(a.id)}>
            Verificar y abrir
          </button>
        </div>
      ))}
      {doc && (
        <Modal title={title(doc)} busy={false} close={() => setDoc(null)}>
          <Verified doc={doc} />
        </Modal>
      )}
      {verifying && (
        <Modal title="Verificar un acta" busy={false} close={() => setVerifying(false)}>
          <p>
            Comprueba si un archivo .md es igual al que emitió el sistema, aunque sea de otro año
            escolar.
          </p>
          <DocumentVerifier
            verify={(content) => apiPost<DocumentVerification>('verify-document', { content })}
          />
        </Modal>
      )}
    </section>
  );
}
type Mode = 'close' | 'archive' | 'delete' | 'backup';
export function LifecycleActions({
  course,
  activePeriod,
  reload,
  entries,
  simpleMode = false,
}: {
  course: Course;
  activePeriod: string;
  reload?: () => void;
  entries: ClosingMetadata[];
  simpleMode?: boolean;
}) {
  const [mode, setMode] = useState<Mode | null>(null),
    [period, setPeriod] = useState(simpleMode ? 'ANUAL' : activePeriod),
    [reason, setReason] = useState(''),
    [freeClose, setFreeClose] = useState(true),
    [archiveAfterClose, setArchiveAfterClose] = useState(simpleMode),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [code, setCode] = useState(''),
    [review, setReview] = useState<Review | null>(null),
    [impact, setImpact] = useState<Impact | null>(null),
    [doc, setDoc] = useState<Doc | null>(null);
  const courseId = course.id,
    closed = course.closedPeriods ?? [],
    locked = closed.includes(period),
    reissue = entries.some((a) => a.courseId === courseId && a.period === period);
  const payload = { courseId, period, reason, freeClose, archiveAfterClose };
  const verbs = {
    close: 'Cierre académico',
    archive: course.archived ? 'Restaurar curso' : 'Archivar curso',
    delete: 'Eliminar definitivamente',
    backup: 'Respaldo preventivo',
  };
  async function run(fn: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function show(m: Mode) {
    setError('');
    setReview(null);
    setReason('');
    setImpact(null);
    setCode('');
    setDoc(null);
    setMode(m);
    if (m === 'delete')
      void run(async () => setImpact(await apiGet<Impact>('deletion-info', { courseId })));
    if (m === 'backup') void run(openBackup);
  }
  const preview = async () => setReview(await apiPost<Review>('preview-closing', payload));
  async function openBackup() {
    const a = await apiPost<Doc>('generate-closing-archive', { courseId, period: 'RESPALDO' });
    setDoc(await apiGet<Doc>('closing-document', { id: a.id }));
  }
  function dismiss() {
    setMode(null);
    // Reloading replaces the course list, so wait until the user has read the document.
    if (doc) reload?.();
  }
  function submit(action: string, input: unknown) {
    void run(async () => {
      await apiPost(action, input);
      setMode(null);
      reload?.();
    });
  }
  return (
    <div className="course-lifecycle-actions">
      {!simpleMode && !!closed.length && <small>En solo lectura · {closed.join(', ')}</small>}
      <button
        type="button"
        className="button secondary compact"
        onClick={() => show(course.archived ? 'backup' : 'close')}
      >
        <FileText size={14} />
        {course.archived
          ? 'Ver o generar respaldo'
          : simpleMode
            ? 'Culminar curso'
            : 'Cerrar período'}
      </button>
      {!simpleMode && (
        <>
          <button
            type="button"
            className="button secondary compact"
            onClick={() => show('archive')}
          >
            <Archive size={14} />
            {course.archived ? 'Restaurar' : 'Archivar'}
          </button>
          <button
            type="button"
            className="button danger-ghost compact"
            onClick={() => show('delete')}
          >
            Eliminar
          </button>
        </>
      )}
      {mode && (
        <Modal title={verbs[mode] + ' · ' + course.code} busy={busy} close={dismiss}>
          <p>
            {course.name} · {course.schoolYear}
          </p>
          {mode === 'archive' && (
            <>
              <p>
                {course.archived
                  ? 'Volverá a la lista diaria. Los períodos cerrados seguirán protegidos.'
                  : 'El curso se ocultará de la lista diaria y quedará en solo lectura. Podrás restaurarlo. Esta operación conserva los datos y deja los períodos tal como están.'}
              </p>
              <button
                className="button primary"
                disabled={busy}
                onClick={() => submit('archive-course', { courseId, archived: !course.archived })}
              >
                {verbs.archive}
              </button>
            </>
          )}
          {mode === 'close' && (
            <>
              <label>
                Período
                <select
                  value={period}
                  disabled={busy}
                  onChange={(e) => {
                    setPeriod(e.target.value);
                    setReason('');
                    setReview(null);
                    setError('');
                  }}
                >
                  {['P1', 'P2', 'P3', 'P4', 'ANUAL'].map((p) => (
                    <option key={p} value={p}>
                      {p === 'ANUAL' ? 'Año completo' : p}
                      {closed.includes(p) ? ' · Cerrado' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {closed.includes('ANUAL') && period !== 'ANUAL' ? (
                <p>Reabre el año completo para rectificar este período.</p>
              ) : (
                <>
                  <p>
                    {locked
                      ? 'Al reabrir podrás corregir el registro. Se conservará el acta anterior.'
                      : period === 'ANUAL'
                        ? 'Al cerrar se bloquearán los cambios académicos de todo el curso.'
                        : 'Se bloquearán las notas y asistencias del período. Los demás períodos permanecerán disponibles.'}
                  </p>
                  {(locked || reissue) && (
                    <label>
                      Motivo de la rectificación (mínimo 5 caracteres)
                      <input
                        value={reason}
                        maxLength={300}
                        disabled={busy}
                        onChange={(e) => {
                          setReason(e.target.value);
                          setReview(null);
                        }}
                      />
                    </label>
                  )}
                  {locked ? (
                    <button
                      className="button primary"
                      disabled={busy || reason.trim().length < 5}
                      onClick={() => submit('reopen-period', payload)}
                    >
                      Reabrir {period}
                    </button>
                  ) : (
                    <button
                      className="button secondary"
                      disabled={busy || (reissue && reason.trim().length < 5)}
                      onClick={() => {
                        setReview(null);
                        void run(preview);
                      }}
                    >
                      Revisar antes de cerrar
                    </button>
                  )}
                  {!locked && (
                    <div className="cycle-options">
                      <label className="checkbox-inline">
                        <input
                          type="checkbox"
                          checked={freeClose}
                          onChange={(e) => setFreeClose(e.target.checked)}
                        />
                        <span>
                          Cierre libre (permitir cerrar aunque falten actividades, clases o notas)
                        </span>
                      </label>
                      <label className="checkbox-inline">
                        <input
                          type="checkbox"
                          checked={archiveAfterClose}
                          onChange={(e) => setArchiveAfterClose(e.target.checked)}
                        />
                        <span>Archivar el curso en solo lectura al finalizar</span>
                      </label>
                    </div>
                  )}
                  {review && (
                    <>
                      <p role="status">
                        {plural(review.active, 'estudiante activo', 'estudiantes activos')} ·{' '}
                        {review.pending} con notas pendientes
                      </p>
                      {review.warnings.length > 0 && (
                        <div className="notice warning">
                          <p>Conviene revisar antes de cerrar. No impide el cierre:</p>
                          <ul>
                            {review.warnings.slice(0, VISIBLE_WARNINGS).map((warning) => (
                              <li key={warning}>{warning}</li>
                            ))}
                          </ul>
                          {review.warnings.length > VISIBLE_WARNINGS && (
                            <p>y {review.warnings.length - VISIBLE_WARNINGS} más.</p>
                          )}
                        </div>
                      )}
                      {/* La decisión cambia el acta: se vuelve a preparar para confirmar la correcta. */}
                      <NearPassingPanel
                        students={review.nearPassing}
                        onDecided={() => run(preview)}
                      />
                      <pre
                        className="cycle-text"
                        tabIndex={0}
                        role="region"
                        aria-label="Texto del acta"
                      >
                        {review.document.markdownContent}
                      </pre>
                      {(review.pending > 0 || !review.active) && !freeClose ? (
                        <p>
                          Completa la matrícula y las notas antes de cerrar, o activa «Cierre
                          libre».
                        </p>
                      ) : (
                        <button
                          type="button"
                          className="button primary"
                          disabled={busy}
                          onClick={() =>
                            submit('generate-closing-archive', {
                              ...payload,
                              previewHash: review.previewHash,
                            })
                          }
                        >
                          Confirmar cierre de {period} y emitir acta
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
          {doc && <Verified doc={doc} />}
          {mode === 'delete' && impact && (
            <>
              <p>
                Se eliminará el curso de forma irreversible. Las actas y los respaldos se
                conservarán. El respaldo resume los resultados y no permite restaurar el curso.
              </p>
              <ul>
                {Object.entries(impact.counts)
                  .filter(([, n]) => n > 0)
                  .map(([key, n]) => (
                    <li key={key}>
                      {n} {key}
                    </li>
                  ))}
              </ul>
              {impact.blocked ? (
                <p role="status">{impact.blocked}</p>
              ) : impact.hasData && !doc ? (
                <>
                  <p>Verifica el respaldo actual antes de continuar.</p>
                  <button
                    disabled={busy}
                    className="button secondary"
                    onClick={() => void run(openBackup)}
                  >
                    Revisar respaldo
                  </button>
                </>
              ) : (
                <>
                  <label>
                    Escribe {course.code} para confirmar
                    <input
                      autoComplete="off"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                    />
                  </label>
                  <button
                    className="button danger"
                    disabled={busy || code.trim() !== course.code}
                    onClick={() =>
                      submit('delete-course', { courseId, confirmCode: code, backupId: doc?.id })
                    }
                  >
                    Eliminar definitivamente
                  </button>
                </>
              )}
            </>
          )}
          {busy && <p role="status">Procesando…</p>}
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
    </div>
  );
}
