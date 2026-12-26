import { NextRequest, NextResponse } from 'next/server';
import {
  failure,
  privateHeaders as headers,
  requireSameOrigin,
} from '@/lib/api-response';
import {
  restoreAccountBackupBundle,
  type RestoreExecutionMode,
} from '@/lib/backup-restore';
import { readLimitedFormData } from '@/lib/limited-form';
import { AppError } from '@/lib/model';
import { requestContext } from '@/lib/request-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
const TOO_LARGE = 'El paquete .zip supera el límite permitido de 50 MB.';

const fail = (error: unknown) =>
  failure(
    error,
    'Restauración de respaldo',
    'No se pudo completar la restauración. La transacción se revirtió íntegramente sin alterar tus datos.',
  );

/**
 * POST /api/registro/backup-restore
 * Form-data:
 * - `file`: archivo `.zip` generado por `/api/registro/backup-bundle`
 * - `mode`: `'sql-dry-run'` | `'restore-into-empty'` | `'restore-as-new-workspace'`
 * - `targetSchoolYear` (opcional, `YYYY-YYYY` para `restore-as-new-workspace`)
 */
export async function POST(request: NextRequest) {
  try {
    const { identity, db, owner } = await requestContext(request);
    requireSameOrigin(request);

    const form = await readLimitedFormData(request, MAX_BUNDLE_BYTES, TOO_LARGE);
    const file = form.get('file');
    const rawMode = String(form.get('mode') || 'sql-dry-run').trim();
    const targetSchoolYear = String(form.get('targetSchoolYear') || '').trim() || undefined;

    if (!(file instanceof File)) {
      throw new AppError(400, 'Selecciona el archivo .zip de respaldo para restaurar.');
    }
    if (file.size > MAX_BUNDLE_BYTES) {
      throw new AppError(413, TOO_LARGE);
    }
    if (
      rawMode !== 'sql-dry-run' &&
      rawMode !== 'restore-into-empty' &&
      rawMode !== 'restore-as-new-workspace'
    ) {
      throw new AppError(400, 'Modo de restauración no válido.');
    }

    const targetWorkspaceOwnerId =
      rawMode === 'restore-as-new-workspace' ? identity.id : owner;

    const zipBytes = new Uint8Array(await file.arrayBuffer());
    const result = await restoreAccountBackupBundle(db, zipBytes, {
      accountOwnerId: identity.id,
      targetWorkspaceOwnerId,
      targetSchoolYear,
      mode: rawMode as RestoreExecutionMode,
    });

    return NextResponse.json({ data: result }, { headers });
  } catch (error) {
    return fail(error);
  }
}
