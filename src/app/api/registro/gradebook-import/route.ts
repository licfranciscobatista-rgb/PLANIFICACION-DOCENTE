import { NextRequest, NextResponse } from 'next/server';
import { AccessError, demoMode, requireOwner } from '@/lib/auth';
import { getDatabase } from '@/lib/db';
import {
  applyGradebookWorkbookImport,
  previewGradebookWorkbookImport,
} from '@/lib/gradebook-import';
import { AppError, type GradeRow } from '@/lib/model';
import { yearOwner } from '@/lib/school-years';
import { RegistroService } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const maxWorkbookBytes = 25 * 1024 * 1024;
const tooLargeMsg = 'El archivo Excel supera el límite de 25 MB.';

export function assertSameOrigin(request: Request) {
  const first = (name: string) => request.headers.get(name)?.split(',')[0]?.trim();
  const url = new URL(request.url);
  const host = first('x-forwarded-host') || first('host') || url.host;
  const protocol = first('x-forwarded-proto') || url.protocol.slice(0, -1);
  const allowed = [`${protocol}://${host}`];
  if (process.env.APP_URL) {
    allowed.push(new URL(process.env.APP_URL).origin);
  }
  if (!allowed.includes(request.headers.get('origin') ?? '')) {
    throw new AccessError(403, 'Origen de la solicitud no permitido.');
  }
}

export async function readBoundedFormData(
  request: Request,
  maxBytes: number,
  tooLargeMessage: string,
): Promise<FormData> {
  const limit = maxBytes + 1024 * 1024;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    throw new AppError(413, tooLargeMessage);
  }
  if (!request.body) {
    throw new AppError(400, 'Selecciona un libro .xlsx para revisar o importar.');
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new AppError(413, tooLargeMessage);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return await new Response(body, {
      headers: { 'content-type': request.headers.get('content-type') ?? '' },
    }).formData();
  } catch {
    throw new AppError(400, 'El formulario enviado no es válido.');
  }
}

function serviceOptions() {
  return {
    demo: demoMode,
    enforcePlans: !demoMode,
    ...(demoMode && process.env.DEMO_TODAY ? { today: () => process.env.DEMO_TODAY! } : {}),
    ...(demoMode && process.env.DEMO_NOTE ? { demoNote: process.env.DEMO_NOTE } : {}),
  };
}

function fail(error: unknown) {
  if (error instanceof Error && /COURSE_LOCKED|PERIOD_LOCKED/.test(error.message)) {
    return NextResponse.json(
      { error: 'El curso o el período está protegido en solo lectura.', code: 'COURSE_LOCKED' },
      { status: 409, headers },
    );
  }
  if (error instanceof AccessError || error instanceof AppError) {
    return NextResponse.json(
      { error: error.message, code: error instanceof AppError ? error.code : 'ACCESS_ERROR' },
      { status: error.status, headers },
    );
  }
  const pgCode = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : '';
  if (pgCode === '40001' || pgCode === '40P01' || pgCode === '55P03') {
    return NextResponse.json(
      { error: 'Hay otro guardado en curso sobre los mismos datos. Inténtalo otra vez en un momento.', code: 'BUSY' },
      { status: 409, headers },
    );
  }
  console.error(
    'Registro: fallo al reimportar libro Excel de calificaciones',
    error instanceof Error ? error.name : 'unknown',
    pgCode,
  );
  return NextResponse.json(
    {
      error:
        'No se pudo procesar el libro Excel. Las calificaciones guardadas permanecen intactas.',
    },
    { status: 500, headers },
  );
}

/**
 * POST /api/registro/gradebook-import
 * Form-data:
 * - `file`: libro `.xlsx`
 * - `courseId`: UUID del curso destino
 * - `mode`: `'preview'` | `'import'`
 * - `allowClear` (opcional): `'true'` para permitir borrar notas existentes con celdas vacías
 */
export async function POST(request: NextRequest) {
  try {
    const db = await getDatabase();
    const owner = await yearOwner(db, await requireOwner(), request.url);
    assertSameOrigin(request);

    const form = await readBoundedFormData(request, maxWorkbookBytes, tooLargeMsg);
    const file = form.get('file');
    const courseId = String(form.get('courseId') || '').trim();
    const mode = String(form.get('mode') || 'preview').trim();
    const allowClearExistingScores = String(form.get('allowClear') || '') === 'true';

    if (!(file instanceof File)) {
      throw new AppError(400, 'Selecciona un libro .xlsx para revisar o importar.');
    }
    if (file.size > maxWorkbookBytes) {
      throw new AppError(413, tooLargeMsg);
    }
    if (!courseId) {
      throw new AppError(400, 'Indica el curso destino para comparar el libro Excel.');
    }
    if (mode !== 'preview' && mode !== 'import') {
      throw new AppError(400, 'El modo debe ser "preview" o "import".');
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const service = new RegistroService(db, serviceOptions());

    if (mode === 'import') {
      const result = await applyGradebookWorkbookImport({
        service,
        ownerId: owner,
        courseId,
        bytes,
        allowClearExistingScores,
      });
      return NextResponse.json({ data: result }, { headers });
    }

    const [boot, annualSummary] = await Promise.all([
      service.bootstrap(owner),
      service.annualRecovery(owner, courseId),
    ]);
    const allCourses = [...boot.courses, ...(boot.archivedCourses ?? [])];
    const course = allCourses.find((c) => c.id === courseId);
    if (!course) {
      throw new AppError(404, 'No se encontró el curso seleccionado.', 'NOT_FOUND');
    }
    const courseActivities = boot.activities.filter((a) => a.courseId === courseId);
    const views = await Promise.all(courseActivities.map((a) => service.grades(owner, a.id)));
    const gradesByActivity: Record<string, GradeRow[]> = {};
    for (const v of views) gradesByActivity[v.activity.id] = v.rows;

    const preview = await previewGradebookWorkbookImport({
      bytes,
      course,
      activities: courseActivities,
      gradesByActivity,
      annualSummary,
      allowClearExistingScores,
    });
    return NextResponse.json({ data: preview }, { headers });
  } catch (error) {
    return fail(error);
  }
}
