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
  maxEntryBytes: 80 * 1024 * 1024,
  /** Bytes descomprimidos de todo lo que se lee de un mismo libro. */
  maxTotalBytes: 160 * 1024 * 1024,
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
  return {
    async text(path) {
      const file = zip.file(path);
      if (!file) return null;
      const stream = (
        file as unknown as { internalStream(type: 'uint8array'): StreamHelper }
      ).internalStream('uint8array');
      const chunks: Uint8Array[] = [];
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
            chunks.push(chunk);
          })
          .on('error', () =>
            stop(new Error('No pude leer una parte del libro. El archivo puede estar dañado.')),
          )
          .on('end', () => stop());
        stream.resume();
      });
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder('utf-8').decode(bytes);
    },
  };
}
