'use client';

import { useState, type FormEvent } from 'react';
import { ArrowRightLeft, Check, Copy, Download, FileText, Inbox, LoaderCircle } from 'lucide-react';
import { useOutbox } from '@/lib/capture-queue';
import { apiPost, errorText, formatDate, yearUrl } from '@/lib/client';
import type { Course, CourseHandovers, HandoverCreated, HandoverPreview } from '@/lib/model';
import { DocumentDialog } from './course-lifecycle';
import Modal from './modal';

type Outgoing = CourseHandovers['outgoing'][number];
type Received = CourseHandovers['received'][number];

/** Entregas hechas y recibidas, y los dos caminos para empezar una. */
export default function CourseHandoverPanel({
  courses,
  handovers,
  onChange,
}: {
  courses: Course[];
  handovers: CourseHandovers | undefined;
  onChange: () => Promise<void>;
}) {
  const [open, setOpen] = useState<'give' | 'receive' | null>(null);
  const [document, setDocument] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { outgoing = [], received = [] } = handovers ?? {};
  async function run(action: string, input: unknown, question: string) {
    if (!window.confirm(question)) return;
    setBusy(true);
    setError('');
    try {
      await apiPost(action, input);
      await onChange();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const cancel = (item: Outgoing) =>
    run(
      'cancel-handover',
      { id: item.id },
      `¿Cancelar la entrega de ${item.courseCode}? El código dejará de servir y podrás seguir usando el curso.`,
    );
  const ownRules = (item: Received) =>
    run(
      'use-own-rules',
      { courseId: item.courseId },
      `¿Usar tu plan de evaluación en ${item.courseCode}? Las notas de ${item.inheritedPeriods.join(', ')} se calcularán otra vez con tus pesos y fechas.`,
    );
  return (
    <section className="panel cycle-list">
      <div className="cycle-row">
        <h2>Entregar o recibir un curso</h2>
        <div className="cycle-actions">
          <button
            type="button"
            className="button secondary compact"
            disabled={!courses.length}
            onClick={() => setOpen('give')}
          >
            <ArrowRightLeft size={15} aria-hidden="true" /> Entregar un curso
          </button>
          <button
            type="button"
            className="button secondary compact"
            onClick={() => setOpen('receive')}
          >
            <Inbox size={15} aria-hidden="true" /> Recibir un curso
          </button>
        </div>
      </div>
      <p>
        Cuando un curso cambia de docente pasa completo, con su matrícula, asistencia y notas. Quien
        lo entrega conserva el acta.
      </p>
      {error && (
        <p role="alert" className="notice warning">
          {error}
        </p>
      )}
      {outgoing.map((item) => (
        <div className="cycle-row" key={item.id}>
          <div>
            <strong>
              {item.courseCode} ·{' '}
              {item.status === 'entregado'
                ? 'entregado'
                : item.status === 'vencido'
                  ? 'el código venció sin usarse'
                  : 'esperando a que lo reciban'}
            </strong>
            <br />
            <small>
              {item.recipientEmail} ·{' '}
              {item.status === 'entregado'
                ? `recibido el ${formatDate(item.acceptedAt!)}`
                : `vence el ${formatDate(item.expiresAt)}`}
            </small>
          </div>
          <div className="cycle-actions">
            <button
              type="button"
              className="button secondary compact"
              onClick={() => setDocument(item.archiveId)}
            >
              <FileText size={14} aria-hidden="true" /> Ver acta
            </button>
            {item.privateNotes > 0 && (
              <a
                className="button secondary compact"
                href={yearUrl(
                  `/api/registro?${new URLSearchParams({ action: 'handover-private-notes', handoverId: item.id })}`,
                )}
                download
              >
                <Download size={14} aria-hidden="true" /> Mis notas privadas
              </a>
            )}
            {item.status !== 'entregado' && (
              <button
                type="button"
                className="button secondary compact"
                disabled={busy}
                onClick={() => void cancel(item)}
              >
                {item.status === 'vencido' ? 'Recuperar el curso' : 'Cancelar entrega'}
              </button>
            )}
          </div>
        </div>
      ))}
      {received.map((item) => (
        <div className="cycle-row" key={item.id}>
          <div>
            <strong>
              {item.courseCode} · recibido de {item.fromLabel}
            </strong>
            <br />
            <small>
              {formatDate(item.acceptedAt)}
              {item.inheritedPeriods.length > 0 &&
                ` · ${item.inheritedPeriods.join(', ')} con las reglas de evaluación recibidas`}
            </small>
          </div>
          <div className="cycle-actions">
            <button
              type="button"
              className="button secondary compact"
              onClick={() => setDocument(item.archiveId)}
            >
              <FileText size={14} aria-hidden="true" /> Ver acta
            </button>
            {item.inheritedPeriods.length > 0 && (
              <button
                type="button"
                className="button secondary compact"
                disabled={busy}
                onClick={() => void ownRules(item)}
              >
                Usar mis reglas
              </button>
            )}
          </div>
        </div>
      ))}
      {open === 'give' && (
        <GiveDialog courses={courses} close={() => setOpen(null)} onChange={onChange} />
      )}
      {open === 'receive' && <ReceiveDialog close={() => setOpen(null)} onChange={onChange} />}
      {document && <DocumentDialog id={document} close={() => setDocument(null)} />}
    </section>
  );
}

function GiveDialog({
  courses,
  close,
  onChange,
}: {
  courses: Course[];
  close: () => void;
  onChange: () => Promise<void>;
}) {
  const unsent = useOutbox().items.length;
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [sharePrivate, setSharePrivate] = useState(false);
  const [created, setCreated] = useState<HandoverCreated | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const course = courses.find((item) => item.id === courseId);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      setCreated(
        await apiPost<HandoverCreated>('create-handover', {
          courseId,
          email,
          reason,
          sharePrivate,
        }),
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  /** La lista de cursos se actualiza al cerrar: antes, el código desaparecería de la pantalla. */
  function finish() {
    close();
    if (created) void onChange();
  }
  if (created)
    return (
      <Modal title="Entrega lista" close={finish}>
        <p>
          Envía este código a <strong>{email.trim()}</strong> por un medio seguro. Solo sirve con
          esa cuenta, una vez, hasta el {formatDate(created.expiresAt)}. No se volverá a mostrar.
        </p>
        <div className="handover-code">
          <code>{created.code}</code>
          <button
            type="button"
            className="button secondary compact"
            onClick={async () => {
              await navigator.clipboard.writeText(created.code).catch(() => undefined);
              setCopied(true);
            }}
          >
            {copied ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            {copied ? 'Copiado' : 'Copiar'}
          </button>
          <span className="sr-only" role="status">
            {copied ? 'Código copiado' : ''}
          </span>
        </div>
        <p>
          El curso queda en solo lectura mientras tanto. Si te equivocaste de persona, cancela la
          entrega y emite otra.
        </p>
        <button type="button" className="button primary" onClick={finish}>
          Listo
        </button>
      </Modal>
    );
  return (
    <Modal title="Entregar un curso" close={close} busy={busy}>
      <form className="handover-form" onSubmit={submit}>
        <label>
          Curso
          <select value={courseId} onChange={(event) => setCourseId(event.target.value)}>
            {courses.map((item) => (
              <option key={item.id} value={item.id}>
                {item.code}, {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Correo del docente que lo recibe
          <input
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label>
          Motivo
          <input
            required
            minLength={5}
            maxLength={300}
            placeholder="Por ejemplo: reasignación del centro"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <label className="checkbox-inline">
          <input
            type="checkbox"
            checked={sharePrivate}
            onChange={(event) => setSharePrivate(event.target.checked)}
          />
          Entregar también mis observaciones privadas
        </label>
        <ul>
          <li>
            {course ? `${course.code} queda` : 'El curso queda'} en solo lectura desde ahora y pasa
            a la otra cuenta cuando lo acepte. Hasta ese momento puedes cancelar.
          </li>
          <li>
            Conservas el acta de entrega, tu biblioteca de recursos
            {sharePrivate ? '.' : ' y tus observaciones privadas.'}
          </li>
        </ul>
        {unsent > 0 && (
          <p role="alert" className="notice warning">
            Hay guardados de este equipo sin enviar. Espera a que se envíen para que entren en el
            acta.
          </p>
        )}
        {error && (
          <p role="alert" className="notice warning">
            {error}
          </p>
        )}
        <button className="button primary" disabled={busy || unsent > 0 || !courseId}>
          {busy && <LoaderCircle className="spin" size={16} aria-hidden="true" />}
          {busy ? 'Emitiendo el acta…' : 'Emitir acta y código'}
        </button>
      </form>
    </Modal>
  );
}

const amount = (count: number | undefined, one: string, many: string) =>
  `${count ?? 0} ${count === 1 ? one : many}`;

function ReceiveDialog({ close, onChange }: { close: () => void; onChange: () => Promise<void> }) {
  const [code, setCode] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [preview, setPreview] = useState<HandoverPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const review = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const found = await apiPost<HandoverPreview>('preview-handover', { code });
      setPreview(found);
      setCourseCode(found.courseCode);
    });
  };
  const accept = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await apiPost('accept-handover', { code, courseCode });
      await onChange();
      close();
    });
  };
  if (!preview)
    return (
      <Modal title="Recibir un curso" close={close} busy={busy}>
        <form className="handover-form" onSubmit={review}>
          <label>
            Código de entrega
            <input
              required
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              value={code}
              onChange={(event) => setCode(event.target.value.trim())}
            />
          </label>
          <p>Te lo da el docente que entrega el curso. Solo sirve con la cuenta de tu correo.</p>
          {error && (
            <p role="alert" className="notice warning">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy || !code}>
            {busy ? 'Buscando…' : 'Ver el curso'}
          </button>
        </form>
      </Modal>
    );
  const { counts } = preview;
  return (
    <Modal title={`Recibir ${preview.courseCode}`} close={close} busy={busy}>
      <form className="handover-form" onSubmit={accept}>
        <p>
          <strong>
            {[
              preview.courseName,
              preview.subject,
              [preview.gradeLevel, preview.section].filter(Boolean).join(' '),
            ]
              .filter(Boolean)
              .join(' · ')}
          </strong>
          <br />
          Lo entrega {preview.fromLabel}. Año escolar {preview.schoolYear.replace('-', '–')}.
        </p>
        <ul>
          <li>
            {amount(counts.estudiantes, 'estudiante', 'estudiantes')},{' '}
            {amount(counts.clases, 'clase', 'clases')} y{' '}
            {amount(counts.asistencias, 'marca de asistencia', 'marcas de asistencia')}
          </li>
          <li>
            {amount(counts.actividades, 'actividad', 'actividades')} y{' '}
            {amount(counts.calificaciones, 'calificación', 'calificaciones')}
          </li>
          <li>
            {preview.closedPeriods.length
              ? `${preview.closedPeriods.join(', ')} ya ${preview.closedPeriods.length === 1 ? 'está cerrado' : 'están cerrados'} con acta`
              : 'Ningún período cerrado todavía'}
          </li>
          <li>
            Las notas se calculan con las reglas del docente anterior; después puedes usar las tuyas
          </li>
        </ul>
        {preview.codeTaken && (
          <p className="notice warning">
            Ya tienes un curso con el código {preview.courseCode}. Escribe otro para este.
          </p>
        )}
        <label>
          Código del curso en tu cuenta
          <input
            required
            maxLength={40}
            value={courseCode}
            onChange={(event) => setCourseCode(event.target.value.toUpperCase())}
          />
        </label>
        {(preview.blocked || error) && (
          <p role="alert" className="notice warning">
            {preview.blocked ?? error}
          </p>
        )}
        <button
          className="button primary"
          disabled={
            busy ||
            Boolean(preview.blocked) ||
            (preview.codeTaken && courseCode.trim() === preview.courseCode)
          }
        >
          {busy && <LoaderCircle className="spin" size={16} aria-hidden="true" />}
          {busy ? 'Recibiendo…' : 'Recibir el curso'}
        </button>
      </form>
    </Modal>
  );
}
