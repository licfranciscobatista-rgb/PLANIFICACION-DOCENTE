import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { buildClosingArchivePdf, closingPdfRows } from '../src/lib/closing-archive-pdf';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import type { CourseClosingArchive } from '../src/lib/model';
import { emptyRecoveryRecord } from '../src/lib/recovery';
import { RegistroService } from '../src/lib/service';
import { pdfText } from './support/pdf-text';
import { yearCourse } from './support/year-course';

/** El acta del año: cada columna dice lo que anuncia su encabezado, igual que la sábana. */
let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2027-06-20' });
});
after(() => db.close());

async function closeYear(owner: string, courseId: string) {
  const input = { courseId, period: 'ANUAL', freeClose: true };
  const { previewHash } = await service.prepareClosing(owner, input, false);
  return service.generateClosingArchive(owner, { ...input, previewHash });
}
/** Las celdas de un estudiante en la tabla de resultados del documento. */
const cells = (archive: CourseClosingArchive, name: string) => {
  const [head, , ...rows] = archive.markdownContent.split('\n').filter((l) => l.startsWith('| '));
  const split = (line: string) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
  const row = split(rows.find((line) => line.includes(`| ${name} |`))!);
  return Object.fromEntries(split(head!).map((title, index) => [title, row[index]]));
};

test('la columna CF del acta es la CF, aunque el año se decidiera en Completivo o Extraordinario', async () => {
  const owner = 'acta-cf';
  const course = await yearCourse(db, service, owner, {
    grades: { Ana: [90, 90, 90, 90], Luis: [60, 60, 60, 60], Eva: [64, 64, 64, 64] },
  });
  const save = (name: string, completivoExam: number, extraordinarioExam: number | null = null) =>
    service.saveRecoveries(owner, {
      courseId: course.id,
      rows: [
        {
          ...emptyRecoveryRecord(course.student(name)),
          completivoExam,
          extraordinarioExam,
        },
      ],
    });
  await save('Luis', 50, 80);
  await save('Eva', 80);

  const annualSummary = await service.annualRecovery(owner, course.id);
  const live = closingPdfRows(null, annualSummary, null);
  const archive = await closeYear(owner, course.id);
  const issued = closingPdfRows(archive, null, null);
  const columns = (rows: typeof live) =>
    rows.map((row) => [row.name, row.cf, row.completivo, row.extraordinario, row.status]);
  assert.deepEqual(columns(issued), [
    ['Ana', '90', '—', '—', 'Promovido'],
    ['Luis', '60', '55', '74', 'Promovido (Extraordinario)'],
    ['Eva', '64', '72', '—', 'Promovido (Completivo)'],
  ]);
  assert.deepEqual(columns(issued), columns(live), 'el acta y la sábana dicen lo mismo');

  const luis = cells(archive, 'Luis');
  assert.deepEqual(
    [luis.CF, luis.Completivo, luis.Extraordinario, luis['Situación']],
    ['60', '55', '74', 'Promovido (Extraordinario)'],
  );
});

test('una nota elevada en el Completivo sale elevada en esa columna y deja la CF exacta', async () => {
  const owner = 'acta-elevada';
  const course = await yearCourse(db, service, owner, { grades: { Ana: [60, 60, 60, 60] } });
  await service.saveRecoveries(owner, {
    courseId: course.id,
    rows: [{ ...emptyRecoveryRecord(course.student('Ana')), completivoExam: 79 }],
  });
  await service.decideFinalGrade(owner, {
    courseId: course.id,
    studentId: course.student('Ana'),
    stage: 'CC',
    exact: 69.5,
    choice: 'raised',
  });
  const annualSummary = await service.annualRecovery(owner, course.id);
  const archive = await closeYear(owner, course.id);
  const [issued] = closingPdfRows(archive, null, null);
  const [live] = closingPdfRows(null, annualSummary, null);
  assert.deepEqual([issued!.cf, issued!.completivo], ['60', '70*']);
  assert.deepEqual([live!.cf, live!.completivo], ['60', '70*']);
  assert.equal(issued!.status, 'Promovido*, exacta 69.5');
  assert.deepEqual([cells(archive, 'Ana').CF, cells(archive, 'Ana').Completivo], ['60', '70']);
  assert.match(archive.markdownContent, /Ana: terminó el Completivo con 69\.5 y su nota final/);
});

test('un acta emitida antes de este arreglo se imprime como dice su documento', async () => {
  const owner = 'acta-anterior';
  const course = await yearCourse(db, service, owner, { grades: { Ana: [60, 60, 60, 60] } });
  await service.saveRecoveries(owner, {
    courseId: course.id,
    rows: [{ ...emptyRecoveryRecord(course.student('Ana')), completivoExam: 90 }],
  });
  const archive = await closeYear(owner, course.id);
  const summary = structuredClone(archive.summary) as { rows: Record<string, unknown>[] };
  for (const row of summary.rows) delete row.cf;
  const before = { ...archive, summary } as CourseClosingArchive;
  assert.equal(closingPdfRows(before, null, null)[0]!.cf, '75');
  const { teacherProfile } = await service.bootstrap(owner);
  const text = await pdfText(
    (await buildClosingArchivePdf({ archive: before, teacherProfile })).bytes,
  );
  assert.match(text, /^75$/m);
});
