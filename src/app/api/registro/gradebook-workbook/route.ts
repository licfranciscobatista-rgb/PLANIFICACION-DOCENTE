import { NextRequest, NextResponse } from 'next/server';
import { AccessError, demoMode, requireOwner } from '@/lib/auth';
import { getDatabase } from '@/lib/db';
import { buildGradebookWorkbook } from '@/lib/gradebook-workbook';
import { AppError, type GradeRow } from '@/lib/model';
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
    'Registro: fallo al exportar libro Excel de calificaciones',
    error instanceof Error ? error.name : 'unknown',
  );
  return NextResponse.json(
    { error: 'No se pudo generar el libro Excel de calificaciones.' },
    { status: 500, headers },
  );
}

export async function GET(request: NextRequest) {
  try {
    const db = await getDatabase();
    const owner = await yearOwner(db, await requireOwner(), request.url);
    const courseId = request.nextUrl.searchParams.get('courseId')?.trim() || '';
    if (!courseId) {
      throw new AppError(400, 'Selecciona un curso para descargar el libro oficial en Excel.');
    }

    const service = new RegistroService(db, serviceOptions());
    const [boot, annualSummary, competencies, teacherProfile] = await Promise.all([
      service.bootstrap(owner),
      service.annualRecovery(owner, courseId),
      service.specificCompetencies(owner),
      service.teacherProfile(owner),
    ]);

    const allCourses = [...boot.courses, ...(boot.archivedCourses ?? [])];
    const course = allCourses.find((item) => item.id === courseId);
    if (!course) {
      throw new AppError(404, 'No se encontró el curso solicitado en este año escolar.', 'NOT_FOUND');
    }

    const courseActivities = boot.activities.filter((item) => item.courseId === courseId);
    const gradeViews = await Promise.all(
      courseActivities.map((act) => service.grades(owner, act.id)),
    );
    const gradesByActivity: Record<string, GradeRow[]> = {};
    for (const view of gradeViews) {
      gradesByActivity[view.activity.id] = view.rows;
    }

    const schoolYear = course.schoolYear || yearForWorkspace(owner);
    const { bytes, integritySha256, fileName } = await buildGradebookWorkbook({
      course,
      teacherProfile,
      schoolYear,
      annualSummary,
      activities: courseActivities,
      specificCompetencies: competencies.filter((item) => item.courseId === courseId),
      gradesByActivity,
    });

    const body = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(body).set(bytes);
    return new NextResponse(body, {
      headers: {
        ...headers,
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': String(bytes.byteLength),
        'X-Workbook-SHA256': integritySha256,
      },
    });
  } catch (error) {
    return fail(error);
  }
}
