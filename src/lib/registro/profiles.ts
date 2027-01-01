/** Perfil del docente y perfil de evaluación, el de la cuenta y el de cada curso. */
import { randomUUID } from 'node:crypto';
import { yearForWorkspace } from '../school-years';
import { z } from 'zod';
import { readClosedRules } from '../closed-rules';
import type { DBAdapter } from '../db';
import { defaultProfileForLevel, educationLevelKeySchema } from '../minerd';
import { AppError, type TeacherProfile } from '../model';
import { round } from '../engine';
import { gradeSource, profileGrade } from '../profile-grade';
import { json, str } from '../values';
import type { EvaluationProfileConfig } from '../evaluation-profile';
import {
  SCORING_METHODS,
  defaultEvaluationProfile,
  evaluationProfileConfigSchema,
  classifyPreset,
  type EvaluationProfile,
} from '../evaluation-profile';
import { defaultTeacherProfile, profileFields } from '../teacher-config';
import { parse, uid } from './shared';
import type { RegistroService } from '../service';

const teacherProfileSchema = z.object({
  revision: z.number().int().min(0),
  profile: z.object({
    fullName: z.string().trim().min(1, 'Escribe el nombre que aparecerá en los informes.').max(160),
    schoolName: z.string().trim().max(180),
    subject: z.string().trim().max(120),
    educationLevel: z.string().trim().max(120),
    regional: z.string().trim().max(60).optional().default(''),
    district: z.string().trim().max(60).optional().default(''),
    schoolCode: z.string().trim().max(60).optional().default(''),
    shift: z.string().trim().max(60).optional().default(''),
  }),
});
const evaluationProfileSaveSchema = z.object({
  version: z.number().int().min(0),
  config: evaluationProfileConfigSchema,
});

export async function teacherProfile(
  service: RegistroService,
  ownerId: string,
  tx: DBAdapter = service.db,
): Promise<TeacherProfile> {
  await service.ensureOwner(ownerId);
  const row = (
    await tx.query(
      'SELECT revision,full_name,school_name,subject,education_level,regional,district,school_code,shift,updated_at::text AS updated_at FROM teacher_profiles WHERE owner_id=$1',
      [ownerId],
    )
  ).rows[0];
  if (!row) return { ...defaultTeacherProfile(), schoolYear: yearForWorkspace(ownerId) };
  return {
    fullName: str(row.full_name),
    schoolName: str(row.school_name),
    subject: str(row.subject),
    educationLevel: str(row.education_level),
    regional: str(row.regional),
    district: str(row.district),
    schoolCode: str(row.school_code),
    shift: str(row.shift),
    schoolYear: yearForWorkspace(ownerId),
    revision: Number(row.revision),
    updatedAt: str(row.updated_at) || null,
  };
}

