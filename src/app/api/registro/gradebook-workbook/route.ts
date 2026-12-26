import { NextRequest } from 'next/server';
import { download, failure } from '@/lib/api-response';
import { buildGradebookWorkbook } from '@/lib/gradebook-workbook';
import { AppError } from '@/lib/model';
import { requestContext } from '@/lib/request-context';
import { yearForWorkspace } from '@/lib/school-years';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Libro de calificaciones de un curso, activo o archivado, en Excel. */
export async function GET(request: NextRequest) {
  try {
    const { owner, service } = await requestContext(request);
    const courseId = request.nextUrl.searchParams.get('courseId')?.trim() || '';
    if (!courseId) throw new AppError(400, 'Selecciona un curso para descargar su libro en Excel.');
    // Comprueba primero que el curso es de esta cuenta.
    const annualSummary = await service.annualRecovery(owner, courseId);
    const [boot, evidence, attendance] = await Promise.all([
      service.bootstrap(owner),
      service.courseEvidence(owner, courseId),
      service.courseAttendance(owner, courseId),
    ]);
    const course = [...boot.courses, ...(boot.archivedCourses ?? [])].find(
      (item) => item.id === courseId,
    )!;
    const { bytes, fileName } = await buildGradebookWorkbook({
      course,
      teacherProfile: boot.teacherProfile,
      schoolYear: course.schoolYear || yearForWorkspace(owner),
      annualSummary,
      ...evidence,
      attendance,
      specificCompetencies: (boot.specificCompetencies ?? []).filter(
        (item) => item.courseId === courseId,
      ),
    });
    return download(
      bytes,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileName,
    );
  } catch (error) {
    return failure(error, 'Libro en Excel', 'No se pudo generar el libro de calificaciones.');
  }
}
