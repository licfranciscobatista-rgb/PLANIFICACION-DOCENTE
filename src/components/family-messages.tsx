'use client';
import { yearUrl } from '@/lib/client';

import { useMemo, useState } from 'react';
import { Copy, FileText, Mail, MessageCircle, Plus, Send, Trash2 } from 'lucide-react';
import { apiPost, errorText, useRemote } from '@/lib/client';
import {
  FAMILY_MESSAGE_CATEGORIES,
  type Course,
  type FamilyMessage,
  type FamilyMessageCategory,
  type FamilyMessageInput,
} from '@/lib/model';

const TEMPLATES: Record<FamilyMessageCategory, { subject: string; body: string }> = {
  aviso: {
    subject: 'Aviso para las familias de {curso}',
    body: 'Estimadas familias de {curso}:\n\nLes informamos que \n\nGracias por su apoyo.',
  },
  asistencia: {
    subject: 'Asistencia de {estudiante}',
    body:
      'Estimada familia de {estudiante}:\n\nLe escribimos porque {estudiante} ha faltado a clases en los últimos días. ' +
      'Le pedimos comunicarse con el centro para conocer el motivo y acordar cómo recuperar lo trabajado.\n\nGracias.',
  },
  rendimiento: {
    subject: 'Rendimiento de {estudiante}',
    body:
      'Estimada familia de {estudiante}:\n\nQueremos compartir cómo va {estudiante} en {curso}. ' +
      'Necesita reforzar algunos contenidos y le invitamos a acompañar su estudio en casa. ' +
      'Adjuntamos el informe del período.\n\nQuedamos a su disposición.',
  },
  conducta: {
    subject: 'Conducta de {estudiante} en clase',
    body:
      'Estimada familia de {estudiante}:\n\nLe escribimos para conversar sobre la conducta de {estudiante} en clase. ' +
      'Nos gustaría acordar juntos cómo apoyarle.\n\nGracias por su atención.',
  },
  reunion: {
    subject: 'Citación a reunión',
    body:
      'Estimada familia de {estudiante}:\n\nLe citamos a una reunión el día ___ a las ___ en el centro, ' +
      'para conversar sobre el proceso de {estudiante} en {curso}.\n\nPor favor confirme su asistencia.',
  },
  felicitacion: {
    subject: 'Felicitaciones para {estudiante}',
    body:
      'Estimada familia de {estudiante}:\n\nQueremos felicitar a {estudiante} por su esfuerzo y buen desempeño en {curso}. ' +
      '¡Sigan así!\n\nUn saludo cordial.',
  },
};

function fill(text: string, course: Course | undefined, studentName: string) {
  return text
    .replaceAll('{curso}', course ? course.code : 'el curso')
    .replaceAll('{estudiante}', studentName || 'su hijo o hija');
}

function emptyDraft(course: Course | undefined): FamilyMessageInput {
  return {
    courseId: course?.id ?? '',
    studentId: null,
    category: 'aviso',
    subject: fill(TEMPLATES.aviso.subject, course, ''),
    body: fill(TEMPLATES.aviso.body, course, ''),
    status: 'borrador',
    channel: '',
  };
}

