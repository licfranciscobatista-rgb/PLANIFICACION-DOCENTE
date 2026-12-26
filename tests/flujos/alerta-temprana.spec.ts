import type { FamilyMessage, StudentFollowup } from '../../src/lib/model';
import { abrir, accesible, api, curso, evaluar, expect, ir, pasarLista, test } from './apoyo';

test('de la alerta a la citación, con su mensaje y sin duplicados', async ({ page, errores }) => {
  await abrir(page);
  const course = await curso(page, 'ALERTA', ['Falta Seguido', 'Reprueba Seguido', 'Va Bien']);
  for (let day = 2; day <= 13; day++)
    await pasarLista(page, course, `2026-11-${String(day).padStart(2, '0')}`, (index) =>
      index === 0 && day > 8 ? 'A' : 'P',
    );
  for (const number of [1, 2, 3])
    await evaluar(page, course, `Quiz ${number}`, `2026-11-1${number}`, (index) =>
      index === 1 ? 9 : 18,
    );
  await page.reload();

  const panel = page.getByRole('region', { name: 'Necesitan atención' });
  const absent = panel.getByRole('listitem').filter({ hasText: 'Falta Seguido' });
  await expect(absent.first()).toContainText('Asistencia acumulada de 58.3 %');
  await expect(panel.getByText(/últimas 3 evaluaciones quedaron bajo el mínimo/)).toBeVisible();
  await expect(panel.getByText('Va Bien')).toHaveCount(0);
  await accesible(page);

  // La primera respuesta se pierde: el docente vuelve a pulsar y no queda una citación doble.
  let lost = false;
  await page.route('**/api/registro', async (route) => {
    if (!lost && route.request().postDataJSON()?.action === 'register-intervention') {
      lost = true;
      await route.fetch();
      return route.abort('connectionreset');
    }
    return route.continue();
  });
  await panel.getByRole('button', { name: 'Citar a la familia de Falta Seguido' }).click();
  await expect(page.getByLabel('Motivo')).toHaveValue(/Asistencia acumulada/);
  await expect(page.getByLabel('Mensaje para la familia')).toHaveValue(
    /reunión el viernes 20 de noviembre a las 8:00/,
  );
  await accesible(page);
  await page.getByRole('button', { name: 'Guardar citación' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  expect(errores.splice(0)).toEqual([expect.stringContaining('ERR_CONNECTION_RESET')]);
  await page.getByRole('button', { name: 'Guardar citación' }).click();
  await expect(
    page.getByText(/Quedó en Observaciones: Citación para el 20\/11\/2026/),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Abrir en WhatsApp' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/\?text=Citaci/,
  );
  await page.getByRole('button', { name: 'Cerrar ventana' }).click();
  await expect(panel.getByText('En marcha: Citación para el 20/11/2026, 8:00 a. m.')).toBeVisible();

  const [followups, messages] = await Promise.all([
    api<StudentFollowup[]>(page, 'student-followups', undefined, {
      courseId: course.id,
      studentId: course.students[0]!.id,
    }),
    api<FamilyMessage[]>(page, 'family-messages'),
  ]);
  expect(followups).toHaveLength(1);
  expect(messages.filter((item) => item.courseId === course.id)).toHaveLength(1);

  await ir(page, null, 'Comunicación con familias');
  await expect(page.getByText('Falta Seguido').first()).toBeVisible();
});
