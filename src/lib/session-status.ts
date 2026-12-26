import type { AttendanceMark, ClassSession, SessionStatus } from './model';

/** Estado de una clase según sus marcas y la fecha. Lo usan el servidor y la pantalla sin conexión. */
export function sessionStatus(
  date: string,
  marks: AttendanceMark[],
  today: string,
  scheduled = true,
): SessionStatus {
  if (marks.some((x) => x !== null && x !== 'R')) return 'impartida';
  if (!scheduled) return 'no_programada';
  return date > today ? 'programada' : 'no_impartida';
}

/** Estado que tendrá una clase ya cargada al guardar estas marcas, sin consultar al servidor. */
export function statusWithMarks(
  { status, scheduled }: Pick<ClassSession, 'status' | 'scheduled'>,
  marks: AttendanceMark[],
): SessionStatus {
  if (marks.some((x) => x !== null && x !== 'R')) return 'impartida';
  if (status !== 'impartida') return status;
  return scheduled ? 'no_impartida' : 'no_programada';
}
