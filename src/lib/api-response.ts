import { NextResponse } from 'next/server';
import { AccessError } from './auth';
import { AppError } from './model';

export const privateHeaders = { 'Cache-Control': 'private, no-store' };

/** Archivo para descargar. El contenido es privado y no se guarda en cachés intermedias. */
export function download(bytes: Uint8Array, contentType: string, filename: string) {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return new NextResponse(body, {
    headers: {
      ...privateHeaders,
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(bytes.byteLength),
    },
  });
}

/** Texto apto para un nombre de archivo: «María Núñez» → «maria-nunez». */
export function fileSlug(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

const answer = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers: privateHeaders });

/** Errores de PostgreSQL que tienen una explicación útil para el docente. */
function databaseAnswer(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (typeof code !== 'string' && typeof message !== 'string') return null;
  switch (code) {
    case '23505':
      return answer(
        409,
        'Ese dato ya se guardó, quizá desde otra ventana. Recarga para ver lo que está guardado.',
      );
    case '23503':
      return answer(
        409,
        'Uno de los datos relacionados ya no existe. Recarga para trabajar con lo que está guardado.',
      );
    case '40001':
    case '40P01':
    case '55P03':
      return answer(
        409,
        'Hay otro guardado en curso sobre los mismos datos. Conserva el borrador e inténtalo otra vez.',
      );
  }
  // 08*: conexión; 53*: sin recursos; 57P*: el servidor se está reiniciando.
  if (
    (typeof code === 'string' &&
      /^(08|53|57P)|^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN)$/.test(code)) ||
    /connection terminated|timeout exceeded when trying to connect/i.test(String(message))
  )
    return answer(
      503,
      'La base de datos no respondió. Conserva el borrador e inténtalo otra vez en un momento.',
    );
  return null;
}

/**
 * Respuesta de error de cualquier ruta. Nunca muestra detalles internos: lo que no se reconoce se
 * registra solo por su tipo y su código, y el docente recibe `fallback`.
 */
export function failure(error: unknown, context: string, fallback: string) {
  if (error instanceof Error && /COURSE_LOCKED|PERIOD_LOCKED/.test(error.message))
    return answer(
      409,
      'El curso o el período está protegido. Revisa el cierre en Administrar cursos.',
    );
  if (error instanceof AccessError || error instanceof AppError)
    return answer(error.status, error.message);
  const { code } = (error ?? {}) as { code?: unknown };
  console.error(
    `${context}: fallo interno`,
    error instanceof Error ? error.name : 'unknown',
    typeof code === 'string' ? code : '',
  );
  return databaseAnswer(error) ?? answer(500, fallback);
}
