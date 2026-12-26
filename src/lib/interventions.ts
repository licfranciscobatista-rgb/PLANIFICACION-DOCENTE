import { z } from 'zod';
import type { FamilyMessage, SaveReceipt, StudentFollowup } from './model';
import type { RegistroService } from './service';
import { parse } from './values';

const schema = z.object({
  requestId: z.string().min(1).max(200),
  courseId: z.string().uuid(),
  studentId: z.string().uuid(),
  kind: z.enum(['citacion', 'acuerdo']),
  /** Día de la reunión, o día en que se revisará el acuerdo. */
  date: z.iso.date('Elige una fecha válida.'),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Elige una hora válida.')
    .optional(),
  notes: z.string().trim().min(1, 'Escribe el motivo o lo acordado.').max(4000),
  message: z.string().trim().max(6000).default(''),
  visibility: z.enum(['docente', 'padres', 'direccion', 'todos']).default('todos'),
});

export interface InterventionReceipt extends SaveReceipt {
  followup: StudentFollowup;
  message: FamilyMessage | null;
}

const longDate = (date: string) => date.split('-').reverse().join('/');
const clock = (time: string) => {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'a. m.' : 'p. m.'}`;
};

/**
 * Registra de una vez lo que se decidió con la familia: la anotación en la bitácora y, si es una
 * citación, el mensaje listo para enviar. O quedan los dos o ninguno, y repetir la solicitud por un
 * corte de internet no los duplica.
 */
export async function registerIntervention(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<InterventionReceipt> {
  const value = parse(schema, input);
  return service.operation(
    ownerId,
    value.requestId,
    { operation: 'intervention', ...value },
    async (tx, operationId) => {
      const inside = service.within(tx);
      const { courseId, studentId, visibility } = value;
      const summoned = value.kind === 'citacion';
      const followup = await inside.saveStudentFollowup(ownerId, {
        courseId,
        studentId,
        period: await inside.activePeriod(ownerId),
        entryDate: inside.today(),
        kind: summoned ? 'reunion_padres' : 'acuerdo',
        visibility,
        title: summoned
          ? `Citación para el ${longDate(value.date)}${value.time ? `, ${clock(value.time)}` : ''}`
          : `Acuerdo con la familia, se revisa el ${longDate(value.date)}`,
        notes: value.notes,
        resolved: false,
      });
      const message = summoned
        ? await inside.saveFamilyMessage(ownerId, {
            courseId,
            studentId,
            category: 'reunion',
            subject: 'Citación a reunión',
            body: value.message || value.notes,
          })
        : null;
      return {
        requestId: value.requestId,
        operationId,
        savedRows: message ? 2 : 1,
        revision: 0,
        entityId: followup.id,
        replayed: false,
        savedAt: new Date().toISOString(),
        followup,
        message,
      };
    },
  );
}
