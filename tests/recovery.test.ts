import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { defaultProfileForLevel } from '../src/lib/minerd';
import {
  buildAnnualRecoveryCsv,
  computeAnnualStudentRow,
  emptyRecoveryRecord,
} from '../src/lib/recovery';

test('calcula RP, CF, Completivo (50/50), Extraordinario (30/70) y alerta de asistencia 80%', () => {
  const secProfile = defaultProfileForLevel('secundaria_c1');
  const student = { id: 's1', number: 1, name: 'Carlos', active: true };

  // RP mejora P1 de 55 a 75 y nunca baja P2 (80 > 70)
  const promoted = computeAnnualStudentRow({
    student,
    periodScores: { P1: 55, P2: 80, P3: 75, P4: 80 },
    recovery: { ...emptyRecoveryRecord('s1'), rp1: 75, rp2: 70 },
    attendancePercent: 92,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(promoted.periods[0]!.effective, 75);
  assert.equal(promoted.periods[1]!.effective, 80);
  assert.equal(promoted.annualAverage, 77.5);
  assert.equal(promoted.status, 'promovido');
  assert.equal(promoted.attendanceWarning, false);

  // Secundaria: CF = 60, Examen Completivo = 80 => CC = 0.5*60 + 0.5*80 = 70 => Promovido (Completivo)
  const compPass = computeAnnualStudentRow({
    student,
    periodScores: { P1: 60, P2: 60, P3: 60, P4: 60 },
    recovery: { ...emptyRecoveryRecord('s1'), completivoExam: 80 },
    attendancePercent: 85,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(compPass.annualAverage, 60);
  assert.equal(compPass.completivoFinal, 70);
  assert.equal(compPass.status, 'promovido_completivo');

  // Secundaria: CF = 60, Comp = 60 (CC = 60), Extra = 80 => CE = 0.3*60 + 0.7*80 = 74 => Promovido (Extraordinario)
  const extraPass = computeAnnualStudentRow({
    student,
    periodScores: { P1: 60, P2: 60, P3: 60, P4: 60 },
    recovery: { ...emptyRecoveryRecord('s1'), completivoExam: 60, extraordinarioExam: 80 },
    attendancePercent: 82,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(extraPass.extraordinarioFinal, 74);
  assert.equal(extraPass.status, 'promovido_extraordinario');

  // Asistencia < 80% dispara alerta normativa en cierre anual
  const lowAtt = computeAnnualStudentRow({
    student,
    periodScores: { P1: 85, P2: 85, P3: 85, P4: 85 },
    recovery: emptyRecoveryRecord('s1'),
    attendancePercent: 72,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(lowAtt.attendanceWarning, true);
  assert.equal(lowAtt.status, 'reprobado_asistencia');

  // Primaria 2.o ciclo no aplica completivo ni extraordinario
  const priRow = computeAnnualStudentRow({
    student,
    periodScores: { P1: 60, P2: 60, P3: 60, P4: 60 },
    recovery: { ...emptyRecoveryRecord('s1'), completivoExam: 90 },
    attendancePercent: 90,
    profile: defaultProfileForLevel('primaria_c2'),
    educationLevel: 'primaria_c2',
  });
  assert.equal(priRow.completivoFinal, null);
  assert.equal(priRow.status, 'aplazado');
});

const root = path.resolve('.local');
const directory = path.join(root, `recovery-${randomUUID()}`);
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
  assert.ok(path.basename(resolved).startsWith('recovery-'));
  await rm(resolved, { recursive: true, force: true });
});

test('guarda recuperaciones en base de datos, recalcula la sábana anual y genera CSV', async () => {
  const owner = 'recovery-teacher';
  const boot = await service.bootstrap(owner);
  const course = await service.createCourse(owner, {
    code: '2A-S',
    name: '2.º A · Matemática',
    educationLevel: 'secundaria_c1',
    gradeLevel: '2.º',
    section: 'A',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [student] = await service.importRoster(owner, course.id, [
    { externalId: 'rec-1', number: 1, name: 'María Recuperación' },
  ]);

  const saved = await service.saveRecoveries(owner, {
    courseId: course.id,
    rows: [
      {
        studentId: student!.id,
        rp1: 78,
        rp2: 82,
        rp3: 75,
        rp4: 85,
        completivoExam: null,
        extraordinarioExam: null,
        notes: 'Completó guía de refuerzo',
      },
    ],
  });

  assert.equal(saved.hasCompletivoExtraordinario, true);
  assert.equal(saved.rows.length, 1);
  assert.equal(saved.rows[0]!.annualAverage, 80);
  assert.equal(saved.rows[0]!.status, 'promovido');
  assert.equal(saved.rows[0]!.recovery.notes, 'Completó guía de refuerzo');

  const csv = buildAnnualRecoveryCsv(saved);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /María Recuperación/);
  assert.match(csv, /Promovido/);
});
