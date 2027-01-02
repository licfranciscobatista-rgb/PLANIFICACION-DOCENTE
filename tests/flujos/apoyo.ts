import { AxeBuilder } from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import type { AttendanceMark, Bootstrap, Course } from '../../src/lib/model';

/** Cada recorrido termina sin errores de página, de consola ni respuestas fallidas inesperadas. */
export const test = base.extend<{ errores: string[] }>({
  errores: [
    async ({ page, baseURL }, use) => {
      // Todos comparten la base: cada uno empieza en P2, aunque el anterior dejara activo otro período.
      const activado = await page.request.post('/api/registro', {
        headers: { origin: baseURL! },
        data: { action: 'activate-plan', input: { period: 'P2' } },
      });
      expect(activado.ok()).toBe(true);
      const errores: string[] = [];
      page.on('pageerror', (error) => errores.push(`pageerror: ${error.message}`));
      page.on('console', (message) => {
        // Sin conexión, el navegador anota cada solicitud caída: es lo que se está probando.
        if (message.type() === 'error' && !/ERR_INTERNET_DISCONNECTED/.test(message.text()))
          errores.push(`console: ${message.text()}`);
      });
      await use(errores);
      expect(errores).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export async function abrir(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Secciones del registro' })).toBeVisible();
  await expect(page.locator('.skeleton-page')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
}

export async function ir(page: Page, grupo: string | null, seccion: string) {
  const menu = page.getByRole('navigation', { name: 'Secciones del registro' });
  if (grupo) {
    const boton = menu.getByRole('button', { name: grupo, exact: true });
    // Al abrir una página, el menú despliega solo el grupo de la sección actual: un clic en ese
    // instante lo volvería a cerrar.
    await expect(async () => {
      if ((await boton.getAttribute('aria-expanded')) !== 'true') await boton.click();
      await expect(boton).toHaveAttribute('aria-expanded', 'true', { timeout: 500 });
    }).toPass({ timeout: 10_000 });
  }
  await menu.getByRole('button', { name: seccion, exact: true }).click();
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
 * Un curso propio para la prueba. Dos cursos con el mismo prefijo comparten sus matrículas. Sin nivel
 * sigue el perfil de la cuenta, que admite todos los instrumentos y la captura directa.
 */
export async function curso(
  page: Page,
  code: string,
  nombres: string[],
  { prefijo = code, conNivel = true }: { prefijo?: string; conNivel?: boolean } = {},
): Promise<Course> {
  const { plan } = await api<Bootstrap>(page, 'bootstrap');
  const created = await api<Course>(page, 'course', {
    code,
    name: `Curso ${code}`,
    ...(conNivel
      ? { educationLevel: 'secundaria_c2_academica', gradeLevel: '5.º', subject: 'Matemática' }
      : { preloadCompetencies: false }),
    section: 'A',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  await api(page, 'roster', {
    courseId: created.id,
    rows: nombres.map((name, index) => ({
      externalId: `${prefijo}-${index + 1}`,
      number: index + 1,
      name,
    })),
  });
  const { courses } = await api<Bootstrap>(page, 'bootstrap');
  return courses.find((course) => course.id === created.id)!;
}

export async function pasarLista(
  page: Page,
  course: Course,
  date: string,
  marks: (index: number) => AttendanceMark,
) {
  await api(page, 'attendance', {
    requestId: crypto.randomUUID(),
    courseId: course.id,
    date,
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: course.students.map((student, index) => ({
      studentId: student.id,
      status: marks(index),
    })),
  });
}

/** Una evaluación de puntaje directo ya calificada. */
export async function evaluar(
  page: Page,
  course: Course,
  title: string,
  date: string,
  score: (index: number) => number | null,
) {
  const made = await api<{ id: string; revision: number }>(page, 'activity', {
    courseId: course.id,
    category: 'exam',
    title,
    date,
    maxPoints: 20,
    competency: 'logico_matematica',
    activeForGrading: true,
  });
  await api(page, 'grades', {
    requestId: crypto.randomUUID(),
    activityId: made.id,
    revision: made.revision,
    rows: course.students.map((student, index) => ({
      studentId: student.id,
      score: score(index),
      comment: '',
    })),
  });
  return made.id;
}

/** Sin faltas críticas ni serias de WCAG 2.2 AA en lo que está a la vista. */
export async function accesible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations
      .filter((item) => item.impact === 'critical' || item.impact === 'serious')
      .map((item) => `${item.id}: ${item.nodes.map((node) => node.target).join(', ')}`),
  ).toEqual([]);
}
