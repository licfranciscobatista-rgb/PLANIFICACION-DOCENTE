import { expect, test, type Page } from '@playwright/test';
import type { Bootstrap, Course } from '../../../src/lib/model';
import { abrir, api, calificar, crearActividad, esperarContenido, ir, pasarLista } from '../apoyo';

/** Un curso con nivel, asistencia y las cuatro competencias del período calificadas sobre 100. */
async function cursoConNivel(
  page: Page,
  code: string,
  datos: { educationLevel: string; gradeLevel: string; subject: string },
  nota: number,
) {
  const { plan } = await api<Bootstrap>(page, 'bootstrap');
  const { id } = await api<Course>(page, 'course', {
    code,
    name: `Curso ${code}`,
    section: 'A',
    startDate: plan.startDate,
    endDate: plan.endDate,
    ...datos,
  });
  await api(page, 'roster', {
    courseId: id,
    rows: [{ externalId: `${code}-1`, number: 1, name: 'Ana Uno' }],
  });
  const { courses, specificCompetencies } = await api<Bootstrap>(page, 'bootstrap');
  const course = courses.find((item) => item.id === id)!;
  await pasarLista(page, course, '2026-11-12');
  for (const competencia of specificCompetencies.filter((item) => item.courseId === id)) {
    const actividad = await crearActividad(
      page,
      course,
      `${competencia.code} de ${code}`,
      '2026-11-12',
      'points',
      [],
      100,
    );
    await api(page, 'activity-specific-competency', {
      activityId: actividad.id,
      specificCompetencyId: competencia.id,
    });
    await calificar(page, actividad, course, () => nota);
  }
  return course;
}

async function abrirParaPadres(page: Page, code: string) {
  await page.reload();
  await esperarContenido(page);
  await ir(page, 'Estudiantes', 'Lista general');
  await page
    .getByRole('button', { name: `Abrir ${code}`, exact: true })
    .first()
    .click();
  await page.locator('.student-profile-chip').first().click();
  await page.getByRole('tab', { name: /Para padres/ }).click();
  await esperarContenido(page);
}

test('la vista para padres dice cómo quedó tras recuperar y no inventa ceros', async ({ page }) => {
  await abrir(page);
  const course = await cursoConNivel(
    page,
    'FAMILIA',
    { educationLevel: 'secundaria_c1', gradeLevel: '2.º', subject: 'Ciencias Sociales' },
    60,
  );
  await api(page, 'save-recoveries', {
    courseId: course.id,
    rows: [
      {
        studentId: course.students[0]!.id,
        rp1: null,
        rp2: 50,
        rp3: null,
        rp4: null,
        completivoExam: null,
        extraordinarioExam: null,
      },
    ],
  });
  await abrirParaPadres(page, 'FAMILIA');
  const ficha = page.locator('.student-profile');
  await expect(ficha.getByText('Asignatura: Ciencias Sociales')).toBeVisible();
  const resumen = page.getByRole('region', { name: 'Resumen del estudiante' });
  await expect(resumen).toContainText('80 / 100; antes de recuperar, 60');
  // Nadie valoró la conducta ni la participación: no es un 0 %.
  await expect(resumen).toContainText('Sin datos');
  const estado = page.getByRole('region', { name: 'Estado de seguimiento del estudiante' });
  await expect(estado).toContainText('Recuperó el período: pasó de 60 a 80.');
  await expect(estado).not.toContainText('Requiere apoyo');
  await expect(ficha).not.toContainText(/(?<![\d.])0 ?%/);
});

test('en un nivel sin nota numérica la familia lee palabras, no cifras', async ({ page }) => {
  await abrir(page);
  await cursoConNivel(
    page,
    'PALABRAS',
    { educationLevel: 'primaria_c1', gradeLevel: '2.º', subject: 'Lengua Española' },
    60,
  );
  await abrirParaPadres(page, 'PALABRAS');
  const resumen = page.getByRole('region', { name: 'Resumen del estudiante' });
  await expect(resumen).toContainText('Valoración del período');
  await expect(resumen).toContainText('P · En proceso');
  await expect(resumen).not.toContainText('/ 100');
  const dominio = page.getByRole('region', { name: /Dominio por competencia/ });
  await expect(dominio).toContainText('En proceso');
  await expect(dominio).not.toContainText(/%|Corte de aprobación/);
  await expect(
    page.getByRole('region', { name: 'Estado de seguimiento del estudiante' }),
  ).not.toContainText(/mínimo|\/ 100/);
});
