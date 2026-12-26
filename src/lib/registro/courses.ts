/** Cursos: crear, reciclar entre años y editar sus datos. */
import { randomUUID } from 'node:crypto';
import { yearForWorkspace } from '../school-years';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  defaultProfileForLevel,
  educationLevelKeySchema,
  getEducationLevelSpec,
  schoolShiftKeySchema,
  type EducationLevelKey,
  type SchoolShiftKey,
} from '../minerd';
import { AppError, type Course, type RecyclableCourse, type Student } from '../model';
import { requireDate } from '../engine';
import classCalendar from '../data/class-schedule-2026-27.json';
import { json, str } from '../values';
import type { EvaluationProfileConfig } from '../evaluation-profile';
import { evaluationProfileConfigSchema, classifyPreset } from '../evaluation-profile';
import { parse, student, uid } from './shared';
import type { RegistroService } from '../service';

const courseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(12)
    .regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(120),
  startDate: z.string(),
  endDate: z.string(),
  educationLevel: educationLevelKeySchema.nullable().optional(),
  gradeLevel: z.string().trim().max(40).optional().default(''),
  section: z.string().trim().max(20).optional().default(''),
  subject: z.string().trim().max(120).optional().default(''),
  shift: schoolShiftKeySchema.nullable().optional(),
  evaluationProfile: evaluationProfileConfigSchema.nullable().optional(),
  preloadCompetencies: z.boolean().optional(),
  copyRosterFromCourseId: uid.nullable().optional(),
  recycledStudents: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(160),
        externalId: z.string().trim().max(80).optional(),
      }),
    )
    .max(120)
    .optional(),
  weekly: z
    .array(
      z.object({
        weekday: z.number().int().min(1).max(7),
        blocks: z.array(z.number().int().min(1).max(12)).min(1).max(12),
      }),
    )
    .min(1)
    .max(7)
    .optional(),
  noClassDates: z.array(z.string()).max(100).default([]),
});
const courseUpdateSchema = z.object({
  courseId: uid,
  name: z.string().trim().min(1).max(120),
  educationLevel: educationLevelKeySchema.nullable().optional(),
  gradeLevel: z.string().trim().max(40).optional().default(''),
  section: z.string().trim().max(20).optional().default(''),
  subject: z.string().trim().max(120).optional().default(''),
  shift: schoolShiftKeySchema.nullable().optional(),
  evaluationProfile: evaluationProfileConfigSchema.nullable().optional(),
  preloadCompetencies: z.boolean().optional(),
});
const configureCourseSchema = z.object({
  courseId: uid,
  educationLevel: educationLevelKeySchema,
  gradeLevel: z.string().trim().min(1).max(40),
  section: z.string().trim().max(20).optional().default(''),
  subject: z.string().trim().max(120).optional().default(''),
  shift: schoolShiftKeySchema.nullable().optional(),
});

export async function listRecyclableCourses(
  service: RegistroService,
  accountOwnerId: string,
): Promise<RecyclableCourse[]> {
  const wsRows = (
    await service.db.query<{ owner_id: string }>(
      'SELECT owner_id FROM workspaces WHERE owner_id=$1 OR teacher_owner=$1 ORDER BY school_year DESC',
      [accountOwnerId],
    )
  ).rows;
  const ownerIds = Array.from(new Set([accountOwnerId, ...wsRows.map((r) => str(r.owner_id))]));
  if (!ownerIds.length) return [];
  const [courseRows, studentRows] = await Promise.all([
    service.db.query(
      'SELECT id,owner_id,code,name,education_level,grade_level,section,subject,shift,school_year,COALESCE(archived,false) AS archived FROM courses WHERE owner_id = ANY($1::text[]) ORDER BY school_year DESC, archived ASC, code ASC',
      [ownerIds],
    ),
    service.db.query(
      'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id = ANY($1::text[]) ORDER BY course_id,number,id',
      [ownerIds],
    ),
  ]);
  const byCourse = new Map<string, RecyclableCourse['students']>();
  for (const row of studentRows.rows) {
    const cid = str(row.course_id);
    const list = byCourse.get(cid) ?? [];
    list.push({
      id: str(row.id),
      externalId: str(row.external_id),
      number: Number(row.number),
      name: str(row.name),
      active: Boolean(row.active),
    });
    byCourse.set(cid, list);
  }
  return courseRows.rows.map((row) => {
    const cid = str(row.id);
    const parsedLevel = educationLevelKeySchema.safeParse(row.education_level);
    const parsedShift = schoolShiftKeySchema.safeParse(row.shift);
    return {
      id: cid,
      code: str(row.code),
      name: str(row.name),
      educationLevel: parsedLevel.success ? parsedLevel.data : null,
      gradeLevel: str(row.grade_level),
      section: str(row.section),
      subject: str(row.subject),
      shift: parsedShift.success ? parsedShift.data : null,
      schoolYear: str(row.school_year),
      archived: Boolean(row.archived),
      students: byCourse.get(cid) ?? [],
    };
  });
}

