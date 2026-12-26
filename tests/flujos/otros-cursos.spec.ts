import { abrir, api, curso, evaluar, expect, ir, test } from './apoyo';

test('la ficha resume las otras materias del estudiante y oculta lo privado a la familia', async ({
  page,
}) => {
  await abrir(page);
  await curso(page, 'MAT6', ['Ana Compartida', 'Luis Solo']);
  const physics = await curso(page, 'FIS6', ['Ana Compartida'], { prefijo: 'MAT6' });
  await evaluar(page, physics, 'Leyes de Newton', '2026-11-11', () => 17);
  for (const [visibility, title] of [
    ['docente', 'Observación privada'],
    ['padres', 'Reunión con la familia'],
  ])
    await api(page, 'save-student-followup', {
      courseId: physics.id,
      studentId: physics.students[0]!.id,
      period: 'P2',
      entryDate: '2026-11-12',
      kind: 'reunion_padres',
      visibility,
      title,
      notes: '',
      resolved: false,
    });
  await page.reload();
  await ir(page, 'Estudiantes', 'Lista general');
  await page
    .getByRole('button', { name: /Ana Compartida/ })
    .first()
    .click();
  await page.getByRole('tab', { name: /Otros cursos/ }).click();
  const others = page.locator('.other-courses');
  await expect(others).toContainText(/FIS6|MAT6/);
  await page.getByRole('tab', { name: /Para padres/ }).click();
  await expect(others).not.toContainText('Observación privada');
});
