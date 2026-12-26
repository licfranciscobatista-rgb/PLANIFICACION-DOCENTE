import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import JSZip from 'jszip';
import {
  inspectAttendanceWorkbook,
  parseAttendanceWorkbookSheet,
} from '../src/lib/attendance-import';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { parseScoreColumnPaste } from '../src/lib/grade-capture-helpers';
import { defaultProfileForLevel } from '../src/lib/minerd';
import { parsePeriodScorePaste } from '../src/lib/period-sheet-paste';
import { computeAnnualStudentRow, emptyRecoveryRecord, recoveredScore } from '../src/lib/recovery';
import { parseRosterWorkbook } from '../src/lib/roster-import';
import { round2 } from '../src/lib/rounding';
import { parseRubricWorkbook } from '../src/lib/rubric-import';
import { RegistroService } from '../src/lib/service';
import { openWorkbook } from '../src/lib/workbook-reader';
import { seeded } from './support/random-course';

/** Casos límite: redondeo, notas en el borde, retirados, cursos vacíos y archivos dañados. */
let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-12-18' });
});
after(() => db.close());

test('redondear a dos decimales coincide con la aritmética exacta', () => {
  // La mitad hacia arriba, calculada con enteros: no depende de cómo se guardan los decimales.
  const exact = (numerator: number, denominator: number) =>
    Math.floor((2 * numerator + denominator) / (2 * denominator)) / 100;
  const random = seeded(2024);
  for (let i = 0; i < 60_000; i++) {
    const [a, b, c, d] = Array.from({ length: 4 }, () => random.int(0, 10_000));
    const [x, y] = [a! / 100, b! / 100];
    assert.equal(round2((x + y) / 2), exact(a! + b!, 2), `promedio de ${x} y ${y}`);
    assert.equal(
      round2((x + y + c! / 100 + d! / 100) / 4),
      exact(a! + b! + c! + d!, 4),
      'promedio de cuatro períodos',
    );
    assert.equal(round2(x * 0.3 + y * 0.7), exact(3 * a! + 7 * b!, 10), `30 % ${x} + 70 % ${y}`);
  }
  assert.equal(round2(67.835), 67.84);
  assert.equal(round2(1.005), 1.01);
  assert.equal(round2(0), 0);
});

const profile = defaultProfileForLevel('secundaria_c2_academica');
const year = (
  scores: (number | null)[],
  recovery: Partial<ReturnType<typeof emptyRecoveryRecord>> = {},
  attendancePercent: number | null = 95,
) =>
  computeAnnualStudentRow({
    student: { id: 'e', number: 1, name: 'Estudiante', active: true },
    periodScores: { P1: scores[0]!, P2: scores[1]!, P3: scores[2]!, P4: scores[3]! },
    recovery: { ...emptyRecoveryRecord('e'), ...recovery },
    attendancePercent,
    profile,
    educationLevel: 'secundaria_c2_academica',
  });

test('la nota mínima se compara con dos decimales, sin llevarla a entero', () => {
  // Regla vigente de la aplicación. Si el centro confirma que el MINERD redondea 69.5 a 70 antes de
  // decidir, este es el comportamiento que hay que cambiar.
  for (const [score, status] of [
    [69.49, 'en_recuperacion'],
    [69.5, 'en_recuperacion'],
    [69.99, 'en_recuperacion'],
    [70, 'promovido'],
  ] as const)
    assert.equal(year([score, score, score, score]).status, status, String(score));
  // 69.99 y 70.00 promedian 69.995, que con dos decimales ya es 70.
  assert.equal(year([69.99, 70, 69.99, 70]).annualAverage, 70);
  assert.equal(year([69.99, 70, 69.99, 70]).status, 'promovido');
});

test('Completivo, Extraordinario y asistencia en el borde', () => {
  const low = [60, 60, 60, 60];
  assert.equal(year(low, { completivoExam: 80 }).completivoFinal, 70);
  assert.equal(year(low, { completivoExam: 80 }).status, 'promovido_completivo');
  assert.equal(year(low, { completivoExam: 79.98 }).completivoFinal, 69.99);
  assert.equal(year(low, { completivoExam: 79.98 }).status, 'en_recuperacion');
  const second = { completivoExam: 40, extraordinarioExam: 74.29 };
  assert.equal(year(low, second).extraordinarioFinal, 70);
  assert.equal(year(low, second).status, 'promovido_extraordinario');
  assert.equal(year(low, { ...second, extraordinarioExam: 74.27 }).status, 'aplazado');
  assert.equal(year([90, 90, 90, 90], {}, 80).status, 'promovido');
  assert.equal(year([90, 90, 90, 90], {}, 79.99).status, 'reprobado_asistencia');
});

