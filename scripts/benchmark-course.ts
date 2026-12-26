/**
 * Mide consultas y tiempo de los informes y guardados más pesados de un curso.
 *   npx tsx scripts/benchmark-course.ts [estudiantes] [latencia ms]
 * Usa una base PGlite en memoria con datos ficticios. La latencia se suma a cada consulta
 * para imitar la red entre Render y Neon. Los datos son los mismos en cada ejecución.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';

const size = Number(process.argv[2] ?? 40);
const latency = Number(process.argv[3] ?? 5);
const owner = 'benchmark';
let queries = 0;

function measured(db: DBAdapter): DBAdapter {
  const trip = async () => {
    queries++;
    if (latency) await new Promise((resolve) => setTimeout(resolve, latency));
  };
  return {
    async query(sql, params) {
      await trip();
      return db.query(sql, params);
    },
    async exec(sql) {
      await trip();
      return db.exec(sql);
    },
    transaction: (work) => db.transaction((tx) => work(measured(tx))),
    close: () => db.close(),
  };
}

async function main() {
  const raw = await createTestDatabase();
  const setup = new RegistroService(raw, { today: () => '2027-06-20' });
  const boot = await setup.bootstrap(owner);
  const course = await setup.createCourse(owner, {
    code: 'BENCH',
    name: 'Curso de medición',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const ranges: Record<string, [string, string]> = {
    P1: ['2026-08-24', '2026-10-31'],
    P2: ['2026-11-01', '2027-01-31'],
    P3: ['2027-02-01', '2027-03-31'],
    P4: ['2027-04-01', '2027-06-20'],
  };
  for (const [period, [startDate, endDate]] of Object.entries(ranges))
    await raw.query(
      `INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config`,
      [
        owner,
        period,
        JSON.stringify({ ...boot.plan, period, startDate, endDate }),
        period === boot.plan.period,
      ],
    );
  const students = await setup.importRoster(
    owner,
    course.id,
    Array.from({ length: size }, (_, i) => ({
      externalId: `B-${i + 1}`,
      number: i + 1,
      name: `Estudiante ${String(i + 1).padStart(3, '0')}`,
    })),
  );
  for (const [period, [start]] of Object.entries(ranges)) {
    for (let n = 0; n < 5; n++) {
      const id = randomUUID();
      const date = new Date(`${start}T12:00:00Z`);
      date.setUTCDate(date.getUTCDate() + n * 7);
      const day = date.toISOString().slice(0, 10);
      await raw.query(
        `INSERT INTO activities(id,owner_id,course_id,period,category,title,activity_date,max_points,active_for_grading)
         VALUES($1,$2,$3,$4,'exam',$5,$6,20,true)`,
        [id, owner, course.id, period, `Actividad ${period}-${n}`, day],
      );
      const session = randomUUID();
      await raw.query(
        'INSERT INTO class_sessions(id,owner_id,course_id,session_date,block) VALUES($1,$2,$3,$4,1)',
        [session, owner, course.id, day],
      );
      for (const [i, student] of students.entries()) {
        await raw.query(
          'INSERT INTO grades(owner_id,course_id,activity_id,student_id,score) VALUES($1,$2,$3,$4,$5)',
          [owner, course.id, id, student.id, 8 + ((i + n) % 13)],
        );
        await raw.query(
          'INSERT INTO attendance(owner_id,course_id,session_id,student_id,status) VALUES($1,$2,$3,$4,$5)',
          [owner, course.id, session, student.id, (i + n) % 9 ? 'P' : 'A'],
        );
      }
    }
  }
  const service = new RegistroService(measured(raw), { today: () => '2027-06-20' });
  const rubric = [1, 2, 3, 4].map((n) => ({
    id: `c${n}`,
    label: `Criterio ${n}`,
    competency: 'logico_matematica' as const,
    levels: [0, 1, 2, 3].map((points) => ({
      label: `Nivel ${points}`,
      points,
      description: `Descriptor ${points}`,
    })),
  }));
  const graded = await setup.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period: 'P2',
    category: 'sequence',
    title: 'Rúbrica de medición',
    date: '2026-11-20',
    maxPoints: 12,
    scoringMode: 'rubric',
    rubric,
    activeForGrading: true,
  });
  const cases: [string, () => Promise<unknown>][] = [
    [
      'guardar notas con rúbrica',
      () =>
        service.saveGrades(owner, {
          requestId: randomUUID(),
          activityId: graded.id,
          revision: 0,
          rows: students.map((student, index) => ({
            studentId: student.id,
            score: null,
            criterionLevels: { c1: index % 4, c2: 1, c3: 2, c4: 3 },
          })),
        }),
    ],
    [
      'guardar asistencia',
      () =>
        service.saveAttendance(owner, {
          requestId: randomUUID(),
          courseId: course.id,
          date: '2026-11-25',
          block: 2,
          revision: 0,
          lessonType: 'teoria',
          rows: students.map((student) => ({ studentId: student.id, status: 'P' as const })),
        }),
    ],
    [
      'guardar valoración diaria',
      () =>
        service.saveDailyAssessment(owner, {
          requestId: randomUUID(),
          courseId: course.id,
          date: '2026-11-25',
          block: 2,
          revision: 1,
          assessmentRevision: 0,
          rows: students.map((student) => ({
            studentId: student.id,
            behavior: 9,
            participation: 8,
            discipline: 10,
          })),
        }),
    ],
    [
      'guardar recuperaciones',
      () =>
        service.saveRecoveries(owner, {
          courseId: course.id,
          rows: students.map((student) => ({
            studentId: student.id,
            rp1: 75,
            rp2: null,
            rp3: null,
            rp4: null,
            completivoExam: null,
            extraordinarioExam: null,
            notes: '',
          })),
        }),
    ],
    [
      'importar una nómina',
      () =>
        service.importRoster(
          owner,
          course.id,
          students.map((student) => ({
            externalId: student.externalId,
            number: student.number,
            name: `${student.name} B`,
          })),
        ),
    ],
    ['courseExecutiveReport ANUAL', () => service.courseExecutiveReport(owner, course.id, 'ANUAL')],
    ['annualRecovery', () => service.annualRecovery(owner, course.id)],
    ['teacherLedger P2', () => service.teacherLedger(owner, 'P2', course.id)],
    [
      'report con comparación del curso',
      () => service.report(owner, course.id, students[0]!.id, 'P2', { includeBenchmark: true }),
    ],
  ];
  console.log(`${size} estudiantes, 4 períodos, ${latency} ms por consulta`);
  for (const [label, run] of cases) {
    queries = 0;
    const start = performance.now();
    const result = await run();
    const ms = Math.round(performance.now() - start);
    // Los ID son aleatorios: la huella compara solo los valores calculados.
    const values = JSON.stringify(result)
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id')
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'hora');
    const digest = createHash('sha256').update(values).digest('hex').slice(0, 12);
    console.log(
      `${label.padEnd(34)} ${String(queries).padStart(5)} consultas ${String(ms).padStart(7)} ms  huella ${digest}`,
    );
  }
  await raw.close();
}
void main();