export default function FamilyMessagesPanel({
  courses,
  activePeriod,
}: {
  courses: Course[];
  activePeriod: string;
}) {
  const remote = useRemote<FamilyMessage[]>('family-messages');
  const [tab, setTab] = useState<'all' | 'borrador' | 'enviado'>('all');
  const [courseFilter, setCourseFilter] = useState('all');
  const [draft, setDraft] = useState<FamilyMessageInput>(() => emptyDraft(courses[0]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const course = courses.find((item) => item.id === draft.courseId);
  const student = course?.students.find((item) => item.id === draft.studentId);
  const nameOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of courses) for (const person of item.students) map.set(person.id, person.name);
    return map;
  }, [courses]);
  const messages = (remote.data ?? []).filter(
    (message) =>
      (tab === 'all' || message.status === tab) &&
      (courseFilter === 'all' || message.courseId === courseFilter),
  );
  const fullText = `${draft.subject}\n\n${draft.body}`;

  function applyTemplate(category: FamilyMessageCategory, studentId = draft.studentId) {
    const person = course?.students.find((item) => item.id === studentId);
    setDraft({
      ...draft,
      category,
      studentId,
      subject: fill(TEMPLATES[category].subject, course, person?.name ?? ''),
      body: fill(TEMPLATES[category].body, course, person?.name ?? ''),
    });
  }

  async function save(status: 'borrador' | 'enviado', channel = draft.channel) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await apiPost<FamilyMessage>('save-family-message', {
        ...draft,
        status,
        channel,
      });
      setDraft({ ...draft, id: saved.id, status: saved.status, channel: saved.channel });
      setNotice(status === 'enviado' ? 'Quedó registrado como enviado.' : 'Borrador guardado.');
      await remote.refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm('¿Eliminar este mensaje del registro? No se puede deshacer.')) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost('delete-family-message', { id });
      if (draft.id === id) setDraft(emptyDraft(course));
      await remote.refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText(fullText);
      setNotice('Texto copiado. Puedes pegarlo en el chat o correo de la familia.');
    } catch {
      setError('El navegador no permitió copiar. Selecciona el texto y cópialo a mano.');
    }
  }

  return (
    <div className="family-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Comunicación con familias</h1>
          <p className="muted">
            Redacta avisos con plantillas, envíalos por WhatsApp o correo desde tu equipo y deja
            registro de lo que enviaste.
          </p>
        </div>
        <button
          type="button"
          className="button primary"
          onClick={() => {
            setDraft(emptyDraft(course ?? courses[0]));
            setNotice(null);
          }}
        >
          <Plus size={16} aria-hidden="true" /> Nuevo mensaje
        </button>
      </div>

      {error && (
        <p className="screen-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="screen-notice" role="status">
          {notice}
        </p>
      )}

      <div className="family-layout">
        <section className="panel family-inbox" aria-label="Mensajes registrados">
          <div className="screen-tabs" role="group" aria-label="Filtrar mensajes">
            {(
              [
                ['all', 'Todos'],
                ['borrador', 'Borradores'],
                ['enviado', 'Enviados'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
          <label className="family-filter">
            Curso
            <select value={courseFilter} onChange={(event) => setCourseFilter(event.target.value)}>
              <option value="all">Todos los cursos</option>
              {courses.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.code}
                </option>
              ))}
            </select>
          </label>
          {remote.loading && !remote.data ? (
            <p className="muted">Cargando mensajes…</p>
          ) : messages.length ? (
            <ul className="family-list">
              {messages.map((message) => (
                <li key={message.id}>
                  <button
                    type="button"
                    className={'family-item' + (draft.id === message.id ? ' selected' : '')}
                    onClick={() => {
                      setDraft({
                        id: message.id,
                        courseId: message.courseId,
                        studentId: message.studentId,
                        category: message.category,
                        subject: message.subject,
                        body: message.body,
                        status: message.status,
                        channel: message.channel,
                      });
                      setNotice(null);
                    }}
                  >
                    <span className="board-card-tags">
                      <span
                        className={
                          'screen-chip ' +
                          (message.status === 'enviado'
                            ? 'screen-chip-success'
                            : 'screen-chip-soft')
                        }
                      >
                        {message.status === 'enviado' ? 'Enviado' : 'Borrador'}
                      </span>
                      <span className="screen-chip">
                        {courses.find((item) => item.id === message.courseId)?.code}
                      </span>
                    </span>
                    <strong>{message.subject}</strong>
                    <small>
                      {message.studentId
                        ? (nameOf.get(message.studentId) ?? 'Estudiante')
                        : 'Todas las familias del curso'}
                      {message.channel ? `, por ${message.channel}` : ''}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Aún no hay mensajes en esta lista.</p>
          )}
        </section>

        <section className="panel family-composer" aria-labelledby="family-composer-title">
          <h2 id="family-composer-title">{draft.id ? 'Mensaje' : 'Nuevo mensaje'}</h2>
          <div className="screen-form-grid">
            <label>
              Curso
              <select
                value={draft.courseId}
                onChange={(event) => {
                  const next = courses.find((item) => item.id === event.target.value);
                  setDraft({
                    ...draft,
                    courseId: event.target.value,
                    studentId: null,
                    subject: fill(TEMPLATES[draft.category].subject, next, ''),
                    body: fill(TEMPLATES[draft.category].body, next, ''),
                  });
                }}
              >
                {courses.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.code}, {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Para
              <select
                value={draft.studentId ?? ''}
                onChange={(event) => applyTemplate(draft.category, event.target.value || null)}
              >
                <option value="">Todas las familias del curso</option>
                {course?.students
                  .filter((item) => item.active)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      Familia de {item.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Tipo de mensaje
              <select
                value={draft.category}
                onChange={(event) => applyTemplate(event.target.value as FamilyMessageCategory)}
              >
                {FAMILY_MESSAGE_CATEGORIES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="screen-form-wide">
              Asunto
              <input
                value={draft.subject}
                maxLength={200}
                onChange={(event) => setDraft({ ...draft, subject: event.target.value })}
              />
            </label>
            <label className="screen-form-wide">
              Mensaje
              <textarea
                rows={9}
                maxLength={6000}
                value={draft.body}
                onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              />
            </label>
          </div>
          <div className="family-share">
            <button type="button" className="button secondary" onClick={copyText}>
              <Copy size={16} aria-hidden="true" /> Copiar texto
            </button>
            <a
              className="button secondary"
              href={`https://wa.me/?text=${encodeURIComponent(fullText)}`}
              target="_blank"
              rel="noreferrer"
            >
              <MessageCircle size={16} aria-hidden="true" /> Abrir en WhatsApp
            </a>
            <a
              className="button secondary"
              href={`mailto:?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`}
            >
              <Mail size={16} aria-hidden="true" /> Abrir en correo
            </a>
            {student && (
              <a
                className="button secondary"
                href={yearUrl(
                  `/api/registro?${new URLSearchParams({
                    action: 'student-family-pdf',
                    courseId: draft.courseId,
                    studentId: student.id,
                    period: activePeriod,
                  }).toString()}`,
                )}
                download
              >
                <FileText size={16} aria-hidden="true" /> Informe para la familia
              </a>
            )}
          </div>
          <div className="screen-form-actions">
            {draft.id && (
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => remove(draft.id!)}
              >
                <Trash2 size={16} aria-hidden="true" /> Eliminar
              </button>
            )}
            <button
              type="button"
              className="button secondary"
              disabled={busy || !draft.subject.trim()}
              onClick={() => save('borrador')}
            >
              Guardar borrador
            </button>
            <label className="family-channel">
              Enviado por
              <select
                value={draft.channel || 'WhatsApp'}
                onChange={(event) => setDraft({ ...draft, channel: event.target.value })}
              >
                <option>WhatsApp</option>
                <option>Correo</option>
                <option>Llamada</option>
                <option>Nota impresa</option>
                <option>En persona</option>
              </select>
            </label>
            <button
              type="button"
              className="button primary"
              disabled={busy || !draft.subject.trim()}
              onClick={() => save('enviado', draft.channel || 'WhatsApp')}
            >
              <Send size={16} aria-hidden="true" /> Registrar como enviado
            </button>
          </div>
          <p className="muted family-note">
            La app no envía mensajes por su cuenta: ábrelos en WhatsApp o en tu correo, envíalos y
            luego regístralos aquí.
          </p>
        </section>
      </div>
    </div>
  );
}
