import { expect, test, type Page } from '@playwright/test';
import type { Course } from '../../../src/lib/model';
import {
  abrir,
  crearActividad,
  crearCurso,
  elegirCurso,
  esperarContenido,
  ir,
  pasarLista,
  recargar,
} from '../apoyo';

// Con un solo estudiante, una clase y una evaluación, ninguna pantalla debe decir «1 estudiantes».

const MAL_DICHO =
  /\b1\s+(estudiantes|cursos|actividades|evaluaciones|criterios|indicadores|sesiones|notas|filas|clases|días|registros|pendientes|puntos|activos|renglones)\b/g;

const PANTALLAS: {
  nombre: string;
  llegar: (page: Page, course: Course) => Promise<unknown>;
  /** Lo que sí debe leerse. Falta donde la cifra depende de lo que hayan creado otras pruebas. */
  dice?: RegExp;
}[] = [
  {
    nombre: 'Administrar cursos',
    llegar: async (page) => {
      await ir(page, 'Cursos', 'Administrar cursos');
      // El formulario ofrece copiar la lista de otro curso.
      await page.getByRole('button', { name: 'Crear curso' }).first().click();
    },
    dice: /1\s+estudiante\s+1 activo/,
  },
  {
    nombre: 'Configurar cursos',
    llegar: async (page, course) => {
      await ir(page, 'Cursos', 'Configurar cursos');
      await page.getByRole('tab', { name: new RegExp(`^${course.code}`) }).click();
    },
    dice: /1 estudiante activo/,
  },
  {
    nombre: 'Ajustes avanzados',
    llegar: async (page) => {
      await ir(page, 'Cursos', 'Ajustes avanzados');
      await expect(page.locator('.recycle-form select').first()).toContainText('(1 estudiante)');
    },
    dice: /1 estudiante/,
  },
  {
    nombre: 'Lista del curso',
    llegar: async (page, course) => {
      await ir(page, 'Estudiantes', 'Lista general');
      await page.getByRole('button', { name: `Abrir ${course.code}` }).click();
    },
    dice: /1 estudiante\. Esta lista/,
  },
  { nombre: 'Mis actividades', llegar: (page) => ir(page, 'Actividades', 'Mis actividades') },
  {
    nombre: 'Tablero de actividades',
    llegar: async (page, course) => {
      await ir(page, 'Actividades', 'Tablero y entregas');
      await page.locator('.screen-filters').getByLabel('Curso').selectOption(course.id);
    },
    dice: /0 de 1 nota esperada[\s\S]*, 1 punto\b/,
  },
  {
    nombre: 'Libro de calificaciones',
    llegar: async (page, course) => {
      await ir(page, 'Calificaciones', 'Libro de calificaciones');
      await page.getByLabel('Filtrar curso').selectOption({ label: course.code });
    },
    dice: /1 estudiante\b/,
  },
  {
    nombre: 'Informe por estudiante',
    llegar: async (page, course) => {
      await ir(page, undefined, 'Informe por estudiante');
      await elegirCurso(page, course.code);
    },
    dice: /1 sesión, 0 registros pendientes/,
  },
  {
    nombre: 'Estadísticas',
    llegar: async (page, course) => {
      await ir(page, undefined, 'Estadísticas');
      await page.locator('.screen-filters').getByLabel('Curso').selectOption(course.id);
    },
    dice: /1 estudiante activo/,
  },
];

test('con un solo estudiante, los textos van en singular', async ({ page }) => {
  await abrir(page);
  const course = await crearCurso(page, 'SOLO', ['Ana Única']);
  await pasarLista(page, course, '2026-11-17');
  await crearActividad(page, course, 'Única práctica', '2026-11-17', 'points', [], 1);
  await recargar(page);
  const contenido = page.locator('.app-main');
  for (const { nombre, llegar, dice } of PANTALLAS)
    await test.step(nombre, async () => {
      await llegar(page, course);
      await esperarContenido(page);
      // Tal como se lee: `innerText` separa los textos de elementos contiguos.
      if (dice)
        await expect
          .configure({ soft: true })
          .poll(() => contenido.innerText(), { message: nombre })
          .toMatch(dice);
      const texto = await contenido.innerText();
      expect
        .soft(
          [...texto.matchAll(MAL_DICHO)].map(([frase]) => frase),
          nombre,
        )
        .toEqual([]);
    });
});
