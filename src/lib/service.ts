import { randomUUID } from 'node:crypto';
import { yearForWorkspace } from './school-years';
import {
  deleteFamilyMessage,
  deleteTeachingResource,
  listFamilyMessages,
  listTeachingResources,
  saveFamilyMessage,
  saveTeachingResource,
  type ExtrasContext,
} from './classroom-extras';
import { exportWorkspace } from './backup';
import { batchReader, onceForReader } from './batch-reader';
import { assertCourseOpen, readClosedRules } from './closed-rules';
import type { DBAdapter } from './db';
import {
  type ActivityCategoryKey,
  AppError,
  type AuditEntry,
  type CompetencyKey,
  COURSE_SIZES,
  type EvaluationPlan,
  type SaveReceipt,
  type ServiceOptions,
  type Student,
} from './model';
import { payloadHash, plan, todayInSchool } from './engine';
import classCalendar from './data/class-schedule-2026-27.json';
import {
  readPeriodSheet,
  periodSheetResult,
  savePeriodSheetPlan,
  savePeriodSheetGrades,
  savePeriodSheetCells,
  sheetCellsSchema,
} from './period-sheet';
import { quickCellsSchema, saveQuickGradeCells } from './quick-grades';
import { earlyWarnings, type EarlyWarning } from './early-warning';
import { registerIntervention, type InterventionReceipt } from './interventions';
import { json, num, str } from './values';
import { SCHOOL_YEAR } from './evaluation-profile';
import { attendanceAlerts, type AttendanceAlert } from './attendance-alerts';
import { normalizedPlan, parse, uid, student, periodSheetWeights } from './registro/shared';
import * as sequences from './registro/sequences';
import * as rosters from './registro/roster';
import * as criteria from './registro/criteria';
import * as plans from './registro/plans';
import * as start from './registro/bootstrap';
import * as profiles from './registro/profiles';
import * as activities from './registro/activities';
import * as courses from './registro/courses';
import * as closing from './registro/course-closing';
import * as timetable from './registro/timetable';
import * as attendanceImport from './registro/attendance-import';
import * as attendance from './registro/attendance';
import * as register from './registro/attendance-register';
import * as ledger from './registro/ledger';
import * as grades from './registro/grades';
import * as studentReport from './registro/student-report';
import * as followups from './registro/followups';
import * as courseReports from './registro/course-reports';
import * as annual from './registro/annual';
import * as accounts from './registro/accounts';

/** Cuentas cuyo registro ya se comprobó, por conexión a la base. */
const knownOwners = new WeakMap<DBAdapter, Set<string>>();

/** Los argumentos de una función de dominio, sin el servicio. */
type Args<F> = F extends (service: RegistroService, ...args: infer A) => unknown ? A : never;

/**
 * Entrada única al registro de un docente. Aquí queda lo que todos comparten (dueño, matrícula,
 * bitácora, guardado idempotente); cada dominio vive en su archivo de `./registro` y recibe este
 * servicio como primer argumento.
 */
export class RegistroService {
  constructor(
    readonly db: DBAdapter,
    readonly options: ServiceOptions = {},
  ) {}

  today() {
    return this.options.today?.() ?? todayInSchool();
  }

  /** Este mismo servicio dentro de una transacción ya abierta. */
  within(tx: DBAdapter) {
    return new RegistroService(tx, { ...this.options, readOnly: true });
  }

  /** Este mismo servicio, de solo lectura, para recorrer la lista de un curso sin repetir consultas. */
  forStudents(students: { id: string }[]) {
    return new RegistroService(
      batchReader(
        this.db,
        students.map((item) => item.id),
      ),
      { ...this.options, readOnly: true },
    );
  }

  /** @internal */
  validateOwner(ownerId: string) {
    if (typeof ownerId !== 'string' || ownerId.length < 1 || ownerId.length > 200)
      throw new AppError(401, 'La sesión de usuario no es válida.');
  }

