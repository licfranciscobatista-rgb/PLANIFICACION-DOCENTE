import { createHash } from 'node:crypto';
import { documents } from './course-documents';
import type { DBAdapter } from './db';
import { AppError, type DocumentVerification } from './model';

export const MAX_DOCUMENT_CHARACTERS = 400_000;
const MAX_CHANGES = 20;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Lo que cambia al abrir, copiar o reenviar un archivo sin tocar su contenido. */
const canonical = (text: string) =>
  text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/, '')
    .normalize('NFC');

/** Líneas distintas entre el acta guardada y la recibida, en el orden del documento. */
export function documentChanges(original: string, received: string) {
  const [a, b] = [original.split('\n'), received.split('\n')];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const [before, after] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const changes: DocumentVerification['changes'] = [];
  if (before.length === after.length || before.length * after.length > 4_000_000) {
    // Misma cantidad de líneas: se comparan una a una, que es como se ve una nota retocada.
    for (let i = 0; i < Math.max(before.length, after.length); i++)
      if (before[i] !== after[i])
        changes.push({
          line: start + i + 1,
          original: before[i] ?? null,
          received: after[i] ?? null,
        });
    return changes;
  }
  // Se quitaron o agregaron filas: la subsecuencia común más larga evita marcar todo lo que sigue.
  const width = after.length + 1;
  const common = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      common[i * width + j] =
        before[i] === after[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
  for (let i = 0, j = 0; i < before.length || j < after.length;) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      i++;
      j++;
    } else if (
      j >= after.length ||
      (i < before.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)
    ) {
      changes.push({ line: start + i + 1, original: before[i]!, received: null });
      i++;
    } else {
      changes.push({ line: start + i + 1, original: null, received: after[j]! });
      j++;
    }
  }
  return changes;
}

/**
 * Compara un acta recibida con la que emitió el sistema. Cualquier cuenta puede comprobar un
 * documento que ya tiene en sus manos: si coincide, los datos que se devuelven son los suyos. Si no
 * coincide, solo quien puede consultar ese registro ve qué cambió; a los demás no se les dice si
 * el identificador existe.
 */
export async function verifyDocument(
  db: DBAdapter,
  account: string,
  content: unknown,
): Promise<DocumentVerification> {
  if (typeof content !== 'string' || !content.trim())
    throw new AppError(400, 'Sube el archivo .md del acta o pega su contenido.');
  if (content.length > MAX_DOCUMENT_CHARACTERS)
    throw new AppError(413, 'El documento es demasiado grande para ser un acta.');

  type Found = {
    id: string;
    owner_id: string;
    markdown_content: string;
    readable: boolean;
    restored: boolean;
  };
  const id = /^- Identificador: ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/im.exec(
    content,
  )?.[1];
  const candidates = (
    await db.query<Found>(
      `SELECT a.id,a.owner_id,a.markdown_content,coalesce(a.integrity_signature LIKE 'restored:%',false) AS restored,
         (EXISTS(SELECT 1 FROM workspaces w WHERE w.owner_id=a.owner_id AND $1 IN (w.owner_id,w.teacher_owner))
          OR EXISTS(SELECT 1 FROM supervision_access s WHERE s.owner_id=a.owner_id AND s.viewer_id=$1
                    AND s.revoked_at IS NULL AND s.access_expires_at>now())) AS readable
       FROM course_closing_archives a WHERE a.sha256=ANY($2::text[]) OR a.id=$3::uuid`,
      [account, [...new Set([sha256(content), sha256(canonical(content))])], id ?? null],
    )
  ).rows;
  const received = canonical(content);
  const equal = (items: Found[]) =>
    items.find((item) => item.markdown_content === content) ??
    items.find((item) => canonical(item.markdown_content) === received);
  const issued = candidates.filter((item) => !item.restored);
  // Una copia restaurada no demuestra nada. Solo cuenta en su propia cuenta, y nunca oculta que el
  // documento difiere del acta que emitió el sistema.
  const original =
    equal(issued) ?? issued.find((item) => item.readable && item.id === id?.toLowerCase());
  const copy = original ? undefined : equal(candidates.filter((item) => item.readable));
  const target = original ?? copy;
  const match = copy ?? equal(issued);
  const unknown: DocumentVerification = {
    status: 'unknown',
    reformatted: false,
    document: null,
    supersededBy: null,
    changes: [],
    changeCount: 0,
  };
  if (!target) return unknown;

  let stored;
  try {
    [stored] = await documents(db, target.owner_id, target.id);
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 409) throw error;
    const [{ signature } = { signature: '' }] = (
      await db.query<{ signature: string | null }>(
        'SELECT integrity_signature AS signature FROM course_closing_archives WHERE id=$1',
        [target.id],
      )
    ).rows;
    return {
      ...unknown,
      status:
        signature?.startsWith('hmac:') && !process.env.COURSE_ARCHIVE_SIGNING_KEY
          ? 'unverifiable'
          : 'damaged',
    };
  }
  const later = (
    await db.query<{ version: number; closedAt: string }>(
      `SELECT version,closed_at::text AS "closedAt" FROM course_closing_archives
       WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND version>$4 ORDER BY version DESC LIMIT 1`,
      [target.owner_id, stored!.courseId, stored!.period, stored!.version],
    )
  ).rows[0];
  const changes = match ? [] : documentChanges(canonical(stored!.markdownContent), received);
  return {
    status: copy ? 'restored' : match ? 'authentic' : 'altered',
    reformatted: Boolean(match) && match!.markdown_content !== content,
    document: {
      id: stored!.id,
      courseCode: stored!.courseCode,
      courseName: stored!.courseName,
      period: stored!.period,
      schoolYear: stored!.schoolYear,
      version: stored!.version,
      closedAt: new Date(stored!.closedAt).toISOString(),
      studentCount: stored!.studentCount,
      sha256: stored!.sha256,
      signed: Boolean(stored!.integritySignature?.startsWith('hmac:')),
    },
    supersededBy: later ? { ...later, closedAt: new Date(later.closedAt).toISOString() } : null,
    changes: changes.slice(0, MAX_CHANGES),
    changeCount: changes.length,
  };
}