export async function createCourse(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<Course> {
  const value = parse(courseSchema, input);
  await service.ensureOwner(ownerId);
  const code = value.code.toLocaleUpperCase();
  requireDate(value.startDate);
  requireDate(value.endDate);
  if (value.endDate <= value.startDate || value.endDate > '2099-06-30')
    throw new AppError(
      400,
      'El rango del horario debe terminar después del inicio y no pasar del 30 de junio de 2099.',
    );
  const weekly = value.weekly ?? [];
  if (
    new Set(weekly.map((item) => item.weekday)).size !== weekly.length ||
    weekly.some((item) => new Set(item.blocks).size !== item.blocks.length)
  )
    throw new AppError(400, 'No repitas días ni bloques en el horario.');
  const noClassDates = new Set(value.noClassDates);
  for (const date of noClassDates) {
    requireDate(date);
    if (date < value.startDate || date > value.endDate)
      throw new AppError(400, 'Las fechas sin clase deben quedar dentro del horario.');
  }
  return service.db.transaction(async (tx) => {
    if (
      (
        await tx.query('SELECT 1 FROM courses WHERE owner_id=$1 AND upper(code)=upper($2)', [
          ownerId,
          code,
        ])
      ).rows.length
    )
      throw new AppError(409, 'Ya existe un curso con ese código.');
    const id = randomUUID();
    const educationLevel: EducationLevelKey | null = value.educationLevel ?? null;
    const shift: SchoolShiftKey | null = value.shift ?? null;
    const gradeLevel = value.gradeLevel.trim();
    const section = value.section.trim().toUpperCase();
    const subject = value.subject.trim();
    const courseProfile = value.evaluationProfile
      ? classifyPreset(value.evaluationProfile)
      : educationLevel
        ? defaultProfileForLevel(educationLevel)
        : null;
    await tx.query(
      'INSERT INTO courses(id,owner_id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',
      [
        id,
        ownerId,
        code,
        value.name.trim(),
        educationLevel,
        gradeLevel,
        section,
        subject,
        shift,
        courseProfile ? JSON.stringify(courseProfile) : null,
      ],
    );
    const levelSpec = getEducationLevelSpec(educationLevel);
    if (levelSpec && value.preloadCompetencies !== false) {
      for (let index = 0; index < levelSpec.defaultCompetencies.length; index++) {
        const item = levelSpec.defaultCompetencies[index]!;
        await tx.query(
          'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
          [randomUUID(), ownerId, id, index + 1, item.code, item.label],
        );
      }
    }
    const copiedStudents: Student[] = [];
    const studentsBefore = await service.activeStudentCount(ownerId, tx);
    if (value.copyRosterFromCourseId) {
      const sourceCourse = (
        await tx.query('SELECT id FROM courses WHERE owner_id=$1 AND id=$2', [
          ownerId,
          value.copyRosterFromCourseId,
        ])
      ).rows[0];
      if (!sourceCourse)
        throw new AppError(404, 'No se encontró el curso origen para copiar la lista.');
      const sourceStudents = (
        await tx.query(
          'SELECT external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
          [ownerId, value.copyRosterFromCourseId],
        )
      ).rows;
      for (const row of sourceStudents) {
        const studentId = randomUUID();
        const item: Student = {
          id: studentId,
          courseId: id,
          externalId: str(row.external_id),
          number: Number(row.number),
          name: str(row.name),
          active: Boolean(row.active),
        };
        copiedStudents.push(item);
      }
    } else if (value.recycledStudents?.length) {
      let num = 1;
      for (const recycled of value.recycledStudents) {
        const studentId = randomUUID();
        const extId = recycled.externalId?.trim() || `rec-${studentId.slice(0, 8)}`;
        const item: Student = {
          id: studentId,
          courseId: id,
          externalId: extId,
          number: num++,
          name: recycled.name.trim(),
          active: true,
        };
        copiedStudents.push(item);
      }
    }
    await service.insertStudents(tx, ownerId, id, copiedStudents);
    const hasLoadedCourseCalendar = classCalendar.sessions.some(
      (slot) =>
        slot.courseCode === code && slot.date >= value.startDate && slot.date <= value.endDate,
    );
    const loadedSlots = classCalendar.sessions.filter(
      (slot) =>
        slot.courseCode === code &&
        slot.date >= value.startDate &&
        slot.date <= value.endDate &&
        !noClassDates.has(slot.date),
    );
    const slots: { date: string; block: number }[] = loadedSlots.map((slot) => ({
      date: slot.date,
      block: slot.block,
    }));
    if (!hasLoadedCourseCalendar && weekly.length) {
      const weeklyMap = new Map(weekly.map((item) => [item.weekday, item.blocks]));
      const cursor = new Date(value.startDate + 'T12:00:00Z');
      const end = new Date(value.endDate + 'T12:00:00Z');
      for (; cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
        const weekday = cursor.getUTCDay() || 7;
        const blocks = weeklyMap.get(weekday);
        if (!blocks) continue;
        const date = cursor.toISOString().slice(0, 10);
        if (noClassDates.has(date)) continue;
        for (const block of blocks) slots.push({ date, block });
      }
    }
    if (slots.length > 7000)
      throw new AppError(
        400,
        'El horario es demasiado amplio. Reduce el rango o los bloques por semana.',
      );
    const params: unknown[] = [];
    const values = slots.map((slot, index) => {
      const start = index * 4 + 1;
      params.push(ownerId, id, slot.date, slot.block);
      return `($${start},$${start + 1},$${start + 2}::date,$${start + 3}::integer)`;
    });
    if (values.length)
      await tx.query(
        `INSERT INTO scheduled_sessions(owner_id,course_id,session_date,block) VALUES ${values.join(',')} ON CONFLICT DO NOTHING`,
        params,
      );
    const after: Course = {
      id,
      schoolYear: yearForWorkspace(ownerId),
      code,
      name: value.name.trim(),
      educationLevel,
      gradeLevel,
      section,
      subject,
      shift,
      evaluationProfile: courseProfile,
      students: copiedStudents,
    };
    await service.assertStudentLimit(ownerId, tx, studentsBefore);
    await service.log(tx, ownerId, 'course.created', id, null, {
      ...after,
      startDate: value.startDate,
      endDate: value.endDate,
      calendarSource: hasLoadedCourseCalendar
        ? 'preloaded_daily_calendar'
        : weekly.length
          ? 'manual_weekly'
          : 'none',
      noClassDates: [...noClassDates],
      scheduledSlots: slots.length,
      copiedRosterFrom: value.copyRosterFromCourseId ?? null,
    });
    return after;
  });
}

export async function updateCourse(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<Course> {
  const value = parse(courseUpdateSchema, input);
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    const existing = (
      await tx.query(
        'SELECT id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile FROM courses WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [ownerId, value.courseId],
      )
    ).rows[0];
    if (!existing) throw new AppError(404, 'No se encontró el curso.');
    await service.assertCourseEditable(tx, ownerId, value.courseId);
    const educationLevel: EducationLevelKey | null = value.educationLevel ?? null;
    const shift: SchoolShiftKey | null = value.shift ?? null;
    const gradeLevel = value.gradeLevel.trim();
    const section = value.section.trim().toUpperCase();
    const subject = value.subject.trim();
    const courseProfile = value.evaluationProfile
      ? classifyPreset(value.evaluationProfile)
      : educationLevel
        ? defaultProfileForLevel(educationLevel)
        : null;
    await tx.query(
      'UPDATE courses SET name=$3,education_level=$4,grade_level=$5,section=$6,subject=$7,shift=$8,evaluation_profile=$9::jsonb WHERE owner_id=$1 AND id=$2',
      [
        ownerId,
        value.courseId,
        value.name.trim(),
        educationLevel,
        gradeLevel,
        section,
        subject,
        shift,
        courseProfile ? JSON.stringify(courseProfile) : null,
      ],
    );
    const levelSpec = getEducationLevelSpec(educationLevel);
    if (levelSpec && value.preloadCompetencies) {
      const currentCompetencies = (
        await tx.query(
          'SELECT 1 FROM specific_competencies WHERE owner_id=$1 AND course_id=$2 LIMIT 1',
          [ownerId, value.courseId],
        )
      ).rows;
      if (!currentCompetencies.length) {
        for (let index = 0; index < levelSpec.defaultCompetencies.length; index++) {
          const item = levelSpec.defaultCompetencies[index]!;
          await tx.query(
            'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
            [randomUUID(), ownerId, value.courseId, index + 1, item.code, item.label],
          );
        }
      }
    }
    const students = (
      await tx.query(
        'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
        [ownerId, value.courseId],
      )
    ).rows.map(student);
    const after: Course = {
      id: str(existing.id),
      code: str(existing.code),
      name: value.name.trim(),
      educationLevel,
      gradeLevel,
      section,
      subject,
      shift,
      evaluationProfile: courseProfile,
      students,
    };
    await service.log(
      tx,
      ownerId,
      'course.updated',
      value.courseId,
      {
        name: str(existing.name),
        educationLevel: existing.education_level,
        gradeLevel: str(existing.grade_level),
        section: str(existing.section),
        subject: str(existing.subject),
        shift: existing.shift,
      },
      {
        name: after.name,
        educationLevel: after.educationLevel,
        gradeLevel: after.gradeLevel,
        section: after.section,
        subject: after.subject,
        shift: after.shift,
      },
    );
    return after;
  });
}

