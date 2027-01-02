import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import type { EvaluationProfileConfig } from '../src/lib/evaluation-profile';
import { defaultProfileForLevel } from '../src/lib/minerd';
import { profileChangesGrade } from '../src/lib/profile-grade';
import { RegistroService } from '../src/lib/service';
import { numericPeriodScore } from '../src/lib/student-profile';
import { claimSupervision, inviteSupervisor, readSupervision } from '../src/lib/supervision';
import { randomCourse } from './support/random-course';

/**
 * Un estudiante tiene una sola nota por período. La pueden formar las actividades, el cuadro directo
 * o las cuatro partes, pero la ficha, el libro, la sábana, el acta, los reportes y la vista de
 * Dirección deben decir la misma. Cada curso al azar usa el cuadro directo en P1, actividades en P2,
 * las dos cosas por categorías en P3 y las cuatro partes en P4.
 */
let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2027-06-25' });
});
after(() => db.close());

const PERIODS = ['P1', 'P2', 'P3', 'P4'] as const;
const level = defaultProfileForLevel('secundaria_c2_academica');
const PROFILES: Record<string, EvaluationProfileConfig> = {
  'competencias específicas': level,
  'competencias fundamentales': { ...level, periodGrade: 'by_competency' },
  'suma de puntos': { ...level, periodGrade: 'points_sum' },
  'categorías con letras': {
    ...level,
    periodGrade: 'weighted_categories',
    scale: { ...level.scale, type: 'letters_abc' },
  },
  'categorías sobre 100': {
    ...level,
    periodGrade: 'weighted_categories',
    scale: { ...level.scale, type: 'number_100' },
  },
};

for (const [index, [name, profile]] of Object.entries(PROFILES).entries())
  test(`una sola nota por período en todas partes: ${name}`, async () => {
    const owner = `acuerdo-${index}`;
    const { course, students } = await randomCourse(db, service, owner, {
      seed: 600 + index,
      students: 6,
    });
    await db.query('UPDATE courses SET evaluation_profile=$2::jsonb WHERE id=$1', [
      course.id,
      JSON.stringify(profile),
    ]);
    const viewer = { id: `direccion-${index}`, email: `direccion-${index}@ejemplo.test` };
    const { code } = await inviteSupervisor(
      db,
      { id: owner, name: 'Docente', email: 'docente@ejemplo.test' },
      viewer.email,
    );
    await claimSupervision(db, viewer, code);
    const { rows: access } = await db.query<{ id: string }>(
      'SELECT id FROM supervision_access WHERE owner_id=$1',
      [owner],
    );
    // Recuperaciones de toda clase, para comparar también cómo queda la nota después.
    for (const student of students)
      await db.query(
        'INSERT INTO student_recoveries(owner_id,course_id,student_id,rp1,rp2,rp3,rp4) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [owner, course.id, student.id, ...[30, 75, 100, 5].map((n) => (student.number * n) % 101)],
      );
    const annual = await service.annualRecovery(owner, course.id);
    const use = profileChangesGrade(profile);
    const disagreements: string[] = [];
    for (const period of PERIODS) {
      const executive = await service.courseExecutiveReport(owner, course.id, period);
      const direction = (await readSupervision(db, viewer.id, {
        id: access[0]!.id,
        courseId: course.id,
        period,
        view: 'grades',
      })) as { columns: string[]; rows: { number: number; values: (number | string | null)[] }[] };
      for (const student of students) {
        const report = await service.report(owner, course.id, student.id, period);
        const expected = numericPeriodScore(report, use);
        const cell = annual.rows
          .find((row) => row.student.id === student.id)!
          .periods.find((item) => item.period === period)!;
        const settled = report.recovery?.score ?? expected;
        if (settled !== cell.effective)
          disagreements.push(
            `${period} · ${student.name} · recuperada: ficha ${settled}, sábana ${cell.effective}`,
          );
        const inReport = executive.students.find((row) => row.student.id === student.id)!;
        if (
          inReport.finalAverage !==
            annual.rows.find((row) => row.student.id === student.id)!.finalScore ||
          inReport.openPeriods.includes(period) !== cell.inProgress
        )
          disagreements.push(
            `${period} · ${student.name} · la nota del año o lo que falta no coincide`,
          );
        if (inReport.periodGrades[period] !== settled)
          disagreements.push(
            `${period} · ${student.name} · recuperada: ficha ${settled}, reporte a Dirección ${inReport.periodGrades[period]}`,
          );
        const seen = {
          sábana: cell.original,
          'vista de Dirección': direction.rows
            .find((row) => row.number === student.number)!
            .values.at(-2),
        };
        for (const [place, score] of Object.entries(seen))
          if (score !== expected)
            disagreements.push(
              `${period} · ${student.name} · ficha ${expected}, ${place} ${score}`,
            );
      }
    }
    // La nota del año cuenta todos los períodos calificados, aunque cada uno se haya calificado de
    // una forma distinta: aquí P1 sale del cuadro directo y P4 de las cuatro partes.
    for (const row of annual.rows) {
      const graded = row.periods.filter((item) => item.effective !== null && !item.inProgress);
      if (!graded.some((item) => !item.competencies.length)) continue;
      const mean = graded.reduce((sum, item) => sum + item.effective!, 0) / graded.length;
      if (Math.abs((row.annualAverage ?? 0) - mean) > 0.006)
        disagreements.push(`${row.student.name} · CF ${row.annualAverage}, períodos ${mean}`);
    }
    assert.deepEqual(disagreements, []);
  });

test('la asistencia del año es la misma en la sábana, el registro y el reporte a Dirección', async () => {
  const owner = 'acuerdo-asistencia';
  const { course, students } = await randomCourse(db, service, owner, { seed: 711, students: 8 });
  // Con una clase sin marcar el porcentaje queda pendiente: se completan las de casi todos.
  await db.query(
    "UPDATE attendance SET status='P' WHERE owner_id=$1 AND status IS NULL AND student_id<>$2",
    [owner, students[0]!.id],
  );
  for (const student of students.slice(1))
    await db.query(
      `INSERT INTO attendance(owner_id,course_id,session_id,student_id,status)
       SELECT s.owner_id,s.course_id,s.id,$3,'A' FROM class_sessions s
       WHERE s.owner_id=$1 AND s.course_id=$2
         AND EXISTS(SELECT 1 FROM attendance a WHERE a.session_id=s.id)
       ON CONFLICT DO NOTHING`,
      [owner, course.id, student.id],
    );
  const annual = await service.annualRecovery(owner, course.id);
  const register = await service.registerSummary(owner, course.id);
  const executive = await service.courseExecutiveReport(owner, course.id, 'ANUAL');
  let known = 0;
  for (const row of annual.rows) {
    const official = register.rows.find((item) => item.student.id === row.student.id)!;
    const shown = executive.students.find((item) => item.student.id === row.student.id)!;
    assert.deepEqual(
      [shown.attendancePercent, shown.absences, shown.tardies],
      [row.attendancePercent, official.absent, official.late],
      row.student.name,
    );
    if (row.attendancePercent !== null) known++;
  }
  assert.ok(known >= 5, `${known} con porcentaje`);
});
