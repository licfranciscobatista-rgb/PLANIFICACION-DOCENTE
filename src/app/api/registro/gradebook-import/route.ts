import { NextRequest, NextResponse } from 'next/server';
import {
  failure,
  privateHeaders as headers,
  requireSameOrigin,
} from '@/lib/api-response';
import {
  applyGradebookWorkbookImport,
  previewGradebookWorkbookImport,
} from '@/lib/gradebook-import';
import { readLimitedFormData } from '@/lib/limited-form';
import { AppError } from '@/lib/model';
import { requestContext } from '@/lib/request-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024;
const TOO_LARGE = 'El archivo Excel supera el límite de 25 MB.';

const fail = (error: unknown) =>
  failure(
    error,
    'Importación de libro Excel',
    'No se pudo procesar el libro Excel. Las calificaciones guardadas permanecen intactas.',
  );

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
    const { owner, service } = await requestContext(request);
    requireSameOrigin(request);

    const form = await readLimitedFormData(request, MAX_WORKBOOK_BYTES, TOO_LARGE);
    const file = form.get('file');
    const courseId = String(form.get('courseId') || '').trim();
    const mode = String(form.get('mode') || 'preview').trim();
    const allowClearExistingScores = String(form.get('allowClear') || '') === 'true';

    if (!(file instanceof File)) {
      throw new AppError(400, 'Selecciona un libro .xlsx para revisar o importar.');
    }
    if (file.size > MAX_WORKBOOK_BYTES) {
      throw new AppError(413, TOO_LARGE);
    }
    if (!courseId) {
      throw new AppError(400, 'Indica el curso destino para comparar el libro Excel.');
    }
    if (mode !== 'preview' && mode !== 'import') {
      throw new AppError(400, 'El modo debe ser "preview" o "import".');
    }

    const bytes = new Uint8Array(await file.arrayBuffer());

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

    const [boot, annualSummary, evidence] = await Promise.all([
      service.bootstrap(owner),
      service.annualRecovery(owner, courseId),
      service.courseEvidence(owner, courseId),
    ]);
    const allCourses = [...boot.courses, ...(boot.archivedCourses ?? [])];
    const course = allCourses.find((c) => c.id === courseId);
    if (!course) {
      throw new AppError(404, 'No se encontró el curso seleccionado.', 'NOT_FOUND');
    }

    const preview = await previewGradebookWorkbookImport({
      bytes,
      course,
      activities: evidence.activities,
      gradesByActivity: evidence.gradesByActivity,
      annualSummary,
      allowClearExistingScores,
    });
    return NextResponse.json({ data: preview }, { headers });
  } catch (error) {
    return fail(error);
  }
}
