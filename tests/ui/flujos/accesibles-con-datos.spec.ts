import { expect, test, type Page } from '@playwright/test';
import type { Course } from '../../../src/lib/model';
import {
  abrir,
  api,
  crearActividad,
  crearCurso,
  elegirCurso,
  EQUIPOS,
  infracciones,
  ir,
  ponerTema,
  prepararSecuencia,
  TEMAS,
} from '../apoyo';

// Lo que `ventanas-accesibles` no abre: el resto de las ventanas y los paneles que solo aparecen con
// datos o al dar un paso más. Cada caso se revisa en los dos temas y en los dos tamaños.

let vigente: Course;
let archivado: Course;
let evaluada = '';

test.beforeAll(async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL });
  await page.goto('/');
  // Si un caso falla se vuelve a pasar por aquí: con otra marca, nada choca con lo ya creado.
  const marca = crypto.randomUUID().slice(0, 4).toUpperCase();
  evaluada = `Evaluada de la secuencia ${marca}`;
  vigente = await crearCurso(page, `VIG${marca}`, ['Ana Uno', 'Luis Dos']);
  await api(page, 'criterion', {
    label: `Plantilla ${marca}`,
    levels: ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'].map((label, index) => ({
      label,
      points: index + 1,
      description: `Descriptor de ${label}`,
    })),
  });
  await api(page, 'attendance', {
    requestId: crypto.randomUUID(),
    courseId: vigente.id,
    date: '2026-11-17',
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: vigente.students.map((student, index) => ({
      studentId: student.id,
      status: ['P', 'A'][index],
    })),
  });
  // Antes de la secuencia: con ella revisada no se admiten indicadores escritos a mano.
  await crearActividad(page, vigente, `Con rúbrica ${marca}`, '2026-11-13', 'rubric', [
    ['Insuficiente', 1],
    ['Suficiente', 2],
    ['Bueno', 3],
    ['Excelente', 4],
  ]);
  await prepararSecuencia(page, true, true);
  await api(page, 'activity', {
    courseId: vigente.id,
    category: 'sequence',
    title: evaluada,
    date: '2026-11-17',
    maxPoints: 20,
    instrument: 'Puntaje directo',
    competency: 'logico_matematica',
    activeForGrading: true,
    sequenceCode: '2',
    sequenceActivityId: 'sec-2',
  });
  archivado = await crearCurso(page, `ARC${marca}`, ['Rosa Tres']);
  await crearActividad(page, archivado, 'Antes de culminar', '2026-11-12');
  const cierre = {
    courseId: archivado.id,
    period: 'ANUAL',
    reason: '',
    freeClose: true,
    archiveAfterClose: true,
  };
  const { previewHash } = await api<{ previewHash: string }>(page, 'preview-closing', cierre);
  await api(page, 'generate-closing-archive', { ...cierre, previewHash });
  await page.close();
});

test.afterAll(async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL });
  await page.goto('/');
  await prepararSecuencia(page, false, true);
  await page.close();
});

const ventana = (page: Page) => page.getByRole('dialog');
const tarjeta = (page: Page, code: string) => page.getByRole('article').filter({ hasText: code });
const ajustes = (page: Page) => ir(page, 'Cursos', 'Ajustes avanzados');
const actividades = (page: Page) => ir(page, 'Actividades', 'Mis actividades');
const planificacion = (page: Page, seccion: string) =>
  ir(page, 'Planificación por período', seccion);

async function nuevaActividad(page: Page, metodo: string) {
  await actividades(page);
  await page.getByRole('button', { name: 'Crear actividad' }).first().click();
  await ventana(page).getByText('Modo avanzado', { exact: true }).click();
  await ventana(page).getByRole('radio', { name: metodo }).click();
}

