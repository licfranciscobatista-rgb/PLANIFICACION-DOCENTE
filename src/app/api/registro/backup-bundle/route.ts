import { NextRequest, NextResponse } from 'next/server';
import {
  buildAccountBackupBundle,
  verifyBackupBundle,
} from '@/lib/account-backup-bundle';
import { AccessError, demoMode, requireOwner } from '@/lib/auth';
import { getDatabase } from '@/lib/db';
import { AppError } from '@/lib/model';
import { yearOwner } from '@/lib/school-years';
import { RegistroService } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const maxBundleBytes = 50 * 1024 * 1024;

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
    'Registro: fallo en paquete de respaldo integral',
    error instanceof Error ? error.name : 'unknown',
  );
  return NextResponse.json(
    { error: 'No se pudo procesar el paquete de respaldo integral.' },
    { status: 500, headers },
  );
}

/**
 * GET /api/registro/backup-bundle?schoolYear=YYYY-YYYY
 * Empaqueta el respaldo JSON, todas las actas .md, las sábanas CSV y MANIFEST.sha256.
 */
export async function GET(request: NextRequest) {
  try {
    const db = await getDatabase();
    const owner = await yearOwner(db, await requireOwner(), request.url);
    const service = new RegistroService(db, serviceOptions());

    const [exportedWorkspace, boot] = await Promise.all([
      service.exportData(owner),
      service.bootstrap(owner),
    ]);

    const allCourses = [...boot.courses, ...(boot.archivedCourses ?? [])];
    const annualSummaries = await Promise.all(
      allCourses.map((course) => service.annualRecovery(owner, course.id)),
    );

    const { bytes, fileName, manifestSha256 } = await buildAccountBackupBundle({
      exportedWorkspace: exportedWorkspace as Record<string, unknown>,
      annualSummaries,
    });

    const body = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(body).set(bytes);
    return new NextResponse(body, {
      headers: {
        ...headers,
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': String(bytes.byteLength),
        'X-Backup-Manifest-SHA256': manifestSha256,
      },
    });
  } catch (error) {
    return fail(error);
  }
}

/**
 * POST /api/registro/backup-bundle
 * Ejecuta una verificación Dry-Run (sin modificar la base activa) sobre un archivo .zip
 * enviado por multipart/form-data (`file`) o cuerpo binario.
 */
export async function POST(request: NextRequest) {
  try {
    await requireOwner();
    const origin = request.headers.get('origin');
    const expected = new URL(process.env.APP_URL || request.url).origin;
    if (!origin || origin !== expected) {
      throw new AccessError(403, 'Origen de la solicitud no permitido.');
    }

    const contentType = request.headers.get('content-type') || '';
    let zipBytes: Uint8Array;

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new AppError(400, 'Adjunta el archivo .zip de respaldo en el campo "file".');
      }
      if (file.size > maxBundleBytes) {
        throw new AppError(413, 'El paquete .zip supera el límite de 50 MB.');
      }
      zipBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const buf = await request.arrayBuffer();
      if (buf.byteLength === 0) {
        throw new AppError(400, 'El cuerpo de la solicitud está vacío.');
      }
      if (buf.byteLength > maxBundleBytes) {
        throw new AppError(413, 'El paquete .zip supera el límite de 50 MB.');
      }
      zipBytes = new Uint8Array(buf);
    }

    const report = await verifyBackupBundle(zipBytes);
    return NextResponse.json({ data: report }, { status: report.valid ? 200 : 422, headers });
  } catch (error) {
    return fail(error);
  }
}
