import { NextRequest, NextResponse } from 'next/server';
import { AccessError, requireOwner } from '@/lib/auth';
import {
  restoreAccountBackupBundle,
  type RestoreExecutionMode,
} from '@/lib/backup-restore';
import { getDatabase } from '@/lib/db';
import { AppError } from '@/lib/model';
import { yearOwner } from '@/lib/school-years';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const maxBundleBytes = 50 * 1024 * 1024;
const tooLargeMsg = 'El paquete .zip supera el límite permitido de 50 MB.';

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
    throw new AppError(400, 'Selecciona el archivo .zip de respaldo para restaurar.');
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
      { error: 'Hay otra operación en curso sobre este registro. Inténtalo de nuevo en un momento.', code: 'BUSY' },
      { status: 409, headers },
    );
  }
  console.error(
    'Registro: fallo al restaurar paquete de respaldo',
    error instanceof Error ? error.name : 'unknown',
    pgCode,
  );
  return NextResponse.json(
    {
      error:
        'No se pudo completar la restauración. La transacción se revirtió íntegramente sin alterar tus datos.',
    },
    { status: 500, headers },
  );
}

/**
 * POST /api/registro/backup-restore
 * Form-data:
 * - `file`: archivo `.zip` generado por `/api/registro/backup-bundle`
 * - `mode`: `'sql-dry-run'` | `'restore-into-empty'` | `'restore-as-new-workspace'`
 * - `targetSchoolYear` (opcional, `YYYY-YYYY` para `restore-as-new-workspace`)
 */
export async function POST(request: NextRequest) {
  try {
    const db = await getDatabase();
    const accountOwnerId = await requireOwner();
    assertSameOrigin(request);

    const form = await readBoundedFormData(request, maxBundleBytes, tooLargeMsg);
    const file = form.get('file');
    const rawMode = String(form.get('mode') || 'sql-dry-run').trim();
    const targetSchoolYear = String(form.get('targetSchoolYear') || '').trim() || undefined;

    if (!(file instanceof File)) {
      throw new AppError(400, 'Selecciona el archivo .zip de respaldo para restaurar.');
    }
    if (file.size > maxBundleBytes) {
      throw new AppError(413, tooLargeMsg);
    }
    if (
      rawMode !== 'sql-dry-run' &&
      rawMode !== 'restore-into-empty' &&
      rawMode !== 'restore-as-new-workspace'
    ) {
      throw new AppError(400, 'Modo de restauración no válido.');
    }

    const targetWorkspaceOwnerId =
      rawMode === 'restore-as-new-workspace'
        ? accountOwnerId
        : await yearOwner(db, accountOwnerId, request.url);

    const zipBytes = new Uint8Array(await file.arrayBuffer());
    const result = await restoreAccountBackupBundle(db, zipBytes, {
      accountOwnerId,
      targetWorkspaceOwnerId,
      targetSchoolYear,
      mode: rawMode as RestoreExecutionMode,
    });

    return NextResponse.json({ data: result }, { headers });
  } catch (error) {
    return fail(error);
  }
}
