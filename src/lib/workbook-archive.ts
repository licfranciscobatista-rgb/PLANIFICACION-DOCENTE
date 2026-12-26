import JSZip from 'jszip';

/**
 * Límites al descomprimir un libro de Excel. Un .xlsx es un ZIP: unos pocos megas pueden
 * convertirse en gigas al abrirlo ("bomba zip"). Contamos los bytes reales que salen del
 * descompresor, porque los tamaños que declara el propio archivo pueden ser falsos.
 */
export const workbookLimits = {
  /** Archivos dentro del ZIP. Un libro normal tiene unas decenas. */
  maxEntries: 2_000,
  /** Bytes descomprimidos de una sola parte del libro (una hoja, las cadenas compartidas). */
  maxEntryBytes: 40 * 1024 * 1024,
  /** Bytes descomprimidos de todo lo que se lee de un mismo libro. */
  maxTotalBytes: 120 * 1024 * 1024,
};

const tooLarge =
  'El libro es demasiado grande al descomprimirlo. Divide las hojas en varios archivos.';

type StreamHelper = {
  on(event: 'data', cb: (chunk: Uint8Array) => void): StreamHelper;
  on(event: 'error', cb: (error: unknown) => void): StreamHelper;
  on(event: 'end', cb: () => void): StreamHelper;
  pause(): StreamHelper;
  resume(): StreamHelper;
};

export interface WorkbookArchive {
  /** Archivos que contiene, sin las carpetas. */
  names: string[];
  /** Bytes de una parte, o null si no existe. */
  bytes(path: string): Promise<Uint8Array | null>;
  /** Texto de una parte del libro, o null si no existe. */
  text(path: string): Promise<string | null>;
}

export async function openWorkbookArchive(
  input: ArrayBuffer | Uint8Array,
  limits = workbookLimits,
): Promise<WorkbookArchive> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input);
  } catch {
    throw new Error('No pude abrir el libro. Usa un archivo .xlsx o .xlsm sin contraseña.');
  }
  if (Object.keys(zip.files).length > limits.maxEntries) throw new Error(tooLarge);
  let used = 0;
  /** Entrega la parte por trozos y se detiene en cuanto se pasa del límite. */
  async function read(path: string, take: (chunk: Uint8Array) => void) {
    const file = zip.file(path);
    if (!file) return false;
    const stream = (
      file as unknown as { internalStream(type: 'uint8array'): StreamHelper }
    ).internalStream('uint8array');
    let size = 0;
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const stop = (error?: unknown) => {
        if (done) return;
        done = true;
        if (error) {
          stream.pause();
          reject(error);
        } else resolve();
      };
      stream
        .on('data', (chunk) => {
          if (done) return;
          size += chunk.byteLength;
          used += chunk.byteLength;
          if (size > limits.maxEntryBytes || used > limits.maxTotalBytes)
            return stop(new Error(tooLarge));
          take(chunk);
        })
        .on('error', () =>
          stop(new Error('No pude leer una parte del libro. El archivo puede estar dañado.')),
        )
        .on('end', () => stop());
      stream.resume();
    });
    return true;
  }
  return {
    names: Object.values(zip.files)
      .filter((file) => !file.dir)
      .map((file) => file.name),
    async bytes(path) {
      const chunks: Uint8Array[] = [];
      return (await read(path, (chunk) => chunks.push(chunk))) ? Buffer.concat(chunks) : null;
    },
    async text(path) {
      const decoder = new TextDecoder('utf-8');
      const parts: string[] = [];
      const found = await read(path, (chunk) =>
        parts.push(decoder.decode(chunk, { stream: true })),
      );
      return found ? parts.join('') + decoder.decode() : null;
    },
  };
}
