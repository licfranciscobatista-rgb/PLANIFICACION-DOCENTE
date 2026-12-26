import { demoMode, requireOwnerIdentity } from './auth';
import { getDatabase } from './db';
import { yearOwner } from './school-years';
import { RegistroService } from './service';

function serviceOptions() {
  const { DEMO_TODAY, DEMO_NOTE, DEMO_SEED_ROSTER } = process.env;
  return {
    demo: demoMode,
    enforcePlans: !demoMode,
    ...(demoMode ? { seedDemoRoster: DEMO_SEED_ROSTER !== 'false' } : {}),
    ...(demoMode && DEMO_TODAY ? { today: () => DEMO_TODAY } : {}),
    ...(demoMode && DEMO_NOTE ? { demoNote: DEMO_NOTE } : {}),
  };
}

/**
 * Quién pide y sobre qué registro. Toda ruta empieza aquí: el dueño sale siempre de la sesión y del
 * año escolar elegido, nunca de un dato que envíe el navegador.
 */
export async function requestContext(request: Request) {
  const identity = await requireOwnerIdentity();
  const db = await getDatabase();
  const owner = await yearOwner(db, identity.id, request.url);
  return { identity, db, owner, service: new RegistroService(db, serviceOptions()) };
}
