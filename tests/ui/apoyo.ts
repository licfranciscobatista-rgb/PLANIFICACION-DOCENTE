import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import type { Bootstrap, Course } from '../../src/lib/model';

// Apoyos que comparten las pruebas de pantalla y los recorridos. Solo usan datos ficticios.

export type Tema = 'dark' | 'light';
export const TEMAS: Tema[] = ['dark', 'light'];
export const EQUIPOS = [
  { equipo: 'escritorio', width: 1280, height: 800 },
  { equipo: 'teléfono', width: 375, height: 812 },
] as const;

const NORMAS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Reúne los errores de la página, de la consola y las respuestas HTTP fallidas. */
export function anotarErrores(page: Page, errores: string[]) {
  page.on('pageerror', (error) => errores.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errores.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400)
      errores.push(
        `HTTP ${response.status()} ${decodeURIComponent(new URL(response.url()).search)}`,
      );
  });
}

export async function esperarContenido(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.loading-state, [class*="skeleton"], [aria-busy="true"]')).toHaveCount(
    0,
    { timeout: 30_000 },
  );
}

/** Abre la demo con la fecha fija, sin transiciones y con el tema pedido desde la primera carga. */
export async function abrir(page: Page, tema: Tema = 'dark') {
  await page.clock.setFixedTime(new Date('2026-11-18T10:00:00-04:00'));
  await page.addInitScript((value) => {
    try {
      localStorage.setItem('registro-docente-theme', value);
    } catch {
      /* sin almacenamiento */
    }
  }, tema);
  await recargar(page);
}

export async function recargar(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Secciones del registro' })).toBeVisible();
  // Sin transiciones: el cambio de tema se aplica al instante y axe mide los colores finales.
  await page.addStyleTag({
    content: '*,*::before,*::after{transition:none!important;animation:none!important}',
  });
  await esperarContenido(page);
}

export async function ponerTema(page: Page, tema: Tema) {
  await page.evaluate((value) => {
    document.documentElement.dataset.theme = value;
  }, tema);
}

/** Va a una sección del menú. Devuelve false si la opción está desactivada. */
export async function ir(
  page: Page,
  grupo: string | undefined,
  seccion: string | RegExp,
): Promise<boolean> {
  const menu = page.getByRole('navigation', { name: 'Secciones del registro' });
  if (grupo) {
    const boton = menu.getByRole('button', { name: grupo, exact: true });
    if ((await boton.getAttribute('aria-expanded')) !== 'true') await boton.click();
  }
  const opcion =
    typeof seccion === 'string'
      ? menu.getByRole('button', { name: seccion, exact: true })
      : menu.getByRole('button', { name: seccion });
  if (await opcion.isDisabled()) return false;
  await opcion.click();
  await esperarContenido(page);
  return true;
}

export async function elegirCurso(page: Page, code: string) {
  await page
    .getByLabel('Seleccionar curso', { exact: true })
    .getByRole('button', { name: new RegExp(`^${code}\\b`) })
    .click();
  await esperarContenido(page);
}

/** Infracciones de WCAG 2.2 AA en lo que está a la vista, listas para leer en el informe. */
export async function infracciones(page: Page, impactos?: string[]) {
  const { violations } = await new AxeBuilder({ page }).withTags(NORMAS).analyze();
  return violations
    .filter((v) => !impactos || impactos.includes(v.impact ?? ''))
    .map(
      (v) =>
        `${v.id} (${v.impact}): ${v.help} · ${v.nodes.length} elemento(s) · ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(' '))
          .join(' | ')}`,
    );
}

/** Los textos largos que quedan en una columna tan estrecha que se parten las palabras. */
export async function estrujados(page: Page) {
  return page.locator('.app-main').evaluate((contenido) =>
    [...contenido.querySelectorAll('*')]
      .filter((element) => element.checkVisibility())
      .filter((element) =>
        [...element.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim().length > 45,
        ),
      )
      .map((element) => ({ element, ancho: Math.round(element.getBoundingClientRect().width) }))
      // Con 1 px son los textos reservados a los lectores de pantalla.
      .filter(({ ancho }) => ancho > 1 && ancho < 90)
      .map(({ element, ancho }) => `${ancho} px: ${element.textContent!.trim().slice(0, 60)}…`),
  );
}

