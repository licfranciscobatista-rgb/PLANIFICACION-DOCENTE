import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closingPdfRows } from '../src/lib/closing-archive-pdf';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { defaultProfileForLevel, hasNoRetention, type EducationLevelKey } from '../src/lib/minerd';
import { computeAnnualStudentRow, emptyRecoveryRecord } from '../src/lib/recovery';
import { RegistroService } from '../src/lib/service';
import { buildCourseFinalPdf } from '../src/lib/student-reports-pdf';
import { pdfText } from './support/pdf-text';
import { yearCourse } from './support/year-course';

/** En Inicial y en 1.º y 2.º de Primaria nadie repite: docs/FLUJO-ACTUAL.md, sección 4.1. */
let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2027-06-20' });
});
after(() => db.close());

const year = (
  score: number,
  educationLevel: EducationLevelKey,
  gradeLevel: string | undefined,
  over: { attendancePercent?: number; lastPeriod?: number | null } = {},
) =>
  computeAnnualStudentRow({
    student: { id: 'e', number: 1, name: 'Estudiante', active: true },
    periodScores: { P1: score, P2: score, P3: score, P4: over.lastPeriod ?? score },
    recovery: emptyRecoveryRecord('e'),
    attendancePercent: over.attendancePercent ?? 95,
    profile: defaultProfileForLevel(educationLevel),
    educationLevel,
    gradeLevel,
  });

test('solo Inicial, 1.º y 2.º de Primaria están libres de repitencia', () => {
  for (const [level, grade, expected] of [
    ['inicial', 'Preprimario', true],
    ['inicial', '', true],
    ['primaria_c1', '1.º', true],
    ['primaria_c1', '2.º', true],
    ['primaria_c1', '3.º', false],
    ['primaria_c1', '', false],
    ['primaria_c2', '5.º', false],
    ['secundaria_c1', '1.º', false],
    ['secundaria_c1', '2.º', false],
    [null, '1.º', false],
  ] as const)
    assert.equal(hasNoRetention(level, grade), expected, `${level} ${grade}`);
});

test('quien no llega al nivel esperado queda promovido y marcado para acompañarlo', () => {
  for (const [level, grade] of [
    ['inicial', 'Kínder'],
    ['primaria_c1', '1.º'],
    ['primaria_c1', '2.º'],
  ] as const) {
    const row = year(40, level, grade);
    assert.deepEqual(
      [row.status, row.statusLabel],
      ['promovido', 'Promovido'],
      `${level} ${grade}`,
    );
    assert.equal(row.finalLabel, 'I · Iniciado', 'su nivel no cambia');
    assert.equal(row.needsAttention, true, 'sigue avisando al docente');
    assert.equal(year(90, level, grade).needsAttention, false);
  }
});

test('en 3.º, en los demás niveles y sin grado indicado la regla es la de siempre', () => {
  for (const [level, grade] of [
    ['primaria_c1', '3.º'],
    ['primaria_c1', undefined],
    ['primaria_c2', '4.º'],
    ['secundaria_c2_tecnico', '4.º'],
  ] as const)
    assert.equal(year(50, level, grade).statusLabel, 'En recuperación / Aplazado');
  assert.equal(year(50, 'secundaria_c1', '1.º').statusLabel, 'Pasa a Completivo');
  // La asistencia baja se sigue avisando igual.
  assert.equal(year(90, 'inicial', 'Kínder', { attendancePercent: 60 }).attendanceWarning, true);
});

test('la sábana, el acta y el reporte a Dirección no aplazan a nadie en esos grados', async () => {
  const owner = 'sin-repitencia';
  const course = await yearCourse(db, service, owner, {
    level: 'primaria_c1',
    gradeLevel: '2.º',
    subject: 'Lengua Española',
    grades: { Ana: [90, 90, 90, 90], Luis: [55, 55, 55, 55], Eva: [40, 40, 40, 40] },
  });
  const summary = await service.annualRecovery(owner, course.id);
  assert.deepEqual(
    summary.rows.map((row) => row.statusLabel),
    ['Promovido', 'Promovido', 'Promovido'],
  );
  assert.equal(summary.course.gradeLevel, '2.º', 'la pantalla recalcula con el mismo grado');

  const input = { courseId: course.id, period: 'ANUAL', freeClose: true };
  const { previewHash } = await service.prepareClosing(owner, input, false);
  const archive = await service.generateClosingArchive(owner, { ...input, previewHash });
  assert.doesNotMatch(archive.markdownContent, /Aplazado|En recuperación/);
  assert.deepEqual(
    closingPdfRows(archive, null, null).map((row) => [row.cf, row.status]),
    [
      ['L · Logrado', 'Promovido'],
      ['P · En proceso', 'Promovido'],
      ['I · Iniciado', 'Promovido'],
    ],
  );

  const executive = await service.courseExecutiveReport(owner, course.id, 'ANUAL');
  const { passingCount, failingCount, passingRate, attentionCount, atRiskCount } =
    executive.summary;
  assert.deepEqual([passingCount, failingCount, passingRate], [3, 0, 100]);
  // Que nadie repita no borra a quién hay que acompañar.
  assert.deepEqual([attentionCount, atRiskCount], [1, 1]);
  assert.deepEqual(
    executive.students.map((row) => row.riskReasons),
    [[], ['Cerró el año en «P · En proceso».'], ['Cerró el año en «I · Iniciado».']],
  );
  const { teacherProfile } = await service.bootstrap(owner);
  const text = await pdfText(await buildCourseFinalPdf({ executive, teacherProfile }));
  assert.match(text, /En este grado nadie repite/);
  assert.doesNotMatch(text, /reprob|Mínimo/);

  const first = await service.courseExecutiveReport(owner, course.id, 'P1');
  assert.deepEqual([first.summary.passingCount, first.summary.failingCount], [1, 2]);
  assert.doesNotMatch(
    await pdfText(await buildCourseFinalPdf({ executive: first, teacherProfile })),
    /reprob/,
  );
});

test('la regla es del grado, no de la escala, y vale antes de terminar el año', async () => {
  const owner = 'sin-repitencia-escala';
  const course = await yearCourse(db, service, owner, {
    level: 'primaria_c1',
    gradeLevel: '1.º',
    grades: { Ana: [90, 90, 90, null], Luis: [60, 60, 60, null] },
  });
  const reasons = async () =>
    (await service.courseExecutiveReport(owner, course.id, 'ANUAL')).students.map(
      (row) => row.riskReasons,
    );
  const expected = [[], ['Lleva el año en «P · En proceso».']];
  assert.deepEqual(await reasons(), expected);
  await service.updateCourse(owner, {
    courseId: course.id,
    name: '1.º de prueba',
    educationLevel: 'primaria_c1',
    gradeLevel: '1.º',
    section: 'A',
    subject: 'Ciencias Sociales',
    evaluationProfile: {
      ...defaultProfileForLevel('primaria_c1'),
      scale: { type: 'number_100', passingScore: 65 },
    },
  });
  assert.deepEqual(
    await reasons(),
    expected,
    'con escala numérica, un 90 no es un caso por atender',
  );
});
