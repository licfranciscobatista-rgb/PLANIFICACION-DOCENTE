import type { Page } from '@playwright/test';
import type { Bootstrap, Course } from '../../src/lib/model';
import type { CourseAnnualRecoverySummary } from '../../src/lib/recovery';
import { abrir, accesible, api, curso, expect, ir, test } from './apoyo';

const PERIODOS = {
  P1: ['2026-10-01', '2026-11-06'],
  P2: ['2026-11-09', '2027-01-29'],
  P3: ['2027-02-01', '2027-03-26'],
  P4: ['2027-04-05', '2027-06-11'],
} as const;

/** Un curso con una prueba de 100 puntos por período: la nota de cada período es exacta. */
async function anoCalificado(page: Page, code: string, notas: Record<string, number[]>) {
  const { plan, plans } = await api<Bootstrap>(page, 'bootstrap');
  for (const [period, [startDate, endDate]] of Object.entries(PERIODOS))
    if (!plans.some((item) => item.period === period))
      await api(page, 'plan', { ...plan, period, startDate, endDate, sequence: undefined });
  const course = await curso(page, code, Object.keys(notas));
  const { plans: saved, specificCompetencies } = await api<Bootstrap>(page, 'bootstrap');
  const competency = specificCompetencies.find((item) => item.courseId === course.id)!;
  const pruebas: Record<string, string> = {};
  for (const [index, period] of Object.keys(PERIODOS).entries()) {
    const { id } = await api<{ id: string }>(page, 'activity', {
      requestId: crypto.randomUUID(),
      courseId: course.id,
      period,
      category: 'exam',
      title: `Prueba ${period}`,
      date: saved.find((item) => item.period === period)!.startDate,
      maxPoints: 100,
      scoringMode: 'points',
      activeForGrading: true,
    });
    await api(page, 'activity-specific-competency', {
      activityId: id,
      specificCompetencyId: competency.id,
    });
    await calificar(page, course, id, (name) => notas[name]![index]!);
    pruebas[period] = id;
  }
  return { course, pruebas };
}
async function calificar(
  page: Page,
  course: Course,
  activityId: string,
  score: (name: string) => number,
) {
  const { activity } = await api<{ activity: { revision: number } }>(page, 'grades', undefined, {
    activityId,
  });
  await api(page, 'grades', {
    requestId: crypto.randomUUID(),
    activityId,
    revision: activity.revision,
    rows: course.students.map((student) => ({
      studentId: student.id,
      score: score(student.name),
    })),
  });
}
const cerrar = async (page: Page, courseId: string, period: string) => {
  const input = { courseId, period, freeClose: true };
  const { previewHash } = await api<{ previewHash: string }>(page, 'preview-closing', input);
  await api(page, 'generate-closing-archive', { ...input, previewHash });
};
const decision = (page: Page, name: string) =>
  page.getByRole('group', { name: `Decisión sobre la nota de ${name}` });

