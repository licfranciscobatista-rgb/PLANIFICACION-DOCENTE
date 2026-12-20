import { AppError } from './model';

/**
 * Lee un formulario con archivo sin aceptar más de `maxBytes`. `request.formData()` carga
 * todo el cuerpo en memoria antes de que podamos ver el tamaño; aquí se corta en cuanto
 * se pasa del límite, tanto si el navegador declara la longitud como si no.
 */
export async function readLimitedFormData(request: Request, maxBytes: number, message: string) {
  // Margen para los separadores y campos del formulario multiparte.
  const limit = maxBytes + 1024 * 1024;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new AppError(413, message);
  if (!request.body) throw new AppError(400, 'Selecciona un libro de Excel para analizar.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new AppError(413, message);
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
