'use client';

import { ExternalLink } from 'lucide-react';
import { formatDate, useRemote } from '@/lib/client';
import type { Student, StudentAcrossCourses } from '@/lib/model';
import {
  FOLLOWUP_KIND_LABELS,
  FOLLOWUP_VISIBILITY_LABELS,
  RISK_LEVEL_META,
  filterFollowupsForAudience,
} from '@/lib/student-profile';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Notas, asistencia y bitácora del mismo estudiante en las demás listas de este docente. */
export default function StudentOtherCourses({
  courseId,
  student,
  period,
  audience,
  onOpen,
}: {
  courseId: string;
  student: Student;
  period: string;
  audience: 'docente' | 'padres' | 'direccion';
  onOpen: (courseId: string, studentId: string) => void;
}) {
  const { data, error, loading } = useRemote<StudentAcrossCourses>('student-across-courses', {
    courseId,
    studentId: student.id,
    period,
  });
  if (error)
    return (
      <div className="notice warning" role="alert">
        {error}
      </div>
    );
  if (loading || !data)
    return (
      <div className="loading-state" role="status">
        Reuniendo sus notas y asistencia en tus otros cursos…
      </div>
    );
  const others = data.courses.filter((item) => item.matchedBy !== 'actual');
  if (!others.length)
    return (
      <section className="panel empty-state">
        <h2>Solo aparece en este curso</h2>
        <p>
          Para reunir aquí sus otras materias, usa la misma matrícula y el mismo nombre en las dos
          listas.
        </p>
      </section>
    );
  const periods = data.courses[0]!.periods.map((item) => item.period);
  const log = others
    .flatMap((item) =>
      filterFollowupsForAudience(item.followups, audience).map((entry) => ({
        ...entry,
        code: item.course.code,
      })),
    )
    .sort((a, b) => b.entryDate.localeCompare(a.entryDate));
  const open = log.filter((entry) => !entry.resolved).length;
  return (
    <section className="panel other-courses" aria-labelledby="other-courses-title">
      <div>
        <h2 id="other-courses-title">
          {audience === 'docente' ? 'Resumen en otros cursos tuyos' : 'Resumen en otras materias'}
        </h2>
        <p>
          {audience === 'docente'
            ? `${student.name} está en ${data.courses.length} de tus cursos.`
            : `${student.name} cursa ${data.courses.length} materias con este docente.`}
        </p>
      </div>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Notas por curso">
        <table className="data-table">
          <caption className="sr-only">
            Notas por período, asistencia de {period} y seguimiento en cada curso.
          </caption>
          <thead>
            <tr>
              <th scope="col">Curso</th>
              {periods.map((item) => (
                <th scope="col" key={item}>
                  {item}
                </th>
              ))}
              <th scope="col">Asistencia {period}</th>
              <th scope="col">Situación {period}</th>
              {audience === 'docente' && <th scope="col">Ficha</th>}
            </tr>
          </thead>
          <tbody>
            {data.courses.map((item) => (
              <tr key={item.course.id}>
                <th scope="row">
                  {item.course.code}
                  <small>
                    {item.course.subject || item.course.name}
                    {item.course.archived ? ' · archivado' : ''}
                    {item.student.active ? '' : ' · retirado'}
                  </small>
                </th>
                {periods.map((name) => {
                  const cell = item.periods.find((value) => value.period === name);
                  const low =
                    cell &&
                    !cell.inProgress &&
                    cell.score !== null &&
                    cell.score < item.passingScore;
                  return (
                    <td key={name} className={low ? 'is-low' : undefined}>
                      {cell?.value ?? 'Sin plan'}
                      {cell?.inProgress && cell.score !== null && <small>en proceso</small>}
                    </td>
                  );
                })}
                <td>
                  {item.attendance.percent === null ? 'Sin clases' : `${item.attendance.percent} %`}
                  {item.attendance.sessions > 0 && (
                    <small>
                      {count(item.attendance.absent, 'ausencia', 'ausencias')},{' '}
                      {count(item.attendance.late, 'tardanza', 'tardanzas')}
                    </small>
                  )}
                </td>
                <td>
                  {!item.risk
                    ? 'Sin datos'
                    : audience === 'padres' && item.risk.level === 'apoyo_prioritario'
                      ? 'Requiere apoyo conjunto'
                      : RISK_LEVEL_META[item.risk.level].label}
                  {audience === 'docente' && item.risk?.reasons[0] && (
                    <small>{item.risk.reasons[0]}</small>
                  )}
                </td>
                {audience === 'docente' && (
                  <td>
                    {item.matchedBy === 'actual' ? (
                      <small>Es esta</small>
                    ) : item.course.archived ? (
                      <small>Solo lectura</small>
                    ) : (
                      <button
                        type="button"
                        className="button secondary compact"
                        onClick={() => onOpen(item.course.id, item.student.id)}
                      >
                        <ExternalLink size={14} aria-hidden="true" /> Abrir
                        <span className="sr-only"> la ficha en {item.course.code}</span>
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {audience === 'docente' && others.some((item) => item.matchedBy === 'nombre') && (
        <p className="notice">
          En{' '}
          {others
            .filter((item) => item.matchedBy === 'nombre')
            .map((item) => item.course.code)
            .join(', ')}{' '}
          se reconoció por el nombre, porque alguna de las listas no tiene matrícula. Confirma que
          sea la misma persona.
        </p>
      )}
      <h3>
        {audience === 'docente'
          ? 'Bitácora en los otros cursos'
          : 'Observaciones en las otras materias'}
        {log.length > 0 && (
          <small>
            {count(log.length, 'registro', 'registros')}
            {open ? `, ${open} sin resolver` : ''}
          </small>
        )}
      </h3>
      {log.length ? (
        <ul className="other-courses-log">
          {log.map((entry) => (
            <li key={entry.id}>
              <p>
                <strong>
                  {entry.code} · {entry.title || FOLLOWUP_KIND_LABELS[entry.kind]}
                </strong>
                <small>
                  {formatDate(entry.entryDate)} · {FOLLOWUP_KIND_LABELS[entry.kind]}
                  {audience === 'docente' && ` · ${FOLLOWUP_VISIBILITY_LABELS[entry.visibility]}`}
                  {entry.resolved ? ' · resuelto' : ' · sin resolver'}
                </small>
              </p>
              {entry.notes && <p>{entry.notes}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No hay registros visibles para esta vista.</p>
      )}
    </section>
  );
}
