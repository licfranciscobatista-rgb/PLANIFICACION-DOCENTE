import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { defaultProfileForLevel, suggestCourseCode } from '../src/lib/minerd';
import { EVALUATION_PROFILE_PRESETS } from '../src/lib/evaluation-profile';
import { profileChangesGrade } from '../src/lib/profile-grade';
import { numericPeriodScore } from '../src/lib/student-profile';
import { createQuickGradeBatch } from '../src/lib/quick-grades';
import { AppError } from '../src/lib/model';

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

  // El reporte a Dirección califica con las reglas del curso, igual que el perfil del estudiante.
  assert.equal(profileChangesGrade(defaultProfileForLevel('primaria_c1')), true);
  const expected = numericPeriodScore(repPri, true);
  assert.notEqual(expected, numericPeriodScore(repPri, false), 'el caso distingue ambas reglas');
  const executive = await service.courseExecutiveReport(owner, primaria.id, period);
  assert.equal(
    executive.students.find((row) => row.student.id === studentPri!.id)?.periodGrades[period],
    expected,
  );
});

test('el código sugerido para Inicial no lleva tildes y no se repite entre grados', () => {
  const codes = ['Párvulos', 'Prekínder', 'Kínder', 'Preprimario'].map((grade) =>
    suggestCourseCode(grade, 'A', 'inicial'),
  );
  assert.deepEqual(codes, ['PARA-I', 'PREKA-I', 'KINA-I', 'PREPA-I']);
  for (const code of codes) assert.match(code, /^[A-Za-z0-9_-]+$/);
  assert.equal(suggestCourseCode('5.º', 'Ñ', 'primaria_c2'), '5N-P');
});

test('el servidor valida métodos y captura directa con las reglas de cada curso', async () => {
  const owner = 'minerd-course-rules-teacher';
  const boot0 = await service.bootstrap(owner);
  const period = boot0.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  // La cuenta usa el perfil sencillo: solo puntos directos.
  const account = await service.saveEvaluationProfile(owner, {
    version: 0,
    config: structuredClone(EVALUATION_PROFILE_PRESETS.simple),
  });
  const kinder = await service.createCourse(owner, {
    code: suggestCourseCode('Kínder', 'A', 'inicial'),
    name: 'Kínder A',
    educationLevel: 'inicial',
    gradeLevel: 'Kínder',
    section: 'A',
    subject: 'Todas las áreas / Desarrollo Integral',
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });
  assert.equal(kinder.code, 'KINA-I');
  const general = await service.createCourse(owner, {
    code: '5B',
    name: 'Quinto B',
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });
  const draft = (scoringMode: 'rubric' | 'checklist') => ({
    requestId: randomUUID(),
    period,
    category: 'sequence' as const,
    title: 'Juego de conteo',
    date: boot0.plan.startDate,
    maxPoints: 10,
    scoringMode,
  });
  const activity = (courseId: string, scoringMode: 'rubric' | 'checklist') => ({
    ...draft(scoringMode),
    courseId,
  });
  const rejectedWith = (code: string, text: RegExp) => (error: unknown) =>
    error instanceof AppError && error.code === code && text.test(error.message);

  // Inicial trabaja con rúbrica aunque la cuenta no la use; el curso sin nivel sigue la cuenta.
  const rubric = await service.createActivity(owner, activity(kinder.id, 'rubric'));
  assert.equal(rubric.scoringMode, 'rubric');
  await assert.rejects(
    service.createActivity(owner, activity(general.id, 'rubric')),
    rejectedWith('METHOD_NOT_ALLOWED', /^Tu perfil de evaluación/),
  );
  // Y las reglas del curso también limitan: Inicial no usa lista de cotejo.
  await assert.rejects(
    service.createActivity(owner, activity(kinder.id, 'checklist')),
    rejectedWith('METHOD_NOT_ALLOWED', /KINA-I/),
  );
  await assert.rejects(
    service.createSharedActivity(owner, {
      courseIds: [kinder.id, general.id],
      activity: draft('rubric'),
    }),
    rejectedWith('METHOD_NOT_ALLOWED', /^Tu perfil de evaluación/),
  );

  // Inicial no usa la nota directa por categoría; el curso sin nivel sí, como la cuenta.
  await assert.rejects(
    service.requireQuickCapture(owner, 'categoryNotes', { courseId: kinder.id }),
    rejectedWith('QUICK_CAPTURE_DISABLED', /KINA-I/),
  );
  await service.requireQuickCapture(owner, 'categoryNotes', { courseId: general.id });

  // Una matriz rápida sigue las reglas del curso al que pertenece.
  await service.saveEvaluationProfile(owner, {
    version: account.version,
    config: {
      ...structuredClone(EVALUATION_PROFILE_PRESETS.simple),
      quickCapture: { matrix: false, categoryNotes: true },
    },
  });
  await service.importRoster(owner, kinder.id, [
    { externalId: 'k-1', number: 1, name: 'Sofía Inicial' },
  ]);
  await createQuickGradeBatch(db, owner, {
    courseId: kinder.id,
    period,
    columns: [{ label: 'Conteo', maxPoints: 10 }],
  });
  const batchId = String(
    (await db.query('SELECT id FROM quick_grade_batches WHERE owner_id=$1', [owner])).rows[0]?.id,
  );
  await service.requireQuickCapture(owner, 'matrix', { batchId });
  await assert.rejects(
    service.requireQuickCapture(owner, 'matrix', { courseId: general.id }),
    rejectedWith('QUICK_CAPTURE_DISABLED', /^Tu perfil de evaluación/),
  );
});

