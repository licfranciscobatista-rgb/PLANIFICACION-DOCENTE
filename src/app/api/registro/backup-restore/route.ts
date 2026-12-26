import { NextRequest, NextResponse } from 'next/server';
import { failure, privateHeaders as headers, requireSameOrigin } from '@/lib/api-response';
import { restoreAccountBackupBundle } from '@/lib/backup-restore';
import { readLimitedFormData } from '@/lib/limited-form';
import { AppError } from '@/lib/model';
import { requestContext } from '@/lib/request-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
const TOO_LARGE = 'El respaldo supera el límite de 50 MB.';
const MODES = ['sql-dry-run', 'restore-into-empty', 'restore-as-new-workspace'] as const;

/**
 * Restaura un respaldo descargado en `/api/registro/backup-bundle`. `mode` elige el destino: el año
 * escolar abierto, si está vacío, o uno nuevo con `targetSchoolYear`. Con `dryRun=true` hace lo mismo
 * y lo deshace: sirve para saber antes si se podrá.
 */
export async function POST(request: NextRequest) {
  try {
    const { identity, db, owner, service } = await requestContext(request);
    requireSameOrigin(request);
    const form = await readLimitedFormData(request, MAX_BUNDLE_BYTES, TOO_LARGE);
    const file = form.get('file');
    const mode = MODES.find((item) => item === String(form.get('mode') || 'sql-dry-run'));
    if (!(file instanceof File))
      throw new AppError(400, 'Selecciona el archivo .zip del respaldo.');
    if (file.size > MAX_BUNDLE_BYTES) throw new AppError(413, TOO_LARGE);
    if (!mode) throw new AppError(400, 'Elige dónde restaurar el respaldo.');
    // La cuenta conserva su registro de siempre aunque la copia vaya a otro año.
    await service.ensureOwner(identity.id);
    const data = await restoreAccountBackupBundle(db, new Uint8Array(await file.arrayBuffer()), {
      accountOwnerId: identity.id,
      targetWorkspaceOwnerId: owner,
      targetSchoolYear: String(form.get('targetSchoolYear') || '').trim() || undefined,
      mode,
      dryRun: form.get('dryRun') === 'true',
      service,
    });
    return NextResponse.json({ data }, { headers });
  } catch (error) {
    return failure(
      error,
      'Restauración de respaldo',
      'No se pudo restaurar el respaldo. No se guardó nada: tu registro sigue igual.',
    );
  }
}