  /** @internal */
  async ensureOwner(ownerId: string) {
    this.validateOwner(ownerId);
    if (this.options.readOnly) return;
    // Un registro ya creado no se borra: basta comprobarlo una vez por proceso. La demo lo repite
    // porque además completa su horario de ejemplo.
    const known = knownOwners.get(this.db) ?? new Set<string>();
    if (known.has(ownerId) && !this.options.demo) return;
    await this.db.transaction(async (tx) => {
      const created = await tx.query(
        'INSERT INTO workspaces(owner_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING owner_id',
        [ownerId],
      );
      if (created.rows.length) {
        const initialPlan = plan();
        await tx.query(
          'INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,true)',
          [ownerId, initialPlan.period, JSON.stringify(initialPlan)],
        );
        if (this.options.demo && this.options.seedDemoRoster !== false)
          for (const [code, size] of Object.entries(COURSE_SIZES)) {
            const id = randomUUID();
            await tx.query('INSERT INTO courses(id,owner_id,code,name) VALUES($1,$2,$3,$4)', [
              id,
              ownerId,
              code,
              '5.º ' + code.slice(1),
            ]);
            for (let n = 1; n <= size; n++)
              await tx.query(
                'INSERT INTO students(id,owner_id,course_id,external_id,number,name) VALUES($1,$2,$3,$4,$5,$6)',
                [
                  randomUUID(),
                  ownerId,
                  id,
                  `${code}-${String(n).padStart(2, '0')}`,
                  n,
                  `Estudiante ${code} ${String(n).padStart(2, '0')}`,
                ],
              );
          }
      }
      const seeded = await tx.query('SELECT 1 FROM scheduled_sessions WHERE owner_id=$1 LIMIT 1', [
        ownerId,
      ]);
      if (!seeded.rows.length && this.options.demo && yearForWorkspace(ownerId) === SCHOOL_YEAR) {
        const courseIds = new Map(
          (
            await tx.query('SELECT id,code FROM courses WHERE owner_id=$1 AND NOT archived', [
              ownerId,
            ])
          ).rows.map((row) => [str(row.code), str(row.id)]),
        );
        const rows = classCalendar.sessions.filter((slot) => courseIds.has(slot.courseCode));
        const params: unknown[] = [];
        const values = rows.map((slot, index) => {
          const courseId = courseIds.get(slot.courseCode)!;
          const start = index * 4 + 1;
          params.push(ownerId, courseId, slot.date, slot.block);
          return `($${start},$${start + 1},$${start + 2}::date,$${start + 3}::integer)`;
        });
        if (values.length)
          await tx.query(
            `INSERT INTO scheduled_sessions(owner_id,course_id,session_date,block) VALUES ${values.join(',')} ON CONFLICT DO NOTHING`,
            params,
          );
      }
    });
    knownOwners.set(this.db, known.add(ownerId));
  }

  /** @internal */
  async currentPlan(ownerId: string, tx = this.db): Promise<EvaluationPlan> {
    const r = await tx.query(
      'SELECT config FROM evaluation_plans WHERE owner_id=$1 AND active=true',
      [ownerId],
    );
    if (!r.rows.length) throw new AppError(409, 'Falta el plan evaluativo activo.');
    return normalizedPlan(json(r.rows[0].config, plan()));
  }

  async activePeriod(ownerId: string): Promise<string> {
    return (await this.currentPlan(ownerId)).period;
  }

  /** @internal */
  async planForPeriod(ownerId: string, period: string, tx = this.db): Promise<EvaluationPlan> {
    const r = await tx.query(
      'SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2',
      [ownerId, period],
    );
    if (!r.rows.length)
      throw new AppError(404, `No hay un plan guardado para ${period}.`, 'NOT_FOUND');
    return normalizedPlan(json(r.rows[0].config, plan()));
  }

  /** @internal */
  async requireCourse(ownerId: string, courseId: string, tx = this.db) {
    parse(uid, courseId);
    const r = await tx.query(
      'SELECT id,code,name,education_level,grade_level,subject,closed_periods FROM courses WHERE owner_id=$1 AND id=$2',
      [ownerId, courseId],
    );
    if (!r.rows.length)
      throw new AppError(404, 'El curso no pertenece a este registro.', 'NOT_FOUND');
    return r.rows[0];
  }

  /** @internal */
  async roster(ownerId: string, courseId: string, tx = this.db) {
    return (
      await tx.query(
        'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
        [ownerId, courseId],
      )
    ).rows.map(student);
  }

  /** @internal */
  validateStudents(rows: { studentId: string }[], roster: Student[]) {
    const valid = new Set(roster.map((x) => x.id)),
      seen = new Set<string>();
    for (const row of rows) {
      if (!valid.has(row.studentId))
        throw new AppError(400, 'Hay un estudiante que no pertenece a este curso.', 'CROSS_COURSE');
      if (seen.has(row.studentId))
        throw new AppError(400, 'Un estudiante aparece más de una vez en el lote.');
      seen.add(row.studentId);
    }
  }