/** Llama a la API desde la página, con su misma sesión y origen. */
export async function api<T>(
  page: Page,
  action: string,
  input?: Record<string, unknown>,
  params: Record<string, string> = {},
): Promise<T> {
  return page.evaluate(
    async ([name, body, query]) => {
      const response = await fetch(
        '/api/registro' + (body ? '' : `?${new URLSearchParams({ action: name, ...query })}`),
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: name, input: body }),
            }
          : { cache: 'no-store' },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(`${name}: ${result.error}`);
      return result.data;
    },
    [action, input, params] as const,
  );
}

/**
 * Pulsa un botón de guardar y espera a que el servidor lo acepte. Se comprueba la respuesta y no el
 * mensaje, porque algunas pantallas se recargan al guardar y lo borran enseguida.
 */
export async function guardar(page: Page, action: string, boton: Locator) {
  const [respuesta] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        Boolean(response.request().postData()?.includes(`"action":"${action}"`)),
    ),
    boton.click(),
  ]);
  expect(respuesta.status(), `${action}: ${await respuesta.text()}`).toBe(200);
  await esperarContenido(page);
}

/** Un curso propio para la prueba, con su lista. Sin nivel admite todos los métodos de calificar. */
export async function crearCurso(page: Page, code: string, nombres: string[]): Promise<Course> {
  const { plan } = await api<Bootstrap>(page, 'bootstrap');
  const created = await api<Course>(page, 'course', {
    code,
    name: `Curso ${code}`,
    section: 'A',
    preloadCompetencies: false,
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  await api(page, 'roster', {
    courseId: created.id,
    rows: nombres.map((name, index) => ({
      externalId: `${code}-${index + 1}`,
      number: index + 1,
      name,
    })),
  });
  const { courses } = await api<Bootstrap>(page, 'bootstrap');
  return courses.find((course) => course.id === created.id)!;
}

export type Metodo = 'points' | 'rubric' | 'checklist' | 'scale';
const INDICADOR = {
  id: 'manual:resuelve',
  code: 'I1',
  label: 'Resuelve problemas del entorno',
  competency: 'logico_matematica',
};

/** Una actividad ya configurada, lista para calificar con ese método. */
export async function crearActividad(
  page: Page,
  course: Course,
  title: string,
  date: string,
  scoringMode: Metodo = 'points',
  niveles: [string, number][] = [],
  maxPoints = 20,
) {
  const rubric = niveles.length
    ? [`Procedimiento de ${title}`, `Presentación de ${title}`].map((label) => ({
        id: crypto.randomUUID() as string,
        label,
        competency: INDICADOR.competency,
        indicatorId: INDICADOR.id,
        weight: maxPoints / 2 / Math.max(...niveles.map(([, points]) => points)),
        levels: niveles.map(([nivel, points]) => ({
          label: nivel,
          points,
          description: `Descriptor de ${nivel}`,
        })),
      }))
    : [];
  // Los criterios de una rúbrica salen del catálogo del docente.
  if (scoringMode === 'rubric')
    for (const criterio of rubric)
      criterio.id = (
        await api<{ id: string }>(page, 'criterion', {
          label: criterio.label,
          levels: criterio.levels,
        })
      ).id;
  const actividad = await api<{ id: string; revision: number }>(page, 'activity', {
    courseId: course.id,
    category: 'homework',
    title,
    date,
    maxPoints,
    competency: INDICADOR.competency,
    activeForGrading: true,
    scoringMode,
    rubric,
  });
  await api(page, 'configure-activity', {
    requestId: crypto.randomUUID(),
    activityId: actividad.id,
    revision: actividad.revision,
    scoringMode,
    instrument: 'Instrumento de la prueba',
    ...(scoringMode === 'rubric'
      ? {
          manualIndicators: [INDICADOR],
          indicatorPoints: [{ indicatorId: INDICADOR.id, points: maxPoints }],
        }
      : { manualIndicators: [], indicatorPoints: [] }),
    rubric,
    applyToActivityIds: [],
  });
  const { activities } = await api<Bootstrap>(page, 'bootstrap');
  return activities.find((item) => item.id === actividad.id)!;
}

export async function calificar(
  page: Page,
  activity: { id: string; revision: number },
  course: Course,
  score: (index: number) => number | null,
) {
  await api(page, 'grades', {
    requestId: crypto.randomUUID(),
    activityId: activity.id,
    revision: activity.revision,
    rows: course.students.map((student, index) => ({
      studentId: student.id,
      score: score(index),
      comment: '',
    })),
  });
}

export async function pasarLista(page: Page, course: Course, date: string) {
  await api(page, 'attendance', {
    requestId: crypto.randomUUID(),
    courseId: course.id,
    date,
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: course.students.map((student) => ({ studentId: student.id, status: 'P' })),
  });
}

/** Comprueba que una barra no tapa ninguna parte del control. */
export async function sinTapar(control: Locator, barra: Locator, donde: string) {
  await expect(control, donde).toBeInViewport();
  const [a, b] = await Promise.all([control.boundingBox(), barra.boundingBox()]);
  if (!a || !b) throw new Error(`${donde}: falta medir el control o la barra.`);
  const alto = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  const ancho = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const tapado = alto > 0 && ancho > 0 ? Math.round(alto) : 0;
  expect(tapado, `${donde}: la barra tapa ${tapado} px del control`).toBe(0);
}

/** La rúbrica que una secuencia importada trae para una de sus actividades. */
const RUBRICA_DE_ORIGEN = {
  evaluationPurpose: 'sumativa',
  plannedPoints: 20,
  plannedPercent: 10,
  instrument: 'Rúbrica analítica',
  feedback: 'Comentar el procedimiento.',
  assessmentInstrument: {
    annexNumber: 1,
    title: 'Rúbrica de la secuencia',
    kind: 'rubric',
    criteria: ['Representa la función', 'Interpreta la pendiente'],
    levels: ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'].map((label, index) => ({
      label,
      points: index + 1,
      description: `Descriptor de ${label}`,
    })),
    maxPoints: 20,
    scoringNote: '',
    scored: true,
    relatedIndicatorText: 'Resuelve problemas con funciones',
    relatedCompetencyText: 'Competencia lógico-matemática',
  },
};

