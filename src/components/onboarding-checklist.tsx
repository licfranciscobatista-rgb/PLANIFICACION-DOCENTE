'use client';

import { useState } from 'react';
import { Check, ChevronRight } from 'lucide-react';
import type { Bootstrap } from '@/lib/model';
import type { View } from './app-views';
import { plural } from '@/lib/plural';

export default function OnboardingChecklist({
  data,
  go,
  scheduleConfigured,
}: {
  data: Bootstrap;
  go: (view: View, id?: string) => void;
  scheduleConfigured: boolean;
}) {
  const [open, setOpen] = useState(false);
  const profileReady = Boolean(
    data.teacherProfile.fullName.trim() && data.teacherProfile.schoolName.trim(),
  );
  const coursesWithMinerd = data.courses.filter((c) => Boolean(c.educationLevel)).length;
  const coursesReady = data.courses.length > 0 && coursesWithMinerd === data.courses.length;
  const studentsReady = data.courses.some((c) => c.students.length > 0);
  const steps = [
    {
      id: 'profile',
      done: profileReady && scheduleConfigured,
      label: 'Perfil docente y Mi jornada',
      detail: !profileReady
        ? 'Completa tu centro educativo y datos MINERD'
        : !scheduleConfigured
          ? 'Asigna tus bloques en Mi jornada para ver tus clases de hoy'
          : 'Listo',
      action: () => go(profileReady ? 'timetable' : 'teacher-profile'),
    },
    {
      id: 'courses',
      done: coursesReady,
      label: 'Nivel MINERD en tus cursos',
      detail: coursesReady
        ? 'Todos tus cursos tienen nivel configurado'
        : `${coursesWithMinerd} de ${plural(data.courses.length, 'curso')} con nivel y escala MINERD`,
      action: () => go('courses'),
    },
    {
      id: 'students',
      done: studentsReady,
      label: 'Cargar lista de estudiantes',
      detail: studentsReady ? 'Matrícula cargada' : 'Añade o importa los estudiantes de tus cursos',
      action: () => go('students-general'),
    },
    {
      id: 'period',
      done: data.plan.status === 'confirmed',
      label: `Revisar período activo (${data.plan.period})`,
      detail:
        data.plan.status === 'confirmed'
          ? 'Período confirmado'
          : 'Confirma fechas y reglas del período cuando estés listo',
      action: () => go('settings'),
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;

  return (
    <section className="home-onboarding-card" aria-label="Primeros pasos de configuración">
      <div className="home-onboarding-head">
        <div>
          <strong>
            Primeros pasos ({doneCount}/{steps.length}):
          </strong>
          <span className="muted">
            {' '}
            Completa tu configuración inicial para aprovechar el horario y las normas MINERD.
          </span>
        </div>
        <button
          type="button"
          className="text-button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? 'Ocultar' : 'Ver guía'}
        </button>
      </div>
      {open && (
        <div className="home-onboarding-list">
          {steps.map((step) => (
            <button
              key={step.id}
              type="button"
              className={'home-onboarding-item' + (step.done ? ' done' : '')}
              onClick={step.action}
            >
              <span className="home-onboarding-check" aria-hidden="true">
                {step.done ? <Check size={13} /> : null}
              </span>
              <div>
                <strong>{step.label}</strong>
                <small>{step.detail}</small>
              </div>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
