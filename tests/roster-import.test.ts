import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { createTestDatabase } from '../src/lib/db';
import { AppError } from '../src/lib/model';
import { parseRosterWorkbook } from '../src/lib/roster-import';
import { RegistroService } from '../src/lib/service';
import classCalendar from '../src/lib/data/class-schedule-2026-27.json';

function escapeXml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function rosterWorkbook({
  duplicateName = false,
  duplicateNumber = false,
  aliases = false,
  secondaryTable = false,
  stableIdentifiers = false,
  correctedName = false,
  duplicateIdentity = false,
} = {}) {
  const zip = new JSZip();
  const withIdentity = (row: string[], identity: string) =>
    stableIdentifiers ? [...row, identity] : row;
  const rows = {
    '5A': [
      withIdentity(['ID', 'Estudiante'], 'Matrícula'),
      withIdentity(['1', correctedName ? 'Ana corregida' : 'Ana Pérez'], 'A-001'),
      withIdentity(
        [duplicateNumber ? '1' : '2', duplicateName ? 'Ana Perez' : 'Luis Mateo'],
        duplicateIdentity ? 'A-001' : 'A-002',
      ),
    ],
    '5B': [
      withIdentity(['ID', 'Estudiante'], 'Matrícula'),
      withIdentity(['1', 'Beatriz Díaz'], 'B-001'),
      ...(secondaryTable ? [[], ['1', 'Jordaens · actividad']] : []),
    ],
    '5C': [
      withIdentity(['No.', 'Nombre'], 'Matrícula'),
      withIdentity(['1', 'Carlos Gil'], 'C-001'),
    ],
  };
  const strings = [...new Set(Object.values(rows).flat(2))];
  const stringXml = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((value) => `<si><t>${escapeXml(value)}</t></si>`).join('')}</sst>`;
  const sheetXml = Object.entries(rows)
    .map(([name, values], sheetIndex) => {
      const sheetRows = values
        .map(
          (row, rowIndex) =>
            `<row r="${rowIndex + 1}">${row
              .map((value, columnIndex) => {
                const column = String.fromCharCode(65 + columnIndex);
                return `<c r="${column}${rowIndex + 1}" t="s"><v>${strings.indexOf(value)}</v></c>`;
              })
              .join('')}</row>`,
        )
        .join('');
      zip.file(
        `xl/worksheets/sheet${sheetIndex + 1}.xml`,
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
      );
      const sheetName = aliases ? `Quinto ${name.slice(-1)}` : name;
      return `<sheet name="${sheetName}" sheetId="${sheetIndex + 1}" state="hidden" r:id="rId${sheetIndex + 1}"/>`;
    })
    .join('');
  const relationships = Object.keys(rows)
    .map(
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join('');
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetXml}</sheets></workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`,
  );
  zip.file('xl/sharedStrings.xml', stringXml);
  return zip.generateAsync({ type: 'uint8array' });
}

test('lee las pestañas de cada curso y mantiene la identidad si cambia el orden de lista', async () => {
  const parsed = await parseRosterWorkbook(await rosterWorkbook(), ['5A', '5B', '5C']);
  assert.deepEqual(
    parsed.courses.map((course) => [course.courseCode, course.rows.length]),
    [
      ['5A', 2],
      ['5B', 1],
      ['5C', 1],
    ],
  );
  const ana = parsed.courses[0].rows.find((row) => row.name === 'Ana Pérez')!;
  const legacyDigest = createHash('sha256').update('ana perez').digest('hex').slice(0, 24);
  assert.equal(ana.externalId, `workbook-5A-${legacyDigest}`);
  const reordered = await parseRosterWorkbook(await rosterWorkbook(), ['5A', '5B', '5C']);
  const anaAgain = reordered.courses[0].rows.find((row) => row.name === 'Ana Pérez')!;
  assert.equal(ana.externalId, anaAgain.externalId);
  assert.notEqual(ana.externalId, '5A-01', 'la posición no se usa como identidad');
});