/**
 * Una secuencia didáctica ficticia con cuatro actividades y un indicador. Es de toda la cuenta: quien
 * la use la deja sin revisar al terminar, para que las demás pruebas puedan crear sus indicadores.
 * `importada` simula un archivo cargado: guarda su texto, y las dos primeras actividades, asignadas al
 * período, traen su rúbrica.
 */
export async function prepararSecuencia(page: Page, reviewed = true, importada = false) {
  // El servidor exige conservar los indicadores en uso, incluso los que un docente escribió a mano en
  // una actividad (ver «Errores del servidor» en docs/HANDOFF-LOCAL.md).
  const { activities } = await api<Bootstrap>(page, 'bootstrap');
  const enUso = activities
    .flatMap((activity) => activity.indicatorPoints)
    .filter((point) => point.indicatorId !== 'ind-1');
  await api(page, 'curriculum-sequence', {
    source: importada ? 'uploaded' : 'manual',
    sourceName: 'Secuencia de la prueba',
    sourceText: importada ? 'Texto ficticio del archivo.' : '',
    reviewed,
    planningMode: 'sequence',
    activePlanningPeriod: 'P2',
    periodAssignments: (importada ? ['sec-1', 'sec-2'] : ['sec-1']).map((activityId) => ({
      activityId,
      period: 'P2',
    })),
    activities: [1, 2, 3, 4].map((numero) => ({
      id: `sec-${numero}`,
      code: `${numero}`,
      theme: 'Tema ficticio',
      title: `Actividad de secuencia ${numero}`,
      lessonType: 'practica',
      description: 'Contenido ficticio.',
      evidence: 'Cuaderno',
      indicatorIds: ['ind-1'],
      ...(importada && numero <= 2 ? RUBRICA_DE_ORIGEN : {}),
    })),
    indicators: [
      { id: 'ind-1', code: 'I1', label: 'Resuelve problemas', competency: 'logico_matematica' },
      ...new Map(
        enUso.map(({ indicatorId, code, label, competency }) => [
          indicatorId,
          { id: indicatorId, code, label, competency },
        ]),
      ).values(),
    ],
  });
}
