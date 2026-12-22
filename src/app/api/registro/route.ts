import JSZip from 'jszip';
import { yearOwner, schoolYears, startSchoolYear } from '@/lib/school-years';
import { NextRequest, NextResponse } from 'next/server';
import { AccessError, demoMode, requireOwnerIdentity } from '@/lib/auth';
import { getDatabase } from '@/lib/db';
import { RegistroService } from '@/lib/service';
import { buildAttendanceRegisterPdf } from '@/lib/attendance-pdf';
import { buildCourseFinalPdf, buildStudentFamilyPdf } from '@/lib/student-reports-pdf';
import { profileChangesGrade } from '@/lib/profile-grade';
import { numericPeriodScore } from '@/lib/student-profile';
import {
  AppError,
  ActivityInput,
  AttendanceInput,
  DailyAssessmentInput,
  GradesInput,
  RosterRow,
  SharedActivityInput,
} from '@/lib/model';
import {
  addQuickGradeColumn,
  createQuickGradeBatch,
  editQuickGradeColumn,
  getQuickGradeSheet,
  resolveQuickGradeColumn,
  saveQuickGradeScores,
  saveQuickGradeStudentScores,
} from '@/lib/quick-grades';
import { linkQuickGradeParts } from '@/lib/course-period-parts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
function serviceOptions() {
  const simulatedToday = demoMode ? process.env.DEMO_TODAY : undefined;
  const demoNote = demoMode ? process.env.DEMO_NOTE : undefined;
  const seedDemoRoster = demoMode && process.env.DEMO_SEED_ROSTER !== 'false';
  return {
    demo: demoMode,
    enforcePlans: !demoMode,
    ...(demoMode ? { seedDemoRoster } : {}),
    ...(simulatedToday ? { today: () => simulatedToday } : {}),
    ...(demoNote ? { demoNote } : {}),
  };
}
/** Administradores del registro: correos en ADMIN_EMAILS, separados por comas. */
function isAdmin(email: string) {
  if (demoMode || !email) return false;
  const admins = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(email.trim().toLowerCase());
}
function requireAdmin(email: string) {
  if (!isAdmin(email)) throw new AccessError(403, 'Solo el administrador puede ver las cuentas.');
}
function fail(e: unknown) {
  if (e instanceof Error && /COURSE_LOCKED|PERIOD_LOCKED/.test(e.message))
    return NextResponse.json(
      { error: 'El curso o el período está protegido. Revisa el cierre en Administrar cursos.' },
      { status: 409, headers },
    );
  if (e instanceof AccessError || e instanceof AppError)
    return NextResponse.json({ error: e.message }, { status: e.status, headers });
  console.error('Registro: fallo interno', e instanceof Error ? e.name : 'unknown');
  return NextResponse.json(
    { error: 'No se completó la operación. Conserva el borrador y vuelve a intentarlo.' },
    { status: 500, headers },
  );
}
/** The course (or quick-grade matrix) a quick-capture request works on, to apply its own rules. */
function quickCaptureTarget(input: unknown): { courseId?: unknown; batchId?: unknown } | null {
  if (!input || typeof input !== 'object') return null;
  const { courseId, batchId } = input as { courseId?: unknown; batchId?: unknown };
  return { courseId, batchId };
}
export async function GET(req: NextRequest) {
  try {
    const identity = await requireOwnerIdentity();
    const owner = await yearOwner(await getDatabase(), identity.id, req.url);
    const service = new RegistroService(await getDatabase(), serviceOptions());
    const q = req.nextUrl.searchParams;
    const action = q.get('action');
    let data: unknown;
    switch (action) {
      case 'closing-document':
        data = await service.closingDocument(owner, q.get('id') || '');
        break;
      case 'closing-documents':
        data = await service.listClosingArchives(owner);
        break;
      case 'deletion-info':
        data = await service.deletionInfo(owner, q.get('courseId') || '');
        break;
      case 'recyclable-courses':
        data = await service.listRecyclableCourses(identity.id);
        break;
      case 'bootstrap': {
        await service.touchAccount(identity.id, identity.email, identity.name);
        const boot = await service.bootstrap(owner);
        data = {
          ...boot,
          schoolYears: await schoolYears(await getDatabase(), identity.id),
          account: await service.accountPlan(owner),
          isAdmin: isAdmin(identity.email),
        };
        break;
      }
      case 'admin-accounts':
        requireAdmin(identity.email);
        data = await service.listAccounts();
        break;
      case 'attendance':
        data = await service.attendance(
          owner,
          q.get('courseId') || '',
          q.get('date') || '',
          Number(q.get('block') || 1),
        );
        break;
      case 'attendance-alerts':
        data = await service.attendanceAlerts(owner);
        break;
      case 'register-summary':
        data = await service.registerSummary(owner, q.get('courseId') || '');
        break;
      case 'attendance-imports':
        data = await service.attendanceImports(owner);
        break;
      case 'course-sequence-plans':
        data = await service.courseSequencePlans(owner, q.get('courseId') || '');
        break;
      case 'teacher-timetable':
        data = await service.teacherTimetable(owner);
        break;
      case 'home-schedule-overview':
        data = await service.homeScheduleOverview(owner);
        break;
      case 'teacher-profile':
        data = await service.teacherProfile(owner);
        break;
      case 'attendance-register-pdf': {
        const courseId = q.get('courseId') || '';
        if (!courseId) throw new AppError(400, 'Selecciona un curso para descargar su registro.');
        const [summary, teacherProfile] = await Promise.all([
          service.registerSummary(owner, courseId),
          service.teacherProfile(owner),
        ]);
        let bytes: Uint8Array;
        try {
          bytes = await buildAttendanceRegisterPdf(summary, demoMode, teacherProfile);
        } catch (e) {
          if (
            e instanceof Error &&
            e.message === 'No hay sesiones impartidas para generar el registro.'
          )
            throw new AppError(404, e.message, 'NOT_FOUND');
          throw e;
        }
        const cycle = teacherProfile.schoolYear.replace(/[^0-9-]/g, '');
        const filename = `registro-asistencia-${summary.course.code.toLowerCase()}-${cycle}.pdf`;
        const body = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(body).set(bytes);
        return new NextResponse(body, {
          headers: {
            ...headers,
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Content-Length': String(bytes.byteLength),
          },
        });
      }
      case 'grades':
        data = await service.grades(owner, q.get('activityId') || '');
        break;
      case 'indicator-usage':
        data = await service.indicatorUsage(owner);
        break;
      case 'report':
        data = await service.report(
          owner,
          q.get('courseId') || '',
          q.get('studentId') || '',
          q.get('period') || undefined,
          { includeBenchmark: q.get('includeBenchmark') === '1' },
        );
        break;
      case 'student-followups':
        data = await service.studentFollowups(
          owner,
          q.get('courseId') || '',
          q.get('studentId') || '',
        );
        break;
      case 'all-followups':
        data = await service.allFollowups(owner, q.get('courseId') || undefined);
        break;
      case 'family-messages':
        data = await service.familyMessages(owner);
        break;
      case 'teaching-resources':
        data = await service.teachingResources(owner);
        break;
      case 'daily-window':
        data = await service.dailyWindow(owner, q.get('courseId') || '', q.get('period') || '');
        break;
      case 'course-executive-report':
        data = await service.courseExecutiveReport(
          owner,
          q.get('courseId') || '',
          q.get('period') || undefined,
        );
        break;
      case 'student-family-pdf': {
        const courseId = q.get('courseId') || '';
        const studentId = q.get('studentId') || '';
        const period = q.get('period') || undefined;
        if (!courseId || !studentId)
          throw new AppError(400, 'Selecciona un curso y un estudiante para generar el PDF.');
        const [report, followups, teacherProfile, plans, courseProfile] = await Promise.all([
          service.report(owner, courseId, studentId, period),
          service.studentFollowups(owner, courseId, studentId),
          service.teacherProfile(owner),
          service.plansForOwner(owner),
          service.courseEvaluationProfileConfig(owner, courseId),
        ]);
        // Same rules as the student profile and the report to the principal: those of the course.
        const useProfile = profileChangesGrade(courseProfile);
        const orderedPlans = [...plans].sort((a, b) => a.startDate.localeCompare(b.startDate));
        const periodReports = await Promise.all(
          orderedPlans.map((p) =>
            p.period === report.plan.period
              ? Promise.resolve(report)
              : service.report(owner, courseId, studentId, p.period),
          ),
        );
        const periodEvolution = orderedPlans.map((p, idx) => {
          const rep = periodReports[idx]!;
          return {
            period: p.period,
            score: numericPeriodScore(rep, useProfile),
            attendance: rep.attendance.percent,
          };
        });
        const bytes = await buildStudentFamilyPdf({
          report,
          periodEvolution,
          followups,
          teacherProfile,
          useProfileGrade: useProfile,
          passingScore: courseProfile.scale.passingScore,
          demo: demoMode,
        });
        const safeCode = report.course.code.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        const filename = `informe-padres-${safeCode}-n${report.student.number}-${report.plan.period.toLowerCase()}.pdf`;
        const body = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(body).set(bytes);
        return new NextResponse(body, {
          headers: {
            ...headers,
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Content-Length': String(bytes.byteLength),
          },
        });
      }
      case 'course-family-pdfs-zip': {
        const courseId = q.get('courseId') || '';
        const period = q.get('period') || undefined;
        if (!courseId)
          throw new AppError(400, 'Selecciona un curso para descargar los boletines en lote.');
        const [executive, teacherProfile, plans, courseProfile] = await Promise.all([
          service.courseExecutiveReport(owner, courseId, period),
          service.teacherProfile(owner),
          service.plansForOwner(owner),
          service.courseEvaluationProfileConfig(owner, courseId),
        ]);
        const useProfile = profileChangesGrade(courseProfile);
        const orderedPlans = [...plans].sort((a, b) => a.startDate.localeCompare(b.startDate));
        const activeStudents = executive.students.map((s) => s.student).filter((s) => s.active);
        const zip = new JSZip();
        const safeCode = executive.course.code.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        for (const studentItem of activeStudents) {
          const [report, followups] = await Promise.all([
            service.report(owner, courseId, studentItem.id, executive.period),
            service.studentFollowups(owner, courseId, studentItem.id),
          ]);
          const periodReports = await Promise.all(
            orderedPlans.map((p) =>
              p.period === report.plan.period
                ? Promise.resolve(report)
                : service.report(owner, courseId, studentItem.id, p.period),
            ),
          );
          const periodEvolution = orderedPlans.map((p, idx) => {
            const rep = periodReports[idx]!;
            return {
              period: p.period,
              score: numericPeriodScore(rep, useProfile),
              attendance: rep.attendance.percent,
            };
          });
          const pdfBytes = await buildStudentFamilyPdf({
            report,
            periodEvolution,
            followups,
            teacherProfile,
            useProfileGrade: useProfile,
            passingScore: courseProfile.scale.passingScore,
            demo: demoMode,
          });
          const pdfName = `${String(studentItem.number).padStart(2, '0')}-${studentItem.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'estudiante'}.pdf`;
          zip.file(pdfName, pdfBytes);
        }
        const zipBytes = await zip.generateAsync({ type: 'uint8array' });
        const zipFilename = `boletines-${safeCode}-${executive.period.toLowerCase()}.zip`;
        const body = new ArrayBuffer(zipBytes.byteLength);
        new Uint8Array(body).set(zipBytes);
        return new NextResponse(body, {
          headers: {
            ...headers,
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${zipFilename}"`,
            'Content-Length': String(zipBytes.byteLength),
          },
        });
      }
      case 'course-final-pdf': {
        const courseId = q.get('courseId') || '';
        const period = q.get('period') || undefined;
        if (!courseId)
          throw new AppError(400, 'Selecciona un curso para descargar el reporte final.');
        const [executive, teacherProfile] = await Promise.all([
          service.courseExecutiveReport(owner, courseId, period),
          service.teacherProfile(owner),
        ]);
        const bytes = await buildCourseFinalPdf({
          executive,
          teacherProfile,
          demo: demoMode,
        });
        const safeCode = executive.course.code.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        const filename = `reporte-final-direccion-${safeCode}-${executive.period.toLowerCase()}.pdf`;
        const body = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(body).set(bytes);
        return new NextResponse(body, {
          headers: {
            ...headers,
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Content-Length': String(bytes.byteLength),
          },
        });
      }
      case 'competency-summary':
        data = await service.competencySummary(owner, q.get('courseId') || '');
        break;
      case 'teacher-ledger':
        data = await service.teacherLedger(
          owner,
          q.get('period') || undefined,
          q.get('courseId') || undefined,
        );
        break;
      case 'annual-recovery':
        data = await service.annualRecovery(owner, q.get('courseId') || '');
        break;
      case 'period-sheet':
        data = await service.periodSheet(owner, q.get('period') || 'P2', q.get('courseId') || '');
        break;
      case 'quick-grades':
        await service.requireQuickCapture(owner, 'matrix', { courseId: q.get('courseId') });
        data = await getQuickGradeSheet(
          await getDatabase(),
          owner,
          q.get('courseId') || '',
          q.get('period') || 'P2',
        );
        break;
      case 'audit':
        data = await service.audit(owner);
        break;
      case 'export':
        return new NextResponse(JSON.stringify(await service.exportData(owner), null, 2), {
          headers: {
            ...headers,
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="registro-docente-respaldo.json"',
          },
        });
      default:
        return NextResponse.json({ error: 'Operación no reconocida.' }, { status: 400, headers });
    }
    return NextResponse.json({ data }, { headers });
  } catch (e) {
    return fail(e);
  }
}
export async function POST(req: NextRequest) {
  try {
    const identity = await requireOwnerIdentity();
    const owner = await yearOwner(await getDatabase(), identity.id, req.url);
    const origin = req.headers.get('origin');
    const requestUrl = new URL(req.url);
    const firstHeader = (name: string) => req.headers.get(name)?.split(',')[0]?.trim();
    const forwardedHost = firstHeader('x-forwarded-host') || firstHeader('host');
    const forwardedProto = firstHeader('x-forwarded-proto') || requestUrl.protocol.slice(0, -1);
    const expected =
      process.env.NODE_ENV === 'production'
        ? new URL(process.env.APP_URL || req.url).origin
        : forwardedHost
          ? `${forwardedProto}://${forwardedHost}`
          : requestUrl.origin;
    if (!origin || origin !== expected)
      throw new AccessError(403, 'Origen de la solicitud no permitido.');
    const text = await req.text();
    if (text.length > 500_000) throw new AccessError(413, 'El archivo supera el tamaño permitido.');
    let body: { action: string; input: unknown };
    try {
      body = JSON.parse(text);
    } catch {
      throw new AccessError(400, 'El contenido enviado no es válido.');
    }
    const service = new RegistroService(await getDatabase(), serviceOptions());
    let data: unknown;
    switch (body.action) {
      case 'attendance':
        data = await service.saveAttendance(owner, body.input as AttendanceInput);
        break;
      case 'daily-assessment':
        data = await service.saveDailyAssessment(owner, body.input as DailyAssessmentInput);
        break;
      case 'grades':
        data = await service.saveGrades(owner, body.input as GradesInput);
        break;
      case 'save-recoveries':
        data = await service.saveRecoveries(owner, body.input);
        break;
      case 'activity':
        data = await service.createActivity(owner, body.input as ActivityInput);
        break;
      case 'shared-activity':
        data = await service.createSharedActivity(owner, body.input as SharedActivityInput);
        break;
      case 'configure-activity':
        data = await service.configureActivityEvaluation(owner, body.input);
        break;
      case 'activity-grading-state':
        data = await service.setActivityGradingState(owner, body.input);
        break;
      case 'postpone-activity':
        data = await service.postponeActivity(owner, body.input);
        break;
      case 'criterion':
        data = await service.saveEvaluationCriterion(owner, body.input);
        break;
      case 'criteria-import':
        data = await service.importEvaluationCriteria(owner, body.input);
        break;
      case 'archive-criterion': {
        const input = body.input as { id?: unknown } | null;
        data = await service.archiveEvaluationCriterion(
          owner,
          typeof input?.id === 'string' ? input.id : '',
        );
        break;
      }
      case 'course':
        data = await service.createCourse(owner, body.input);
        break;
      case 'course-update':
        data = await service.updateCourse(owner, body.input);
        break;
      case 'configure-course':
        data = await service.configureCourse(owner, body.input);
        break;
      case 'start-school-year':
        data = await startSchoolYear(await getDatabase(), identity.id, owner, body.input);
        break;
      case 'preview-closing':
        data = await service.prepareClosing(owner, body.input);
        break;
      case 'reopen-period':
        data = await service.reopenPeriod(owner, body.input);
        break;
      case 'archive-course':
        data = await service.archiveCourse(owner, body.input);
        break;
      case 'generate-closing-archive':
        data = await service.generateClosingArchive(owner, body.input);
        break;
      case 'delete-course':
        data = await service.deleteCourse(owner, body.input);
        break;
      case 'evaluation-profile':
        data = await service.saveEvaluationProfile(owner, body.input);
        break;
      case 'evaluation-profile-preview':
        data = await service.evaluationProfilePreview(owner, body.input);
        break;
      case 'specific-competencies':
        data = await service.saveSpecificCompetencies(owner, body.input);
        break;
      case 'activity-specific-competency':
        data = await service.assignSpecificCompetency(owner, body.input);
        break;
      case 'teacher-timetable':
        data = await service.saveTeacherTimetable(owner, body.input);
        break;
      case 'teacher-profile':
        data = await service.saveTeacherProfile(owner, body.input);
        break;
      case 'course-sequence-plan':
        data = await service.saveCourseSequencePlan(owner, body.input);
        break;
      case 'archive-course-sequence-plan':
        await service.archiveCourseSequencePlan(owner, body.input);
        data = { archived: true };
        break;
      case 'manage-roster':
        data = await service.manageRoster(owner, body.input);
        break;
      case 'period-sheet-plan':
        data = await service.savePeriodSheetPlan(owner, body.input);
        break;
      case 'period-sheet-grades':
        await service.requireQuickCapture(owner, 'categoryNotes', quickCaptureTarget(body.input));
        data = await service.savePeriodSheetGrades(owner, body.input);
        break;
      case 'quick-grade-create':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await createQuickGradeBatch(await getDatabase(), owner, body.input);
        break;
      case 'quick-grade-add-column':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await addQuickGradeColumn(await getDatabase(), owner, body.input);
        break;
      case 'quick-grade-save':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await saveQuickGradeScores(await getDatabase(), owner, body.input);
        break;
      case 'quick-grade-save-student':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await saveQuickGradeStudentScores(await getDatabase(), owner, body.input);
        break;
      case 'quick-grade-edit-column':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await editQuickGradeColumn(await getDatabase(), owner, body.input);
        break;
      case 'quick-grade-assign':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await resolveQuickGradeColumn(await getDatabase(), owner, body.input);
        break;
      case 'quick-grade-link-parts':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await linkQuickGradeParts(await getDatabase(), owner, body.input);
        break;
      case 'curriculum-sequence':
        data = await service.saveCurriculumSequence(owner, body.input);
        break;
      case 'sequence': {
        const input = body.input as { period?: unknown; sequence?: unknown } | null;
        if (typeof input?.period !== 'string')
          throw new AppError(400, 'Selecciona un período para guardar la secuencia.');
        data = await service.savePlanSequence(
          owner,
          input.period,
          input.sequence as NonNullable<import('@/lib/model').EvaluationPlan['sequence']>,
        );
        break;
      }
      case 'plan':
        data = await service.updatePlan(owner, body.input as import('@/lib/model').EvaluationPlan);
        break;
      case 'activate-plan': {
        const input = body.input as { period?: unknown } | null;
        data = await service.activatePlan(
          owner,
          typeof input?.period === 'string' ? input.period : '',
        );
        break;
      }
      case 'roster': {
        const input = body.input as { courseId: string; rows: RosterRow[] };
        data = await service.importRoster(owner, input.courseId, input.rows);
        break;
      }
      case 'save-student-followup':
        data = await service.saveStudentFollowup(owner, body.input);
        break;
      case 'save-family-message':
        data = await service.saveFamilyMessage(owner, body.input);
        break;
      case 'delete-family-message': {
        const input = body.input as { id?: unknown } | null;
        data = await service.deleteFamilyMessage(owner, input?.id);
        break;
      }
      case 'save-teaching-resource':
        data = await service.saveTeachingResource(owner, body.input);
        break;
      case 'save-daily-window':
        data = await service.saveDailyWindow(owner, body.input);
        break;
      case 'find-accounts': {
        // La búsqueda va en el cuerpo para que el correo no quede en la dirección ni en los registros.
        requireAdmin(identity.email);
        const input = body.input as { query?: unknown } | null;
        data = await service.listAccounts(typeof input?.query === 'string' ? input.query : '');
        break;
      }
      case 'set-account-plan':
        requireAdmin(identity.email);
        data = await service.setAccountPlan(body.input);
        break;
      case 'delete-teaching-resource': {
        const input = body.input as { id?: unknown } | null;
        data = await service.deleteTeachingResource(owner, input?.id);
        break;
      }
      case 'delete-student-followup': {
        const input = body.input as { id?: unknown } | null;
        data = await service.deleteStudentFollowup(owner, input?.id);
        break;
      }
      default:
        throw new AccessError(400, 'Operación no reconocida.');
    }
    return NextResponse.json({ data }, { headers });
  } catch (e) {
    return fail(e);
  }
}
