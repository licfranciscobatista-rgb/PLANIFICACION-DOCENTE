import { NextRequest, NextResponse } from 'next/server';
import { failure, privateHeaders as headers, requireSameOrigin } from '@/lib/api-response';
import { applyGradebookWorkbookImport, reviewGradebookImport } from '@/lib/gradebook-import';
import { readLimitedFormData } from '@/lib/limited-form';
import { AppError } from '@/lib/model';
import { requestContext } from '@/lib/request-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024;
const TOO_LARGE = 'El archivo Excel supera el límite de 25 MB.';

/**
 * Notas editadas en el libro de calificaciones de un curso. Con `mode=preview` compara sin guardar;
 * con `mode=import` guarda lo que el docente revisó, identificado por `previewHash`. `allowClear`
 * permite que una celda vaciada en Excel borre la nota.
 */
export async function POST(request: NextRequest) {
  try {
    const { owner, service } = await requestContext(request);
    requireSameOrigin(request);
    const form = await readLimitedFormData(request, MAX_WORKBOOK_BYTES, TOO_LARGE);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const file = form.get('file');
    const mode = text('mode') || 'preview';
    if (!(file instanceof File))
      throw new AppError(400, 'Selecciona un libro .xlsx para revisar o importar.');
    if (file.size > MAX_WORKBOOK_BYTES) throw new AppError(413, TOO_LARGE);
    if (!text('courseId')) throw new AppError(400, 'Indica el curso del libro de Excel.');
    if (mode !== 'preview' && mode !== 'import')
      throw new AppError(400, 'Elige revisar o importar el libro.');
    if (mode === 'import' && !text('previewHash'))
      throw new AppError(400, 'Revisa los cambios del libro antes de guardarlos.');

    const input = {
      service,
      ownerId: owner,
      courseId: text('courseId'),
      bytes: new Uint8Array(await file.arrayBuffer()),
      allowClearExistingScores: text('allowClear') === 'true',
    };
    const data =
      mode === 'import'
        ? await applyGradebookWorkbookImport({ ...input, previewHash: text('previewHash') })
        : await reviewGradebookImport(input);
    return NextResponse.json({ data }, { headers });
  } catch (error) {
    return failure(
      error,
      'Importación del libro en Excel',
      'No se pudo procesar el libro. No se guardó ninguna nota.',
    );
  }
}