test('los exámenes conservan puntaje directo al crear, compartir y configurar una actividad', async () => {
  const owner = 'minerd-exam-points-only';
  const boot0 = await service.bootstrap(owner);
  const period = boot0.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '5A-EX',
    name: 'Quinto A',
    educationLevel: 'primaria_c2',
    gradeLevel: '5.º',
    startDate: boot0.plan.startDate,
    endDate: boot0.plan.endDate,
  });
  const examDraft = (scoringMode: 'points' | 'rubric') => ({
    requestId: randomUUID(),
    period,
    category: 'exam' as const,
    title: 'Prueba de unidad',
    date: boot0.plan.startDate,
    maxPoints: 20,
    scoringMode,
    competency: 'logico_matematica' as const,
  });
  const rejectedExamMethod = (error: unknown) =>
    error instanceof AppError &&
    error.code === 'EXAM_METHOD_REQUIRED' &&
    /puntaje directo/.test(error.message);

  await assert.rejects(
    service.createActivity(owner, { ...examDraft('rubric'), courseId: course.id }),
    rejectedExamMethod,
  );
  await assert.rejects(
    service.createSharedActivity(owner, {
      courseIds: [course.id],
      activity: examDraft('rubric'),
    }),
    rejectedExamMethod,
  );

  const exam = await service.createActivity(owner, {
    ...examDraft('points'),
    courseId: course.id,
  });
  assert.equal(exam.scoringMode, 'points');
  await assert.rejects(
    service.configureActivityEvaluation(owner, {
      requestId: randomUUID(),
      activityId: exam.id,
      revision: exam.revision,
      scoringMode: 'rubric',
      instrument: 'Rúbrica',
      manualIndicators: [],
      indicatorPoints: [],
      rubric: [],
      applyToActivityIds: [],
    }),
    rejectedExamMethod,
  );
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