  /** @internal */
  async log(
    tx: DBAdapter,
    ownerId: string,
    operation: string,
    entityId: string,
    before: unknown,
    after: unknown,
  ) {
    await tx.query(
      'INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
      [randomUUID(), ownerId, operation, entityId, JSON.stringify(before), JSON.stringify(after)],
    );
  }

  /** Varias entradas del historial en una sola escritura. */
  async logAll(
    tx: DBAdapter,
    ownerId: string,
    operation: string,
    entries: { entityId: string; before: unknown; after: unknown }[],
  ) {
    await tx.query(
      `INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data)
       SELECT r.id,$1,$2,r.entity_id,r.before_data,r.after_data
       FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,entity_id text,before_data jsonb,after_data jsonb)`,
      [
        ownerId,
        operation,
        JSON.stringify(
          entries.map((entry) => ({
            id: randomUUID(),
            entity_id: entry.entityId,
            before_data: entry.before,
            after_data: entry.after,
          })),
        ),
      ],
    );
  }

  /** Guarda una sola vez por `requestId`: repetir la solicitud devuelve el mismo comprobante. */
  async operation<T extends SaveReceipt>(
    ownerId: string,
    requestId: string,
    payload: unknown,
    work: (tx: DBAdapter, operationId: string) => Promise<T>,
  ): Promise<T> {
    const hash = payloadHash(payload);
    return this.db.transaction(async (tx) => {
      const id = randomUUID();
      const insert = await tx.query(
        'INSERT INTO save_operations(id,owner_id,request_id,payload_hash) VALUES($1,$2,$3,$4) ON CONFLICT(owner_id,request_id) DO NOTHING RETURNING id',
        [id, ownerId, requestId, hash],
      );
      if (!insert.rows.length) {
        const existing = (
          await tx.query(
            'SELECT payload_hash,receipt FROM save_operations WHERE owner_id=$1 AND request_id=$2',
            [ownerId, requestId],
          )
        ).rows[0];
        if (!existing || existing.payload_hash !== hash)
          throw new AppError(
            409,
            'Este identificador de guardado ya se utilizó con otros datos.',
            'IDEMPOTENCY_CONFLICT',
          );
        const receipt = json<T | null>(existing.receipt, null);
        if (!receipt)
          throw new AppError(
            409,
            'El guardado está en curso. Reintenta con el mismo identificador.',
          );
        return { ...receipt, replayed: true };
      }
      const receipt = await work(tx, id);
      await tx.query(
        'UPDATE save_operations SET receipt=$3::jsonb WHERE owner_id=$1 AND request_id=$2',
        [ownerId, requestId, JSON.stringify(receipt)],
      );
      return receipt;
    });
  }

  /** @internal */
  async courseCodeLabel(ownerId: string, courseId: string, tx: DBAdapter = this.db) {
    const row = (
      await tx.query('SELECT code FROM courses WHERE owner_id=$1 AND id=$2', [ownerId, courseId])
    ).rows[0];
    return row ? str(row.code) : 'este curso';
  }

  /** Estudiantes bajo 85 % de asistencia en el último mes con clases de cada curso activo. */
  /** Estudiantes que conviene atender ya, con los motivos y lo que se esté haciendo por ellos. */
  async earlyWarnings(ownerId: string): Promise<EarlyWarning[]> {
    await this.ensureOwner(ownerId);
    return earlyWarnings({
      db: this.db,
      ownerId,
      today: this.today(),
      activePeriod: await this.activePeriod(ownerId),
      passingScore: async (courseId) =>
        (await this.courseEvaluationProfileConfig(ownerId, courseId)).scale.passingScore,
    });
  }

  /** Citación o acuerdo con la familia, en la bitácora y, si es citación, con su mensaje. */
  async registerIntervention(ownerId: string, input: unknown): Promise<InterventionReceipt> {
    await this.ensureOwner(ownerId);
    return registerIntervention(this, ownerId, input);
  }

  async attendanceAlerts(ownerId: string): Promise<AttendanceAlert[]> {
    await this.ensureOwner(ownerId);
    const courses = await this.db.query(
      'SELECT id,code FROM courses WHERE owner_id=$1 AND NOT archived ORDER BY code',
      [ownerId],
    );
    // Los cursos se leen a la vez: con la base en la nube, uno tras otro suma la espera de cada uno.
    const sources = await Promise.all(
      courses.rows.map(async (course) => ({
        courseId: str(course.id),
        courseCode: str(course.code),
        months: (await this.registerSummary(ownerId, str(course.id))).months,
      })),
    );
    return attendanceAlerts(sources, this.today());
  }