export async function saveTeacherProfile(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<TeacherProfile> {
  const value = parse(teacherProfileSchema, input);
  await service.ensureOwner(ownerId);
  const fields = profileFields(value.profile);
  await service.db.transaction(async (tx) => {
    const existing = (
      await tx.query(
        'SELECT revision,full_name,school_name,subject,education_level,regional,district,school_code,shift FROM teacher_profiles WHERE owner_id=$1 FOR UPDATE',
        [ownerId],
      )
    ).rows[0];
    const currentRevision = existing ? Number(existing.revision) : 0;
    if (currentRevision !== value.revision)
      throw new AppError(
        409,
        'Los datos del docente cambiaron en otra sesión. Recarga antes de guardar.',
        'STALE_REVISION',
      );
    const before = existing
      ? {
          fullName: str(existing.full_name),
          schoolName: str(existing.school_name),
          subject: str(existing.subject),
          educationLevel: str(existing.education_level),
          regional: str(existing.regional),
          district: str(existing.district),
          schoolCode: str(existing.school_code),
          shift: str(existing.shift),
        }
      : null;
    const revision = currentRevision + 1;
    await tx.query(
      'INSERT INTO teacher_profiles(owner_id,revision,full_name,school_name,subject,education_level,regional,district,school_code,shift,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()) ON CONFLICT(owner_id) DO UPDATE SET revision=EXCLUDED.revision,full_name=EXCLUDED.full_name,school_name=EXCLUDED.school_name,subject=EXCLUDED.subject,education_level=EXCLUDED.education_level,regional=EXCLUDED.regional,district=EXCLUDED.district,school_code=EXCLUDED.school_code,shift=EXCLUDED.shift,updated_at=now()',
      [
        ownerId,
        revision,
        fields.fullName,
        fields.schoolName,
        fields.subject,
        fields.educationLevel,
        fields.regional,
        fields.district,
        fields.schoolCode,
        fields.shift,
      ],
    );
    await service.log(tx, ownerId, 'teacher-profile.saved', 'profile', before, {
      ...fields,
      schoolYear: yearForWorkspace(ownerId),
      revision,
    });
  });
  return service.teacherProfile(ownerId);
}

export async function evaluationProfile(
  service: RegistroService,
  ownerId: string,
  tx: DBAdapter = service.db,
): Promise<EvaluationProfile> {
  const row = (
    await tx.query(
      'SELECT version,config,created_at::text AS created_at FROM evaluation_profiles WHERE owner_id=$1 AND school_year=$2 ORDER BY version DESC LIMIT 1',
      [ownerId, yearForWorkspace(ownerId)],
    )
  ).rows[0];
  if (!row) return { ...defaultEvaluationProfile(), schoolYear: yearForWorkspace(ownerId) };
  const config = evaluationProfileConfigSchema.safeParse(json(row.config, null));
  if (!config.success)
    throw new AppError(
      500,
      'El perfil de evaluación guardado no es válido. Revísalo en Plan de evaluación.',
      'INVALID_PROFILE',
    );
  const stored = config.data;
  const migratedConfig =
    stored.preset === 'mixed' &&
    stored.grading.methods.length === 2 &&
    stored.grading.methods.includes('points') &&
    stored.grading.methods.includes('rubric')
      ? {
          ...stored,
          grading: { ...stored.grading, methods: [...SCORING_METHODS] },
        }
      : stored;
  return {
    schoolYear: yearForWorkspace(ownerId),
    version: Number(row.version),
    config: migratedConfig,
    updatedAt: str(row.created_at) || null,
  };
}

export async function courseEvaluationProfileConfig(
  service: RegistroService,
  ownerId: string,
  courseId: string,
  tx: DBAdapter = service.db,
): Promise<EvaluationProfileConfig> {
  const year = uid.safeParse(courseId).success
    ? (await readClosedRules(tx, ownerId, courseId)).get('ANUAL')
    : undefined;
  return year?.profile ?? (await service.resolveEvaluationProfile(ownerId, courseId, tx)).config;
}

/**
 * The rules that apply to a course: its own profile, else its MINERD level's default, else the
 * account profile. The screens follow the same order, so the server checks what the teacher sees.
 */
export async function resolveEvaluationProfile(
  service: RegistroService,
  ownerId: string,
  courseId: string | null,
  tx: DBAdapter = service.db,
): Promise<{ config: EvaluationProfileConfig; source: 'course' | 'account' }> {
  const row =
    courseId && uid.safeParse(courseId).success
      ? (
          await tx.query(
            'SELECT education_level,evaluation_profile FROM courses WHERE owner_id=$1 AND id=$2',
            [ownerId, courseId],
          )
        ).rows[0]
      : undefined;
  if (row) {
    const rawProfile = json(row.evaluation_profile, null);
    if (rawProfile) {
      const parsed = evaluationProfileConfigSchema.safeParse(rawProfile);
      if (parsed.success) return { config: parsed.data, source: 'course' };
    }
    const parsedLevel = educationLevelKeySchema.safeParse(row.education_level);
    if (parsedLevel.success)
      return { config: defaultProfileForLevel(parsedLevel.data), source: 'course' };
  }
  return { config: (await service.evaluationProfile(ownerId, tx)).config, source: 'account' };
}

export async function saveEvaluationProfile(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<EvaluationProfile> {
  const value = parse(evaluationProfileSaveSchema, input);
  await service.ensureOwner(ownerId);
  const config = classifyPreset(value.config);
  await service.db.transaction(async (tx) => {
    const current = await service.evaluationProfile(ownerId, tx);
    if (current.version !== value.version)
      throw new AppError(
        409,
        'El perfil de evaluación cambió en otra sesión. Recarga antes de guardarlo.',
        'STALE_REVISION',
      );
    const version = current.version + 1;
    try {
      await tx.query(
        'INSERT INTO evaluation_profiles(id,owner_id,school_year,version,config) VALUES($1,$2,$3,$4,$5::jsonb)',
        [randomUUID(), ownerId, yearForWorkspace(ownerId), version, JSON.stringify(config)],
      );
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: string }).code === '23505'
      )
        throw new AppError(
          409,
          'El perfil de evaluación cambió en otra sesión. Recarga antes de guardarlo.',
          'STALE_REVISION',
        );
      throw error;
    }
    await service.log(
      tx,
      ownerId,
      'evaluation-profile.saved',
      yearForWorkspace(ownerId),
      { version: current.version, config: current.config },
      { version, config },
    );
  });
  return service.evaluationProfile(ownerId);
}

/**
 * Compara el perfil de la cuenta con uno propuesto sobre el período actual, sin guardar nada. Solo
 * cuenta los cursos que lo siguen: los que tienen su propio nivel o perfil no cambian.
 */
export async function evaluationProfilePreview(
  service: RegistroService,
  ownerId: string,
  input: unknown,
) {
  const value = parse(z.object({ config: evaluationProfileConfigSchema }), input);
  await service.ensureOwner(ownerId);
  const proposed: EvaluationProfileConfig = classifyPreset(value.config);
  const period = (await service.currentPlan(ownerId)).period;
  const courses = (
    await service.db.query(
      'SELECT id,code FROM courses WHERE owner_id=$1 AND NOT archived ORDER BY code',
      [ownerId],
    )
  ).rows;
  const changes: {
    course: string;
    student: string;
    before: string;
    after: string;
    difference: number | null;
  }[] = [];
  let students = 0;
  for (const course of courses) {
    const { source } = await service.resolveEvaluationProfile(ownerId, str(course.id));
    if (source === 'course') continue;
    const courseCompetencies = await service.specificCompetencies(
      ownerId,
      service.db,
      str(course.id),
    );
    const active = (await service.roster(ownerId, str(course.id))).filter((item) => item.active);
    const reader = service.forStudents(active);
    for (const person of active) {
      const report = await reader.report(ownerId, str(course.id), person.id, period);
      students++;
      // Un período cerrado, las cuatro partes y el cuadro directo no dependen del perfil.
      const fixed = report.profileApplies !== undefined || gradeSource(report, true) !== 'profile';
      if (fixed) continue;
      const before = report.profileGrade!;
      const after = profileGrade(proposed, report, courseCompetencies);
      if (before.score === after.score && before.label === after.label) continue;
      changes.push({
        course: str(course.code),
        student: person.name,
        before: before.score === null ? 'Pendiente' : before.label,
        after: after.score === null ? 'Pendiente' : after.label,
        difference:
          before.score === null || after.score === null ? null : round(after.score - before.score),
      });
    }
  }
  changes.sort((a, b) => Math.abs(b.difference ?? 0) - Math.abs(a.difference ?? 0));
  return { period, students, changed: changes.length, largest: changes.slice(0, 8) };
}
