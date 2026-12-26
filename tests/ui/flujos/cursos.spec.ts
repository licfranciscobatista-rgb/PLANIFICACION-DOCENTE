import { expect, test, type Page } from '@playwright/test';
import type { Bootstrap, Course } from '../../../src/lib/model';
import {
  abrir,
  api,
  calificar,
  crearActividad,
  crearCurso,
  esperarContenido,
  guardar,
  ir,
  pasarLista,
  recargar,
} from '../apoyo';

const cursos = async (page: Page) => (await api<Bootstrap>(page, 'bootstrap')).courses;

test.beforeEach(async ({ page }) => {
  await abrir(page);
});

test('crear un curso en la vista simple', async ({ page }) => {
  await ir(page, 'Cursos', 'Administrar cursos');
  await page.getByRole('button', { name: 'Crear curso' }).click();
  const formulario = page.locator('form');
  await formulario.getByLabel('Nivel y modalidad (MINERD)').selectOption('secundaria_c1');
  await formulario.getByRole('combobox', { name: /^Grado/ }).selectOption('2.º');
  await formulario.getByLabel('Sección').fill('W');
  await formulario.getByLabel('Asignatura o área').fill('Ciencias Sociales');
  await guardar(page, 'course', formulario.getByRole('button', { name: 'Crear curso' }));

  const { courses, specificCompetencies = [] } = await api<Bootstrap>(page, 'bootstrap');
  const creado = courses.find((course) => course.section === 'W')!;
  expect(creado).toMatchObject({
    educationLevel: 'secundaria_c1',
    gradeLevel: '2.º',
    subject: 'Ciencias Sociales',
  });
  expect(creado.students).toEqual([]);
  // Las competencias de su nivel vienen precargadas.
  expect(specificCompetencies.some((item) => item.courseId === creado.id)).toBe(true);
});

test('crear un curso en Ajustes avanzados a partir de otra lista del mismo año', async ({
  page,
}) => {
  const origen = await crearCurso(page, 'ORIGEN', ['Ana Sigue', 'Luis No Sigue', 'Rosa Sigue']);
  await recargar(page);
  await ir(page, 'Cursos', 'Ajustes avanzados');
  const formulario = page.locator('.recycle-form');
  await formulario.getByLabel(/Curso origen/).selectOption(origen.id);
  await formulario.getByLabel(/Luis No Sigue/).uncheck();
  await formulario.getByLabel(/Rosa Sigue/).uncheck();
  await formulario.getByLabel('Código del curso nuevo').fill('AVANZADO');
  await formulario.getByLabel('Sección').fill('C');
  await formulario.getByLabel('Asignatura').fill('Matemática');
  await guardar(page, 'course', formulario.getByRole('button', { name: 'Crear curso reciclado' }));
  await expect(page.getByRole('article').filter({ hasText: 'AVANZADO' })).toContainText(
    '1 estudiante ·',
  );

  const creado = (await cursos(page)).find((course) => course.code === 'AVANZADO')!;
  expect(creado.students.map((student) => student.name)).toEqual(['Ana Sigue']);
  expect(creado).toMatchObject({ section: 'C', subject: 'Matemática' });
  // El curso de origen queda como estaba.
  const intacto = (await cursos(page)).find((course) => course.id === origen.id)!;
  expect(intacto.students).toHaveLength(3);
});

test('reciclar a otro año escolar lleva a los estudiantes, no sus notas ni su asistencia', async ({
  page,
}) => {
  const viejo = await crearCurso(page, 'VIEJO', ['Ana Sigue', 'Luis Se Fue', 'Rosa Sigue']);
  await pasarLista(page, viejo, '2026-11-11');
  await calificar(
    page,
    await crearActividad(page, viejo, 'Práctica vieja', '2026-11-12'),
    viejo,
    () => 16,
  );
  await recargar(page);

  await ir(page, 'Cursos', 'Ajustes avanzados');
  await page.getByRole('button', { name: 'Iniciar otro año' }).click();
  await page.getByRole('button', { name: 'Crear 2027-2028' }).click();
  await expect(page.locator('.year-pill')).toHaveText('2027–2028');
  // El año empieza vacío: el docente crea su primer curso y luego recicla la lista del anterior.
  await esperarContenido(page);
  await ir(page, 'Cursos', 'Administrar cursos');
  // Sin cursos, el formulario ya viene abierto y con valores de partida.
  await guardar(page, 'course', page.locator('form').getByRole('button', { name: 'Crear curso' }));
  await ir(page, 'Cursos', 'Ajustes avanzados');
  const formulario = page.locator('.recycle-form');
  await formulario.getByLabel(/Curso origen/).selectOption(viejo.id);
  await formulario.getByLabel(/Luis Se Fue/).uncheck();
  await formulario.getByLabel('Código del curso nuevo').fill('NUEVO');
  await formulario.getByLabel(/Agregar estudiantes nuevos/).fill('Pedro Llega');
  await guardar(page, 'course', formulario.getByRole('button', { name: 'Crear curso reciclado' }));
  await expect(page.getByRole('article').filter({ hasText: 'NUEVO' })).toContainText(
    '3 estudiantes ·',
  );

  const nuevo = await page.evaluate(async () => {
    const leer = async (query: string) =>
      (await (await fetch(`/api/registro?${query}&schoolYear=2027-2028`)).json()).data;
    const boot = await leer('action=bootstrap');
    const course = boot.courses.find((item: Course) => item.code === 'NUEVO') as Course;
    const resumen = await leer(`action=register-summary&courseId=${course.id}`);
    return {
      estudiantes: course.students.map((student) => student.name),
      actividades: boot.activities.length as number,
      clases: resumen.totals.taught as number,
    };
  });
  expect(nuevo).toEqual({
    estudiantes: ['Ana Sigue', 'Rosa Sigue', 'Pedro Llega'],
    actividades: 0,
    clases: 0,
  });
  // El año anterior conserva su curso con los tres estudiantes.
  expect((await cursos(page)).find((course) => course.id === viejo.id)!.students).toHaveLength(3);
});

test('un curso con un solo estudiante se nombra en singular', async ({ page }) => {
  await crearCurso(page, 'UNO', ['Ana Única']);
  await recargar(page);
  await ir(page, 'Cursos', 'Administrar cursos');
  const tarjeta = page.getByRole('article').filter({ hasText: 'UNO' });
  await expect(tarjeta.locator('.course-overview-stats')).toHaveText(/^1\s*estudiante\s*1 activo$/);
  await ir(page, 'Cursos', 'Ajustes avanzados');
  await expect(page.getByRole('article').filter({ hasText: 'UNO' })).toContainText(
    '1 estudiante ·',
  );
  await expect(page.locator('main')).not.toContainText(/(^|\D)1 (estudiantes|cursos|activos)\b/);
});
