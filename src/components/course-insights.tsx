'use client';

import { useState } from 'react';
import { BookOpenCheck } from 'lucide-react';
import type { ClassroomAnalyticsReport } from '@/lib/classroom-analytics';
import { useRemote } from '@/lib/client';
import ReteachingInsightsPanel from './reteaching-insights';

/** Diagnóstico de reenseñanza de un período. Se calcula al pedirlo, no al abrir el reporte. */
export default function CourseInsights({ courseId, period }: { courseId: string; period: string }) {
  const [open, setOpen] = useState(false);
  const { data, error } = useRemote<ClassroomAnalyticsReport>(
    'course-insights',
    { courseId, period },
    open,
  );
  if (!open)
    return (
      <section className="panel cycle-row no-print">
        <div>
          <h2>Qué conviene volver a enseñar en {period}</h2>
          <p className="muted">
            Competencias e indicadores con más estudiantes bajo el mínimo, y su relación con las
            ausencias.
          </p>
        </div>
        <button type="button" className="button secondary" onClick={() => setOpen(true)}>
          <BookOpenCheck size={16} aria-hidden="true" /> Ver el diagnóstico
        </button>
      </section>
    );
  if (error)
    return (
      <div className="notice warning" role="alert">
        {error}
      </div>
    );
  if (!data)
    return (
      <div className="loading-state" role="status">
        Analizando las notas de {period}…
      </div>
    );
  return <ReteachingInsightsPanel report={data} />;
}
