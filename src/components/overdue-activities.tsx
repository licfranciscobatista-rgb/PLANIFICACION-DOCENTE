'use client';

import { useState } from 'react';
import { CalendarCheck2, Clock3, Check, ClipboardList, LoaderCircle, X } from 'lucide-react';
import type { Bootstrap } from '@/lib/model';
import { apiPost, errorText, formatDate } from '@/lib/client';
import { isActivityEvaluationReady } from '@/lib/evaluation-readiness';
import { Popup } from './modal';

const POSTPONE_QUICK_REASONS = [
  'Faltó tiempo en el bloque',
  'Se repasó el tema antes de evaluar',
  'Actividad o reunión del centro',
  'Ajuste de calendario de aula',
];

export default function OverdueActivitiesPanel({
  data,
  onGradeActivity,
  onReload,
}: {
  data: Bootstrap;
  onGradeActivity: (activityId: string, courseId: string) => void;
  onReload: () => Promise<void>;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [postponingId, setPostponingId] = useState<string | null>(null);
  const [newDate, setNewDate] = useState(data.today);
  const [reason, setReason] = useState('');
  const [applyToShared, setApplyToShared] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const courseById = new Map(data.courses.map((item) => [item.id, item]));
  const overdue = data.activities
    .filter((activity) => {
      if (activity.activeForGrading === false || activity.quickCapture) return false;
      if (!isActivityEvaluationReady(activity)) return false;
      if (activity.period !== data.plan.period) return false;
      if (!activity.date || activity.date >= data.today) return false;
      const targetCourse = courseById.get(activity.courseId);
      const activeStudents = targetCourse
        ? targetCourse.students.filter((s) => s.active).length
        : 0;
      const graded = activity.gradedCount ?? 0;
      return activeStudents > 0 ? graded < activeStudents : graded === 0;
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!overdue.length) return null;

  async function submitPostpone(activityId: string) {
    setBusy(true);
    setError('');
    try {
      await apiPost('postpone-activity', {
        activityId,
        newDate,
        reason,
        applyToShared,
      });
      await onReload();
      setPostponingId(null);
      setReason('');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const groupedByCourse = new Map<string, { code: string; count: number; firstTitle: string }>();
  for (const item of overdue) {
    const code = courseById.get(item.courseId)?.code ?? 'Curso';
    const existing = groupedByCourse.get(item.courseId);
    if (existing) {
      existing.count += 1;
    } else {
      groupedByCourse.set(item.courseId, { code, count: 1, firstTitle: item.title });
    }
  }
  const reminderButtons = [...groupedByCourse.entries()];

  return (
    <>
      <div
        className="home-overdue-pills"
        role="region"
        aria-label="Recordatorios de actividades por calificar"
      >
        {reminderButtons.map(([cid, info]) => (
          <button
            key={cid}
            type="button"
            className="home-overdue-pill"
            title={`${info.code}: ${info.count === 1 ? info.firstTitle : `${info.count} actividades pendientes por calificar`}`}
            onClick={() => {
              setError('');
              setDrawerOpen(true);
            }}
          >
            <span className="home-overdue-dot" aria-hidden="true" />
            <Clock3 size={13} />
            <span>
              <strong>{info.code}</strong>,{' '}
              {info.count === 1
                ? info.firstTitle.length > 26
                  ? `${info.firstTitle.slice(0, 26)}…`
                  : info.firstTitle
                : `${info.count} por calificar`}
            </span>
          </button>
        ))}
      </div>

      {drawerOpen && (
        <Popup
          className="home-overdue-modal"
          label="Actividades pendientes por calificar"
          close={() => setDrawerOpen(false)}
          busy={busy}
        >
          <div className="home-overdue-modal-head">
            <div>
              <p className="eyebrow">Bitácora de aula: fecha propuesta cumplida</p>
              <h2>
                {overdue.length}{' '}
                {overdue.length === 1
                  ? 'actividad pendiente por calificar'
                  : 'actividades pendientes por calificar'}
              </h2>
              <p className="muted">
                Puedes calificarlas ahora o postergarlas para otro día dejando constancia del
                motivo.
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Cerrar recordatorios"
              disabled={busy}
              onClick={() => setDrawerOpen(false)}
            >
              <X size={18} />
            </button>
          </div>
          {error && (
            <div className="notice warning" role="alert">
              {error}
            </div>
          )}
          <div className="overdue-activity-list">
            {overdue.map((item) => {
              const itemCourse = courseById.get(item.courseId);
              const totalStudents = itemCourse
                ? itemCourse.students.filter((s) => s.active).length
                : 0;
              const graded = item.gradedCount ?? 0;
              const createdDate = item.createdAt ? item.createdAt.slice(0, 10) : item.date;
              const log = item.scheduleLog?.length
                ? item.scheduleLog
                : [
                    {
                      kind: 'created' as const,
                      recordedAt: createdDate,
                      fromDate: null,
                      toDate: item.date,
                      reason: 'Actividad creada y propuesta',
                    },
                  ];
              const isOpen = postponingId === item.id;
              return (
                <article className="overdue-activity-card" key={item.id}>
                  <div className="overdue-activity-head">
                    <div>
                      <span className="pill">{itemCourse?.code ?? 'Curso'}</span>{' '}
                      {item.sequenceCode && <span className="pill">Sec. {item.sequenceCode}</span>}{' '}
                      <strong>{item.title}</strong>
                      <p className="muted">
                        Creada el <strong>{formatDate(createdDate)}</strong>, propuesta para el{' '}
                        <strong>{formatDate(item.date)}</strong>. {graded} de {totalStudents}{' '}
                        calificados
                      </p>
                    </div>
                    <div className="toolbar">
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => {
                          setDrawerOpen(false);
                          onGradeActivity(item.id, item.courseId);
                        }}
                      >
                        <ClipboardList size={15} /> Calificar ahora
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        aria-expanded={isOpen}
                        onClick={() => {
                          setError('');
                          if (isOpen) {
                            setPostponingId(null);
                          } else {
                            setPostponingId(item.id);
                            setNewDate(data.today);
                            setReason('');
                            setApplyToShared(true);
                          }
                        }}
                      >
                        <CalendarCheck2 size={15} />{' '}
                        {isOpen ? 'Cancelar' : 'Postergar para otro día'}
                      </button>
                    </div>
                  </div>
                  {isOpen && (
                    <div className="overdue-postpone-form">
                      <div className="form-grid">
                        <label>
                          Nueva fecha propuesta
                          <input
                            type="date"
                            required
                            min={data.today}
                            value={newDate}
                            onChange={(event) => setNewDate(event.target.value)}
                          />
                        </label>
                        <label>
                          Motivo / descripción para tu bitácora
                          <input
                            required
                            maxLength={500}
                            value={reason}
                            onChange={(event) => setReason(event.target.value)}
                            placeholder="Ej.: Faltó tiempo en el bloque, se repasó el tema…"
                          />
                        </label>
                      </div>
                      <div
                        className="rubric-pill-group"
                        role="group"
                        aria-label="Motivos frecuentes"
                      >
                        {POSTPONE_QUICK_REASONS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            className={'rubric-level-pill' + (reason === preset ? ' selected' : '')}
                            onClick={() => setReason(preset)}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                      {item.sharedId && (
                        <label className="check-label">
                          <input
                            type="checkbox"
                            checked={applyToShared}
                            onChange={(event) => setApplyToShared(event.target.checked)}
                          />
                          Postergar también en los demás cursos donde esta actividad aún no tiene
                          notas
                        </label>
                      )}
                      <div className="toolbar">
                        <button
                          type="button"
                          className="button primary"
                          disabled={busy || !newDate || !reason.trim()}
                          onClick={() => void submitPostpone(item.id)}
                        >
                          {busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{' '}
                          Confirmar nueva fecha
                        </button>
                      </div>
                    </div>
                  )}
                  <details className="overdue-bitacora">
                    <summary>Ver bitácora de fechas ({log.length})</summary>
                    <ul>
                      {log.map((entry, idx) => (
                        <li key={idx}>
                          <strong>{formatDate(entry.recordedAt)}:</strong>{' '}
                          {entry.kind === 'created'
                            ? `Actividad creada, propuesta para el ${formatDate(entry.toDate)}.`
                            : `Postergada del ${entry.fromDate ? formatDate(entry.fromDate) : '—'} al ${formatDate(entry.toDate)} — ${entry.reason}`}
                        </li>
                      ))}
                    </ul>
                  </details>
                </article>
              );
            })}
          </div>
        </Popup>
      )}
    </>
  );
}