  async periodSheet(ownerId: string, period: string, courseId: string) {
    await this.ensureOwner(ownerId);
    const closed = courseId
      ? (await readClosedRules(this.db, ownerId, parse(uid, courseId))).get(period)
      : undefined;
    const sheetPlan = closed?.sheet ?? (await readPeriodSheet(this.db, ownerId, period));
    let categories: {
      key: ActivityCategoryKey;
      label: string;
      weight: number;
      dailyMax: number | null;
      competency: CompetencyKey | null;
      group?: string;
      dailyWeights: EvaluationPlan['categories'][number]['dailyWeights'];
    }[] = [];
    let categoryWeights: Record<string, number> = {};
    try {
      const evaluationPlan = closed?.plan
        ? normalizedPlan(closed.plan)
        : await this.planForPeriod(ownerId, period);
      categories = evaluationPlan.categories.map(
        ({ key, label, weight, dailyMax, competency, group, dailyWeights }) => ({
          key,
          label,
          weight,
          dailyMax,
          competency,
          dailyWeights,
          ...(group ? { group } : {}),
        }),
      );
      categoryWeights = periodSheetWeights(evaluationPlan.categories);
    } catch (error) {
      if (
        !(error instanceof AppError && error.status === 404) ||
        sheetPlan.columns.some((column) => Boolean(column.category))
      )
        throw error;
    }
    if (!courseId) return { plan: sheetPlan, courseId, categories, rows: [] };
    await this.requireCourse(ownerId, courseId);
    const roster = await this.roster(ownerId, courseId);
    const grades = (
      await this.db.query(
        'SELECT student_id,column_id,score FROM period_scores WHERE owner_id=$1 AND period=$2 AND course_id=$3',
        [ownerId, period, courseId],
      )
    ).rows;
    return {
      plan: sheetPlan,
      courseId,
      categories,
      rows: roster.map((student) => ({
        student,
        result: periodSheetResult(
          sheetPlan,
          Object.fromEntries(
            grades
              .filter((row) => row.student_id === student.id)
              .map((row) => [str(row.column_id), num(row.score)]),
          ),
          categoryWeights,
        ),
      })),
    };
  }

  async savePeriodSheetPlan(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    const period =
      typeof input === 'object' && input !== null && 'period' in input
        ? String((input as { period: unknown }).period)
        : '';
    const courseId = uid.safeParse((input as { courseId?: unknown } | null)?.courseId).data;
    let categoryWeights: Record<string, number> = {};
    try {
      // Un curso recibido de otro docente se rige por las reglas que traía.
      const own = courseId && (await readClosedRules(this.db, ownerId, courseId)).get(period);
      const evaluationPlan =
        own && own.inherited && own.plan
          ? normalizedPlan(own.plan)
          : await this.planForPeriod(ownerId, period);
      categoryWeights = periodSheetWeights(evaluationPlan.categories);
    } catch (error) {
      if (!(error instanceof AppError && error.status === 404)) throw error;
    }
    return savePeriodSheetPlan(this.db, ownerId, input, categoryWeights);
  }

  async savePeriodSheetGrades(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    return savePeriodSheetGrades(this.db, ownerId, input);
  }

  /** Notas que cambiaron en el cuadro de un curso. Repetir el envío no las guarda dos veces. */
  async savePeriodSheetCells(ownerId: string, input: unknown) {
    const value = parse(sheetCellsSchema, input);
    await this.ensureOwner(ownerId);
    return this.saveCells(ownerId, 'period-sheet-cells', value, value.courseId, (tx) =>
      savePeriodSheetCells(tx, ownerId, value),
    );
  }

  /** Notas que cambiaron en una captura directa. Repetir el envío no las guarda dos veces. */
  async saveQuickGradeCells(ownerId: string, input: unknown) {
    const value = parse(quickCellsSchema, input);
    await this.ensureOwner(ownerId);
    return this.saveCells(ownerId, 'quick-grade-cells', value, value.batchId, (tx) =>
      saveQuickGradeCells(tx, ownerId, value),
    );
  }

  private saveCells(
    ownerId: string,
    operation: string,
    value: { requestId: string; courseId: string; period: string },
    entityId: string,
    save: (tx: DBAdapter) => Promise<{ revision: number; savedRows: number }>,
  ): Promise<SaveReceipt> {
    const { requestId, courseId, period } = value;
    return this.operation(ownerId, requestId, { operation, ...value }, async (tx, operationId) => {
      await this.assertCourseEditable(tx, ownerId, courseId, period);
      return {
        requestId,
        operationId,
        entityId,
        ...(await save(tx)),
        replayed: false,
        savedAt: new Date().toISOString(),
      };
    });
  }

