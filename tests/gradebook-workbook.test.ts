import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { createTestDatabase } from '../src/lib/db';
import {
  buildGradebookWorkbook,
  inspectGradebookWorkbook,
} from '../src/lib/gradebook-workbook';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `gradebook-xlsx-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-12-15' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  await rm(resolved, { recursive: true, force: true });
});

test('genera .xlsx multi-pestaña válido para Secundaria, Técnico-Profesional (RA) y Primaria C1 (I/P/L) con hoja _meta oculta y SHA-256', async () => {
  const owner = 'xlsx-teacher';
  const boot = await service.bootstrap(owner);
  const profile = await service.teacherProfile(owner);
  await service.saveTeacherProfile(owner, {
    revision: profile.revision,
    profile: {
      fullName: 'Lic. Rosa Méndez',
      schoolName: 'Politécnico Juan Pablo Duarte',
      subject: 'Matemática',
      educationLevel: 'secundaria_c2_tecnico',
      regional: '10',
      district: '02',
      schoolCode: 'POL-102',
      shift: 'jornada_extendida',
    },
  });

  // 1. Curso Técnico-Profesional con RA1-RA4, actividad, asistencia, RP y Completivo
  const techCourse = await service.createCourse(owner, {
    code: '4A-TP',
    name: '4.º A · Informática',
    educationLevel: 'secundaria_c2_tecnico',
    gradeLevel: '4.º',
    section: 'A',
    subject: 'Módulo Formativo (Técnico-Profesional)',
    shift: 'jornada_extendida',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });

  const [s1, s2] = await service.importRoster(owner, techCourse.id, [
    { externalId: 'TP-001', number: 1, name: 'Camila Rodríguez' },
    { externalId: 'TP-002', number: 2, name: 'Diego Hernández' },
  ]);

  const bootAfter = await service.bootstrap(owner);
  const comps = bootAfter.specificCompetencies.filter((c) => c.courseId === techCourse.id);
  assert.equal(comps.length, 4);
  assert.equal(comps[0]?.code, 'RA1');

  const activePeriod = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const act = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: techCourse.id,
    period: activePeriod,
    category: 'exam',
    title: 'Evaluación Práctica RA1',
    date: boot.plan.startDate,
    maxPoints: 100,
    scoringMode: 'points',
    activeForGrading: true,
  });
  await service.assignSpecificCompetency(owner, {
    activityId: act.id,
    specificCompetencyId: comps[0]!.id,
  });

  const gv = await service.grades(owner, act.id);
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: act.id,
    revision: gv.activity.revision,
    rows: [
      { studentId: s1!.id, score: 92 },
      { studentId: s2!.id, score: 58 },
    ],
  });

  await service.saveRecoveries(owner, {
    courseId: techCourse.id,
    rows: [
      {
        studentId: s2!.id,
        rp1: 50,
        rp2: 50,
        rp3: null,
        rp4: null,
        completivoExam: 80,
        extraordinarioExam: null,
        notes: 'Recuperó RA1',
      },
    ],
  });

  const updatedTeacher = await service.teacherProfile(owner);
  const freshBoot = await service.bootstrap(owner);
  const fullCourse = freshBoot.courses.find((c) => c.id === techCourse.id)!;
  const annual = await service.annualRecovery(owner, techCourse.id);
  const latestGrades = await service.grades(owner, act.id);

  const built = await buildGradebookWorkbook({
    course: fullCourse,
    teacherProfile: updatedTeacher,
    schoolYear: '2026-2027',
    annualSummary: annual,
    activities: [latestGrades.activity],
    specificCompetencies: comps,
    gradesByActivity: { [act.id]: latestGrades.rows },
    now: new Date('2026-12-15T14:30:00Z'),
  });

  assert.match(built.fileName, /^libro-calificaciones-4a-tp-2026-2027\.xlsx$/);
  assert.equal(built.integritySha256.length, 64);

  const inspected = await inspectGradebookWorkbook(built.bytes);
  assert.deepEqual(
    inspected.sheets.map((s) => s.name),
    ['Portada', 'P1', 'P2', 'P3', 'P4', 'Sabana_Anual', '_meta'],
  );
  const metaSheet = inspected.sheets.find((s) => s.name === '_meta');
  assert.equal(metaSheet?.state, 'hidden');
  assert.equal(inspected.integritySha256, built.integritySha256);
  assert.equal(inspected.meta.courseId, techCourse.id);
  assert.deepEqual(inspected.meta.studentIds, [s1!.id, s2!.id]);
  assert.deepEqual(inspected.meta.activityIds, [act.id]);

  // Verificar que la Portada contiene el hash SHA-256 y la zona horaria America/Santo_Domingo
  const zip = await JSZip.loadAsync(built.bytes);
  const sheet1Xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  const doc1 = new DOMParser().parseFromString(sheet1Xml, 'application/xml');
  assert.equal(doc1.getElementsByTagName('parsererror').length, 0);
  assert.match(sheet1Xml, new RegExp(built.integritySha256));
  assert.match(sheet1Xml, /America\/Santo_Domingo/);
  assert.match(sheet1Xml, /Politécnico Juan Pablo Duarte/);

  // 2. Curso cualitativo Primaria 1.er Ciclo (L/P/I sin Completivo numérico)
  const qualCourse = await service.createCourse(owner, {
    code: '2A-PRI',
    name: '2.º A · Primaria',
    educationLevel: 'primaria_c1',
    gradeLevel: '2.º',
    section: 'A',
    subject: 'Lengua Española',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  await service.importRoster(owner, qualCourse.id, [
    { externalId: 'P1-01', number: 1, name: 'Niña Primaria' },
  ]);
  const bootQual = await service.bootstrap(owner);
  const qualAnnual = await service.annualRecovery(owner, qualCourse.id);
  assert.equal(qualAnnual.qualitativeOnly, true);

  const qualBuilt = await buildGradebookWorkbook({
    course: bootQual.courses.find((c) => c.id === qualCourse.id)!,
    teacherProfile: updatedTeacher,
    schoolYear: '2026-2027',
    annualSummary: qualAnnual,
    now: new Date('2026-12-15T14:30:00Z'),
  });
  const qualZip = await JSZip.loadAsync(qualBuilt.bytes);
  const annualSheetXml = await qualZip.file('xl/worksheets/sheet6.xml')!.async('string');
  assert.match(annualSheetXml, /N\/A/);
});
