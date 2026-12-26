import type { AttendanceView, GradesView } from '../../src/lib/model';
import { abrir, api, curso, evaluar, expect, ir, test } from './apoyo';

const NOMBRES = ['Ana Primera', 'Luis Segundo', 'Rosa Tercera', 'Juan Cuarto'];

test('la asistencia y la valoración se guardan sin internet y se envían al volver', async ({
  page,
  context,
}) => {
  await abrir(page);
  const course = await curso(page, 'OFF1', NOMBRES);
  await page.reload();
  await ir(page, 'Asistencia', 'Registro diario');
  await page.locator('.course-tabs').getByRole('button', { name: /OFF1/ }).click();
  await page.getByLabel('Fecha').fill('2026-11-17');
  await expect(page.getByRole('button', { name: 'Todos presentes' })).toBeVisible();
  await page.waitForLoadState('networkidle');

  await context.setOffline(true);
  await expect(page.getByText('Sin conexión', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Todos presentes' }).click();
  await page
    .getByRole('button', { name: /^Ausente / })
    .first()
    .click();
  await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await page.getByRole('button', { name: /Confirmar asistencia|Confirmar con/ }).click();
  await expect(page.getByText(/guardada en este equipo/)).toBeVisible();
  await page.getByTitle('Participación: Destacado').nth(1).click();
  await expect(page.getByText('Guardado en este equipo; se enviará')).toBeVisible();

  // Cambiar de pantalla y volver no pierde lo que aún no se envió.
  await ir(page, null, 'Inicio');
  await ir(page, 'Asistencia', 'Registro diario');
  await expect(page.getByTitle('Participación: Destacado').nth(1)).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await context.setOffline(false);
  await expect(page.getByText('Todo quedó guardado')).toBeVisible({ timeout: 20_000 });
  const view = await api<AttendanceView>(page, 'attendance', undefined, {
    courseId: course.id,
    date: '2026-11-17',
    block: '1',
  });
  expect(view.rows.map((row) => row.status)).toEqual(['A', 'P', 'P', 'P']);
  expect(view.rows[1]!.participation).not.toBeNull();
});

test('una nota escrita sin internet llega una sola vez', async ({ page, context }) => {
  await abrir(page);
  const course = await curso(page, 'OFF2', NOMBRES);
  const activityId = await evaluar(page, course, 'Prueba sin red', '2026-11-12', (index) =>
    index === 0 ? 15 : null,
  );
  await page.reload();
  await ir(page, 'Calificaciones', 'Calificar');
  await page.locator('.course-tabs').getByRole('button', { name: /OFF2/ }).click();
  await page.getByRole('button', { name: /Prueba sin red/ }).click();
  const notas = page.locator('input.score-input:not(.bulk-score-input)');
  await expect(notas.first()).toHaveValue('15');
  await context.setOffline(true);
  await notas.nth(1).fill('12.5');
  await page.getByRole('button', { name: 'Guardar notas del curso' }).click();
  await expect(page.getByText(/guardadas en este equipo/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('Todo quedó guardado')).toBeVisible({ timeout: 20_000 });
  const view = await api<GradesView>(page, 'grades', undefined, { activityId });
  expect(view.rows.map((row) => row.score)).toEqual([15, 12.5, null, null]);
});

test('si otro equipo guardó la misma clase, el docente elige cuál vale', async ({
  page,
  context,
  errores,
}) => {
  await abrir(page);
  const course = await curso(page, 'OFF3', NOMBRES);
  await page.reload();
  await ir(page, 'Asistencia', 'Registro diario');
  await page.locator('.course-tabs').getByRole('button', { name: /OFF3/ }).click();
  await page.getByLabel('Fecha').fill('2026-11-16');
  await expect(page.getByRole('button', { name: 'Todos presentes' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Todos presentes' }).click();
  await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await page.getByRole('button', { name: /Confirmar asistencia|Confirmar con/ }).click();
  await expect(page.getByText(/guardada en este equipo/)).toBeVisible();

  const { origin } = new URL(page.url());
  const other = await fetch(`${origin}/api/registro`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', origin },
    body: JSON.stringify({
      action: 'attendance',
      input: {
        requestId: crypto.randomUUID(),
        courseId: course.id,
        date: '2026-11-16',
        block: 1,
        revision: 0,
        lessonType: 'practica',
        rows: course.students.map((student) => ({ studentId: student.id, status: 'A' })),
      },
    }),
  });
  expect(other.status).toBe(200);

  await context.setOffline(false);
  await page.getByText('1 guardado por revisar').click();
  expect(errores.splice(0)).toEqual([expect.stringContaining('409')]);
  await expect(page.getByRole('columnheader', { name: 'Lo mío' })).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Guardar lo mío' }).click();
  await expect(page.getByText('No queda nada pendiente')).toBeVisible();
  const view = await api<AttendanceView>(page, 'attendance', undefined, {
    courseId: course.id,
    date: '2026-11-16',
    block: '1',
  });
  expect(view.rows.map((row) => row.status)).toEqual(['P', 'P', 'P', 'P']);
});
