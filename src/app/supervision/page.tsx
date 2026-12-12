import { redirect } from 'next/navigation';
import Link from 'next/link';
import { AccessError, requireOwnerIdentity } from '@/lib/auth';
import Supervision from '@/components/supervision';

export const dynamic = 'force-dynamic';

export default async function SupervisionPage() {
  let email = '';
  try {
    const identity = await requireOwnerIdentity();
    email = identity.email;
  } catch (error) {
    if (error instanceof AccessError && error.status === 401) redirect('/auth/sign-in');
    return (
      <main className="login-page">
        <div className="login-card">
          <h1>Acceso a supervisión</h1>
          <p>{error instanceof Error ? error.message : 'No se pudo acceder a esta página.'}</p>
          <Link href="/auth/sign-in" className="button primary">
            Iniciar sesión
          </Link>
        </div>
      </main>
    );
  }
  return (
    <main className="workspace" style={{ minHeight: '100dvh', paddingTop: 32 }}>
      <Supervision email={email} />
    </main>
  );
}
