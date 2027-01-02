import { failure } from '../../src/lib/api-response';
import { getQuickGradeSheet } from '../../src/lib/quick-grades';
import type { RegistroService } from '../../src/lib/service';

/** Estado de la red entre la pantalla y el servidor. */
export type Network =
  /** Todo llega. */
  | 'bien'
  /** La petición no sale del equipo. */
  | 'no-llega'
  /** El servidor la procesa, pero la respuesta se pierde. */
  | 'sin-respuesta'
  /** La sesión venció: el servidor manda a la página de acceso. */
  | 'sesion-vencida'
  /** El servidor falla por dentro. */
  | 'error-interno';

export class MemoryStorage {
  private entries = new Map<string, string>();
  /** Simula un navegador sin espacio. */
  full = false;
  get length() {
    return this.entries.size;
  }
  key = (index: number) => [...this.entries.keys()][index] ?? null;
  getItem = (key: string) => this.entries.get(key) ?? null;
  setItem = (key: string, value: string) => {
    if (this.full) throw new DOMException('Sin espacio', 'QuotaExceededError');
    this.entries.set(key, String(value));
  };
  removeItem = (key: string) => void this.entries.delete(key);
}

/**
 * Lo mínimo del navegador para ejecutar el código de las pantallas contra el servicio real. Los
 * temporizadores no corren solos: cada prueba decide cuándo se reintenta.
 */
export function fakeBrowser(service: RegistroService, owner: () => string) {
  const storage = new MemoryStorage();
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const window = Object.assign(new EventTarget(), {
    location: { search: '' },
    setTimeout: (work: () => void) => {
      timers.set(++nextTimer, work);
      return nextTimer;
    },
    clearTimeout: (id?: number) => void timers.delete(id ?? 0),
  });
  const browser = {
    network: 'bien' as Network,
    online: true,
    storage,
    window,
    timers,
    /** Peticiones que llegaron al servidor. */
    arrived: 0,
    /** Peticiones en camino. */
    travelling: 0,
    /** Permite cruzar otra acción justo cuando una petición está en camino. */
    beforeSend: null as null | (() => void | Promise<void>),
  };
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('window', window);
  define('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  define('localStorage', storage);
  define('navigator', {
    get onLine() {
      return browser.online;
    },
  });
  define('fetch', async (path: string, init: RequestInit = {}) => {
    browser.travelling++;
    try {
      return await answer(new URL(path, 'http://registro.test'), init);
    } finally {
      browser.travelling--;
    }
  });
  async function answer(url: URL, init: RequestInit) {
    await browser.beforeSend?.();
    if (!browser.online || browser.network === 'no-llega') throw new TypeError('fetch failed');
    if (browser.network === 'sesion-vencida') {
      const page = new Response('<html>Acceso</html>', { status: 200 });
      Object.defineProperty(page, 'redirected', { value: true });
      Object.defineProperty(page, 'url', { value: 'http://registro.test/auth/sign-in' });
      return page;
    }
    browser.arrived++;
    if (browser.network === 'error-interno')
      return Response.json({ error: 'No se pudo completar la operación.' }, { status: 500 });
    let response: Response;
    try {
      const data = init.body
        ? await write(service, owner(), JSON.parse(String(init.body)))
        : await read(service, owner(), url.searchParams);
      response = Response.json({ data });
    } catch (error) {
      response = failure(error, 'prueba', 'No se pudo completar la operación.');
    }
    if (browser.network === 'sin-respuesta') throw new TypeError('fetch failed');
    return response;
  }
  return browser;
}

function write(
  service: RegistroService,
  owner: string,
  { action, input }: { action: string; input: never },
) {
  if (action === 'attendance') return service.saveAttendance(owner, input);
  if (action === 'daily-assessment') return service.saveDailyAssessment(owner, input);
  if (action === 'grades') return service.saveGrades(owner, input);
  if (action === 'quick-grade-cells') return service.saveQuickGradeCells(owner, input);
  if (action === 'period-sheet-cells') return service.savePeriodSheetCells(owner, input);
  throw new Error(`Acción sin simular: ${action}`);
}
function read(service: RegistroService, owner: string, query: URLSearchParams) {
  const action = query.get('action');
  if (action === 'attendance')
    return service.attendance(
      owner,
      query.get('courseId')!,
      query.get('date')!,
      Number(query.get('block')),
    );
  if (action === 'grades') return service.grades(owner, query.get('activityId')!);
  const [courseId, period] = [query.get('courseId')!, query.get('period')!];
  if (action === 'quick-grades') return getQuickGradeSheet(service.db, owner, courseId, period);
  if (action === 'period-sheet') return service.periodSheet(owner, period, courseId);
  throw new Error(`Consulta sin simular: ${action}`);
}