  async audit(ownerId: string): Promise<AuditEntry[]> {
    await this.ensureOwner(ownerId);
    return (
      await this.db.query(
        'SELECT id,operation,entity_id,created_at::text AS created_at,before_data,after_data FROM audit_entries WHERE owner_id=$1 ORDER BY created_at DESC,id DESC LIMIT 200',
        [ownerId],
      )
    ).rows.map((r) => ({
      id: str(r.id),
      operation: str(r.operation),
      entityId: str(r.entity_id),
      createdAt: str(r.created_at),
      before: json(r.before_data, null),
      after: json(r.after_data, null),
    }));
  }

  async exportData(ownerId: string) {
    await this.ensureOwner(ownerId);
    return this.db.transaction((tx) => exportWorkspace(tx, ownerId));
  }

  private extrasContext(ownerId: string): ExtrasContext {
    return {
      db: this.db,
      ownerId,
      readOnly: Boolean(this.options.readOnly),
      requireCourse: async (courseId, tx) => {
        await this.requireCourse(ownerId, courseId, tx);
      },
      studentIds: async (courseId, tx) =>
        (await this.roster(ownerId, courseId, tx)).map((student) => student.id),
      log: (tx, operation, entityId, before, after) =>
        this.log(tx, ownerId, operation, entityId, before, after),
    };
  }

  async familyMessages(ownerId: string) {
    await this.ensureOwner(ownerId);
    return listFamilyMessages(this.extrasContext(ownerId));
  }

  async saveFamilyMessage(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    return saveFamilyMessage(this.extrasContext(ownerId), input);
  }

  async deleteFamilyMessage(ownerId: string, id: unknown) {
    await this.ensureOwner(ownerId);
    return deleteFamilyMessage(this.extrasContext(ownerId), id);
  }

  async teachingResources(ownerId: string) {
    await this.ensureOwner(ownerId);
    return listTeachingResources(this.extrasContext(ownerId));
  }

  async saveTeachingResource(ownerId: string, input: unknown) {
    await this.ensureOwner(ownerId);
    return saveTeachingResource(this.extrasContext(ownerId), input);
  }

  async deleteTeachingResource(ownerId: string, id: unknown) {
    await this.ensureOwner(ownerId);
    return deleteTeachingResource(this.extrasContext(ownerId), id);
  }

  /* Lo que la aplicación necesita al abrir: cursos, matrícula, planes, actividades y perfil · registro/bootstrap */

  bootstrap(...args: Args<typeof start.bootstrap>) {
    return start.bootstrap(this, ...args);
  }

  /* Informe de un estudiante en un período: asistencia, actividades, competencias y nota · registro/student-report */

  report(...args: Args<typeof studentReport.report>) {
    return onceForReader(this.db, ['report', ...args], () => studentReport.report(this, ...args));
  }

  /* Cuadro del docente: la nota de cada estudiante por categoría en un período · registro/ledger */

  teacherLedger(...args: Args<typeof ledger.teacherLedger>) {
    return ledger.teacherLedger(this, ...args);
  }

  /* Pasar lista y valorar el día: lectura y guardado de una clase · registro/attendance */

  attendance(...args: Args<typeof attendance.attendance>) {
    return attendance.attendance(this, ...args);
  }

  saveAttendance(...args: Args<typeof attendance.saveAttendance>) {
    return attendance.saveAttendance(this, ...args);
  }

  saveDailyAssessment(...args: Args<typeof attendance.saveDailyAssessment>) {
    return attendance.saveDailyAssessment(this, ...args);
  }

  dailyWindow(...args: Args<typeof attendance.dailyWindow>) {
    return attendance.dailyWindow(this, ...args);
  }

  saveDailyWindow(...args: Args<typeof attendance.saveDailyWindow>) {
    return attendance.saveDailyWindow(this, ...args);
  }

  /* Registro oficial de asistencia: clases, semanas, meses y total de cada estudiante · registro/attendance-register */

  registerSummary(...args: Args<typeof register.registerSummary>) {
    return register.registerSummary(this, ...args);
  }

  courseAttendance(...args: Args<typeof register.courseAttendance>) {
    return register.courseAttendance(this, ...args);
  }

  /* Asistencia desde Excel: vista previa, importación y reversión de un lote · registro/attendance-import */