test('el programa avisa, el docente decide y el acta lo cuenta', async ({ page }) => {
  await abrir(page);
  const { course } = await anoCalificado(page, 'BORD', {
    'Ana Borde': [62, 68, 72, 76],
    'Luis Borde': [74, 70, 66, 64],
    'Eva Lejos': [60, 60, 60, 60],
  });
  await page.reload();

  // En la sábana anual el aviso está desde que hay cuatro períodos, aunque P4 no haya terminado.
  await ir(page, 'Calificaciones', 'Recuperación y cierre anual');
  await page.locator('.course-tabs').getByRole('button', { name: /BORD/ }).click();
  const aviso = page.locator('.near-passing');
  await expect(aviso).toContainText('El programa solo avisa: no cambia ninguna nota.');
  await expect(aviso).toContainText('Faltan 2 decisiones.');
  await expect(aviso).toContainText('Lleva en el año 69.5. El mínimo es 70.');
  await expect(aviso).toContainText('P4 todavía no termina.');
  await expect(aviso).not.toContainText('Eva Lejos');
  const ana = page.getByRole('row').filter({ hasText: 'Ana Borde' });
  await expect(ana).toContainText('Pasa a Completivo');
  await accesible(page);

  // Con cambios sin guardar no se decide: la nota podría ser otra.
  await page.getByLabel('Observación de recuperación de Ana Borde').fill('Se esforzó en P4');
  await expect(decision(page, 'Ana Borde').getByRole('button').first()).toBeDisabled();
  await page.getByRole('button', { name: 'Guardar recuperaciones' }).click();
  await expect(page.getByText(/guardadas correctamente/)).toBeVisible();

  // Con el teclado, y sin perder el lugar.
  const elevar = decision(page, 'Ana Borde').getByRole('button', { name: 'Elevar a 70' });
  await elevar.focus();
  await page.keyboard.press('Enter');
  await expect(elevar).toHaveAttribute('aria-pressed', 'true');
  await expect(elevar).toBeFocused();
  await expect(ana).toContainText('Promovido, elevada de 69.5 a 70');
  await expect(ana.getByLabel('Observación de recuperación de Ana Borde')).toHaveValue(
    'Se esforzó en P4',
  );
  await expect(aviso).toContainText('Falta 1 decisión.');

  // Al terminar el año, lo que falta por decidir sale en Inicio.
  await cerrar(page, course.id, 'P4');
  await page.reload();
  await expect(aviso).toContainText('Terminó el año con 68.5. El mínimo es 70.');
  await expect(aviso).not.toContainText('Ana Borde');
  await decision(page, 'Luis Borde').getByRole('button', { name: 'Dejar en 68.5' }).click();
  await expect(
    decision(page, 'Luis Borde').getByRole('button', { name: 'Dejar en 68.5' }),
  ).toHaveAttribute('aria-pressed', 'true');

  // El nombre lleva a la ficha, donde también se puede cambiar de opinión. A la familia no se le muestra.
  await aviso.getByRole('button', { name: 'Luis Borde' }).click();
  await expect(aviso).toContainText('Terminó el año con 68.5');
  await page.getByRole('tab', { name: /padres/ }).click();
  await expect(aviso).toHaveCount(0);

  // La revisión del cierre muestra las decisiones y el acta se rehace con cada una.
  await ir(page, 'Cursos', 'Ajustes avanzados');
  const tarjeta = page.getByRole('article').filter({ hasText: 'Curso BORD' });
  await tarjeta.getByRole('button', { name: 'Cerrar período' }).click();
  const ventana = page.getByRole('dialog');
  await ventana.getByRole('combobox', { name: 'Período' }).selectOption('ANUAL');
  await ventana.getByRole('button', { name: 'Revisar antes de cerrar' }).click();
  const acta = ventana.getByRole('region', { name: 'Texto del acta' });
  await expect(acta).toContainText(
    'Ana Borde: terminó el año con 69.5 y su nota final quedó en 70',
  );
  await expect(acta).not.toContainText('Luis Borde: terminó');
  await decision(page, 'Luis Borde').getByRole('button', { name: 'Elevar a 70' }).click();
  await expect(acta).toContainText(
    'Luis Borde: terminó el año con 68.5 y su nota final quedó en 70',
  );
  await decision(page, 'Luis Borde').getByRole('button', { name: 'Dejar en 68.5' }).click();
  await expect(acta).not.toContainText('Luis Borde: terminó');
  await accesible(page);
  await ventana.getByRole('button', { name: /Confirmar cierre de ANUAL/ }).click();
  await expect(ventana).toHaveCount(0);

  // Con el año cerrado se consulta, pero ya no se decide.
  await ir(page, 'Calificaciones', 'Recuperación y cierre anual');
  await page.locator('.course-tabs').getByRole('button', { name: /BORD/ }).click();
  await expect(page.getByText('El año está cerrado en BORD.')).toBeVisible();
  await expect(ana).toContainText('elevada; exacta 69.5');
  await expect(page.getByLabel('Recuperación P1 de Ana Borde')).toBeDisabled();
  await expect(aviso).toHaveCount(0);
});

test('si la nota cambió en otra pestaña, no se aplica la decisión sobre la anterior', async ({
  page,
  errores,
}) => {
  await abrir(page);
  const { course, pruebas } = await anoCalificado(page, 'BOR2', {
    'Rosa Borde': [69, 70, 69, 70],
    'Iván Borde': [68, 68, 68, 68],
  });
  await page.reload();
  await ir(page, 'Calificaciones', 'Recuperación y cierre anual');
  await page.locator('.course-tabs').getByRole('button', { name: /BOR2/ }).click();
  const aviso = page.locator('.near-passing');
  await expect(aviso).toContainText('69.5');

  await calificar(page, course, pruebas.P4!, (name) => (name === 'Rosa Borde' ? 67 : 68));
  await decision(page, 'Rosa Borde').getByRole('button', { name: 'Elevar a 70' }).click();
  await expect(aviso.getByRole('alert')).toContainText(
    'La nota final de Rosa Borde cambió desde que la viste. Ahora: 68.75',
  );
  expect(errores.splice(0)).toEqual([expect.stringContaining('409')]);
  // La pantalla ya muestra la nota nueva, otra vez sin decidir.
  await expect(aviso).toContainText('Lleva en el año 68.75');
  await expect(
    decision(page, 'Rosa Borde').getByRole('button', { name: 'Elevar a 70' }),
  ).toHaveAttribute('aria-pressed', 'false');
  const notaFinal = async () =>
    (
      await api<CourseAnnualRecoverySummary>(page, 'annual-recovery', undefined, {
        courseId: course.id,
      })
    ).rows[0]!.finalScore;
  expect(await notaFinal()).toBe(68.75);

  // Si después se eligió lo contrario en otra pestaña, esta se pone al día con lo último.
  const rosa = (name: string) => decision(page, 'Rosa Borde').getByRole('button', { name });
  await rosa('Elevar a 70').click();
  await expect(rosa('Elevar a 70')).toHaveAttribute('aria-pressed', 'true');
  expect(await notaFinal()).toBe(70);
  await api(page, 'decide-final-grade', {
    courseId: course.id,
    studentId: course.students[0]!.id,
    stage: 'CF',
    exact: 68.75,
    choice: 'kept',
  });
  await decision(page, 'Iván Borde').getByRole('button', { name: 'Dejar en 68' }).click();
  await expect(rosa('Dejar en 68.75')).toHaveAttribute('aria-pressed', 'true');
  await expect(rosa('Elevar a 70')).toHaveAttribute('aria-pressed', 'false');
});
