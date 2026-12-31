import { randomUUID } from 'node:crypto';
import type { DBAdapter } from '../../src/lib/db';
import type { EducationLevelKey } from '../../src/lib/minerd';
import { RECOVERY_PERIODS } from '../../src/lib/recovery';
import type { RegistroService } from '../../src/lib/service';

const RANGES = {
  P1: ['2026-10-01', '2026-12-18'],
  P2: ['2027-01-08', '2027-03-05'],
  P3: ['2027-03-08', '2027-04-30'],
  P4: ['2027-05-03', '2027-06-11'],
} as const;

/**
 * Un curso con una evaluación de 100 puntos por competencia en cada período, todas con la misma nota:
 * la del período es exactamente la pedida y no queda provisional. `null` deja sin calificar.
 */
export async function yearCourse(
  db: DBAdapter,
  service: RegistroService,
  owner: string,
  {
    level = 'secundaria_c2_academica',
    gradeLevel = '5.º',
    subject = 'Ciencias Sociales',
    code = 'ANIO',
    grades,
  }: {
    level?: EducationLevelKey;
    gradeLevel?: string;
    subject?: string;
    code?: string;
    grades: Record<string, (number | null)[]>;
  },
) {
  const { plan } = await service.bootstrap(owner);
  for (const [period, [startDate, endDate]] of Object.entries(RANGES))
    await db.query(
      `INSERT INTO evaluation_plans(owner_id,period,config,active) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT(owner_id,period) DO UPDATE SET config=EXCLUDED.config`,
      [
        owner,
        period,
        JSON.stringify({ ...plan, period, startDate, endDate, sequence: undefined }),
        period === plan.period,
      ],
    );
  const course = await service.createCourse(owner, {
    code,
    name: `${gradeLevel} de prueba`,
    educationLevel: level,
    gradeLevel,
    section: 'A',
    subject,
    startDate: plan.startDate,
    endDate: plan.endDate,
  });
  const names = Object.keys(grades);
  await service.importRoster(
    owner,
    course.id,
    names.map((name, index) => ({ externalId: `${code}-${index + 1}`, number: index + 1, name })),
  );
  const { courses, specificCompetencies } = await service.bootstrap(owner);
  const { students } = courses.find((item) => item.id === course.id)!;
  const competencies = specificCompetencies.filter((item) => item.courseId === course.id);
  for (const [index, period] of RECOVERY_PERIODS.entries())
    for (const competency of competencies) {
      const activity = await service.createActivity(owner, {
        requestId: randomUUID(),
        courseId: course.id,
        period,
        category: 'exam',
        title: `${competency.code} de ${period}`,
        date: RANGES[period][0],
        maxPoints: 100,
        scoringMode: 'points',
        activeForGrading: true,
      });
      await service.assignSpecificCompetency(owner, {
        activityId: activity.id,
        specificCompetencyId: competency.id,
      });
      const { rows } = await db.query<{ revision: number }>(
        'SELECT revision FROM activities WHERE id=$1',
        [activity.id],
      );
      await service.saveGrades(owner, {
        requestId: randomUUID(),
        activityId: activity.id,
        revision: Number(rows[0]!.revision),
        rows: students.map((student) => ({
          studentId: student.id,
          score: grades[student.name]![index]!,
        })),
      });
    }
  return {
    id: course.id,
    student: (name: string) => students.find((student) => student.name === name)!.id,
  };
}