const CASOS: { nombre: string; abrirlo: (page: Page) => Promise<unknown> }[] = [
  {
    nombre: 'ventana · culminar un curso, con su revisión',
    abrirlo: async (page) => {
      await ir(page, 'Cursos', 'Administrar cursos');
      await tarjeta(page, vigente.code).getByRole('button', { name: 'Culminar curso' }).click();
      await ventana(page).getByRole('button', { name: 'Revisar antes de cerrar' }).click();
      await expect(ventana(page).getByRole('button', { name: /^Confirmar cierre/ })).toBeVisible();
    },
  },
  {
    nombre: 'ventana · archivar un curso',
    abrirlo: async (page) => {
      await ajustes(page);
      await tarjeta(page, vigente.code).getByRole('button', { name: 'Archivar' }).click();
    },
  },
  {
    nombre: 'ventana · eliminar un curso',
    abrirlo: async (page) => {
      await ajustes(page);
      await tarjeta(page, vigente.code).getByRole('button', { name: 'Eliminar' }).click();
      await expect(ventana(page).getByText('Procesando…')).toHaveCount(0);
    },
  },
  {
    nombre: 'ventana · respaldo de un curso archivado',
    abrirlo: async (page) => {
      await ajustes(page);
      await tarjeta(page, archivado.code)
        .getByRole('button', { name: 'Ver o generar respaldo' })
        .click();
      await expect(ventana(page)).toContainText('SHA-256');
    },
  },
  {
    nombre: 'ventana · acta de un cierre',
    abrirlo: async (page) => {
      await ajustes(page);
      await page
        .locator('.cycle-list .cycle-row')
        .filter({ hasText: archivado.code })
        .getByRole('button', { name: /Verificar y abrir|Ver acta/ })
        .first()
        .click();
      await expect(ventana(page)).toContainText('SHA-256');
    },
  },
  {
    nombre: 'ventana · nueva actividad con rúbrica',
    abrirlo: async (page) => {
      await nuevaActividad(page, 'Rúbrica por competencias');
      await ventana(page)
        .getByRole('button', { name: /^Criterio MINERD/ })
        .click();
    },
  },
  {
    nombre: 'ventana · nueva actividad con lista de cotejo',
    abrirlo: (page) => nuevaActividad(page, 'Lista de cotejo'),
  },
  {
    nombre: 'ventana · nueva actividad con escala',
    abrirlo: (page) => nuevaActividad(page, 'Escala de valoración'),
  },
  {
    nombre: 'ventana · preparar una evaluación de la secuencia',
    abrirlo: async (page) => {
      await actividades(page);
      await page.getByRole('button', { name: 'Preparar evaluación' }).first().click();
    },
  },
  {
    nombre: 'ventana · valoración de una actividad de la secuencia',
    abrirlo: async (page) => {
      await actividades(page);
      await page
        .getByRole('row', { name: new RegExp(evaluada) })
        .getByRole('button', { name: 'Editar valoración' })
        .click();
    },
  },
  {
    nombre: 'panel · revisión de la asistencia antes de confirmar',
    abrirlo: async (page) => {
      await ir(page, 'Asistencia', 'Registro diario');
      await elegirCurso(page, vigente.code);
      await page.getByRole('button', { name: 'Presente Ana Uno' }).click();
      await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
      await expect(page.getByRole('button', { name: /^Confirmar con/ })).toBeVisible();
    },
  },
  ...['Registro oficial mensual', 'Resumen semanal'].map((opcion) => ({
    nombre: `panel · ${opcion.toLowerCase()} con una clase impartida`,
    abrirlo: async (page: Page) => {
      await ir(page, 'Asistencia', opcion);
      await elegirCurso(page, vigente.code);
      await expect(page.getByRole('cell', { name: 'P', exact: true }).first()).toBeVisible();
    },
  })),
  {
    nombre: 'panel · uso de los indicadores',
    abrirlo: async (page) => {
      await planificacion(page, 'Indicadores de logro');
      await expect(page.getByText('Ver puntos asignados').first()).toBeVisible();
    },
  },
  {
    nombre: 'panel · edición de los indicadores',
    abrirlo: async (page) => {
      await planificacion(page, 'Indicadores de logro');
      await page.getByRole('button', { name: 'Administrar indicadores' }).click();
      await page.getByRole('button', { name: 'Añadir indicador' }).click();
    },
  },
  {
    nombre: 'panel · revisión de una secuencia importada',
    abrirlo: async (page) => {
      await planificacion(page, 'Secuencia didáctica');
      await page.getByRole('button', { name: 'Administrar secuencia' }).click();
    },
  },
  {
    nombre: 'panel · plantillas de criterios guardadas',
    abrirlo: async (page) => {
      await ir(page, 'Actividades', 'Plantillas de criterios');
      await page.getByRole('button', { name: 'Administrar plantillas' }).click();
    },
  },
  { nombre: 'panel · secuencia por distribuir en los períodos', abrirlo: actividades },
  {
    nombre: 'panel · historial con sus cambios desplegados',
    abrirlo: async (page) => {
      await ir(page, undefined, 'Historial y respaldo');
      await expect(page.getByText('Ver cambio').first()).toBeVisible();
    },
  },
];

for (const { nombre, abrirlo } of CASOS)
  test(`accesible · ${nombre}`, async ({ page }) => {
    // Se abre en la computadora y se revisa también a lo ancho de un teléfono.
    await page.setViewportSize(EQUIPOS[0]);
    await abrir(page);
    await abrirlo(page);
    // También lo que viene plegado.
    await page
      .locator('details')
      .evaluateAll((secciones) => secciones.forEach((seccion) => seccion.setAttribute('open', '')));
    for (const { equipo, width, height } of EQUIPOS) {
      await page.setViewportSize({ width, height });
      for (const tema of TEMAS) {
        await ponerTema(page, tema);
        expect
          .soft(await infracciones(page, ['critical', 'serious']), `${equipo} · tema ${tema}`)
          .toEqual([]);
      }
    }
  });
