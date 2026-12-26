/** Lo que la aplicación necesita al abrir: cursos, matrícula, planes, actividades y perfil. */
import { closingIndex } from '../course-documents';
import { educationLevelKeySchema, schoolShiftKeySchema } from '../minerd';
import type { Bootstrap, Course, Student } from '../model';
import { plan } from '../engine';
import { json, str } from '../values';
import { evaluationProfileConfigSchema } from '../evaluation-profile';
import { activityFields, student, normalizedPlan } from './shared';
import type { RegistroService } from '../service';

export async function bootstrap(service: RegistroService, ownerId: string): Promise<Bootstrap> {
  await service.ensureOwner(ownerId);
  const [
    courseResult,
    studentsResult,
    current,
    plansResult,
    curriculumSequence,
    criteriaCatalog,
    activityResult,
    teacherProfile,
    activityDatesResult,
    closedDatesResult,
  ] = await Promise.all([
    service.db.query(
      'SELECT id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile,school_year,closed_periods,COALESCE(archived,false) AS archived,archived_at::text AS archived_at,created_at::date::text AS created_date FROM courses WHERE owner_id=$1 ORDER BY code',
      [ownerId],
    ),
    service.db.query(
      'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 ORDER BY course_id,number,id',
      [ownerId],
    ),
    service.currentPlan(ownerId),
    service.db.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 ORDER BY period', [
      ownerId,
    ]),
    service.curriculumSequence(ownerId),
    service.evaluationCriteria(ownerId),
    service.db.query(
      `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) ORDER BY period,activity_date,title,id`,
      [ownerId],
    ),
    service.teacherProfile(ownerId),
    service.db.query<{ course_id: string; last_session_date: string | null }>(
      `SELECT s.course_id, MAX(s.session_date)::text AS last_session_date
       FROM class_sessions s
       WHERE s.owner_id=$1 AND EXISTS (SELECT 1 FROM attendance a WHERE a.owner_id=s.owner_id AND a.session_id=s.id)
       GROUP BY s.course_id`,
      [ownerId],
    ),
    service.db.query<{ course_id: string; period: string; start_date: string; end_date: string }>(
      `SELECT course_id,period,config->>'startDate' AS start_date,config->>'endDate' AS end_date FROM (
         SELECT c.id AS course_id,e.period,coalesce(k.plan,e.config) AS config FROM courses c
         JOIN evaluation_plans e ON e.owner_id=c.owner_id AND e.period=ANY(c.closed_periods)
         LEFT JOIN course_closed_rules k ON k.owner_id=c.owner_id AND k.course_id=c.id AND k.period=e.period
         WHERE c.owner_id=$1) closed ORDER BY period`,
      [ownerId],
    ),
  ]);
  const todayIso = service.today();
  const lastSessionByCourse = new Map<string, string>();
  for (const r of activityDatesResult.rows) {
    if (r.last_session_date) lastSessionByCourse.set(str(r.course_id), str(r.last_session_date));
  }
  const studentsByCourse = new Map<string, Student[]>();
  for (const row of studentsResult.rows) {
    const item = student(row);
    const list = studentsByCourse.get(item.courseId) ?? [];
    list.push(item);
    studentsByCourse.set(item.courseId, list);
  }
  const allCourses: Course[] = courseResult.rows.map((row) => {
    const id = str(row.id);
    const parsedLevel = educationLevelKeySchema.safeParse(row.education_level);
    const parsedShift = schoolShiftKeySchema.safeParse(row.shift);
    const rawProfile = json(row.evaluation_profile, null);
    const parsedProfile = rawProfile ? evaluationProfileConfigSchema.safeParse(rawProfile) : null;
    const archived = Boolean(row.archived);
    const lastActivityDate = lastSessionByCourse.get(id) ?? (str(row.created_date) || null);
    let inactiveDays = 0;
    if (lastActivityDate) {
      const a = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);
      const b = Date.parse(`${lastActivityDate.slice(0, 10)}T00:00:00Z`);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        inactiveDays = Math.max(0, Math.floor((a - b) / 86400000));
      }
    }
    return {
      id,
      code: str(row.code),
      name: str(row.name),
      educationLevel: parsedLevel.success ? parsedLevel.data : null,
      gradeLevel: str(row.grade_level),
      section: str(row.section),
      subject: str(row.subject),
      shift: parsedShift.success ? parsedShift.data : null,
      evaluationProfile: parsedProfile?.success ? parsedProfile.data : null,
      schoolYear: str(row.school_year),
      closedPeriods: row.closed_periods as string[],
      closedRanges: closedDatesResult.rows
        .filter((range) => range.course_id === id)
        .map(({ period, start_date, end_date }) => ({
          period,
          startDate: start_date,
          endDate: end_date,
        })),
      archived,
      archivedAt: str(row.archived_at) || null,
      lastActivityDate,
      inactiveDays,
      isInactive: !archived && inactiveDays >= 20,
      students: studentsByCourse.get(id) ?? [],
    };
  });
  const courses = allCourses.filter((c) => !c.archived);
  const archivedCourses = allCourses.filter((c) => Boolean(c.archived));
  const plans = plansResult.rows.map((row) => normalizedPlan(json(row.config, plan())));
  const activities = await service.activitiesWithCriteria(ownerId, activityResult.rows);
  const evaluationProfile = await service.evaluationProfile(ownerId);
  const specificCompetencies = await service.specificCompetencies(ownerId);
  const closingArchives = await closingIndex(service.db, ownerId);
  return {
    courses,
    archivedCourses,
    closingArchives,
    activities,
    plan: current,
    plans,
    curriculumSequence,
    criteriaCatalog,
    evaluationProfile,
    teacherProfile,
    specificCompetencies,
    today: service.today(),
    demo: Boolean(service.options.demo),
    demoNote: service.options.demoNote,
    ownerId,
  };
}
