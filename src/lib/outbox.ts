import { ATTENDANCE_MARKS, qualitativeLevelForScore } from './daily-ratings';
import type {
  AttendanceView,
  GradesView,
  PeriodSheetView,
  QuickGradeSheet,
  SaveReceipt,
} from './model';
import { joinCells, scoreAt, withCells, type ScoreCell, type Scores } from './score-cells';
import { sessionStatus, statusWithMarks } from './session-status';

/**
 * Guardados que no llegaron al servidor. Se conservan en este equipo con su `requestId` y se envían
 * en orden cuando vuelve la conexión. El servidor reconoce un `requestId` repetido, así que reenviar
 * algo que sí había llegado no lo duplica.
 */
export type CaptureAction =
  | 'attendance'
  | 'daily-assessment'
  | 'grades'
  /** Notas sueltas de una tabla: no dependen de una revisión, sino del valor que se vio. */
  | 'quick-grade-cells'
  | 'period-sheet-cells';
export type CaptureInput = Record<string, unknown> & { requestId: string };

export interface PendingSave {
  /** Es el `requestId` con el que se envía. */
  id: string;
  order: number;
  action: CaptureAction;
  input: CaptureInput;
  /** Clase o actividad que modifica. Lo que falla en una no detiene a las demás. */
  target: string;
  label: string;
  /** Año escolar de la pestaña que lo guardó. */
  year: string | null;
  savedAt: string;
  attempts: number;
  /** El servidor no lo aceptó: espera una decisión del docente. */
  problem: { message: string; conflict: boolean } | null;
}
export interface OutboxState {
  items: readonly PendingSave[];
  sending: boolean;
  /** Por qué se detuvo el último envío. */
  waitingFor: 'connection' | 'login' | null;
}
export interface QueuedReceipt extends SaveReceipt {
  /** Quedó en este equipo; todavía no está en el servidor. */
  queued?: boolean;
}

/** Error al enviar. `retry` indica que conviene repetirlo tal cual más tarde. */
export class SendError extends Error {
  constructor(
    message: string,
    public reason: { retry?: boolean; login?: boolean; conflict?: boolean } = {},
  ) {
    super(message);
  }
}

interface Dependencies {
  storage: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;
  /** Propio de cada cuenta: en un equipo compartido nadie envía lo de otra persona. */
  prefix: string;
  send: (item: PendingSave) => Promise<unknown>;
  now?: () => Date;
}

export const storageKeys = (storage: Pick<Storage, 'length' | 'key'>) =>
  Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '');
const isPending = (item: Partial<PendingSave> | null): item is PendingSave =>
  Boolean(item?.id && item.action && item.target && item.input?.requestId === item.id);

/** Lo que consulta una pantalla y puede tener guardados de este equipo por enviar. */
export type CaptureView = AttendanceView | GradesView | SheetView;
type SheetView = QuickGradeSheet | PeriodSheetView;

const cellsOf = (input: CaptureInput) => (input.cells ?? null) as ScoreCell[] | null;
/** La valoración diaria lleva su propia revisión; la asistencia y las notas, la de la clase. */
const revisionField = (action: CaptureAction) =>
  action === 'daily-assessment' ? 'assessmentRevision' : 'revision';

type MarkRow = Pick<AttendanceView['rows'][number], 'studentId' | 'status'>;
const attended = (status: MarkRow['status']) => status === 'P' || status === 'T';
/**
 * Si basta con enviar lo nuevo en lugar de lo anterior. Lo ya intentado se conserva, porque pudo
 * haber llegado. Una ausencia intermedia tampoco se salta: borra la valoración de ese estudiante.
 */
function replaces(previous: PendingSave, action: CaptureAction, input: CaptureInput) {
  if (previous.action !== action || previous.attempts || previous.problem) return false;
  if (cellsOf(input)) return previous.input.batchId === input.batchId;
  if (action !== 'attendance') return true;
  const before = new Map(
    (previous.input.rows as MarkRow[]).map((row) => [row.studentId, attended(row.status)]),
  );
  return (input.rows as MarkRow[]).every(
    (row) => !attended(row.status) || before.get(row.studentId) !== false,
  );
}

