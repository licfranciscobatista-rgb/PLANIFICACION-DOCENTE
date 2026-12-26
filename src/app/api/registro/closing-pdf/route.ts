import { NextRequest, NextResponse } from 'next/server';
import { AccessError, demoMode, requireOwner } from '@/lib/auth';
import { buildClosingArchivePdf } from '@/lib/closing-archive-pdf';
import { getDatabase } from '@/lib/db';
import { AppError } from '@/lib/model';
import { yearForWorkspace, yearOwner } from '@/lib/school-years';
import { RegistroService } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

function serviceOptions() {
  return {
    demo: demoMode,
    enforcePlans: !demoMode,
    ...(demoMode && process.env.DEMO_TODAY ? { today: () => process.env.DEMO_TODAY! } : {}),
    ...(demoMode && process.env.DEMO_NOTE ? { demoNote: process.env.DEMO_NOTE } : {}),
  };
}

function fail(error: unknown) {
  if (error instanceof AccessError || error instanceof AppError) {
    return NextResponse.json({ error: error.message }, { status: error.status, headers });
  }
  console.error(
    'Registro: fallo al generar PDF oficial de acta de cierre',
    error instanceof Error ? error.name : 'unknown',
  );
  return NextResponse.json(
    { error: 'No se pudo generar el PDF oficial del acta de cierre.' },
    { status: 500, headers },
  );
}

export async function GET(request: NextRequest) {
  try {
    const db = await getDatabase();
    const owner = await yearOwner(db, await requireOwner(), request.url);
    const q = request.nextUrl.searchParams;
    const archiveId = q.get('archiveId')?.trim() || '';
    const courseIdParam = q.get('courseId')?.trim() || '';

    if (!archiveId && !courseIdParam) {
      throw new AppError(
        400,
        'Indica archiveId (acta emitida) o courseId (sábana en vivo) para generar el PDF.',
      );
    }

    const service = new RegistroService(db, serviceOptions());
    const [boot, teacherProfile] = await Promise.all([
      service.bootstrap(owner),
      service.teacherProfile(owner),
    ]);
    const allCourses = [...boot.courses, ...(boot.archivedCourses ?? [])];

    const archive = archiveId ? await service.closingDocument(owner, archiveId) : null;
    const targetCourseId = archive?.courseId || courseIdParam;
    const course = targetCourseId
      ? (allCourses.find((item) => item.id === targetCourseId) ?? null)
      : null;

    // Si no hay acta cerrada (o el curso sigue vivo y no tenía summary), cargar resumen anual
    const annualSummary =
      course && (!archive || !archive.summary)
        ? await service.annualRecovery(owner, course.id)
        : null;

    if (!archive && !course) {
      throw new AppError(404, 'No se encontró el curso ni el acta solicitada.', 'NOT_FOUND');
    }

    const schoolYear = archive?.schoolYear || course?.schoolYear || yearForWorkspace(owner);
    const { bytes, computedSha256, pageCount } = await buildClosingArchivePdf({
      archive,
      annualSummary,
      course,
      teacherProfile,
      schoolYear,
      demo: demoMode,
    });

    const rawCode = archive?.courseCode || course?.code || 'curso';
    const safeCode = rawCode.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    const tag = archive ? `${archive.period.toLowerCase()}-v${archive.version}` : 'sabana-anual';
    const fileName = `acta-cierre-${safeCode}-${tag}.pdf`;

    const body = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(body).set(bytes);
    return new NextResponse(body, {
      headers: {
        ...headers,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': String(bytes.byteLength),
        'X-Document-SHA256': computedSha256,
        'X-Document-Pages': String(pageCount),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
