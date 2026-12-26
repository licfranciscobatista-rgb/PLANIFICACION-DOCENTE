import { NextRequest } from 'next/server';
import { download, failure, fileSlug } from '@/lib/api-response';
import { demoMode } from '@/lib/auth';
import { buildClosingArchivePdf } from '@/lib/closing-archive-pdf';
import { AppError } from '@/lib/model';
import { requestContext } from '@/lib/request-context';
import { yearForWorkspace } from '@/lib/school-years';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Versión para firmar de un acta emitida (`archiveId`) o de la sábana actual (`courseId`). */
export async function GET(request: NextRequest) {
  try {
    const { owner, service } = await requestContext(request);
    const params = request.nextUrl.searchParams;
    const archiveId = params.get('archiveId')?.trim();
    const requested = params.get('courseId')?.trim();
    if (!archiveId && !requested) throw new AppError(400, 'Selecciona un acta o un curso.');
    const archive = archiveId ? (await service.closingDocument(owner, archiveId))! : null;
    // Un acta se imprime aunque el curso ya no esté en la cuenta: lleva su propia copia de los datos.
    const boot = await service.bootstrap(owner);
    const courseId = archive ? archive.courseId : requested;
    const course =
      [...boot.courses, ...(boot.archivedCourses ?? [])].find((item) => item.id === courseId) ??
      null;
    if (!archive && !course) throw new AppError(404, 'No se encontró el curso.', 'NOT_FOUND');
    const { bytes } = await buildClosingArchivePdf({
      archive,
      annualSummary:
        course && !archive?.summary ? await service.annualRecovery(owner, course.id) : null,
      course,
      teacherProfile: boot.teacherProfile,
      schoolYear: archive?.schoolYear || course?.schoolYear || yearForWorkspace(owner),
      demo: demoMode,
    });
    const code = fileSlug(archive?.courseCode ?? course!.code);
    return download(
      bytes,
      'application/pdf',
      archive
        ? `acta-${code}-${archive.period.toLowerCase()}-v${archive.version}.pdf`
        : `sabana-anual-${code}.pdf`,
    );
  } catch (error) {
    return failure(error, 'Acta en PDF', 'No se pudo generar el PDF del acta.');
  }
}
