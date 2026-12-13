import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { defaultProfileForLevel, suggestCourseCode } from '../src/lib/minerd';

const root = path.resolve('.local');
const directory = path.join(root, `minerd-course-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-11-20' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  assert.ok(path.basename(resolved).startsWith('minerd-course-'));
  await rm(resolved, { recursive: true, force: true });
});

test('un mismo docente puede llevar cursos de Primaria 1.er ciclo (L/P/I) y Secundaria (0-100) a la vez', async () => {
  const owner = 'minerd-multilevel-teacher';
  const boot0 = await service.bootstrap(owner);
  const period = boot0.plan.period as 'P1' | 'P2' | 'P3' | 'P4';

  const primaria = await service.createCourse(owner, {
    code: suggestCourseCode('2.º', 'A', 'primaria_c1'),
    name: '2.º A · Lengua Española',
    educationLevel: 'primaria_c1',
    gradeLevel: '2.º',
    section: 'A',
    subject: 'Lengua Española',
    shift: 'jornada_extendida',
    preloadCompetencies: true,
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });
  const secundaria = await service.createCourse(owner, {
    code: suggestCourseCode('1.º', 'A', 'secundaria_c1'),
    name: '1.º A · Matemática',
    educationLevel: 'secundaria_c1',
    gradeLevel: '1.º',
    section: 'A',
    subject: 'Matemática',
    shift: 'matutina',
    preloadCompetencies: true,
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });

  const boot = await service.bootstrap(owner);
  const priComps = boot.specificCompetencies.filter((item) => item.courseId === primaria.id);
  const secComps = boot.specificCompetencies.filter((item) => item.courseId === secundaria.id);
  assert.deepEqual(
    priComps.map((item) => item.code),
    ['C1', 'C2', 'C3', 'C4'],
    'pre-carga los 4 bloques oficiales MINERD C1-C4',
  );
  assert.deepEqual(
    secComps.map((item) => item.code),
    ['C1', 'C2', 'C3', 'C4'],
  );

  const [studentPri] = await service.importRoster(owner, primaria.id, [
    { externalId: 'pri-1', number: 1, name: 'Ana Primaria' },
  ]);
  const [studentSec] = await service.importRoster(owner, secundaria.id, [
    { externalId: 'sec-1', number: 1, name: 'Luis Secundaria' },
  ]);

  const actPri = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: primaria.id,
    period,
    category: 'sequence',
    title: 'Lectura comprensiva',
    date: boot0.plan.startDate,
    maxPoints: 100,
    scoringMode: 'points',
    instrument: 'Lista de cotejo',
    activeForGrading: true,
  });
  await service.assignSpecificCompetency(owner, {
    activityId: actPri.id,
    specificCompetencyId: priComps[0]!.id,
  });
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: actPri.id,
    revision: actPri.revision,
    rows: [{ studentId: studentPri!.id, score: 88 }],
  });

  const actSec = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: secundaria.id,
    period,
    category: 'exam',
    title: 'Prueba de ecuaciones',
    date: boot0.plan.startDate,
    maxPoints: 100,
    scoringMode: 'points',
    instrument: 'Prueba escrita',
    activeForGrading: true,
  });
  await service.assignSpecificCompetency(owner, {
    activityId: actSec.id,
    specificCompetencyId: secComps[1]!.id,
  });
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: actSec.id,
    revision: actSec.revision,
    rows: [{ studentId: studentSec!.id, score: 85 }],
  });

  const repPri = await service.report(owner, primaria.id, studentPri!.id, period);
  const repSec = await service.report(owner, secundaria.id, studentSec!.id, period);
  assert.equal(repPri.profileGrade?.label, 'L · Logrado');
  assert.equal(repSec.profileGrade?.label, '85');
});

test('Técnico-Profesional pre-carga RA1-RA4, permite copiar lista entre asignaturas y actualizar cursos', async () => {
  const owner = 'minerd-tecnico-teacher';
  const boot0 = await service.bootstrap(owner);

  const base = await service.createCourse(owner, {
    code: '5A-MAT',
    name: '5.º A · Matemática',
    educationLevel: 'primaria_c2',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    shift: 'matutina',
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });
  await service.importRoster(owner, base.id, [
    { externalId: 'e1', number: 1, name: 'Estudiante Uno' },
    { externalId: 'e2', number: 2, name: 'Estudiante Dos' },
  ]);

  const copied = await service.createCourse(owner, {
    code: '5A-ESP',
    name: '5.º A · Lengua Española',
    educationLevel: 'primaria_c2',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Lengua Española',
    shift: 'matutina',
    copyRosterFromCourseId: base.id,
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });
  assert.equal(copied.students.length, 2, 'copia la lista completa del curso origen');

  const tecnico = await service.createCourse(owner, {
    code: '4A-T',
    name: '4.º A · Desarrollo de Aplicaciones',
    educationLevel: 'secundaria_c2_tecnico',
    gradeLevel: '4.º',
    section: 'A',
    subject: 'Módulo Formativo (Técnico-Profesional)',
    shift: 'vespertina',
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });
  const boot = await service.bootstrap(owner);
  const raCodes = boot.specificCompetencies
    .filter((item) => item.courseId === tecnico.id)
    .map((item) => item.code);
  assert.deepEqual(raCodes, ['RA1', 'RA2', 'RA3', 'RA4']);

  const updated = await service.updateCourse(owner, {
    courseId: base.id,
    name: '5.º A · Matemática Aplicada',
    educationLevel: 'secundaria_c2_artes',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Educación Artística',
    shift: 'vespertina',
    evaluationProfile: defaultProfileForLevel('secundaria_c2_artes'),
  });
  assert.equal(updated.educationLevel, 'secundaria_c2_artes');
  assert.equal(updated.subject, 'Educación Artística');

  const profile = await service.saveTeacherProfile(owner, {
    revision: 0,
    profile: {
      fullName: 'Francisco Batista',
      schoolName: 'Politécnico Modelo',
      subject: 'Matemática',
      educationLevel: 'Primaria y Secundaria',
      regional: '15',
      district: '15-03',
      schoolCode: '00123',
      shift: 'Jornada Escolar Extendida',
    },
  });
  assert.equal(profile.regional, '15');
  assert.equal(profile.district, '15-03');
  assert.equal(profile.schoolCode, '00123');
});
