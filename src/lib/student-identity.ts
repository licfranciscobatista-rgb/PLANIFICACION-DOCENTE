/**
 * Un estudiante que cursa varias materias con el mismo docente tiene una ficha en cada lista. Aquí se
 * decide cuándo dos fichas son de la misma persona, sin mezclar a quienes solo comparten número o
 * nombre.
 */
export interface StudentIdentity {
  id: string;
  externalId: string;
  name: string;
}
/** `matricula`: misma matrícula y nombre compatible. `nombre`: mismo nombre, sin matrícula común. */
export type IdentityMatch = 'matricula' | 'nombre';

/**
 * Identificadores que crea la app cuando la lista no trae matrícula (`stableStudentId` en
 * roster-import y el reciclaje de listas). No prueban nada sobre la persona.
 */
const GENERATED = [/^workbook-.+-[0-9a-f]{24}$/i, /^rec-[0-9a-f]{8}$/i];
export const hasOwnNumber = (student: Pick<StudentIdentity, 'externalId'>) =>
  !GENERATED.some((pattern) => pattern.test(student.externalId.trim()));

/** Palabras del nombre sin tildes ni orden: «Pérez García, Ana» y «Ana Pérez Garcia» coinciden. */
export function nameWords(name: string): Set<string> {
  return new Set(
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word && !['de', 'del', 'la', 'las', 'los', 'y'].includes(word)),
  );
}

export function sameStudent(a: StudentIdentity, b: StudentIdentity): IdentityMatch | null {
  const [wordsA, wordsB] = [nameWords(a.name), nameWords(b.name)];
  const common = [...wordsA].filter((word) => wordsB.has(word)).length;
  if (!common) return null;
  if (hasOwnNumber(a) && hasOwnNumber(b)) {
    if (a.externalId.trim().toLowerCase() !== b.externalId.trim().toLowerCase()) return null;
    // Una lista puede numerar 1, 2, 3… en cada curso: la matrícula sola no basta. Se acepta que a
    // una de las dos le falte un nombre o un apellido.
    const shorter = Math.min(wordsA.size, wordsB.size);
    return common === shorter && (common >= 2 || wordsA.size === wordsB.size) ? 'matricula' : null;
  }
  // Sin matrícula en alguna de las listas solo queda el nombre, y debe ser exactamente el mismo.
  return common >= 2 && common === wordsA.size && common === wordsB.size ? 'nombre' : null;
}

/** Las demás listas en las que está un estudiante. Dos homónimos en un curso no se adivinan. */
export function otherEnrolments<C extends { id: string; students: readonly StudentIdentity[] }>(
  courses: readonly C[],
  courseId: string,
  student: StudentIdentity,
) {
  type Enrolment = { course: C; student: C['students'][number]; matchedBy: IdentityMatch };
  return courses.flatMap((course): Enrolment[] => {
    if (course.id === courseId) return [];
    const matches = course.students.flatMap((other): Enrolment[] => {
      const matchedBy = sameStudent(student, other);
      return matchedBy ? [{ course, student: other, matchedBy }] : [];
    });
    const certain = matches.filter((item) => item.matchedBy === 'matricula');
    if (certain.length) return certain.slice(0, 1);
    return matches.length === 1 ? matches : [];
  });
}