test('rechaza hojas faltantes y nombres duplicados que no se pueden emparejar de forma segura', async () => {
  await assert.rejects(
    parseRosterWorkbook(await rosterWorkbook(), ['5A', '5B', '5D']),
    /No encontré una pestaña/,
  );
  await assert.rejects(
    parseRosterWorkbook(await rosterWorkbook({ duplicateName: true }), ['5A', '5B', '5C']),
    /repite el nombre/,
  );
  await assert.rejects(
    parseRosterWorkbook(await rosterWorkbook({ duplicateNumber: true }), ['5A', '5B', '5C']),
    /repite el número de lista/,
  );
  await assert.rejects(
    parseRosterWorkbook(
      await rosterWorkbook({ stableIdentifiers: true, duplicateIdentity: true }),
      ['5A', '5B', '5C'],
    ),
    /repite la matrícula o identidad/,
  );
});

test('la matrícula del libro conserva la identidad al corregir el nombre', async () => {
  const original = await parseRosterWorkbook(await rosterWorkbook({ stableIdentifiers: true }), [
    '5A',
    '5B',
    '5C',
  ]);
  const corrected = await parseRosterWorkbook(
    await rosterWorkbook({ stableIdentifiers: true, correctedName: true }),
    ['5A', '5B', '5C'],
  );
  const previous = original.courses[0]!.rows[0]!;
  const updated = corrected.courses[0]!.rows[0]!;
  assert.equal(updated.name, 'Ana corregida');
  assert.equal(updated.externalId, previous.externalId);
});

test('reconoce pestañas Quinto A/B/C y no mezcla tablas separadas debajo de la nómina', async () => {
  const parsed = await parseRosterWorkbook(
    await rosterWorkbook({ aliases: true, secondaryTable: true }),
    ['5A', '5B', '5C'],
  );
  assert.deepEqual(
    parsed.courses.map((course) => [course.courseCode, course.rows.length]),
    [
      ['5A', 2],
      ['5B', 1],
      ['5C', 1],
    ],
  );
  assert.equal(parsed.courses[1]?.sheetName, 'Quinto B');
  assert.deepEqual(
    parsed.courses[1]?.rows.map((row) => row.name),
    ['Beatriz Díaz'],
  );
});