  previewAttendanceImport(...args: Args<typeof attendanceImport.previewAttendanceImport>) {
    return attendanceImport.previewAttendanceImport(this, ...args);
  }

  importAttendance(...args: Args<typeof attendanceImport.importAttendance>) {
    return attendanceImport.importAttendance(this, ...args);
  }

  revertAttendanceImport(...args: Args<typeof attendanceImport.revertAttendanceImport>) {
    return attendanceImport.revertAttendanceImport(this, ...args);
  }

  attendanceImports(...args: Args<typeof attendanceImport.attendanceImports>) {
    return attendanceImport.attendanceImports(this, ...args);
  }

  /* Informes de un curso completo, leídos una vez para toda la lista · registro/course-reports */

  courseExecutiveReport(...args: Args<typeof courseReports.courseExecutiveReport>) {
    return courseReports.courseExecutiveReport(this, ...args);
  }

  familyReports(...args: Args<typeof courseReports.familyReports>) {
    return courseReports.familyReports(this, ...args);
  }

  courseInsights(...args: Args<typeof courseReports.courseInsights>) {
    return courseReports.courseInsights(this, ...args);
  }

  periodReports(...args: Args<typeof courseReports.periodReports>) {
    return courseReports.periodReports(this, ...args);
  }

  evidenceBooklet(...args: Args<typeof courseReports.evidenceBooklet>) {
    return courseReports.evidenceBooklet(this, ...args);
  }

  courseEvidence(...args: Args<typeof courseReports.courseEvidence>) {
    return courseReports.courseEvidence(this, ...args);
  }

  studentAcrossCourses(...args: Args<typeof courseReports.studentAcrossCourses>) {
    return courseReports.studentAcrossCourses(this, ...args);
  }

  competencySummary(...args: Args<typeof courseReports.competencySummary>) {
    return courseReports.competencySummary(this, ...args);
  }

  /* Cierre del año: recuperaciones, completivo, extraordinario y situación final · registro/annual */

  annualRecovery(...args: Args<typeof annual.annualRecovery>) {
    return annual.annualRecovery(this, ...args);
  }

  saveRecoveries(...args: Args<typeof annual.saveRecoveries>) {
    return annual.saveRecoveries(this, ...args);
  }

  pendingFinalDecisions(...args: Args<typeof annual.pendingFinalDecisions>) {
    return annual.pendingFinalDecisions(this, ...args);
  }

  decideFinalGrade(...args: Args<typeof annual.decideFinalGrade>) {
    return annual.decideFinalGrade(this, ...args);
  }

  /* Actividades: crear, compartir, configurar su evaluación, activar y posponer · registro/activities */

  requireQuickCapture(...args: Args<typeof activities.requireQuickCapture>) {
    return activities.requireQuickCapture(this, ...args);
  }

  createActivity(...args: Args<typeof activities.createActivity>) {
    return activities.createActivity(this, ...args);
  }

  createSharedActivity(...args: Args<typeof activities.createSharedActivity>) {
    return activities.createSharedActivity(this, ...args);
  }

  configureActivityEvaluation(...args: Args<typeof activities.configureActivityEvaluation>) {
    return activities.configureActivityEvaluation(this, ...args);
  }

  setActivityGradingState(...args: Args<typeof activities.setActivityGradingState>) {
    return activities.setActivityGradingState(this, ...args);
  }

  postponeActivity(...args: Args<typeof activities.postponeActivity>) {
    return activities.postponeActivity(this, ...args);
  }

  /* Notas de una actividad e indicadores ya evaluados · registro/grades */

  /** @internal */
  gradesView(...args: Args<typeof grades.gradesView>) {
    return grades.gradesView(this, ...args);
  }

  grades(...args: Args<typeof grades.grades>) {
    return grades.grades(this, ...args);
  }

  indicatorUsage(...args: Args<typeof grades.indicatorUsage>) {
    return grades.indicatorUsage(this, ...args);
  }

  saveGrades(...args: Args<typeof grades.saveGrades>) {
    return grades.saveGrades(this, ...args);
  }

  /* Criterios de evaluación y competencias específicas · registro/criteria */

  /** @internal */
  evaluationCriteria(...args: Args<typeof criteria.evaluationCriteria>) {
    return criteria.evaluationCriteria(this, ...args);
  }

  /** @internal */
  persistActivityCriteria(...args: Args<typeof criteria.persistActivityCriteria>) {
    return criteria.persistActivityCriteria(this, ...args);
  }