test('la recuperación nunca baja una nota ni la saca de 0 a 100', () => {
  const random = seeded(77);
  for (let i = 0; i < 20_000; i++) {
    const [score, rp] = [random.int(0, 10_000) / 100, random.int(0, 10_000) / 100];
    const result = recoveredScore(score, rp, 70)!;
    assert.ok(result >= score && result <= 100, `${score} con RP ${rp} dio ${result}`);
  }
  assert.equal(recoveredScore(null, 100, 70), null);
});

test('un año sin notas, o con una parte, no inventa resultados', () => {
  const empty = year([null, null, null, null], {}, null);
  assert.equal(empty.annualAverage, null);
  assert.equal(empty.statusLabel, 'Sin notas');
  const partial = year([80, null, null, null]);
  assert.equal(partial.annualAverage, 80);
  assert.equal(partial.annualProvisional, true);
  assert.notEqual(partial.status, 'promovido', 'con un período no se promueve');
  assert.equal(year([0, 0, 0, 0]).annualAverage, 0, 'el cero es una nota');
});

async function course(owner: string, size: number) {
  const boot = await service.bootstrap(owner);
  const created = await service.createCourse(owner, {
    code: 'LIM',
    name: 'Límites',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const students = size
    ? await service.importRoster(
        owner,
        created.id,
        Array.from({ length: size }, (_, index) => ({
          externalId: `L${index}`,
          number: index + 1,
          name: `Estudiante ${index + 1}`,
        })),
      )
    : [];
  return { id: created.id, students };
}

test('quien se retira a mitad de período conserva su asistencia hasta ese día', async () => {
  const owner = 'limits-withdrawn';
  const { id, students } = await course(owner, 2);
  const [stays, leaves] = students;
  const marks = [
    ['2026-11-03', 'P', 'P'],
    ['2026-11-04', 'P', 'A'],
    ['2026-11-05', 'A', 'P'],
    ['2026-11-06', 'P', 'R'],
    ['2026-11-10', 'P', 'P'], // marcado por error después del retiro
  ] as const;
  for (const [date, first, second] of marks)
    await service.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: id,
      date,
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: [
        { studentId: stays!.id, status: first },
        { studentId: leaves!.id, status: second },
      ],
    });
  const gone = await service.report(owner, id, leaves!.id, 'P2');
  assert.equal(gone.attendance.sessions, 3);
  assert.equal(gone.attendance.percent, 66.67);
  assert.deepEqual(
    gone.timeline.slice(-2).map((item) => item.status),
    ['R', 'R'],
  );
  assert.equal((await service.report(owner, id, stays!.id, 'P2')).attendance.percent, 80);
});

test('un curso sin estudiantes o sin actividades abre todos sus informes', async () => {
  const owner = 'limits-empty';
  for (const size of [0, 2]) {
    const name = `${owner}-${size}`;
    const { id, students } = await course(name, size);
    const executive = await service.courseExecutiveReport(name, id, 'ANUAL');
    assert.equal(executive.summary.averageGrade, null);
    assert.equal(executive.summary.totalStudents, size);
    assert.equal((await service.annualRecovery(name, id)).rows.length, size);
    assert.equal((await service.teacherLedger(name, 'P2', id)).rows.length, size);
    assert.equal((await service.familyReports(name, id)).reports.length, size);
    assert.equal((await service.competencySummary(name, id)).rows.length, size);
    assert.equal((await service.registerSummary(name, id)).totals.taught, 0);
    for (const student of students) {
      const report = await service.report(name, id, student.id, 'P2');
      assert.equal(report.total, null);
      assert.equal(report.attendance.percent, null);
    }
  }
});

