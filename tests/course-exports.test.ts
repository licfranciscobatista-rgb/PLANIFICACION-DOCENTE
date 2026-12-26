import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { buildClosingArchivePdf, closingPdfRows } from '../src/lib/closing-archive-pdf';
import { attendanceTally } from '../src/lib/course-attendance';
import { createHandover } from '../src/lib/course-handover';
import { csvCell } from '../src/lib/csv';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { buildGradebookWorkbook } from '../src/lib/gradebook-workbook';
import type { Course } from '../src/lib/model';
import { RECOVERY_PERIODS } from '../src/lib/recovery';
import { RegistroService } from '../src/lib/service';
import { openWorkbook } from '../src/lib/workbook-reader';
import { PERIODS, randomCourse } from './support/random-course';

let db: DBAdapter;
let service: RegistroService;
const owner = 'exportaciones';
const courses: Course[] = [];

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-20' });
  for (const seed of [31, 32, 33]) await randomCourse(db, service, owner, { seed, students: 8 });
  courses.push(...(await service.bootstrap(owner)).courses);
});
after(() => db.close());

test('las notas y marcas leídas de una vez son las mismas que se ven una por una', async () => {
  for (const course of courses) {
    const evidence = await service.courseEvidence(owner, course.id);
    assert.ok(evidence.activities.length > 20);
    for (const activity of evidence.activities.filter((item) => item.activeForGrading)) {
      const view = await service.grades(owner, activity.id);
      assert.deepEqual(view.rows, evidence.gradesByActivity[activity.id]);
      assert.deepEqual(view.activity, activity);
    }
    const attendance = await service.courseAttendance(owner, course.id);
    const ids = course.students.map((student) => student.id);
    for (const period of Object.keys(PERIODS)) {
      const range = attendance.periods.find((item) => item.period === period)!;
      const tally = attendanceTally(attendance, ids, range);
      for (const id of ids)
        assert.deepEqual(
          tally.get(id),
          (await service.report(owner, course.id, id, period)).attendance,
          `${course.code} ${period}`,
        );
    }
  }
});

test('la hoja de carga dice lo mismo que la sábana anual, en enteros y exacto', async () => {
  const boot = await service.bootstrap(owner);
  for (const course of courses) {
    const annualSummary = await service.annualRecovery(owner, course.id);
    const { bytes } = await buildGradebookWorkbook({
      course,
      teacherProfile: boot.teacherProfile,
      schoolYear: '2026-2027',
      annualSummary,
      ...(await service.courseEvidence(owner, course.id)),
      attendance: await service.courseAttendance(owner, course.id),
    });
    const { sheets } = await openWorkbook(bytes);
    assert.deepEqual(
      sheets.map((sheet) => sheet.name),
      ['Portada', 'P1', 'P2', 'P3', 'P4', 'Sabana_Anual', 'Asistencia', 'Carga', '_meta'],
    );
    const rows = (await sheets.find((sheet) => sheet.name === 'Carga')!.read())!;
    const table = [...rows.values()].map((row) => new Map(row));
    const column = new Map([...table[0]!].map(([index, name]) => [String(name), index]));
    assert.equal(table.length, annualSummary.rows.length + 1);
    annualSummary.rows.forEach((expected, index) => {
      const row = table[index + 1]!;
      const at = (name: string) => row.get(column.get(name)!) || null;
      const { passingScore } = annualSummary;
      const whole = (value: number | null) =>
        value === null
          ? null
          : String(
              value < passingScore && Math.round(value) >= passingScore
                ? Math.floor(value)
                : Math.round(value),
            );
      const text = (value: unknown) => (value === null ? null : String(value));
      assert.equal(at('Estudiante'), expected.student.name);
      assert.equal(text(at('CF')), whole(expected.annualAverage));
      assert.equal(text(at('CF exacta')), text(expected.annualAverage));
      for (const period of RECOVERY_PERIODS) {
        const cell = expected.periods.find((item) => item.period === period)!;
        assert.equal(text(at(period)), cell.inProgress ? null : whole(cell.effective), period);
      }
      assert.equal(text(at('% asistencia')), text(expected.attendancePercent));
      assert.equal(text(at('Situación')), expected.statusLabel);
    });
  }
});