const root = path.resolve('.local');
const directory = path.join(root, `roster-import-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
const owner = `roster-workbook-${randomUUID()}`;
const courses: { id: string; code: string }[] = [];

test('administrar nombres y lugares conserva identidades, notas, asistencia y otros cursos', async () => {
  const actor = `manage-${randomUUID()}`;
  const course = await service.createCourse(actor, {
    code: '5A',
    name: 'Prueba',
    startDate: '2026-10-20',
    endDate: '2026-11-30',
  });
  const other = await service.createCourse(actor, {
    code: '5B',
    name: 'Otro',
    startDate: '2026-10-20',
    endDate: '2026-11-30',
  });
  const before = await service.importRoster(actor, course.id, [
    { externalId: 'a', number: 1, name: 'Ana' },
    { externalId: 'b', number: 2, name: 'Luis' },
  ]);
  await service.importRoster(actor, other.id, [
    { externalId: 'a', number: 1, name: 'Otra persona' },
  ]);
  const ana = before.find((row) => row.externalId === 'a')!;
  const attendance = await service.attendance(actor, course.id, '2026-10-20', 1);
  await service.saveAttendance(actor, {
    requestId: randomUUID(),
    courseId: course.id,
    date: '2026-10-20',
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: attendance.rows.map((row) => ({
      studentId: row.studentId,
      status: 'P',
      behavior: 7,
      comment: 'Observación',
    })),
  });
  const activity = await service.createActivity(actor, {
    courseId: course.id,
    category: 'exam',
    title: 'Prueba',
    date: '2026-11-01',
    maxPoints: 10,
    requestId: randomUUID(),
  });
  await service.saveGrades(actor, {
    requestId: randomUUID(),
    activityId: activity.id,
    revision: 0,
    rows: [{ studentId: ana.id, score: 9 }],
  });
  const snapshot = await service.exportData(actor);
  const rows = before.map((row) => ({
    id: row.id,
    name: row.id === ana.id ? 'Ana corregida' : row.name,
    number: row.number === 1 ? 2 : 1,
  }));
  const after = await service.manageRoster(actor, { courseId: course.id, before, rows });
  assert.equal(after.find((row) => row.id === ana.id)?.name, 'Ana corregida');
  assert.equal(after.find((row) => row.id === ana.id)?.number, 2);
  const exported = await service.exportData(actor);
  for (const key of ['attendance', 'grades', 'sessions', 'scheduledSessions'] as const)
    assert.deepEqual(exported[key], snapshot[key]);
  assert.deepEqual(
    exported.students.filter((row) => row.course_id === other.id),
    snapshot.students.filter((row) => row.course_id === other.id),
  );
  assert.equal(
    (await service.grades(actor, activity.id)).rows.find((row) => row.studentId === ana.id)?.score,
    9,
  );
  await assert.rejects(
    service.manageRoster(actor, { courseId: course.id, before, rows }),
    /La lista cambió/,
  );
  await assert.rejects(
    service.manageRoster(actor, {
      courseId: course.id,
      before: after,
      rows: rows.map((row) => ({ ...row, number: 1 })),
    }),
    /lugar distinto/,
  );
  await assert.rejects(
    service.manageRoster(actor, { courseId: course.id, before: after, rows: [rows[0]] }),
    /mismos estudiantes/,
  );
  await assert.rejects(
    service.manageRoster('otro-propietario', { courseId: course.id, before: after, rows }),
  );
});

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'database'));
  service = new RegistroService(db, { today: () => '2026-11-15' });
  for (const code of ['5A', '5B', '5C']) {
    const created = await service.createCourse(owner, {
      code,
      name: `Matemática ${code}`,
      startDate: '2026-10-20',
      endDate: '2026-11-30',
    });
    courses.push({ id: created.id, code });
  }
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('roster-import-'));
  await rm(resolved, { recursive: true, force: true });
});

test('al crear un curso conocido carga exactamente sus fechas y bloques diarios precargados', async () => {
  for (const course of courses) {
    const expected = classCalendar.sessions
      .filter(
        (slot) =>
          slot.courseCode === course.code && slot.date >= '2026-10-20' && slot.date <= '2026-11-30',
      )
      .map((slot) => [slot.date, slot.block]);
    const stored = await db.query(
      'SELECT session_date::text AS date,block FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2 ORDER BY session_date,block',
      [owner, course.id],
    );
    assert.deepEqual(
      stored.rows.map((row) => [String(row.date).slice(0, 10), Number(row.block)]),
      expected,
      `${course.code} conserva el calendario fuente sin inferir un patrón semanal`,
    );
    assert.ok(expected.length > 0, `${course.code} debe tener sesiones en el rango elegido`);
  }
});

test('el patrón semanal explícito completa un calendario precargado después de su fecha de cierre', async () => {
  const owner = 'roster-import-calendar-extension';
  const course = await service.createCourse(owner, {
    code: '5A',
    name: 'Quinto A',
    startDate: '2027-01-18',
    endDate: '2027-01-25',
    weekly: [{ weekday: 1, blocks: [12] }],
  });
  const expected = classCalendar.sessions
    .filter(
      (slot) =>
        slot.courseCode === course.code && slot.date >= '2027-01-18' && slot.date <= '2027-01-20',
    )
    .map((slot) => [slot.date, slot.block]);
  expected.push(['2027-01-25', 12]);

  const stored = await db.query(
    'SELECT session_date::text AS date,block FROM scheduled_sessions WHERE owner_id=$1 AND course_id=$2 ORDER BY session_date,block',
    [owner, course.id],
  );
  assert.deepEqual(
    stored.rows.map((row) => [String(row.date).slice(0, 10), Number(row.block)]),
    expected,
  );
});

test('importa las tres listas en una transacción, conserva las identidades al reordenar y retiene notas', async () => {
  const parsed = await parseRosterWorkbook(await rosterWorkbook(), ['5A', '5B', '5C']);
  const batches = parsed.courses.map((course) => ({
    courseId: courses.find((item) => item.code === course.courseCode)!.id,
    rows: course.rows,
  }));
  const preview = await service.previewRosterImport(owner, batches);
  assert.deepEqual(preview.conflicts, []);
  assert.deepEqual(
    preview.courses.map((course) => [course.courseCode, course.added, course.updated]),
    [
      ['5A', 2, 0],
      ['5B', 1, 0],
      ['5C', 1, 0],
    ],
  );
  const saved = await service.importRosters(owner, batches);
  assert.equal(saved.students, 4);

  const fiveA = courses.find((course) => course.code === '5A')!;
  const gradesBefore = await service.bootstrap(owner);
  const studentsBefore = gradesBefore.courses.find((course) => course.id === fiveA.id)!.students;
  const ana = studentsBefore.find((student) => student.name === 'Ana Pérez')!;
  const activity = await service.createActivity(owner, {
    courseId: fiveA.id,
    category: 'exam',
    title: 'Prueba de identidad',
    date: '2026-11-16',
    maxPoints: 10,
    requestId: 'roster-identity-activity',
  });
  const initialGrades = await service.grades(owner, activity.id);
  await service.saveGrades(owner, {
    activityId: activity.id,
    requestId: 'roster-identity-grade',
    revision: initialGrades.activity.revision,
    rows: initialGrades.rows.map((row) => ({
      studentId: row.studentId,
      score: row.studentId === ana.id ? 8 : null,
    })),
  });

  const updatedRows = parsed.courses[0].rows.map((row) => ({
    ...row,
    number: row.name === 'Ana Pérez' ? 2 : 1,
  }));
  await service.importRosters(owner, [
    { courseId: fiveA.id, rows: updatedRows },
    ...batches.slice(1),
  ]);
  const after = await service.bootstrap(owner);
  const studentsAfter = after.courses.find((course) => course.id === fiveA.id)!.students;
  assert.equal(studentsAfter.find((student) => student.name === 'Ana Pérez')!.id, ana.id);
  assert.equal(studentsAfter.find((student) => student.name === 'Ana Pérez')!.number, 2);
  assert.equal(studentsAfter.find((student) => student.name === 'Luis Mateo')!.number, 1);
  const persistedGrades = await service.grades(owner, activity.id);
  assert.equal(persistedGrades.rows.find((row) => row.studentId === ana.id)?.score, 8);
});

test('la actualización Excel por matrícula actualiza el registro existente y no duplica al alumno', async () => {
  const actor = `roster-stable-identity-${randomUUID()}`;
  const course = await service.createCourse(actor, {
    code: '5A',
    name: 'Identidad estable',
    startDate: '2026-10-20',
    endDate: '2026-11-30',
  });
  const original = await parseRosterWorkbook(await rosterWorkbook({ stableIdentifiers: true }), [
    '5A',
    '5B',
    '5C',
  ]);
  await service.importRoster(actor, course.id, original.courses[0]!.rows);
  const corrected = await parseRosterWorkbook(
    await rosterWorkbook({ stableIdentifiers: true, correctedName: true }),
    ['5A', '5B', '5C'],
  );
  const review = await service.previewRosterImport(actor, [
    { courseId: course.id, rows: corrected.courses[0]!.rows },
  ]);
  assert.equal(review.courses[0]!.added, 0);
  assert.equal(review.courses[0]!.updated, 2);
  await service.importRoster(actor, course.id, corrected.courses[0]!.rows);
  const students = (await service.bootstrap(actor)).courses[0]!.students;
  assert.equal(students.length, 2);
  assert.ok(students.some((student) => student.name === 'Ana corregida'));
  assert.ok(!students.some((student) => student.name === 'Ana Pérez'));
});

test('un conflicto de identidad revierte las importaciones de todos los cursos', async () => {
  const before = await service.bootstrap(owner);
  const fiveB = courses.find((course) => course.code === '5B')!;
  const fiveC = courses.find((course) => course.code === '5C')!;
  const fiveBStudents = before.courses.find((course) => course.id === fiveB.id)!.students;
  const conflict = await service.previewRosterImport(owner, [
    {
      courseId: fiveB.id,
      rows: [{ externalId: 'different-student', number: 1, name: 'Otra identidad' }],
    },
    {
      courseId: fiveC.id,
      rows: [{ externalId: 'new-student', number: 2, name: 'Estudiante nuevo' }],
    },
  ]);
  assert.ok(conflict.conflicts.some((item) => item.courseCode === '5B'));
  await assert.rejects(
    service.importRosters(owner, [
      {
        courseId: fiveB.id,
        rows: [{ externalId: 'different-student', number: 1, name: 'Otra identidad' }],
      },
      {
        courseId: fiveC.id,
        rows: [{ externalId: 'new-student', number: 2, name: 'Estudiante nuevo' }],
      },
    ]),
    (error: unknown) => error instanceof AppError && error.status === 409,
  );
  const after = await service.bootstrap(owner);
  assert.deepEqual(
    after.courses.find((course) => course.id === fiveB.id)!.students.map((student) => student.id),
    fiveBStudents.map((student) => student.id),
  );
  assert.equal(
    after.courses
      .find((course) => course.id === fiveC.id)!
      .students.some((student) => student.name === 'Estudiante nuevo'),
    false,
  );
});