test('pegar notas acepta decimales con coma o punto y rechaza lo que no es una nota', () => {
  const rows = [{ studentId: 'a' }];
  const columns = [{ id: 'c', label: 'Examen', maxPoints: 20 }];
  for (const [text, score] of [
    ['7,5', 7.5],
    [' 20 ', 20],
    ['0', 0],
    ['', null],
  ] as const) {
    assert.deepEqual(parseScoreColumnPaste(text, 0, rows, 20).updates, [{ studentId: 'a', score }]);
    assert.equal(
      parsePeriodScorePaste(text || '\t'.slice(1) + ' ', 0, 0, [{ id: 'a' }], columns).updates[0]!
        .score,
      score,
    );
  }
  for (const text of [
    '0x10',
    '1e1',
    '-1',
    '20,01',
    '1.234,5',
    'diez',
    '7;5',
    'Infinity',
    '#¡REF!',
  ]) {
    assert.ok(parseScoreColumnPaste(text, 0, rows, 20).error, text);
    assert.ok(parsePeriodScorePaste(text, 0, 0, [{ id: 'a' }], columns).error, text);
  }
});

const readers = [
  (bytes: Uint8Array) => inspectAttendanceWorkbook(bytes),
  (bytes: Uint8Array) => parseAttendanceWorkbookSheet(bytes, 'Asistencia'),
  (bytes: Uint8Array) => parseRosterWorkbook(bytes, ['5A']),
  (bytes: Uint8Array) => parseRubricWorkbook(bytes),
];
async function workbook(sheet: string, extra: Record<string, string> = {}) {
  const zip = new JSZip();
  zip.file(
    'xl/workbook.xml',
    '<workbook xmlns:r="r"><sheets><sheet name="Asistencia" sheetId="1" r:id="rId1"/></sheets></workbook>',
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file('xl/worksheets/sheet1.xml', sheet);
  for (const [name, content] of Object.entries(extra)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
const cell = (value: string) => `<c t="inlineStr"><is><t>${value}</t></is></c>`;
const table = [
  ['Fecha', 'Estudiante', 'Asistencia', 'Bloque'],
  ['2026-11-03', 'Ana', 'P', '1'],
]
  .map((row) => `<row>${row.map(cell).join('')}</row>`)
  .join('');

test('un libro dañado se rechaza con una explicación, nunca con un error interno', async () => {
  const valid = await workbook(`<worksheet><sheetData>${table}</sheetData></worksheet>`);
  const random = seeded(99);
  let rejected = 0;
  for (let i = 0; i < 400; i++) {
    const bytes = valid.slice(0, random.chance(0.3) ? random.int(1, valid.length) : valid.length);
    for (let n = random.int(1, 6); n > 0; n--)
      bytes[random.int(0, bytes.length - 1)] = random.int(0, 255);
    for (const read of readers)
      try {
        await read(bytes);
      } catch (error) {
        rejected++;
        assert.ok(error instanceof Error);
        assert.equal(error.constructor, Error, `${error.name}: ${error.message}`);
        assert.match(error.message, /^[«A-ZÁÉÍÓÚ].*\.$/su, 'mensaje para el docente');
      }
  }
  assert.ok(rejected > 100);
});

test('las celdas sin referencia se ubican por su orden, como hace Excel', async () => {
  const { records } = await parseAttendanceWorkbookSheet(
    await workbook(`<worksheet><sheetData>${table}</sheetData></worksheet>`),
    'Asistencia',
  );
  assert.equal(records.length, 1);
  assert.equal(records[0]!.date, '2026-11-03');
  assert.equal(records[0]!.sourceStudentName, 'Ana');
});

test('un libro hecho para agotar la memoria se rechaza rápido', async () => {
  const started = performance.now();
  // Entidades que se multiplican: se leen como texto, no se expanden.
  const entities = await workbook(
    `<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><worksheet><sheetData><row>${cell('&b;&b;')}</row></sheetData></worksheet>`,
  );
  const [sheet] = (await openWorkbook(entities)).sheets;
  assert.equal((await sheet!.read())!.get(1)!.get(1), '&b;&b;');
  await assert.rejects(
    openWorkbook(
      await workbook(
        `<worksheet><sheetData>${'<row/>'.repeat(3)}</sheetData>${' '.repeat(45 * 1024 * 1024)}</worksheet>`,
      ),
    ).then((book) => book.sheets[0]!.read()),
    /demasiado grande/,
  );
  await assert.rejects(
    openWorkbook(
      await workbook(
        `<worksheet><sheetData>${`<row>${cell('x')}</row>`.repeat(50_001)}</sheetData></worksheet>`,
      ),
    ).then((book) => book.sheets[0]!.read()),
    /supera el límite de 50000 filas/,
  );
  assert.ok(performance.now() - started < 15_000);
});