interface Revisions {
  revision: number;
  assessmentRevision?: number;
}
/** Encadena los guardados de una clase, actividad o tabla a partir de lo que tiene el servidor. */
function chained(items: readonly PendingSave[], view: CaptureView): PendingSave[] {
  if ('batches' in view || 'plan' in view) {
    let scores = sheetScores(view);
    return items.map((item) => {
      const cells = cellsOf(item.input)!.map((cell) => ({
        ...cell,
        before: scoreAt(scores, cell),
      }));
      scores = withCells(scores, cells);
      return { ...item, input: { ...item.input, cells } };
    });
  }
  let { revision, assessmentRevision = 0 }: Revisions =
    'activity' in view ? view.activity : view.session;
  return items.map((item) => {
    const input: CaptureInput = { ...item.input, revision };
    if (item.action === 'daily-assessment') input.assessmentRevision = assessmentRevision++;
    else revision++;
    return { ...item, input };
  });
}

export class Outbox {
  private listeners = new Set<() => void>();
  private state: OutboxState = { items: [], sending: false, waitingFor: null };
  private running: Promise<void> | null = null;

  constructor(private deps: Dependencies) {
    this.refresh();
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private update(patch: Partial<OutboxState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /**
   * Relee lo guardado; otra pestaña pudo agregar o enviar algo. Cada pendiente tiene su propia clave
   * para que dos pestañas que escriben a la vez no se borren nada entre sí.
   */
  refresh() {
    const { storage, prefix } = this.deps;
    const items: PendingSave[] = [];
    for (const key of storageKeys(storage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const item = JSON.parse(storage.getItem(key) ?? 'null');
        if (isPending(item)) items.push(item);
      } catch {
        // Un contenido ilegible no debe impedir trabajar.
      }
    }
    items.sort((a, b) => a.order - b.order || a.savedAt.localeCompare(b.savedAt));
    this.update({ items });
  }
  private put(item: PendingSave) {
    this.deps.storage.setItem(this.deps.prefix + item.id, JSON.stringify(item));
  }
  private remove(...ids: string[]) {
    for (const id of ids) this.deps.storage.removeItem(this.deps.prefix + id);
  }

  pendingFor(target: string) {
    return this.state.items.filter((item) => item.target === target);
  }

  /**
   * Pone un guardado en la cola y devuelve el comprobante que tendrá: el servidor suma uno a la
   * revisión, y con ella se encadena lo que el docente siga cambiando. Lanza un error si el navegador
   * no permite guardar; en ese caso el borrador sigue en pantalla.
   */
  add(
    entry: Pick<PendingSave, 'action' | 'input' | 'target' | 'label' | 'year'>,
    attempted: boolean,
  ): QueuedReceipt {
    this.refresh();
    const field = revisionField(entry.action);
    let input = entry.input;
    const last = this.pendingFor(entry.target).at(-1);
    const replaced = last && replaces(last, entry.action, input) ? last : null;
    const [earlier, cells] = [replaced && cellsOf(replaced.input), cellsOf(input)];
    if (earlier && cells) input = { ...input, cells: joinCells(earlier, cells) };
    else if (replaced) input = { ...input, [field]: replaced.input[field] };
    const savedAt = (this.deps.now?.() ?? new Date()).toISOString();
    this.put({
      ...entry,
      input,
      id: input.requestId,
      order: replaced?.order ?? (this.state.items.at(-1)?.order ?? 0) + 1,
      savedAt,
      attempts: attempted ? 1 : 0,
      problem: null,
    });
    if (replaced && replaced.id !== input.requestId) this.remove(replaced.id);
    this.refresh();
    return {
      requestId: input.requestId,
      operationId: '',
      savedRows: (cells ?? (input.rows as unknown[])).length,
      // Las notas sueltas no tienen revisión hasta que el servidor las reciba.
      revision: cells ? 0 : Number(input[field]) + 1,
      entityId: '',
      replayed: false,
      savedAt,
      queued: true,
    };
  }

  /** Olvida lo pendiente de una clase o actividad: queda lo que hay en el servidor. */
  discard(target: string) {
    this.refresh();
    this.remove(...this.pendingFor(target).map((item) => item.id));
    this.refresh();
  }
  /** Olvida todo lo pendiente de esta cuenta en este equipo. */
  clear() {
    this.refresh();
    this.remove(...this.state.items.map((item) => item.id));
    this.refresh();
  }
  /** Permite enviar otra vez, sin cambios, lo que el servidor no aceptó. */
  retry(target: string) {
    this.refresh();
    for (const item of this.pendingFor(target)) this.put({ ...item, problem: null });
    this.refresh();
  }
  /**
   * El docente eligió su versión: vuelve a encadenar lo pendiente a partir de lo que tiene ahora el
   * servidor. Cambia el contenido, así que cambia también el `requestId`.
   */
  rebase(target: string, view: CaptureView, newId: () => string) {
    this.refresh();
    for (const item of chained(this.pendingFor(target), view)) {
      const requestId = newId();
      const input = { ...item.input, requestId };
      this.put({ ...item, id: requestId, input, attempts: 0, problem: null });
      this.remove(item.id);
    }
    this.refresh();
  }

  /** Envía lo pendiente en orden. Una sola pasada a la vez. */
  flush() {
    this.running ??= this.run().finally(() => {
      this.running = null;
      this.update({ sending: false });
    });
    return this.running;
  }
  private async run() {
    this.refresh();
    if (!this.state.items.length) {
      this.update({ waitingFor: null });
      return;
    }
    this.update({ sending: true });
    for (;;) {
      const stopped = new Set(
        this.state.items.filter((item) => item.problem).map((item) => item.target),
      );
      const next = this.state.items.find((item) => !stopped.has(item.target));
      if (!next) break;
      const attempt = { ...next, attempts: next.attempts + 1 };
      this.put(attempt);
      this.refresh();
      try {
        await this.deps.send(attempt);
        this.remove(next.id);
        this.refresh();
      } catch (error) {
        const reason = error instanceof SendError ? error.reason : { retry: true };
        if (reason.retry) {
          this.refresh();
          this.update({ waitingFor: reason.login ? 'login' : 'connection' });
          return;
        }
        this.put({
          ...attempt,
          problem: { message: (error as Error).message, conflict: Boolean(reason.conflict) },
        });
        this.refresh();
      }
    }
    this.update({ waitingFor: null });
  }
}

export const sessionTarget = (courseId: string, date: string, block: number) =>
  `clase:${courseId}:${date}:${block}`;
export const activityTarget = (activityId: string) => `actividad:${activityId}`;
export const quickTarget = (courseId: string, period: string) => `captura:${courseId}:${period}`;
export const sheetTarget = (courseId: string, period: string) => `cuadro:${courseId}:${period}`;

type Row = AttendanceView['rows'][number];
export interface OwnChange extends Pick<PendingSave, 'action' | 'input'> {
  /** El servidor ya lo aceptó. */
  confirmed?: boolean;
  /** La revisión en la que quedó lo que modifica, si el servidor ya lo aceptó. */
  revision?: number;
}

/**
 * La clase con lo que se guardó desde este equipo, para seguir trabajando sobre ella. Lo que la
 * consulta ya incluye (su revisión es posterior) no se aplica otra vez.
 */
export function attendanceWithPending(
  view: AttendanceView,
  items: readonly OwnChange[],
): AttendanceView {
  let { session, rows, unverified } = view;
  for (const { action, input, confirmed } of items) {
    if (action === 'attendance' && Number(input.revision) >= session.revision) {
      if (confirmed) unverified = undefined;
      const marks = new Map(
        (input.rows as Pick<Row, 'studentId' | 'status'>[]).map((row) => [row.studentId, row]),
      );
      rows = rows.map((row) => {
        const status = marks.has(row.studentId) ? marks.get(row.studentId)!.status : row.status;
        return attended(status)
          ? { ...row, status }
          : {
              ...row,
              status,
              behavior: null,
              discipline: null,
              participation: null,
              dailyAssessmentRequired: false,
            };
      });
      session = {
        ...session,
        lessonType: input.lessonType as AttendanceView['session']['lessonType'],
        topic: String(input.topic ?? ''),
        notes: String(input.notes ?? ''),
        revision: Number(input.revision) + 1,
        status: statusWithMarks(
          session,
          rows.map((row) => row.status),
        ),
      };
    } else if (
      action === 'daily-assessment' &&
      Number(input.assessmentRevision) >= session.assessmentRevision
    ) {
      const ratings = new Map((input.rows as Row[]).map((row) => [row.studentId, row]));
      const skip = (input.skip ?? []) as NonNullable<
        AttendanceView['session']['skippedDimensions']
      >;
      rows = rows.map((row) => {
        const rating = ratings.get(row.studentId);
        if (!rating) return row;
        if (!attended(row.status)) return { ...row, comment: '', dailyAssessmentRequired: false };
        return {
          ...row,
          behavior: skip.includes('behavior') ? null : rating.behavior,
          discipline: skip.includes('discipline') ? null : rating.discipline,
          participation: skip.includes('participation') ? null : rating.participation,
          comment: rating.comment ?? '',
          dailyAssessmentRequired: true,
        };
      });
      session = {
        ...session,
        skippedDimensions: skip,
        assessmentRevision: Number(input.assessmentRevision) + 1,
      };
    }
  }
  return { session, rows, ...(unverified ? { unverified } : {}) };
}

export function gradesWithPending(view: GradesView, items: readonly OwnChange[]): GradesView {
  let { activity, rows } = view;
  for (const { action, input } of items) {
    if (action !== 'grades' || Number(input.revision) < activity.revision) continue;
    const saved = new Map((input.rows as GradesView['rows']).map((row) => [row.studentId, row]));
    rows = rows.map((row) => {
      const grade = saved.get(row.studentId);
      return grade
        ? {
            ...row,
            score: grade.score,
            criterionLevels: grade.criterionLevels,
            comment: grade.comment ?? '',
          }
        : row;
    });
    activity = { ...activity, revision: Number(input.revision) + 1 };
  }
  return { activity, rows };
}

/** Todas las notas de una tabla. Cada renglón es de una sola captura, así que no se mezclan. */
function sheetScores(view: SheetView): Scores {
  if ('plan' in view)
    return Object.fromEntries(view.rows.map((row) => [row.student.id, row.result.scores]));
  const scores: Scores = {};
  for (const batch of view.batches)
    for (const [studentId, row] of Object.entries(batch.scores))
      scores[studentId] = { ...scores[studentId], ...row };
  return scores;
}
function cellsWithPending(scores: Scores, revision: number, items: readonly OwnChange[]) {
  for (const { input, confirmed, revision: saved = 0 } of items) {
    // Una consulta posterior a lo que el servidor confirmó ya lo incluye, y quizá algo más nuevo.
    if (confirmed && saved <= revision) continue;
    scores = withCells(scores, cellsOf(input)!);
    if (confirmed) revision = saved;
  }
  return { scores, revision };
}
/** La tabla de notas con lo que se guardó desde este equipo. */
export function sheetWithPending<T extends SheetView>(view: T, items: readonly OwnChange[]): T {
  if ('batches' in view)
    return {
      ...view,
      batches: view.batches.map((batch) => ({
        ...batch,
        ...cellsWithPending(
          batch.scores,
          batch.revision,
          items.filter(({ input }) => input.batchId === batch.id),
        ),
      })),
    };
  const { scores, revision } = cellsWithPending(sheetScores(view), view.plan.revision, items);
  return {
    ...view,
    plan: { ...view.plan, revision },
    rows: view.rows.map((row) => ({
      ...row,
      result: { ...row.result, scores: scores[row.student.id]! },
    })),
  };
}

/** Cualquier consulta con lo que se guardó desde este equipo. */
export function withOwnChanges(view: CaptureView, items: readonly OwnChange[]): CaptureView {
  if ('session' in view) return attendanceWithPending(view, items);
  return 'activity' in view ? gradesWithPending(view, items) : sheetWithPending(view, items);
}

/**
 * Clase en blanco para pasar lista sin conexión, con los estudiantes ya cargados. Su revisión es
 * cero: si esa clase ya tenía marcas en el servidor, el envío se detiene y pregunta, no las pisa.
 */
export function blankAttendance(
  course: { id: string; students: { id: string; number: number; name: string; active: boolean }[] },
  date: string,
  block: number,
  today: string,
): AttendanceView {
  return {
    unverified: true,
    session: {
      id: null,
      courseId: course.id,
      date,
      block,
      lessonType: 'teoria',
      topic: '',
      notes: '',
      revision: 0,
      assessmentRevision: 0,
      skippedDimensions: [],
      scheduled: true,
      calendarThrough: '',
      status: sessionStatus(date, [], today),
    },
    rows: course.students
      .filter((student) => student.active)
      .sort((a, b) => a.number - b.number)
      .map((student) => ({
        studentId: student.id,
        number: student.number,
        name: student.name,
        status: null,
        behavior: null,
        discipline: null,
        participation: null,
        participationMax: null,
        dailyAssessmentRequired: false,
        comment: '',
      })),
  };
}

export interface Difference {
  /** Estudiante; vacío cuando es un dato de la clase. */
  name: string;
  field: string;
  mine: string;
  server: string;
}
const markName = Object.fromEntries(ATTENDANCE_MARKS);
const shown = (value: unknown) =>
  value === null || value === undefined ? 'Sin marcar' : value === '' ? 'Vacío' : String(value);

/** Qué cambiaría en el servidor si se envía lo pendiente de este equipo. */
export function differences(view: CaptureView, items: readonly PendingSave[]): Difference[] {
  const found: Difference[] = [];
  const compare = (name: string, field: string, mine: unknown, server: unknown) => {
    if (shown(mine) !== shown(server))
      found.push({ name, field, mine: shown(mine), server: shown(server) });
  };
  if ('batches' in view || 'plan' in view) {
    const [mine, server] = [sheetWithPending(view, items), view].map(sheetScores) as [
      Scores,
      Scores,
    ];
    const edited = new Set(items.flatMap(({ input }) => cellsOf(input)!.map((c) => c.columnId)));
    const [students, columns] =
      'plan' in view
        ? [view.rows.map((row) => row.student), view.plan.columns]
        : [view.students, view.batches.flatMap((batch) => batch.columns)];
    for (const { id: studentId, name } of students)
      for (const { id: columnId, label } of columns)
        if (edited.has(columnId)) {
          const place = { studentId, columnId };
          compare(name, label, scoreAt(mine, place), scoreAt(server, place));
        }
    return found;
  }
  if ('activity' in view) {
    const mine = gradesWithPending(view, chained(items, view));
    mine.rows.forEach((row, index) => {
      const before = view.rows[index]!;
      compare(row.name, 'Nota', row.score, before.score);
      if (
        row.score === before.score &&
        JSON.stringify(row.criterionLevels ?? {}) !== JSON.stringify(before.criterionLevels ?? {})
      )
        compare(row.name, 'Criterios', 'Otros niveles marcados', 'Los guardados');
      compare(row.name, 'Comentario', row.comment, before.comment);
    });
    return found;
  }
  const mine = attendanceWithPending(view, chained(items, view));
  compare('', 'Tema', mine.session.topic, view.session.topic);
  compare('', 'Observación de la clase', mine.session.notes, view.session.notes);
  mine.rows.forEach((row, index) => {
    const before = view.rows[index]!;
    const level = (value: number | null) =>
      qualitativeLevelForScore(value, before.participationMax ?? 10)?.label;
    compare(row.name, 'Asistencia', markName[row.status ?? ''], markName[before.status ?? '']);
    compare(row.name, 'Participación', level(row.participation), level(before.participation));
    compare(row.name, 'Comportamiento', level(row.behavior), level(before.behavior));
    compare(row.name, 'Observación', row.comment, before.comment);
  });
  return found;
}
