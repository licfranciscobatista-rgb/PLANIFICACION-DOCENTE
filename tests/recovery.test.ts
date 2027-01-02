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

  // RP (0–100) recupera el porcentaje faltante para 100 cuando el período < 70:
  // P1: 55 + 75 × (100 − 55) / 100 = 88.75; P2 (80 >= 70) no se altera.
  const promoted = computeAnnualStudentRow({
    student,
    periodScores: { P1: 55, P2: 80, P3: 75, P4: 80 },
    recovery: { ...emptyRecoveryRecord('s1'), rp1: 75, rp2: 70 },
    attendancePercent: 92,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(promoted.periods[0]!.effective, 88.75);
  assert.equal(promoted.periods[1]!.effective, 80);
  assert.equal(promoted.annualAverage, 80.94);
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

test('la CF cuenta también los períodos calificados sin separar competencias', () => {
  const year = (withoutCompetencies: readonly ('P1' | 'P2' | 'P3' | 'P4')[]) =>
    computeAnnualStudentRow({
      student: { id: 's1', number: 1, name: 'Ana', active: true },
      periodScores: { P1: 60, P2: 90, P3: 90, P4: 90 },
      recovery: { ...emptyRecoveryRecord('s1'), rp1: 50 },
      attendancePercent: 95,
      profile: defaultProfileForLevel('secundaria_c1'),
      educationLevel: 'secundaria_c1',
      periodCompetencies: Object.fromEntries(
        (['P1', 'P2', 'P3', 'P4'] as const)
          .filter((period) => !withoutCompetencies.includes(period))
          .map((period) => [
            period,
            // Dos competencias que promedian la nota del período.
            [-5, 5].map((shift, index) => ({
              key: `C${index + 1}`,
              label: `C${index + 1}`,
              score: (period === 'P1' ? 60 : 90) + shift,
            })),
          ]),
      ),
    });
  // Todo por competencias: cada PC promedia sus cuatro períodos y la CF promedia las PC.
  const complete = year([]);
  assert.deepEqual(
    complete.competencyFinals.map((item) => item.score),
    [83.13, 91.88],
  );
  assert.equal(complete.annualAverage, 87.51);
  // P1 salió de las cuatro partes o del cuadro directo: recuperado vale 80 y también cuenta.
  const mixed = year(['P1']);
  assert.equal(mixed.periods[0]!.effective, 80);
  assert.equal(mixed.annualAverage, 87.5);
  assert.deepEqual(
    mixed.competencyFinals.map((item) => item.score),
    [null, null],
    'sin P1 no hay nota final de cada competencia',
  );
  // Y al revés: con un solo período por competencias, los otros tres no desaparecen.
  assert.equal(year(['P2', 'P3', 'P4']).annualAverage, 87.5);
  assert.equal(year(['P1', 'P2', 'P3', 'P4']).annualAverage, 87.5);
});

test('un período en curso no pide RP ni baja la CF hasta completarse', () => {
  const secProfile = defaultProfileForLevel('secundaria_c1');
  const student = { id: 's1', number: 1, name: 'Ana', active: true };
  // P1 cerrado con 90; P2 lleva 24 puntos sumados porque faltan actividades.
  const running = computeAnnualStudentRow({
    student,
    periodScores: { P1: 90, P2: 24, P3: null, P4: null },
    periodsInProgress: { P2: true },
    recovery: emptyRecoveryRecord('s1'),
    attendancePercent: 95,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(running.periods[1]!.inProgress, true);
  assert.equal(running.periods[1]!.needsRecovery, false);
  assert.equal(running.annualAverage, 90, 'la suma parcial de P2 no entra en la CF');
  assert.equal(running.annualProvisional, true);
  assert.equal(running.status, 'pendiente');
  assert.equal(running.needsAttention, false);

  // Solo un período en curso: todavía no hay nota, pero sí progreso.
  const onlyRunning = computeAnnualStudentRow({
    student,
    periodScores: { P1: null, P2: 24, P3: null, P4: null },
    periodsInProgress: { P2: true },
    recovery: emptyRecoveryRecord('s1'),
    attendancePercent: 95,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(onlyRunning.annualAverage, null);
  assert.equal(onlyRunning.statusLabel, 'En progreso');

  // Con una RP registrada el período cuenta: 24 + 72 × (100 − 24) / 100 = 78.72.
  const recovered = computeAnnualStudentRow({
    student,
    periodScores: { P1: 90, P2: 24, P3: null, P4: null },
    periodsInProgress: { P2: true },
    recovery: { ...emptyRecoveryRecord('s1'), rp2: 72 },
    attendancePercent: 95,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(recovered.periods[1]!.inProgress, false);
  assert.equal(recovered.periods[1]!.effective, 78.72);
  assert.equal(recovered.annualAverage, 84.36);
  // Si luego se borra la RP en pantalla, el período abierto vuelve a ser una suma parcial.
  assert.equal(recovered.periods[1]!.partial, true);
  const cleared = computeAnnualStudentRow({
    student,
    periodScores: { P1: 90, P2: 24, P3: null, P4: null },
    periodsInProgress: { P1: recovered.periods[0]!.partial, P2: recovered.periods[1]!.partial },
    recovery: emptyRecoveryRecord('s1'),
    attendancePercent: 95,
    profile: secProfile,
    educationLevel: 'secundaria_c1',
  });
  assert.equal(cleared.periods[1]!.needsRecovery, false);
  assert.equal(cleared.annualAverage, 90);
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
  const bootAfter = await service.bootstrap(owner);
  const comp1 = bootAfter.specificCompetencies.find((c) => c.courseId === course.id);
  const activePeriod = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const act = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period: activePeriod,
    category: 'exam',
    title: `Evaluación ${activePeriod}`,
    date: boot.plan.startDate,
    maxPoints: 100,
    scoringMode: 'points',
    activeForGrading: true,
  });
  if (comp1) {
    await service.assignSpecificCompetency(owner, {
      activityId: act.id,
      specificCompetencyId: comp1.id,
    });
  }
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: act.id,
    revision: act.revision,
    rows: [{ studentId: student!.id, score: 60 }],
  });

  // Con nota original 60 en el período activo y RP = 50: 60 + 50 × (100 − 60) / 100 = 80.
  const saved = await service.saveRecoveries(owner, {
    courseId: course.id,
    rows: [
      {
        studentId: student!.id,
        rp1: 50,
        rp2: 50,
        rp3: 50,
        rp4: 50,
        completivoExam: null,
        extraordinarioExam: null,
        notes: 'Completó guía de refuerzo',
      },
    ],
  });

  assert.equal(saved.hasCompletivoExtraordinario, true);
  assert.equal(saved.rows.length, 1);
  assert.equal(saved.rows[0]!.annualAverage, 80);
  assert.equal(saved.rows[0]!.status, 'pendiente');
  assert.equal(saved.rows[0]!.recovery.notes, 'Completó guía de refuerzo');

  const csv = buildAnnualRecoveryCsv(saved);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /María Recuperación/);
  assert.match(csv, /80/);

  // El historial guarda lo que había antes y lo que quedó, y el respaldo incluye la hoja.
  await service.saveRecoveries(owner, {
    courseId: course.id,
    rows: [
      {
        studentId: student!.id,
        rp1: 80,
        rp2: 50,
        rp3: 50,
        rp4: 50,
        completivoExam: null,
        extraordinarioExam: null,
        notes: 'Completó guía de refuerzo',
      },
    ],
  });
  const [latest] = (await service.audit(owner)).filter(
    (entry) => entry.operation === 'course.recoveries.saved',
  );
  assert.ok(latest);
  assert.equal((latest.before as { rows: { rp1: number }[] }).rows[0]?.rp1, 50);
  assert.equal((latest.after as { rows: { rp1: number }[] }).rows[0]?.rp1, 80);
  const exported = await service.exportData(owner);
  assert.equal(exported.studentRecoveries.length, 1);

  // Un estudiante de otro curso no se puede colar en la hoja.
  const other = await service.createCourse(owner, {
    code: '2B-S',
    name: '2.º B · Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [outsider] = await service.importRoster(owner, other.id, [
    { externalId: 'rec-2', number: 1, name: 'Pedro Otro Curso' },
  ]);
  await assert.rejects(
    service.saveRecoveries(owner, {
      courseId: course.id,
      rows: [
        {
          studentId: outsider!.id,
          rp1: 90,
          rp2: null,
          rp3: null,
          rp4: null,
          completivoExam: null,
          extraordinarioExam: null,
          notes: '',
        },
      ],
    }),
    /no pertenece a este curso/,
  );
});

test('la hoja anual no pide RP por la suma parcial de un período en curso', async () => {
  const owner = 'recovery-running-period';
  const boot = await service.bootstrap(owner);
  const period = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';
  const course = await service.createCourse(owner, {
    code: '6A',
    name: 'Sexto A',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [ana] = await service.importRoster(owner, course.id, [
    { externalId: 'a1', number: 1, name: 'Ana' },
  ]);
  // Libro en cuatro partes de 25: Ana saca 24 en la primera y faltan tres.
  const columns = [1, 2, 3, 4].map((n) => ({
    id: randomUUID(),
    label: `Parte ${n}`,
    maxPoints: 25,
    date: null,
  }));
  const plan = await service.savePeriodSheetPlan(owner, {
    period,
    revision: 0,
    enabled: true,
    columns,
  });
  await service.savePeriodSheetGrades(owner, {
    period,
    courseId: course.id,
    revision: plan.revision,
    rows: [{ studentId: ana!.id, scores: { [columns[0]!.id]: 24 } }],
  });
  const sheet = await service.annualRecovery(owner, course.id);
  const cell = sheet.rows[0]!.periods.find((item) => item.period === period)!;
  assert.equal(cell.original, 24);
  assert.equal(cell.inProgress, true);
  assert.equal(cell.needsRecovery, false);
  assert.notEqual(sheet.rows[0]!.statusLabel, 'Requiere RP');
});
