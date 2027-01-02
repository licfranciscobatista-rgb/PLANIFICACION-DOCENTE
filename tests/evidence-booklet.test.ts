import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { buildAttendanceRegisterPdf } from '../src/lib/attendance-pdf';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { activityEvidence, buildEvidenceBooklet } from '../src/lib/evidence-booklet';
import type { Course } from '../src/lib/model';
import { pdfText as printable } from '../src/lib/pdf-kit';
import { emptyRecoveryRecord } from '../src/lib/recovery';
import { round2 } from '../src/lib/rounding';
import { RegistroService } from '../src/lib/service';
import { buildStudentFamilyPdf } from '../src/lib/student-reports-pdf';
import { pdfText } from './support/pdf-text';
import { randomCourse } from './support/random-course';

let db: DBAdapter;
let service: RegistroService;
let course: Course;
const owner = 'cuadernillo';

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-20' });
  await randomCourse(db, service, owner, { seed: 41, students: 24 });
  course = (await service.bootstrap(owner)).courses[0]!;
});
after(() => db.close());

test('las cifras de cada actividad salen de las notas guardadas', async () => {
  const booklet = await service.evidenceBooklet(owner, course.id, 'P2');
  const evidence = activityEvidence(booklet.periods[0]!, booklet);
  assert.ok(evidence.length > 4);
  assert.deepEqual(
    evidence.map((item) => item.number),
    evidence.map((_, index) => index + 1),
  );
  for (const item of evidence) {
    const { rows } = await service.grades(owner, item.activity.id);
    const scores = rows.flatMap((row) => row.score ?? []);
    assert.equal(item.graded, scores.length, item.activity.title);
    assert.equal(
      item.average,
      scores.length ? round2(scores.reduce((sum, score) => sum + score, 0) / scores.length) : null,
    );
    const minimum = (item.activity.maxPoints * booklet.passingScore) / 100;
    assert.equal(item.below, scores.filter((score) => score < minimum).length);
    item.criteria.forEach((criterion, index) => {
      const { id } = item.activity.rubric[index]!;
      criterion.levels.forEach((level, position) =>
        assert.equal(
          level.count,
          rows.filter((row) => row.criterionLevels?.[id] === position).length,
        ),
      );
    });
  }
  assert.ok(evidence.some((item) => item.criteria.some((c) => c.levels.some((l) => l.count))));
});

test('el cuadernillo trae cada actividad, cada estudiante y ninguna observación privada', async () => {
  const student = course.students[0]!;
  const note = (visibility: 'docente' | 'direccion' | 'padres', title: string) =>
    service.saveStudentFollowup(owner, {
      courseId: course.id,
      studentId: student.id,
      period: 'P2',
      entryDate: '2026-11-10',
      kind: 'acuerdo',
      visibility,
      title,
      notes: `Detalle de ${title}`,
      resolved: false,
    });
  await note('docente', 'NOTA PRIVADA');
  await note('padres', 'NOTA FAMILIAR');
  await note('direccion', 'ACUERDO COMPARTIDO');

  const booklet = await service.evidenceBooklet(owner, course.id, 'P2');
  const bytes = await buildEvidenceBooklet(booklet);
  const text = await pdfText(bytes);
  for (const item of activityEvidence(booklet.periods[0]!, booklet))
    assert.ok(text.includes(`${item.number}. ${item.activity.title.slice(0, 20)}`));
  for (const { number, name } of course.students) assert.ok(text.includes(`${number}. ${name}`));
  assert.match(text, /ACUERDO COMPARTIDO/);
  assert.doesNotMatch(text, /NOTA PRIVADA|NOTA FAMILIAR/);
  const pages = (await PDFDocument.load(bytes)).getPageCount();
  assert.ok(text.includes(`Página ${pages} de ${pages}`));
});

test('el cuadernillo del año reúne solo los períodos con actividades', async () => {
  const booklet = await service.evidenceBooklet(owner, course.id, 'ANUAL');
  const { activities } = await service.courseEvidence(owner, course.id);
  assert.deepEqual(
    booklet.periods.map((item) => item.period),
    [...new Set(activities.map((item) => item.period))].sort(),
  );
  const text = await pdfText(await buildEvidenceBooklet(booklet));
  for (const { period } of booklet.periods) assert.ok(text.includes(`Evidencias de ${period}`));
  await assert.rejects(service.evidenceBooklet(owner, course.id, 'P9'), { status: 404 });
});

test('un curso sin actividades ni estudiantes también produce el período', async () => {
  const { plan } = await service.bootstrap(owner);
  const empty = await service.createCourse(owner, {
    code: 'VACIO',
    name: 'Curso vacío',
    educationLevel: 'secundaria_c1',
    gradeLevel: '1.º',
    section: 'A',
    subject: 'Ciencias Sociales',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const text = await pdfText(
    await buildEvidenceBooklet(await service.evidenceBooklet(owner, empty.id, 'P2')),
  );
  assert.match(text, /Todavía no hay actividades/);
  await assert.rejects(service.evidenceBooklet(owner, empty.id, 'ANUAL'), { status: 404 });
});

test('un nombre con signos que Helvetica no tiene no impide ningún PDF', async () => {
  assert.equal(printable('D’Óleo — “Núñez” 5.º'), 'D’Óleo — “Núñez” 5.º');
  assert.equal(printable('Işık Ñandú 🧪\n→ 日本'), 'Isk Ñandú  -> ');
  const { plan } = await service.bootstrap(owner);
  const odd = await service.createCourse(owner, {
    code: 'RARO',
    name: 'Laboratorio 🧪 → 日本',
    educationLevel: 'secundaria_c1',
    gradeLevel: '1.º',
    section: 'B',
    subject: 'Ciencias',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const [student] = await service.importRoster(owner, odd.id, [
    { externalId: 'R-1', number: 1, name: 'Zoë D’Óleo 🎓 Łukasz' },
  ]);
  await service.saveAttendance(owner, {
    requestId: randomUUID(),
    courseId: odd.id,
    date: '2026-11-18',
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: [{ studentId: student!.id, status: 'P' }],
  });
  const family = await service.familyReports(owner, odd.id, { period: 'P2' });
  const documents = [
    await buildAttendanceRegisterPdf(await service.registerSummary(owner, odd.id), false),
    await buildStudentFamilyPdf({ ...family, ...family.reports[0]! }),
    await buildEvidenceBooklet(await service.evidenceBooklet(owner, odd.id, 'P2')),
  ];
  for (const bytes of documents) assert.ok(bytes.byteLength > 1500);
  assert.match(await pdfText(documents[0]!), /Zoë D’Óleo/);
});

test('un período recuperado sale con su recuperación, como en los demás documentos', async () => {
  const teacher = 'cuadernillo-recuperado';
  const { course: other, students } = await randomCourse(db, service, teacher, {
    seed: 604,
    students: 5,
  });
  await service.saveRecoveries(teacher, {
    courseId: other.id,
    rows: students.map((student) => ({ ...emptyRecoveryRecord(student.id), rp2: 80 })),
  });
  const booklet = await service.evidenceBooklet(teacher, other.id, 'P2');
  const text = await pdfText(await buildEvidenceBooklet(booklet));
  const annual = await service.annualRecovery(teacher, other.id);
  let recovered = 0;
  for (const row of annual.rows) {
    const period = row.periods.find((item) => item.period === 'P2')!;
    if (period.effective === period.original) continue;
    recovered++;
    assert.ok(text.includes(`${period.effective}†`), `${row.student.name}: ${period.effective}`);
  }
  assert.ok(recovered > 0);
  assert.match(text, /† Con recuperación/);
});