  /** @internal */
  activityWithCriteria(...args: Args<typeof criteria.activityWithCriteria>) {
    return criteria.activityWithCriteria(this, ...args);
  }

  /** @internal */
  activitiesWithCriteria(...args: Args<typeof criteria.activitiesWithCriteria>) {
    return criteria.activitiesWithCriteria(this, ...args);
  }

  specificCompetencies(...args: Args<typeof criteria.specificCompetencies>) {
    return criteria.specificCompetencies(this, ...args);
  }

  saveSpecificCompetencies(...args: Args<typeof criteria.saveSpecificCompetencies>) {
    return criteria.saveSpecificCompetencies(this, ...args);
  }

  assignSpecificCompetency(...args: Args<typeof criteria.assignSpecificCompetency>) {
    return criteria.assignSpecificCompetency(this, ...args);
  }

  saveEvaluationCriterion(...args: Args<typeof criteria.saveEvaluationCriterion>) {
    return criteria.saveEvaluationCriterion(this, ...args);
  }

  importEvaluationCriteria(...args: Args<typeof criteria.importEvaluationCriteria>) {
    return criteria.importEvaluationCriteria(this, ...args);
  }

  archiveEvaluationCriterion(...args: Args<typeof criteria.archiveEvaluationCriterion>) {
    return criteria.archiveEvaluationCriterion(this, ...args);
  }

  /* Cursos: crear, reciclar entre años y editar sus datos · registro/courses */

  createCourse(...args: Args<typeof courses.createCourse>) {
    return courses.createCourse(this, ...args);
  }

  updateCourse(...args: Args<typeof courses.updateCourse>) {
    return courses.updateCourse(this, ...args);
  }

  listRecyclableCourses(...args: Args<typeof courses.listRecyclableCourses>) {
    return courses.listRecyclableCourses(this, ...args);
  }

  configureCourse(...args: Args<typeof courses.configureCourse>) {
    return courses.configureCourse(this, ...args);
  }

  /* Cierre de períodos, archivado, borrado y actas de un curso · registro/course-closing */

  listClosingArchives(...args: Args<typeof closing.listClosingArchives>) {
    return closing.listClosingArchives(this, ...args);
  }

  closingDocument(...args: Args<typeof closing.closingDocument>) {
    return closing.closingDocument(this, ...args);
  }

  deletionInfo(...args: Args<typeof closing.deletionInfo>) {
    return closing.deletionInfo(this, ...args);
  }

  reopenPeriod(...args: Args<typeof closing.reopenPeriod>) {
    return closing.reopenPeriod(this, ...args);
  }

  archiveCourse(...args: Args<typeof closing.archiveCourse>) {
    return closing.archiveCourse(this, ...args);
  }

  /** @internal */
  assertCourseEditable(...args: Parameters<typeof assertCourseOpen>) {
    return assertCourseOpen(...args);
  }

  generateClosingArchive(...args: Args<typeof closing.generateClosingArchive>) {
    return closing.generateClosingArchive(this, ...args);
  }

  prepareClosing(...args: Args<typeof closing.prepareClosing>) {
    return closing.prepareClosing(this, ...args);
  }

  deleteCourse(...args: Args<typeof closing.deleteCourse>) {
    return closing.deleteCourse(this, ...args);
  }

  /* Horario semanal del docente y lo que toca hoy en Inicio · registro/timetable */

  teacherTimetable(...args: Args<typeof timetable.teacherTimetable>) {
    return timetable.teacherTimetable(this, ...args);
  }

  homeScheduleOverview(...args: Args<typeof timetable.homeScheduleOverview>) {
    return timetable.homeScheduleOverview(this, ...args);
  }

  saveTeacherTimetable(...args: Args<typeof timetable.saveTeacherTimetable>) {
    return timetable.saveTeacherTimetable(this, ...args);
  }

  /* Secuencias didácticas: la del docente, la de cada plan y la de cada curso · registro/sequences */

  /** @internal */
  curriculumSequence(...args: Args<typeof sequences.curriculumSequence>) {
    return sequences.curriculumSequence(this, ...args);
  }

  courseSequencePlans(...args: Args<typeof sequences.courseSequencePlans>) {
    return sequences.courseSequencePlans(this, ...args);
  }

  saveCourseSequencePlan(...args: Args<typeof sequences.saveCourseSequencePlan>) {
    return sequences.saveCourseSequencePlan(this, ...args);
  }

  archiveCourseSequencePlan(...args: Args<typeof sequences.archiveCourseSequencePlan>) {
    return sequences.archiveCourseSequencePlan(this, ...args);
  }