test('para digitar, 69.5 va como 69: redondear no aprueba y la hoja lo explica', async () => {
  const [course] = courses;
  const annualSummary = structuredClone(await service.annualRecovery(owner, course!.id));
  annualSummary.passingScore = 70;
  for (const [index, score] of [69.5, 69.49, 70].entries())
    Object.assign(annualSummary.rows[index]!, {
      annualAverage: score,
      finalScore: score,
      nearPassing: null,
    });
  const { bytes } = await buildGradebookWorkbook({
    course: course!,
    teacherProfile: (await service.bootstrap(owner)).teacherProfile,
    schoolYear: '2026-2027',
    annualSummary,
    attendance: await service.courseAttendance(owner, course!.id),
  });
  const { sheets } = await openWorkbook(bytes);
  const rows = [...(await sheets.find((sheet) => sheet.name === 'Carga')!.read())!.values()];
  const names = [...rows[0]!];
  const at = (row: number, name: string) =>
    rows[row]!.get(names.find(([, value]) => value === name)![0]);
  assert.equal(at(1, 'CF'), '69');
  assert.match(String(at(1, 'Revisar')), /La exacta es 69\.5: sin elevarla no va como 70/);
  assert.equal(at(2, 'CF'), '69');
  assert.equal(at(3, 'CF'), '70');
  for (const row of [2, 3]) assert.doesNotMatch(String(at(row, 'Revisar') ?? ''), /exacta/);
});

test('el PDF de un acta dice lo mismo que el acta', async () => {
  const [annual, period, handover] = courses;
  const issue = async (course: Course, cut: string) => {
    const input = { courseId: course.id, period: cut, freeClose: true };
    const { previewHash } = await service.prepareClosing(owner, input, false);
    return service.generateClosingArchive(owner, { ...input, previewHash });
  };
  const me = { id: owner, name: '', email: '' };
  const given = await createHandover(db, service, owner, me, {
    courseId: handover!.id,
    email: 'relevo@escuela.do',
    reason: 'Reasignación',
  });
  const actas = [
    await issue(annual!, 'ANUAL'),
    await issue(period!, 'P2'),
    (await service.closingDocument(owner, given.archiveId))!,
  ];
  // El docente cambia de centro después de emitirlas: las actas no deben cambiar.
  const profile = await service.teacherProfile(owner);
  await service.saveTeacherProfile(owner, {
    revision: profile.revision,
    profile: { ...profile, fullName: 'Docente Nuevo', schoolName: 'Otro centro' },
  });
  const teacherProfile = await service.teacherProfile(owner);
  for (const acta of actas) {
    const lines = acta.markdownContent
      .split('## Resultados por estudiante')[1]!
      .split('\n')
      .filter((line) => /^\| \d/.test(line))
      .map((line) => line.split('|').map((item) => item.trim()));
    const rows = closingPdfRows(acta, null, null);
    assert.ok(rows.length > 5);
    rows.forEach((row, index) => {
      const [, number, matricula, name, grades, marks, ...rest] = lines[index]!;
      assert.deepEqual([String(row.number), row.matricula], [number, matricula]);
      assert.equal(name, row.name + (row.active ? '' : ' (inactivo)'));
      for (const part of grades!.split(' · ')) {
        const [, key, label, rp] = /^(P\d) (.+?)(?: \(RP ([\d.]+)\))?$/.exec(part)!;
        const text = label!.replace(/^En curso, acumulado (.+)$/, '$1 (en curso)');
        assert.equal(
          row[key!.toLowerCase() as 'p1'],
          rp ? `${text} (RP:${rp})` : text,
          `${acta.period} ${part}`,
        );
      }
      if (acta.period === 'P2') {
        const [p, a, t, e] = marks!.split('/').map(Number) as [number, number, number, number];
        const percent = Math.round(((p + t - Math.floor(t / 3)) / (p + a + t + e)) * 10000) / 100;
        assert.ok(row.attendance === '—' || row.attendance === `${percent}%`);
      } else assert.equal(row.attendance, rest[4]);
    });
    const { bytes, integrityVerified } = await buildClosingArchivePdf({
      archive: acta,
      teacherProfile,
    });
    assert.ok(integrityVerified && bytes.byteLength > 2000);
  }
});

test('un nombre que empieza como fórmula se exporta como texto', () => {
  assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
  assert.equal(csvCell('+1 809'), "'+1 809");
  assert.equal(csvCell('@ana'), "'@ana");
  assert.equal(csvCell(-3.5), '-3.5');
  assert.equal(csvCell('Ana, María'), '"Ana, María"');
  assert.equal(csvCell(null), '');
});
