import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { buildClosingArchivePdf } from '../src/lib/closing-archive-pdf';
import { buildGradebookWorkbook } from '../src/lib/gradebook-workbook';
import { emptyRecoveryRecord } from '../src/lib/recovery';
import { RegistroService } from '../src/lib/service';
import { openWorkbook } from '../src/lib/workbook-reader';
import { pdfText } from './support/pdf-text';
import { randomCourse } from './support/random-course';

let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2027-06-20' });
});
after(() => db.close());

async function levelCourse(owner: string, educationLevel: string, gradeLevel: string) {
  const { plan } = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: 'NIVEL',
    name: 'Curso',
    educationLevel,
    gradeLevel,
    section: 'A',
    subject: 'Lengua Española',
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const [student] = await service.importRoster(owner, course.id, [
    { externalId: 'N-1', number: 1, name: 'Ana Uno' },
  ]);
  const save = (values: object) =>
    service.saveRecoveries(owner, {
      courseId: course.id,
      rows: [{ ...emptyRecoveryRecord(student!.id), ...values }],
    });
  return { course, student: student!.id, save };
}

test('la recuperación solo admite lo que el nivel contempla, y el cierre dice lo mismo', async () => {
  const c = await levelCourse('nivel-letras', 'primaria_c1', '2.º');
  await assert.rejects(c.save({ rp1: 73 }), { status: 400, message: /se registra con L, P o I/ });
  await assert.rejects(c.save({ completivoExam: 80 }), {
    status: 400,
    message: /no tiene Completivo ni Extraordinario/,
  });
  await c.save({ rp1: 65, rp2: 100 });
  const closing = { courseId: c.course.id, period: 'ANUAL', freeClose: true };
  const { warnings } = await service.prepareClosing('nivel-letras', closing, false);
  assert.ok(!warnings!.some((item) => /no admite RP/.test(JSON.stringify(item))));

  // Un número guardado por una versión anterior no impide corregir lo demás ni quitarlo.
  await db.query('UPDATE student_recoveries SET rp3=73 WHERE owner_id=$1', ['nivel-letras']);
  assert.match(
    JSON.stringify((await service.prepareClosing('nivel-letras', closing, false)).warnings),
    /no admite RP/,
  );
  await c.save({ rp1: 65, rp2: 35, rp3: 73 });
  await c.save({ rp1: 65, rp2: 35, rp3: null });
});

test('en el Excel, las competencias de un período promedian su nota', async () => {
  const owner = 'excel-competencias';
  const { course, students } = await randomCourse(db, service, owner, { seed: 91, students: 5 });
  for (const student of students)
    await db.query(
      'INSERT INTO student_recoveries(owner_id,course_id,student_id,rp2) VALUES($1,$2,$3,90)',
      [owner, course.id, student.id],
    );
  const boot = await service.bootstrap(owner);
  const { bytes } = await buildGradebookWorkbook({
    course: boot.courses.find((item) => item.id === course.id)!,
    teacherProfile: boot.teacherProfile,
    schoolYear: '2026-2027',
    annualSummary: await service.annualRecovery(owner, course.id),
    ...(await service.courseEvidence(owner, course.id)),
  });
  const sheet = (await openWorkbook(bytes)).sheets.find((item) => item.name === 'P2')!;
  const rows = [...(await sheet.read())!.values()];
  const header = [...rows.find((cells) => [...cells.values()].includes('Estudiante'))!];
  const column = (name: RegExp) => header.filter(([, text]) => name.test(text)).map(([at]) => at);
  const [grade] = column(/^Nota P2$/);
  const [effective] = column(/^Efectiva P2$/);
  let compared = 0;
  for (const cells of rows.filter((item) => (item.get(3) ?? '').startsWith('Estudiante R91'))) {
    const scores = column(/^C\d/).flatMap((at) => {
      const value = Number(cells.get(at));
      return Number.isFinite(value) ? [value] : [];
    });
    if (!scores.length) continue;
    const average = scores.reduce((sum, value) => sum + value, 0) / scores.length;
    assert.ok(Math.abs(average - Number(cells.get(grade!))) < 0.02, `${average}`);
    compared += Number(Number(cells.get(effective!)) > Number(cells.get(grade!)));
  }
  assert.ok(compared > 0, 'algún período se recuperó');
});

test('la sábana para firmar dice en qué va el curso', async () => {
  const owner = 'sabana-estado';
  const { course } = await randomCourse(db, service, owner, { seed: 92, students: 3 });
  const label = async () => {
    const boot = await service.bootstrap(owner);
    const { bytes } = await buildClosingArchivePdf({
      archive: null,
      annualSummary: await service.annualRecovery(owner, course.id),
      course: [...boot.courses, ...(boot.archivedCourses ?? [])].find(
        (item) => item.id === course.id,
      )!,
      teacherProfile: boot.teacherProfile,
    });
    return pdfText(bytes);
  };
  assert.match(await label(), /recuperación, sin cerrar/);
  const close = async (period: string) => {
    const input = { courseId: course.id, period, freeClose: true };
    const { previewHash } = await service.prepareClosing(owner, input, false);
    await service.generateClosingArchive(owner, { ...input, previewHash });
  };
  await close('P2');
  await close('P1');
  assert.match(await label(), /recuperación, con P1 y P2 cerrados/);
  await close('ANUAL');
  assert.match(await label(), /recuperación, con el año cerrado/);
});

test('después de retirarse, las clases no le dejan nada pendiente en ninguna parte del informe', async () => {
  const owner = 'retiro';
  const { course, student } = await levelCourse(owner, 'secundaria_c2_academica', '5.º');
  const pass = (date: string, status: 'P' | 'R') =>
    service.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: course.id,
      date,
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: [{ studentId: student, status }],
    });
  await pass('2026-11-16', 'P');
  await pass('2026-11-17', 'P');
  await pass('2026-11-18', 'R');
  // Las clases siguientes se impartieron: otra persona del curso tiene marca.
  const [other] = await service.importRoster(owner, course.id, [
    { externalId: 'N-2', number: 2, name: 'Luis Dos' },
  ]);
  await service.saveAttendance(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    date: '2026-11-19',
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: [{ studentId: other!.id, status: 'P' }],
  });
  const report = await service.report(owner, course.id, student, 'P2');
  assert.deepEqual(
    report.timeline.map((session) => session.status),
    ['P', 'P', 'R', 'R'],
  );
  const notebook = report.categories.find((category) => category.key === 'notebook')!;
  assert.equal(notebook.pending, 2);
  const { pending, possible } = report.competencies.find(
    (competency) => competency.key === 'logico_matematica',
  )!;
  assert.deepEqual({ pending, possible }, { pending: 2, possible: notebook.rawPossible });
});
