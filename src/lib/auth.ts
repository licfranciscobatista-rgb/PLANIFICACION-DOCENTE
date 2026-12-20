import { createNeonAuth } from '@neon/auth/next/server';

export const demoMode =
  process.env.DEMO_MODE === 'true' && !process.env.RENDER && !process.env.RENDER_SERVICE_ID;
export const authConfigured = Boolean(
  process.env.NEON_AUTH_BASE_URL && process.env.NEON_AUTH_COOKIE_SECRET,
);
export const auth = createNeonAuth({
  baseUrl: process.env.NEON_AUTH_BASE_URL || 'http://127.0.0.1:39999/auth',
  cookies: {
    secret:
      process.env.NEON_AUTH_COOKIE_SECRET ||
      'local-build-placeholder-do-not-use-in-production-123456',
  },
});

export class AccessError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function ownerIdFromSession(session: { user?: { id?: string } } | null | undefined) {
  if (!session?.user?.id) throw new AccessError(401, 'Inicia sesión para acceder al registro.');
  return session.user.id;
}

export interface OwnerIdentity {
  id: string;
  name: string;
  email: string;
  /** El correo solo es prueba de identidad si el servicio de acceso lo verificó. */
  emailVerified: boolean;
}

export async function requireOwnerIdentity(): Promise<OwnerIdentity> {
  if (demoMode)
    return { id: 'local-demo', name: 'Docente de prueba', email: '', emailVerified: false };
  if (!authConfigured)
    throw new AccessError(503, 'Falta configurar el acceso privado del docente.');
  const { data: session } = await auth.getSession();
  const id = ownerIdFromSession(session);
  return {
    id,
    name: session?.user?.name?.trim() ?? '',
    email: session?.user?.email ?? '',
    emailVerified: session?.user?.emailVerified === true,
  };
}

const listFromEnv = (value: string | undefined) =>
  (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Administradores del registro. La vía segura es el ID de la cuenta en ADMIN_USER_IDS.
 * ADMIN_EMAILS solo cuenta si el correo está verificado: el registro admite cuentas sin
 * verificar, y cualquiera podría crear una con el correo del administrador.
 */
export function isAdminIdentity(
  identity: Pick<OwnerIdentity, 'id' | 'email' | 'emailVerified'>,
  env: Record<string, string | undefined> = process.env,
  demo = demoMode,
) {
  if (demo || !identity.id) return false;
  if (listFromEnv(env.ADMIN_USER_IDS).includes(identity.id)) return true;
  if (!identity.emailVerified || !identity.email) return false;
  const email = identity.email.trim().toLowerCase();
  return listFromEnv(env.ADMIN_EMAILS)
    .map((item) => item.toLowerCase())
    .includes(email);
}

export async function requireOwner() {
  return (await requireOwnerIdentity()).id;
}
