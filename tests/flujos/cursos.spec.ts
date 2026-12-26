import { readFile } from 'node:fs/promises';
import type { Bootstrap, Course } from '../../src/lib/model';
import { abrir, accesible, api, curso, evaluar, expect, ir, pasarLista, test } from './apoyo';

const cursos = async (page: Parameters<typeof api>[0]) =>
  (await api<Bootstrap>(page, 'bootstrap')).courses;

test('se crea un curso en la vista simple con las competencias de su nivel', async ({ page }) => {
  await abrir(page);
  await ir(page, 'Cursos', 'Administrar cursos');
  await page.getByRole('button', { name: 'Crear curso' }).click();
  await page.getByLabel('Nivel y modalidad (MINERD)').selectOption('secundaria_c1');
  await page.getByRole('combobox', { name: /^Grado/ }).selectOption('2.º');
  await page.getByLabel('Sección').fill('W');
  await page.getByLabel('Asignatura o área').fill('Ciencias Sociales');
  await accesible(page);
  await page.locator('form').getByRole('button', { name: 'Crear curso' }).click();
  await expect(page.getByText(/quedó creado/)).toBeVisible();
  const created = (await cursos(page)).find((course) => course.section === 'W')!;
  expect(created.educationLevel).toBe('secundaria_c1');
  expect(created.subject).toBe('Ciencias Sociales');
  const competencies = (await api<Bootstrap>(page, 'bootstrap')).specificCompetencies ?? [];
  expect(competencies.filter((item) => item.courseId === created.id).length).toBeGreaterThan(0);
});

test('reciclar una lista en otro año lleva a los estudiantes y su matrícula, no sus notas', async ({
  page,
}) => {
  await abrir(page);
  const old = await curso(page, 'VIEJO', ['Ana Sigue', 'Luis Se Fue', 'Rosa Sigue']);
  await pasarLista(page, old, '2026-11-11', () => 'P');
  await evaluar(page, old, 'Examen viejo', '2026-11-12', () => 16);

  await ir(page, 'Cursos', 'Ajustes avanzados');
  await page.getByRole('button', { name: 'Iniciar otro año' }).click();
  await page.getByRole('button', { name: 'Crear 2027-2028' }).click();
  await expect(page.locator('.year-pill')).toHaveText('2027–2028');
  await ir(page, 'Cursos', 'Ajustes avanzados');
  const form = page.locator('.recycle-form');
  await form.getByLabel(/Curso origen/).selectOption(old.id);
  await form.getByLabel(/Luis Se Fue/).uncheck();
  await form.getByLabel('Código del curso nuevo').fill('NUEVO');
  await form.getByLabel(/Agregar estudiantes nuevos/).fill('Pedro Llega');
  await form.getByRole('button', { name: 'Crear curso reciclado' }).click();
  await expect(page.getByText(/Curso NUEVO creado con 3 estudiantes/)).toBeVisible();

  const { year, recycled, marks } = await page.evaluate(async () => {
    const read = async (query: string) =>
      (await (await fetch(`/api/registro?${query}&schoolYear=2027-2028`)).json()).data;
    const boot = await read('action=bootstrap');
    const course = boot.courses.find((item: { code: string }) => item.code === 'NUEVO');
    const summary = await read(`action=register-summary&courseId=${course.id}`);
    return {
      year: boot.teacherProfile.schoolYear as string,
      recycled: course as Course,
      marks: summary.totals.taught as number,
    };
  });
  expect(year).toBe('2027-2028');
  expect(recycled.students.map((student) => student.name)).toEqual([
    'Ana Sigue',
    'Rosa Sigue',
    'Pedro Llega',
  ]);
  expect(recycled.students.slice(0, 2).map((student) => student.externalId)).toEqual([
    'VIEJO-1',
    'VIEJO-3',
  ]);
  expect(marks).toBe(0);
});

test('el calendario se descarga en .ics con las clases y actividades', async ({ page }) => {
  await abrir(page);
  const course = await curso(page, 'ICAL', ['Ana Uno']);
  await evaluar(page, course, 'Entrega del proyecto', '2026-12-10', () => null);
  await abrir(page);
  await ir(page, 'Planificación por período', 'Calendario');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar calendario' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.ics$/);
  const text = (await readFile(await download.path())).toString();
  expect(text).toMatch(/^BEGIN:VCALENDAR\r\n/);
  expect(text).toMatch(/BEGIN:VEVENT[\s\S]*Entrega del proyecto/);
  expect(text.trimEnd().endsWith('END:VCALENDAR')).toBe(true);
});
