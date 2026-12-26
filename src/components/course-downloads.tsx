'use client';

import { Download } from 'lucide-react';
import { yearUrl } from '@/lib/client';

const link = (path: string, params: Record<string, string>) =>
  yearUrl(`/api/registro${path}?${new URLSearchParams(params)}`);

/** Los archivos que se pueden sacar de un curso, juntos y con lo que trae cada uno. */
export default function CourseDownloads({
  courseId,
  period,
}: {
  courseId: string;
  period: string;
}) {
  const cut = period === 'ANUAL' ? 'todo el año' : period;
  const files = [
    {
      name: 'Reporte para Dirección',
      format: 'PDF',
      detail: `Aprobación, asistencia y seguimiento de ${cut}.`,
      href: link('', { action: 'course-final-pdf', courseId, period }),
    },
    {
      name: 'Boletines del curso',
      format: 'ZIP',
      detail: 'Uno por estudiante, para entregar a las familias.',
      href: link('', { action: 'course-family-pdfs-zip', courseId, period }),
    },
    {
      name: 'Cuadernillo de evidencias',
      format: 'PDF',
      detail: `Actividades de ${cut} con su instrumento, criterios y resultados.`,
      href: link('', { action: 'course-evidence-pdf', courseId, period }),
    },
    {
      name: 'Libro de calificaciones',
      format: 'Excel',
      detail: 'Notas por competencia, asistencia y una hoja con enteros para cargar en SIGERD.',
      href: link('/gradebook-workbook', { courseId }),
    },
    {
      name: 'Sábana anual para firmar',
      format: 'PDF',
      detail: 'P1 a P4, recuperaciones, completivo y extraordinario.',
      href: link('/closing-pdf', { courseId }),
    },
  ];
  return (
    <ul className="course-downloads">
      {files.map((file) => (
        <li key={file.name}>
          <a href={file.href} download>
            <Download size={16} aria-hidden="true" />
            <span>
              <strong>
                {file.name} <small>{file.format}</small>
              </strong>
              {file.detail}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
