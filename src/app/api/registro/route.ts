import JSZip from 'jszip';
import { schoolYears, startSchoolYear } from '@/lib/school-years';
import { NextRequest, NextResponse } from 'next/server';
import { AccessError, demoMode, isAdminIdentity, type OwnerIdentity } from '@/lib/auth';
import {
  download,
  failure,
  fileSlug,
  privateHeaders as headers,
  requireSameOrigin,
} from '@/lib/api-response';
import {
  acceptHandover,
  cancelHandover,
  createHandover,
  listHandovers,
  previewHandover,
  privateNotesDocument,
  followOwnRules,
} from '@/lib/course-handover';
import { verifyDocument } from '@/lib/document-verifier';
import { requestContext } from '@/lib/request-context';
import { buildAttendanceRegisterPdf } from '@/lib/attendance-pdf';
import { buildEvidenceBooklet } from '@/lib/evidence-booklet';
import { buildCourseFinalPdf, buildStudentFamilyPdf } from '@/lib/student-reports-pdf';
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
function requireAdmin(identity: OwnerIdentity) {
  if (!isAdminIdentity(identity))
    throw new AccessError(403, 'Solo el administrador puede ver las cuentas.');
}
function fail(e: unknown) {
  return failure(
    e,
    'Registro',
    'No se completó la operación. Conserva el borrador y vuelve a intentarlo.',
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
    const { identity, db, owner, service } = await requestContext(req);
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
          schoolYears: await schoolYears(db, identity.id),
          account: await service.accountPlan(owner),
          isAdmin: isAdminIdentity(identity),
        };
        break;
      }
      case 'admin-accounts':
        requireAdmin(identity);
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
      case 'early-warnings':
        data = await service.earlyWarnings(owner);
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
        const filename = `registro-asistencia-${fileSlug(summary.course.code)}-${cycle}.pdf`;
        return download(bytes, 'application/pdf', filename);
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
      case 'handovers':
        data = await listHandovers(db, owner);
        break;
      case 'handover-private-notes': {
        const id = q.get('handoverId');
        const notes = await privateNotesDocument(db, owner, id);
        return download(
          new TextEncoder().encode(notes.content),
          'text/markdown; charset=utf-8',
          `observaciones-privadas-${fileSlug(notes.code)}.md`,
        );
      }
      case 'course-insights':
        data = await service.courseInsights(
          owner,
          q.get('courseId') || '',
          q.get('period') || 'P1',
        );
        break;
      case 'student-across-courses':
        data = await service.studentAcrossCourses(
          owner,
          q.get('courseId') || '',
          q.get('studentId') || '',
          q.get('period') || undefined,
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
        if (!courseId || !studentId)
          throw new AppError(400, 'Selecciona un curso y un estudiante para generar el PDF.');
        const family = await service.familyReports(owner, courseId, {
          period: q.get('period') || undefined,
          studentId,
        });
        const [item] = family.reports;
        const bytes = await buildStudentFamilyPdf({ ...family, ...item!, demo: demoMode });
        return download(
          bytes,
          'application/pdf',
          `informe-padres-${fileSlug(family.course.code)}-n${item!.report.student.number}-${family.period.toLowerCase()}.pdf`,
        );
      }
      case 'course-family-pdfs-zip': {
        const courseId = q.get('courseId') || '';
        if (!courseId)
          throw new AppError(400, 'Selecciona un curso para descargar los boletines en lote.');
        const family = await service.familyReports(owner, courseId, {
          period: q.get('period') || undefined,
        });
        if (!family.reports.length)
          throw new AppError(404, 'Este curso no tiene estudiantes activos.', 'NOT_FOUND');
        const zip = new JSZip();
        for (const item of family.reports) {
          const { number, name } = item.report.student;
          zip.file(
            `${String(number).padStart(2, '0')}-${fileSlug(name) || 'estudiante'}.pdf`,
            await buildStudentFamilyPdf({ ...family, ...item, demo: demoMode }),
          );
          // Cede el turno entre un PDF y otro para no detener a los demás docentes conectados.
          await new Promise((resolve) => setImmediate(resolve));
        }
        return download(
          await zip.generateAsync({ type: 'uint8array' }),
          'application/zip',
          `boletines-${fileSlug(family.course.code)}-${family.period.toLowerCase()}.zip`,
        );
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
        return download(
          await buildCourseFinalPdf({ executive, teacherProfile, demo: demoMode }),
          'application/pdf',
          `reporte-final-direccion-${fileSlug(executive.course.code)}-${executive.period.toLowerCase()}.pdf`,
        );
      }
      case 'course-evidence-pdf': {
        const period = q.get('period') || 'ANUAL';
        const booklet = await service.evidenceBooklet(owner, q.get('courseId') || '', period);
        return download(
          await buildEvidenceBooklet(booklet, { demo: demoMode }),
          'application/pdf',
          `cuadernillo-evidencias-${fileSlug(booklet.course.code)}-${period.toLowerCase()}.pdf`,
        );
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
      case 'pending-final-decisions':
        data = await service.pendingFinalDecisions(owner);
        break;
      case 'period-sheet':
        data = await service.periodSheet(owner, q.get('period') || 'P2', q.get('courseId') || '');
        break;
      case 'quick-grades':
        await service.requireQuickCapture(owner, 'matrix', { courseId: q.get('courseId') });
        data = await getQuickGradeSheet(
          db,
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
    const { identity, db, owner, service } = await requestContext(req);
    requireSameOrigin(req);
    const text = await req.text();
    if (text.length > 500_000) throw new AccessError(413, 'El archivo supera el tamaño permitido.');
    let body: { action: string; input: unknown };
    try {
      body = JSON.parse(text);
    } catch {
      throw new AccessError(400, 'El contenido enviado no es válido.');
    }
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
      case 'decide-final-grade':
        data = await service.decideFinalGrade(owner, body.input);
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
        data = await startSchoolYear(db, identity.id, owner, body.input);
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
      case 'verify-document': {
        const input = body.input as { content?: unknown } | null;
        data = await verifyDocument(db, identity.id, input?.content);
        break;
      }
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
      case 'period-sheet-cells':
        await service.requireQuickCapture(owner, 'categoryNotes', quickCaptureTarget(body.input));
        data = await service.savePeriodSheetCells(owner, body.input);
        break;
      case 'quick-grade-create':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await createQuickGradeBatch(db, owner, body.input);
        break;
      case 'quick-grade-add-column':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await addQuickGradeColumn(db, owner, body.input);
        break;
      case 'quick-grade-save':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await saveQuickGradeScores(db, owner, body.input);
        break;
      case 'quick-grade-cells':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await service.saveQuickGradeCells(owner, body.input);
        break;
      case 'quick-grade-save-student':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await saveQuickGradeStudentScores(db, owner, body.input);
        break;
      case 'quick-grade-edit-column':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await editQuickGradeColumn(db, owner, body.input);
        break;
      case 'quick-grade-assign':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await resolveQuickGradeColumn(db, owner, body.input);
        break;
      case 'quick-grade-link-parts':
        await service.requireQuickCapture(owner, 'matrix', quickCaptureTarget(body.input));
        data = await linkQuickGradeParts(db, owner, body.input);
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
      case 'create-handover':
        data = await createHandover(db, service, owner, identity, body.input);
        break;
      case 'cancel-handover':
        data = await cancelHandover(db, owner, body.input);
        break;
      case 'preview-handover':
        data = await previewHandover(db, service, identity, body.input);
        break;
      case 'accept-handover':
        data = await acceptHandover(db, service, identity, body.input);
        break;
      case 'use-own-rules':
        data = await followOwnRules(db, owner, body.input);
        break;
      case 'save-student-followup':
        data = await service.saveStudentFollowup(owner, body.input);
        break;
      case 'register-intervention':
        data = await service.registerIntervention(owner, body.input);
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
        requireAdmin(identity);
        const input = body.input as { query?: unknown } | null;
        data = await service.listAccounts(typeof input?.query === 'string' ? input.query : '');
        break;
      }
      case 'set-account-plan':
        requireAdmin(identity);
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