  savePlanSequence(...args: Args<typeof sequences.savePlanSequence>) {
    return sequences.savePlanSequence(this, ...args);
  }

  saveCurriculumSequence(...args: Args<typeof sequences.saveCurriculumSequence>) {
    return sequences.saveCurriculumSequence(this, ...args);
  }

  /* Planes de evaluación de los períodos · registro/plans */

  plansForOwner(...args: Args<typeof plans.plansForOwner>) {
    return plans.plansForOwner(this, ...args);
  }

  /** @internal */
  coursePlans(...args: Args<typeof plans.coursePlans>) {
    return plans.coursePlans(this, ...args);
  }

  activatePlan(...args: Args<typeof plans.activatePlan>) {
    return plans.activatePlan(this, ...args);
  }

  updatePlan(...args: Args<typeof plans.updatePlan>) {
    return plans.updatePlan(this, ...args);
  }

  /* Perfil del docente y perfil de evaluación, el de la cuenta y el de cada curso · registro/profiles */

  teacherProfile(...args: Args<typeof profiles.teacherProfile>) {
    return profiles.teacherProfile(this, ...args);
  }

  saveTeacherProfile(...args: Args<typeof profiles.saveTeacherProfile>) {
    return profiles.saveTeacherProfile(this, ...args);
  }

  evaluationProfile(...args: Args<typeof profiles.evaluationProfile>) {
    return profiles.evaluationProfile(this, ...args);
  }

  courseEvaluationProfileConfig(...args: Args<typeof profiles.courseEvaluationProfileConfig>) {
    return profiles.courseEvaluationProfileConfig(this, ...args);
  }

  /** @internal */
  resolveEvaluationProfile(...args: Args<typeof profiles.resolveEvaluationProfile>) {
    return profiles.resolveEvaluationProfile(this, ...args);
  }

  saveEvaluationProfile(...args: Args<typeof profiles.saveEvaluationProfile>) {
    return profiles.saveEvaluationProfile(this, ...args);
  }

  evaluationProfilePreview(...args: Args<typeof profiles.evaluationProfilePreview>) {
    return profiles.evaluationProfilePreview(this, ...args);
  }

  /* Matrícula: importar listas y agregar, editar o retirar estudiantes · registro/roster */

  /** @internal */
  insertStudents(...args: Args<typeof rosters.insertStudents>) {
    return rosters.insertStudents(this, ...args);
  }

  previewRosterImport(...args: Args<typeof rosters.previewRosterImport>) {
    return rosters.previewRosterImport(this, ...args);
  }

  importRosters(...args: Args<typeof rosters.importRosters>) {
    return rosters.importRosters(this, ...args);
  }

  manageRoster(...args: Args<typeof rosters.manageRoster>) {
    return rosters.manageRoster(this, ...args);
  }

  importRoster(...args: Args<typeof rosters.importRoster>) {
    return rosters.importRoster(this, ...args);
  }

  /* Bitácora de seguimiento de los estudiantes · registro/followups */

  studentFollowups(...args: Args<typeof followups.studentFollowups>) {
    return followups.studentFollowups(this, ...args);
  }

  saveStudentFollowup(...args: Args<typeof followups.saveStudentFollowup>) {
    return followups.saveStudentFollowup(this, ...args);
  }

  deleteStudentFollowup(...args: Args<typeof followups.deleteStudentFollowup>) {
    return followups.deleteStudentFollowup(this, ...args);
  }

  allFollowups(...args: Args<typeof followups.allFollowups>) {
    return followups.allFollowups(this, ...args);
  }

  /* Cuentas de docentes: límite de la gratuita y administración de planes · registro/accounts */

  /** @internal */
  activeStudentCount(...args: Args<typeof accounts.activeStudentCount>) {
    return accounts.activeStudentCount(this, ...args);
  }

  accountPlan(...args: Args<typeof accounts.accountPlan>) {
    return accounts.accountPlan(this, ...args);
  }

  /** @internal */
  assertStudentLimit(...args: Args<typeof accounts.assertStudentLimit>) {
    return accounts.assertStudentLimit(this, ...args);
  }

  touchAccount(...args: Args<typeof accounts.touchAccount>) {
    return accounts.touchAccount(this, ...args);
  }

  listAccounts(...args: Args<typeof accounts.listAccounts>) {
    return accounts.listAccounts(this, ...args);
  }

  setAccountPlan(...args: Args<typeof accounts.setAccountPlan>) {
    return accounts.setAccountPlan(this, ...args);
  }
}