export async function configureCourse(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<Course> {
  const value = parse(configureCourseSchema, input);
  await service.ensureOwner(ownerId);
  const spec = getEducationLevelSpec(value.educationLevel);
  if (!spec?.grades.includes(value.gradeLevel))
    throw new AppError(
      400,
      'El grado seleccionado no pertenece al nivel educativo del curso.',
      'INVALID_COURSE_GRADE',
    );
  return service.db.transaction(async (tx) => {
    const existing = (
      await tx.query(
        'SELECT id,code,name,education_level,grade_level,section,subject,shift,evaluation_profile FROM courses WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [ownerId, value.courseId],
      )
    ).rows[0];
    if (!existing) throw new AppError(404, 'No se encontró el curso.');
    await service.assertCourseEditable(tx, ownerId, value.courseId);
    const section = value.section.trim().toUpperCase();
    const subject = value.subject.trim();
    const shift: SchoolShiftKey | null = value.shift ?? null;
    // A course whose rules are still its level's defaults takes the new level's rules;
    // rules the teacher customized stay as they are.
    const storedProfile = json<EvaluationProfileConfig | null>(existing.evaluation_profile, null);
    const levelChanged = existing.education_level !== value.educationLevel;
    const previousLevel = educationLevelKeySchema.safeParse(existing.education_level);
    const followsLevel =
      !storedProfile ||
      (previousLevel.success &&
        isDeepStrictEqual(
          JSON.parse(JSON.stringify(classifyPreset(storedProfile))),
          JSON.parse(JSON.stringify(classifyPreset(defaultProfileForLevel(previousLevel.data)))),
        ));
    const evaluationProfile =
      levelChanged && followsLevel ? defaultProfileForLevel(value.educationLevel) : storedProfile;
    await tx.query(
      'UPDATE courses SET education_level=$3,grade_level=$4,section=$5,subject=$6,shift=$7,evaluation_profile=$8::jsonb WHERE owner_id=$1 AND id=$2',
      [
        ownerId,
        value.courseId,
        value.educationLevel,
        value.gradeLevel,
        section,
        subject,
        shift,
        evaluationProfile ? JSON.stringify(evaluationProfile) : null,
      ],
    );
    if (levelChanged) {
      const hasCompetencies = (
        await tx.query(
          'SELECT 1 FROM specific_competencies WHERE owner_id=$1 AND course_id=$2 LIMIT 1',
          [ownerId, value.courseId],
        )
      ).rows.length;
      if (!hasCompetencies)
        for (const [index, item] of spec.defaultCompetencies.entries())
          await tx.query(
            'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
            [randomUUID(), ownerId, value.courseId, index + 1, item.code, item.label],
          );
    }
    const students = (
      await tx.query(
        'SELECT id,course_id,external_id,number,name,active FROM students WHERE owner_id=$1 AND course_id=$2 ORDER BY number,id',
        [ownerId, value.courseId],
      )
    ).rows.map(student);
    const after: Course = {
      id: str(existing.id),
      code: str(existing.code),
      name: str(existing.name),
      educationLevel: value.educationLevel,
      gradeLevel: value.gradeLevel,
      section,
      subject,
      shift,
      evaluationProfile,
      students,
    };
    await service.log(
      tx,
      ownerId,
      'course.academic-configuration-updated',
      value.courseId,
      {
        educationLevel: existing.education_level,
        gradeLevel: str(existing.grade_level),
        section: str(existing.section),
        subject: str(existing.subject),
        shift: existing.shift,
        ...(evaluationProfile !== storedProfile ? { evaluationProfile: storedProfile } : {}),
      },
      {
        educationLevel: after.educationLevel,
        gradeLevel: after.gradeLevel,
        section: after.section,
        subject: after.subject,
        shift: after.shift,
        ...(evaluationProfile !== storedProfile ? { evaluationProfile } : {}),
      },
    );
    return after;
  });
}
