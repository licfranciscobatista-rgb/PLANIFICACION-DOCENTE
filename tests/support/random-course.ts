import { randomUUID } from 'node:crypto';
import type { DBAdapter } from '../../src/lib/db';
import { plan } from '../../src/lib/engine';
import type { RegistroService } from '../../src/lib/service';

/** Generador determinista: la misma semilla produce siempre el mismo curso. */
export function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
    chance: (probability: number) => next() < probability,
  };
}

export const PERIODS = {
  P1: ['2026-08-24', '2026-10-31'],
  P2: ['2026-11-01', '2027-01-31'],
  P3: ['2027-02-01', '2027-03-31'],
  P4: ['2027-04-01', '2027-06-20'],
} as const;
type Period = keyof typeof PERIODS;

const COMPETENCIES = ['logico_matematica', 'comunicativa', 'desarrollo_personal', ''] as const;

function dayIn(period: Period, offset: number) {
  const [start, end] = PERIODS[period];
  const date = new Date(`${start}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  const day = date.toISOString().slice(0, 10);
  return day > end ? end : day;
}

/**
 * Un curso con todas las formas de captura mezcladas: actividades por puntaje y por rúbrica,
 * libreta y participación diarias, cuadro directo por categorías (P3), cuadro directo exclusivo
 * (P1), cuatro partes de 25 puntos (P4), retirados, marcas en blanco, fechas de valoración y
 * seguimientos. Se escribe directo en la base para llegar a combinaciones que la pantalla no ofrece.
 */
export async function randomCourse(
  db: DBAdapter,
  service: RegistroService,
  owner: string,
  options: { seed: number; students: number; code?: string },
) {
  const random = seeded(options.seed);
  const code = options.code ?? `R${options.seed}`;
  await service.bootstrap(owner);
  const base = plan();
  for (const [period, [startDate, endDate]] of Object.entries(PERIODS)) {
    const config = {
      ...base,
      period,
      startDate,
      endDate,
      status: random.chance(0.7) ? 'confirmed' : 'provisional',
      categories: base.categories.map((category) =>
        category.key === 'participation' && random.chance(0.6)
          ? { ...category, dailyWeights: { participation: 50, behavior: 30, discipline: 20 } }
          : category,
      ),
    };
    await db.query(
      `INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config`,
      [owner, period, JSON.stringify(config), period === base.period],
    );
  }
  const course = await service.createCourse(owner, {
    code,
    name: `Curso ${code}`,
    educationLevel: random.pick(['secundaria_c2_academica', 'primaria_c2', 'secundaria_c1']),
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    startDate: PERIODS.P2[0],
    endDate: PERIODS.P2[1],
  });
  const students = await service.importRoster(
    owner,
    course.id,
    Array.from({ length: options.students }, (_, index) => ({
      externalId: `${code}-${index + 1}`,
      number: index + 1,
      name: `Estudiante ${code} ${index + 1}`,
    })),
  );
  const competencies = (
    await db.query<{ id: string }>(
      'SELECT id FROM specific_competencies WHERE owner_id=$1 AND course_id=$2 ORDER BY position',
      [owner, course.id],
    )
  ).rows.map((row) => row.id);

  for (const period of Object.keys(PERIODS) as Period[]) {
    // Clases con toda clase de marcas, incluidas las que quedaron en blanco y los retiros.
    for (let n = 0; n < 9; n++) {
      const session = randomUUID();
      const date = dayIn(period, n * 6 + random.int(0, 3));
      const block = random.int(1, 2);
      const inserted = await db.query(
        `INSERT INTO class_sessions(id,owner_id,course_id,session_date,block,skipped_dimensions)
         VALUES($1,$2,$3,$4,$5,$6::text[]) ON CONFLICT DO NOTHING RETURNING id`,
        [
          session,
          owner,
          course.id,
          date,
          block,
          random.chance(0.2) ? [random.pick(['participation', 'behavior', 'discipline'])] : [],
        ],
      );
      if (!inserted.rows.length) continue;
      if (random.chance(0.8))
        await db.query(
          'INSERT INTO scheduled_sessions(owner_id,course_id,session_date,block) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [owner, course.id, date, block],
        );
      if (random.chance(0.1)) continue;
      for (const student of students) {
        if (random.chance(0.05)) continue;
        const status = random.pick(['P', 'P', 'P', 'P', 'P', 'A', 'T', 'T', 'E', null]);
        const value = () => (random.chance(0.25) ? null : random.int(0, 20) / 2);
        await db.query(
          `INSERT INTO attendance(owner_id,course_id,session_id,student_id,status,behavior,participation,discipline,comment,daily_assessment_required)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            owner,
            course.id,
            session,
            student.id,
            student.number % 7 === 0 && period === 'P3' && n === 4 ? 'R' : status,
            value(),
            value(),
            value(),
            random.chance(0.1) ? 'Llegó sin el cuaderno' : '',
            random.chance(0.3),
          ],
        );
      }
      if (random.chance(0.6))
        await activity(period, 'notebook', date, block, 2, random.chance(0.3));
    }
    for (const category of ['exam', 'exam', 'sequence', 'homework', 'participation', 'extra'])
      await activity(
        period,
        category,
        dayIn(period, random.int(0, 50)),
        random.int(1, 2),
        random.pick([5, 10, 15, 20, 35]),
        random.chance(0.15),
      );
    if (random.chance(0.5))
      await db.query(
        'INSERT INTO daily_assessment_windows(owner_id,course_id,period,date_from,date_to) VALUES($1,$2,$3,$4,$5)',
        [owner, course.id, period, dayIn(period, 5), random.chance(0.5) ? dayIn(period, 40) : null],
      );
  }

  async function activity(
    period: Period,
    category: string,
    date: string,
    block: number,
    maxPoints: number,
    quickCapture: boolean,
  ) {
    const id = randomUUID();
    const byRubric = category === 'sequence' || random.chance(0.25);
    const rubric = byRubric
      ? Array.from({ length: random.int(1, 3) }, (_, index) => ({
          id: `c${index + 1}`,
          label: `Criterio ${index + 1}`,
          competency: random.pick(COMPETENCIES) || undefined,
          weight: random.pick([1, 1, 2]),
          levels: [0, 1, 2, 3].map((points) => ({ label: `Nivel ${points}`, points })),
        }))
      : [];
    await db.query(
      `INSERT INTO activities(id,owner_id,course_id,period,category,title,activity_date,block,max_points,scoring_mode,rubric,competency,specific_competency_id,active_for_grading,quick_capture)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15)`,
      [
        id,
        owner,
        course.id,
        period,
        category,
        `${category} ${id.slice(0, 6)}`,
        date,
        block,
        maxPoints,
        byRubric ? 'rubric' : 'points',
        JSON.stringify(rubric),
        random.pick(COMPETENCIES),
        competencies.length && random.chance(0.7) ? random.pick(competencies) : null,
        random.chance(0.92),
        quickCapture,
      ],
    );
    for (const [index, criterion] of rubric.entries())
      await db.query(
        `INSERT INTO activity_criteria(owner_id,activity_id,criterion_key,criterion_label,competency,weight,position,levels_snapshot)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [
          owner,
          id,
          criterion.id,
          criterion.label,
          criterion.competency ?? '',
          criterion.weight,
          index + 1,
          JSON.stringify(criterion.levels),
        ],
      );
    for (const student of students) {
      if (random.chance(0.12)) continue;
      const levels = Object.fromEntries(
        rubric.map((criterion) => [criterion.id, random.chance(0.1) ? null : random.int(0, 3)]),
      );
      await db.query(
        'INSERT INTO grades(owner_id,course_id,activity_id,student_id,score,criterion_levels,comment) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',
        [
          owner,
          course.id,
          id,
          student.id,
          random.chance(0.1) ? null : random.int(0, maxPoints * 4) / 4,
          byRubric ? JSON.stringify(levels) : null,
          random.chance(0.05) ? 'Entregó tarde' : '',
        ],
      );
    }
  }

  // Cuadro directo: exclusivo en P1 y repartido por categorías en P3.
  for (const [period, columns] of [
    ['P1', [60, 40].map((maxPoints) => ({ maxPoints, category: null }))],
    [
      'P3',
      [
        { maxPoints: 35, category: 'exam' },
        { maxPoints: 10, category: 'homework' },
        { maxPoints: 5, category: 'extra' },
      ],
    ],
  ] as const) {
    const saved = columns.map((column, index) => ({
      id: randomUUID(),
      label: `Columna ${index + 1}`,
      date: null,
      group: null,
      competency: column.category === 'exam' ? 'logico_matematica' : null,
      ...column,
    }));
    await db.query(
      `INSERT INTO period_score_plans(owner_id,period,enabled,columns) VALUES($1,$2,true,$3::jsonb)
       ON CONFLICT(owner_id,period) DO UPDATE SET columns=EXCLUDED.columns,enabled=true`,
      [owner, period, JSON.stringify(saved)],
    );
    for (const student of students)
      for (const column of saved)
        if (random.chance(0.85))
          await db.query(
            'INSERT INTO period_scores(owner_id,period,course_id,student_id,column_id,score) VALUES($1,$2,$3,$4,$5,$6)',
            [
              owner,
              period,
              course.id,
              student.id,
              column.id,
              random.chance(0.1) ? null : random.int(0, column.maxPoints * 2) / 2,
            ],
          );
  }

  // Cuatro partes de 25 puntos en P4, con dos renglones en la primera.
  const batch = randomUUID();
  await db.query(
    'INSERT INTO quick_grade_batches(id,owner_id,course_id,period) VALUES($1,$2,$3,$4)',
    [batch, owner, course.id, 'P4'],
  );
  for (const [index, part] of [1, 1, 2, 3, 4].entries()) {
    const column = randomUUID();
    await db.query(
      'INSERT INTO quick_grade_columns(id,owner_id,batch_id,label,max_points,position,part_number) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [column, owner, batch, `Parte ${part}`, part === 1 ? 12.5 : 25, index + 1, part],
    );
    await db.query(
      'INSERT INTO course_period_parts(owner_id,course_id,period,part_number,column_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
      [owner, course.id, 'P4', part, column],
    );
    for (const student of students)
      if (random.chance(0.9))
        await db.query(
          'INSERT INTO quick_grade_scores(owner_id,batch_id,column_id,course_id,student_id,score) VALUES($1,$2,$3,$4,$5,$6)',
          [owner, batch, column, course.id, student.id, random.int(0, part === 1 ? 12 : 25)],
        );
  }

  for (const student of students)
    if (random.chance(0.4))
      await service.saveStudentFollowup(owner, {
        courseId: course.id,
        studentId: student.id,
        period: random.pick(['P1', 'P2', 'P3', 'P4']),
        entryDate: '2026-11-18',
        kind: random.pick(['nota_docente', 'reunion_padres', 'acuerdo', 'plan_refuerzo']),
        visibility: random.pick(['docente', 'padres', 'direccion', 'todos']),
        title: 'Seguimiento',
        notes: 'Texto de prueba',
      });
  return { course, students };
}
