import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { buildAttendanceRegisterPdf } from '../src/lib/attendance-pdf';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import type { EducationLevelKey } from '../src/lib/minerd';
import { RegistroService } from '../src/lib/service';
import { buildCourseFinalPdf, buildStudentFamilyPdf } from '../src/lib/student-reports-pdf';
import { documentHeading } from '../src/lib/teacher-config';
import { pdfText } from './support/pdf-text';

/** Un docente con varias asignaturas y niveles: cada documento lleva los de su curso. */
let db: DBAdapter;
let service: RegistroService;
const owner = 'encabezados';
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-20' });
  const { teacherProfile } = await service.bootstrap(owner);
  await service.saveTeacherProfile(owner, {
    revision: teacherProfile.revision,
    profile: {
      fullName: 'Docente de Prueba',
      schoolName: 'Centro de Prueba',
      subject: 'Matemática',
      educationLevel: 'Secundaria',
    },
  });
});
after(() => db.close());

async function documents(
  code: string,
  course: { educationLevel?: EducationLevelKey; gradeLevel?: string; subject?: string },
) {
  const { plan, teacherProfile } = await service.bootstrap(owner);
  const { id } = await service.createCourse(owner, {
    code,
    name: `Curso ${code}`,
    section: 'A',
    startDate: plan.startDate,
    endDate: plan.endDate,
    ...course,
  });
  const [student] = await service.importRoster(owner, id, [
    { externalId: `${code}-1`, number: 1, name: 'Estudiante Uno' },
  ]);
  await service.saveAttendance(owner, {
    requestId: randomUUID(),
    courseId: id,
    date: '2026-11-18',
    block: 1,
    revision: 0,
    lessonType: 'teoria',
    rows: [{ studentId: student!.id, status: 'P' }],
  });
  const family = await service.familyReports(owner, id, { studentId: student!.id });
  const executive = await service.courseExecutiveReport(owner, id);
  return {
    registro: await pdfText(
      await buildAttendanceRegisterPdf(
        await service.registerSummary(owner, id),
        false,
        teacherProfile,
      ),
    ),
    familia: await pdfText(await buildStudentFamilyPdf({ ...family, ...family.reports[0]! })),
    direccion: await pdfText(await buildCourseFinalPdf({ executive, teacherProfile })),
  };
}

test('cada documento lleva la asignatura y el nivel de su curso, no los del perfil', async () => {
  for (const [code, level, gradeLevel, subject, label] of [
    ['INI', 'inicial', 'Preprimario', 'Desarrollo Integral', 'Inicial'],
    ['SOC', 'secundaria_c1', '2.º', 'Ciencias Sociales', 'Secundaria 1.er Ciclo'],
  ] as const) {
    const texts = await documents(code, { educationLevel: level, gradeLevel, subject });
    for (const [name, text] of Object.entries(texts)) {
      assert.ok(text.includes(subject), `${name} de ${code} dice ${subject}`);
      assert.doesNotMatch(text, /Matemática/, `${name} de ${code} no dice la del perfil`);
    }
    for (const name of ['registro', 'direccion'] as const)
      assert.ok(texts[name].includes(label), `${name} de ${code} dice ${label}`);
    assert.match(texts.registro, new RegExp(`${subject} · ${label} · CURSO ${code} `));
  }
});

test('si el curso no dice su asignatura o su nivel, los suple el perfil', async () => {
  const texts = await documents('LIBRE', {});
  assert.match(texts.registro, /Matemática · Secundaria · CURSO LIBRE /);
  assert.match(texts.familia, /Docente de Prueba · Matemática/);
  assert.match(texts.direccion, /Docente de Prueba · Matemática · Secundaria/);
  assert.deepEqual(documentHeading({ subject: '  ' }, null), { subject: '', level: '' });
});
