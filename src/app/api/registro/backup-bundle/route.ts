import { NextRequest, NextResponse } from 'next/server';
import { buildAccountBackupBundle, verifyBackupBundle } from '@/lib/account-backup-bundle';
import {
  download,
  failure,
  privateHeaders as headers,
  requireSameOrigin,
} from '@/lib/api-response';
import { readLimitedFormData } from '@/lib/limited-form';
import { AppError } from '@/lib/model';
import type { CourseAnnualRecoverySummary } from '@/lib/recovery';
import { requestContext } from '@/lib/request-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
const TOO_LARGE = 'El respaldo supera el límite de 50 MB.';

const fail = (error: unknown) =>
  failure(error, 'Respaldo completo', 'No se pudo procesar el respaldo.');

/** Todo el año escolar en un .zip con la huella de cada archivo. */
export async function GET(request: NextRequest) {
  try {
    const { owner, service } = await requestContext(request);
    const exportedWorkspace = await service.exportData(owner);
    // De uno en uno: varias sábanas a la vez ocuparían todas las conexiones con la base.
    const annualSummaries: CourseAnnualRecoverySummary[] = [];
    for (const course of exportedWorkspace.courses)
      annualSummaries.push(await service.annualRecovery(owner, String(course.id)));
    const { bytes, fileName } = await buildAccountBackupBundle({
      exportedWorkspace,
      annualSummaries,
    });
    return download(bytes, 'application/zip', fileName);
  } catch (error) {
    return fail(error);
  }
}

/** Comprueba un respaldo descargado antes. No lee ni cambia nada del registro. */
export async function POST(request: NextRequest) {
  try {
    await requestContext(request);
    requireSameOrigin(request);
    const form = await readLimitedFormData(request, MAX_BUNDLE_BYTES, TOO_LARGE);
    const file = form.get('file');
    if (!(file instanceof File))
      throw new AppError(400, 'Selecciona el archivo .zip del respaldo.');
    if (file.size > MAX_BUNDLE_BYTES) throw new AppError(413, TOO_LARGE);
    const report = await verifyBackupBundle(new Uint8Array(await file.arrayBuffer()));
    return NextResponse.json({ data: report }, { headers });
  } catch (error) {
    return fail(error);
  }
}