test('configurar la ficha de un curso conserva su escala y matrícula y valida el grado', async () => {
  const owner = `course-configuration-${randomUUID()}`;
  const boot = await service.bootstrap(owner);
  const created = await service.createCourse(owner, {
    code: '5B',
    name: '5.º B · Matemática',
    educationLevel: 'primaria_c2',
    gradeLevel: '5.º',
    section: 'B',
    subject: 'Matemática',
    shift: 'matutina',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [student] = await service.importRoster(owner, created.id, [
    { externalId: 'course-config-student-1', number: 1, name: 'Estudiante de prueba' },
  ]);
  const customProfile = defaultProfileForLevel('primaria_c2');
  customProfile.grading.defaultMethod = 'points';
  const customized = await service.updateCourse(owner, {
    courseId: created.id,
    name: created.name,
    educationLevel: created.educationLevel,
    gradeLevel: created.gradeLevel,
    section: created.section,
    subject: created.subject,
    shift: created.shift,
    evaluationProfile: customProfile,
  });

  const updated = await service.configureCourse(owner, {
    courseId: created.id,
    educationLevel: 'primaria_c2',
    gradeLevel: '5.º',
    section: ' b ',
    subject: 'Matemática',
    shift: 'vespertina',
  });
  assert.equal(updated.name, created.name);
  assert.equal(updated.section, 'B');
  assert.equal(updated.shift, 'vespertina');
  assert.equal(updated.evaluationProfile?.grading.defaultMethod, 'points');
  assert.deepEqual(
    updated.students.map((item) => item.id),
    [student!.id],
  );
  assert.equal(customized.evaluationProfile?.grading.defaultMethod, 'points');
  await assert.rejects(
    () =>
      service.configureCourse(owner, {
        courseId: created.id,
        educationLevel: 'primaria_c2',
        gradeLevel: '1.º',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'INVALID_COURSE_GRADE',
  );
});

test('cambiar el nivel de un curso trae las reglas y competencias del nivel nuevo, salvo reglas personalizadas', async () => {
  const owner = `course-level-change-${randomUUID()}`;
  const boot = await service.bootstrap(owner);
  const base = {
    educationLevel: 'primaria_c1',
    gradeLevel: '3.º',
    subject: 'Matemática',
    // The course screen sends the level's rules when it creates a course.
    evaluationProfile: defaultProfileForLevel('primaria_c1'),
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  };
  const plain = await service.createCourse(owner, {
    ...base,
    code: '3A',
    name: '3.º A',
    section: 'A',
  });
  const custom = await service.createCourse(owner, {
    ...base,
    code: '3B',
    name: '3.º B',
    section: 'B',
  });
  const bare = await service.createCourse(owner, {
    code: 'SN',
    name: 'Sin nivel',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const customProfile = defaultProfileForLevel('primaria_c1');
  customProfile.grading.defaultMethod = 'points';
  const customized = await service.updateCourse(owner, {
    courseId: custom.id,
    name: custom.name,
    educationLevel: 'primaria_c1',
    gradeLevel: '3.º',
    section: 'B',
    subject: 'Matemática',
    evaluationProfile: customProfile,
  });
  assert.notDeepEqual(defaultProfileForLevel('primaria_c1'), defaultProfileForLevel('primaria_c2'));

  const moved = await service.configureCourse(owner, {
    courseId: plain.id,
    educationLevel: 'primaria_c2',
    gradeLevel: '4.º',
  });
  const kept = await service.configureCourse(owner, {
    courseId: custom.id,
    educationLevel: 'primaria_c2',
    gradeLevel: '4.º',
  });
  await service.configureCourse(owner, {
    courseId: bare.id,
    educationLevel: 'primaria_c2',
    gradeLevel: '4.º',
  });

  assert.deepEqual(moved.evaluationProfile, defaultProfileForLevel('primaria_c2'));
  assert.deepEqual(kept.evaluationProfile, customized.evaluationProfile);
  const after = await service.bootstrap(owner);
  const stored = (id: string) => after.courses.find((item) => item.id === id)?.evaluationProfile;
  assert.deepEqual(stored(plain.id), defaultProfileForLevel('primaria_c2'));
  assert.deepEqual(stored(custom.id), customized.evaluationProfile);
  assert.ok(after.specificCompetencies.some((item) => item.courseId === bare.id));
});
