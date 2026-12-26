import { yearOwner } from '@/lib/school-years';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AccessError, demoMode, requireOwnerIdentity } from '@/lib/auth';
import { failure, privateHeaders as headers, requireSameOrigin } from '@/lib/api-response';
import { getDatabase } from '@/lib/db';
import { MAX_DOCUMENT_CHARACTERS, verifyDocument } from '@/lib/document-verifier';
import { AppError } from '@/lib/model';
import {
  claimSupervision,
  inviteSupervisor,
  listSupervision,
  readSupervision,
  revokeSupervision,
} from '@/lib/supervision';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('invite'), email: z.string().max(254) }),
  z.object({ action: z.literal('claim'), code: z.string().max(128) }),
  z.object({ action: z.literal('revoke'), id: z.string().uuid() }),
  z.object({ action: z.literal('verify'), content: z.string().max(MAX_DOCUMENT_CHARACTERS) }),
]);

const fail = (error: unknown) =>
  failure(error, 'Supervisión', 'No se pudo completar la operación de supervisión.');

export async function GET(request: NextRequest) {
  try {
    const actor = await requireOwnerIdentity();
    const db = await getDatabase();
    const params = request.nextUrl.searchParams;
    const id = params.get('id');
    const data =
      id === null
        ? await listSupervision(db, await yearOwner(db, actor.id, request.url), actor.id)
        : await readSupervision(db, actor.id, {
            id,
            courseId: params.get('courseId') ?? undefined,
            period: params.get('period') ?? undefined,
            view: params.get('view') ?? undefined,
            month: params.get('month') ?? undefined,
          });
    return NextResponse.json({ data }, { headers });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireOwnerIdentity();
    requireSameOrigin(request);
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')) {
      throw new AppError(415, 'El contenido debe estar en formato JSON.');
    }
    const raw = await request.text();
    // Solo un acta por verificar puede ser grande; lo demás son un correo, un código o un ID.
    const limit = raw.startsWith('{"action":"verify"') ? 2 * MAX_DOCUMENT_CHARACTERS : 4096;
    if (raw.length > limit) throw new AppError(413, 'La solicitud supera el tamaño permitido.');
    let input: unknown;
    try {
      input = JSON.parse(raw);
    } catch {
      throw new AppError(400, 'La solicitud no es válida.');
    }
    const parsed = actionSchema.safeParse(input);
    if (!parsed.success) throw new AppError(400, 'La solicitud no es válida.');
    const action = parsed.data;
    if (demoMode && action.action !== 'verify')
      throw new AccessError(
        403,
        'Las invitaciones se crean desde una cuenta en la aplicación publicada.',
      );
    const db = await getDatabase();
    let data;
    switch (action.action) {
      case 'invite':
        data = await inviteSupervisor(
          db,
          { ...actor, id: await yearOwner(db, actor.id, request.url) },
          action.email,
        );
        break;
      case 'claim':
        data = await claimSupervision(db, actor, action.code);
        break;
      case 'verify':
        data = await verifyDocument(db, actor.id, action.content);
        break;
      case 'revoke':
        data = await revokeSupervision(db, await yearOwner(db, actor.id, request.url), action.id);
        break;
    }
    return NextResponse.json({ data }, { headers });
  } catch (error) {
    return fail(error);
  }
}
