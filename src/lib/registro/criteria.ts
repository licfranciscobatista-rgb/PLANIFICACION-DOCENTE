/** Criterios de evaluación y competencias específicas. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from '../db';
import {
  type Activity,
  AppError,
  type CompetencyKey,
  type EvaluationCriterion,
  type RubricCriterion,
} from '../model';
import { json, str, type Row } from '../values';
import type { SpecificCompetency } from '../model';
import { activity, parse, uid, activityFields } from './shared';
import type { RegistroService } from '../service';

const specificCompetenciesSaveSchema = z.object({
  courseId: z.string().uuid(),
  items: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        code: z
          .string()
          .trim()
          .min(1, 'Escribe el código de cada competencia (por ejemplo, CE1).')
          .max(20),
        label: z
          .string()
          .trim()
          .min(1, 'Escribe la descripción de cada competencia específica.')
          .max(2000),
      }),
    )
    .max(12, 'Un curso puede tener hasta 12 competencias específicas.'),
});
const specificCompetencyAssignSchema = z.object({
  activityId: z.string().uuid(),
  specificCompetencyId: z.string().uuid().nullable(),
});
const criterionSchema = z.object({
  id: uid.optional(),
  label: z.string().trim().min(1).max(200),
  levels: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        points: z.number().finite(),
        description: z.string().max(1000),
      }),
    )
    .length(4),
});
const criterionImportSchema = z.object({
  criteria: z
    .array(criterionSchema.omit({ id: true }))
    .min(1)
    .max(50),
});

export async function evaluationCriteria(
  service: RegistroService,
  ownerId: string,
  tx: DBAdapter = service.db,
  activeOnly = true,
): Promise<EvaluationCriterion[]> {
  const [criteriaResult, valuesResult] = await Promise.all([
    tx.query(
      `SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 ${activeOnly ? 'AND active=true' : ''} ORDER BY label,id`,
      [ownerId],
    ),
    tx.query(
      'SELECT criterion_id,level_label,points,descriptor FROM evaluation_criterion_values WHERE owner_id=$1 ORDER BY criterion_id,level_position',
      [ownerId],
    ),
  ]);
  const criteria = criteriaResult.rows;
  if (!criteria.length) return [];
  const rows = valuesResult.rows;
  const values = new Map<string, EvaluationCriterion['levels']>();
  for (const row of rows) {
    const id = str(row.criterion_id);
    const list = values.get(id) ?? [];
    list.push({
      label: str(row.level_label),
      points: Number(row.points),
      description: str(row.descriptor),
    });
    values.set(id, list);
  }
  return criteria.map((row) => ({
    id: str(row.id),
    label: str(row.label),
    levels: values.get(str(row.id)) ?? json(row.levels, []),
    active: Boolean(row.active),
  }));
}

export async function persistActivityCriteria(
  service: RegistroService,
  ownerId: string,
  activityId: string,
  rubric: RubricCriterion[],
  tx: DBAdapter,
): Promise<void> {
  await tx.query('DELETE FROM activity_criteria WHERE owner_id=$1 AND activity_id=$2', [
    ownerId,
    activityId,
  ]);
  if (!rubric.length) return;
  const catalogIds = new Set(
    (await tx.query('SELECT id FROM evaluation_criteria WHERE owner_id=$1', [ownerId])).rows.map(
      (row) => str(row.id),
    ),
  );
  for (const [index, item] of rubric.entries())
    await tx.query(
      'INSERT INTO activity_criteria(owner_id,activity_id,criterion_key,catalog_criterion_id,criterion_label,indicator_id,competency,weight,position,levels_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',
      [
        ownerId,
        activityId,
        item.id,
        catalogIds.has(item.id) ? item.id : null,
        item.label,
        item.indicatorId ?? '',
        item.competency ?? '',
        item.weight ?? 1,
        index + 1,
        JSON.stringify(item.levels),
      ],
    );
}

export async function activityWithCriteria(
  service: RegistroService,
  ownerId: string,
  row: Row,
  tx: DBAdapter = service.db,
): Promise<Activity> {
  const base = activity(row);
  const assignments = (
    await tx.query(
      'SELECT criterion_key,criterion_label,indicator_id,competency,weight,levels_snapshot FROM activity_criteria WHERE owner_id=$1 AND activity_id=$2 ORDER BY position',
      [ownerId, base.id],
    )
  ).rows;
  if (!assignments.length) return base;
  if (assignments.length !== base.rubric.length)
    throw new AppError(
      500,
      'Los criterios relacionados con la actividad no coinciden con su comprobante de valoración.',
      'ACTIVITY_CRITERIA_MISMATCH',
    );
  const rubric: RubricCriterion[] = assignments.map((item) => {
    const indicatorId = str(item.indicator_id);
    const indicator =
      base.indicatorPoints.find((point) => point.indicatorId === indicatorId)?.label ?? '';
    return {
      id: str(item.criterion_key),
      label: str(item.criterion_label),
      indicatorId,
      indicator,
      competency: str(item.competency) as CompetencyKey,
      weight: Number(item.weight),
      levels: json(item.levels_snapshot, []),
    };
  });
  return { ...base, rubric };
}

export async function activitiesWithCriteria(
  service: RegistroService,
  ownerId: string,
  rows: Row[],
): Promise<Activity[]> {
  const activities = rows.map(activity);
  if (!activities.length) return [];
  const assignments = (
    await service.db.query(
      'SELECT activity_id,criterion_key,criterion_label,indicator_id,competency,weight,position,levels_snapshot FROM activity_criteria WHERE owner_id=$1 AND activity_id=ANY($2::uuid[]) ORDER BY activity_id,position',
      [ownerId, activities.map((item) => item.id)],
    )
  ).rows;
  const byActivity = new Map<string, Row[]>();
  for (const assignment of assignments) {
    const id = str(assignment.activity_id);
    const list = byActivity.get(id) ?? [];
    list.push(assignment);
    byActivity.set(id, list);
  }
  return activities.map((base) => {
    const related = byActivity.get(base.id) ?? [];
    if (!related.length) return base;
    if (related.length !== base.rubric.length)
      throw new AppError(
        500,
        'Los criterios relacionados con la actividad no coinciden con su comprobante de valoración.',
        'ACTIVITY_CRITERIA_MISMATCH',
      );
    const rubric: RubricCriterion[] = related.map((item) => {
      const indicatorId = str(item.indicator_id);
      const indicator =
        base.indicatorPoints.find((point) => point.indicatorId === indicatorId)?.label ?? '';
      return {
        id: str(item.criterion_key),
        label: str(item.criterion_label),
        indicatorId,
        indicator,
        competency: str(item.competency) as CompetencyKey,
        weight: Number(item.weight),
        levels: json(item.levels_snapshot, []),
      };
    });
    return { ...base, rubric };
  });
}

export async function saveEvaluationCriterion(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<EvaluationCriterion> {
  const value = parse(criterionSchema, input);
  await service.ensureOwner(ownerId);
  const labels = value.levels.map((level) => level.label.trim().toLocaleLowerCase());
  const points = value.levels.map((level) => level.points);
  if (
    new Set(labels).size !== 4 ||
    labels.some(
      (label, index) => label !== ['insuficiente', 'suficiente', 'bueno', 'excelente'][index],
    ) ||
    points.some((point, index) => index > 0 && point <= points[index - 1]!)
  )
    throw new AppError(
      400,
      'Usa los cuatro niveles del Excel en su orden y con valores crecientes; el valor sugerido es Insuficiente 1, Suficiente 2, Bueno 3 y Excelente 4, como en el Excel.',
    );
  const levels = value.levels.map((level, index) => ({
    ...level,
    label: ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'][index],
    description: level.description.trim(),
  }));
  const id = value.id ?? randomUUID();
  return service.db.transaction(async (tx) => {
    const existing = (
      await tx.query(
        'SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 AND id=$2',
        [ownerId, id],
      )
    ).rows[0];
    if (value.id && !existing)
      throw new AppError(404, 'El criterio no pertenece a este registro.', 'NOT_FOUND');
    if (
      (
        await tx.query(
          'SELECT id FROM evaluation_criteria WHERE owner_id=$1 AND lower(label)=lower($2) AND id<>$3',
          [ownerId, value.label.trim(), id],
        )
      ).rows.length
    )
      throw new AppError(409, 'Ya existe un criterio con ese nombre.');
    const before = existing
      ? {
          id: str(existing.id),
          label: str(existing.label),
          levels: json(existing.levels, []),
          active: Boolean(existing.active),
        }
      : null;
    await tx.query(
      'INSERT INTO evaluation_criteria(id,owner_id,label,levels,active) VALUES($1,$2,$3,$4::jsonb,true) ON CONFLICT(id) DO UPDATE SET label=EXCLUDED.label,levels=EXCLUDED.levels,active=true,updated_at=now() WHERE evaluation_criteria.owner_id=EXCLUDED.owner_id',
      [id, ownerId, value.label.trim(), JSON.stringify(levels)],
    );
    await tx.query(
      'DELETE FROM evaluation_criterion_values WHERE owner_id=$1 AND criterion_id=$2',
      [ownerId, id],
    );
    for (const [index, level] of levels.entries())
      await tx.query(
        'INSERT INTO evaluation_criterion_values(owner_id,criterion_id,level_position,level_label,points,descriptor) VALUES($1,$2,$3,$4,$5,$6)',
        [ownerId, id, index + 1, level.label, level.points, level.description],
      );
    const after = { id, label: value.label.trim(), levels, active: true };
    await service.log(
      tx,
      ownerId,
      existing ? 'criterion.updated' : 'criterion.created',
      id,
      before,
      after,
    );
    return after;
  });
}

export async function importEvaluationCriteria(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<{ criteria: EvaluationCriterion[]; imported: number; unchanged: number }> {
  const value = parse(criterionImportSchema, input);
  await service.ensureOwner(ownerId);
  const expectedLabels = ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'];
  const seen = new Set<string>();
  const criteria = value.criteria.map((item) => {
    const key = item.label.trim().toLocaleLowerCase();
    if (seen.has(key)) throw new AppError(400, `El libro repite el criterio “${item.label}”.`);
    seen.add(key);
    const points = item.levels.map((level) => level.points);
    if (
      item.levels.some(
        (level, index) => level.label.trim() !== expectedLabels[index] || !level.description.trim(),
      ) ||
      points[0] !== 1 ||
      points.some((point, index) => index > 0 && point <= points[index - 1]!)
    )
      throw new AppError(
        400,
        `El criterio “${item.label}” debe tener cuatro descriptores completos en el orden Insuficiente, Suficiente, Bueno y Excelente; Insuficiente vale 1 y los demás valores deben crecer.`,
      );
    return {
      label: item.label.trim(),
      levels: item.levels.map((level, index) => ({
        label: expectedLabels[index],
        points: level.points,
        description: level.description.trim(),
      })),
    };
  });
  return service.db.transaction(async (tx) => {
    const prepared: {
      criterion: EvaluationCriterion;
      existing: boolean;
      migrateLegacyDefaults: boolean;
      before: unknown;
    }[] = [];
    for (const item of criteria) {
      const result = await tx.query(
        'SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 AND lower(label)=lower($2)',
        [ownerId, item.label],
      );
      const old = result.rows[0];
      if (old) {
        const existingLevels = json<RubricCriterion['levels']>(old.levels, []);
        const same =
          str(old.label) === item.label &&
          JSON.stringify(existingLevels) === JSON.stringify(item.levels);
        const legacyDefault =
          existingLevels.length === 4 &&
          existingLevels.every(
            (level, index) =>
              level.label === item.levels[index]?.label &&
              level.points === index &&
              level.description === item.levels[index]?.description,
          );
        if ((!same && !legacyDefault) || !old.active)
          throw new AppError(
            409,
            `Ya existe “${item.label}” con otro contenido o retirado. Revísalo antes de importar; no se hicieron cambios.`,
          );
        prepared.push({
          criterion: {
            id: str(old.id),
            label: str(old.label),
            levels: same ? existingLevels : item.levels,
            active: true,
          },
          existing: true,
          migrateLegacyDefaults: !same && legacyDefault,
          before: same ? null : existingLevels,
        });
      } else {
        prepared.push({
          criterion: { id: randomUUID(), ...item, active: true },
          existing: false,
          migrateLegacyDefaults: false,
          before: null,
        });
      }
    }
    for (const item of prepared) {
      if (item.existing && !item.migrateLegacyDefaults) continue;
      if (item.migrateLegacyDefaults) {
        await tx.query(
          'UPDATE evaluation_criteria SET levels=$3::jsonb,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [ownerId, item.criterion.id, JSON.stringify(item.criterion.levels)],
        );
        await tx.query(
          'DELETE FROM evaluation_criterion_values WHERE owner_id=$1 AND criterion_id=$2',
          [ownerId, item.criterion.id],
        );
      }
      if (!item.existing)
        await tx.query(
          'INSERT INTO evaluation_criteria(id,owner_id,label,levels,active) VALUES($1,$2,$3,$4::jsonb,true)',
          [item.criterion.id, ownerId, item.criterion.label, JSON.stringify(item.criterion.levels)],
        );
      for (const [index, level] of item.criterion.levels.entries())
        await tx.query(
          'INSERT INTO evaluation_criterion_values(owner_id,criterion_id,level_position,level_label,points,descriptor) VALUES($1,$2,$3,$4,$5,$6)',
          [
            ownerId,
            item.criterion.id,
            index + 1,
            level.label,
            level.points,
            level.description ?? '',
          ],
        );
      await service.log(
        tx,
        ownerId,
        item.migrateLegacyDefaults ? 'criterion.imported-defaults.updated' : 'criterion.imported',
        item.criterion.id,
        item.before,
        item.criterion,
      );
    }
    return {
      criteria: prepared.map((item) => item.criterion),
      imported: prepared.filter((item) => !item.existing || item.migrateLegacyDefaults).length,
      unchanged: prepared.filter((item) => item.existing && !item.migrateLegacyDefaults).length,
    };
  });
}

export async function archiveEvaluationCriterion(
  service: RegistroService,
  ownerId: string,
  criterionId: string,
) {
  parse(uid, criterionId);
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    const row = (
      await tx.query(
        'SELECT id,label,levels,active FROM evaluation_criteria WHERE owner_id=$1 AND id=$2',
        [ownerId, criterionId],
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'El criterio no pertenece a este registro.', 'NOT_FOUND');
    const before = {
      id: str(row.id),
      label: str(row.label),
      levels: json(row.levels, []),
      active: Boolean(row.active),
    };
    await tx.query(
      'UPDATE evaluation_criteria SET active=false,updated_at=now() WHERE owner_id=$1 AND id=$2',
      [ownerId, criterionId],
    );
    const after = { ...before, active: false };
    await service.log(tx, ownerId, 'criterion.archived', criterionId, before, after);
    return after;
  });
}

export async function specificCompetencies(
  service: RegistroService,
  ownerId: string,
  tx: DBAdapter = service.db,
  courseId?: string,
): Promise<SpecificCompetency[]> {
  const rows = courseId
    ? (
        await tx.query(
          'SELECT id,course_id,position,code,label FROM specific_competencies WHERE owner_id=$1 AND course_id=$2 ORDER BY position,code,id',
          [ownerId, courseId],
        )
      ).rows
    : (
        await tx.query(
          'SELECT id,course_id,position,code,label FROM specific_competencies WHERE owner_id=$1 AND course_id IN (SELECT id FROM courses WHERE owner_id=$1 AND NOT archived) ORDER BY course_id,position,code,id',
          [ownerId],
        )
      ).rows;
  return rows.map((row) => ({
    id: str(row.id),
    courseId: str(row.course_id),
    position: Number(row.position),
    code: str(row.code),
    label: str(row.label),
  }));
}

/** Replaces the specific competencies of one course. A competency that still has activities cannot be removed. */
export async function saveSpecificCompetencies(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<SpecificCompetency[]> {
  const value = parse(specificCompetenciesSaveSchema, input);
  await service.ensureOwner(ownerId);
  const codes = value.items.map((item) => item.code.toLocaleUpperCase());
  if (new Set(codes).size !== codes.length)
    throw new AppError(400, 'Dos competencias específicas tienen el mismo código.');
  return service.db.transaction(async (tx) => {
    await service.requireCourse(ownerId, value.courseId, tx);
    const before = await service.specificCompetencies(ownerId, tx, value.courseId);
    const existing = new Map(before.map((item) => [item.id, item]));
    if (value.items.some((item) => item.id && !existing.has(item.id)))
      throw new AppError(
        409,
        'Las competencias de este curso cambiaron en otra sesión. Recarga antes de guardar.',
        'STALE_COMPETENCIES',
      );
    const kept = new Set(value.items.flatMap((item) => (item.id ? [item.id] : [])));
    for (const removed of before.filter((item) => !kept.has(item.id))) {
      const used = Number(
        (
          await tx.query(
            'SELECT count(*)::integer AS count FROM activities WHERE owner_id=$1 AND specific_competency_id=$2',
            [ownerId, removed.id],
          )
        ).rows[0]?.count ?? 0,
      );
      if (used)
        throw new AppError(
          409,
          `${removed.code} tiene ${used} ${used === 1 ? 'actividad asignada' : 'actividades asignadas'}. Asígnalas a otra competencia antes de quitarla.`,
          'COMPETENCY_IN_USE',
        );
      await tx.query('DELETE FROM specific_competencies WHERE owner_id=$1 AND id=$2', [
        ownerId,
        removed.id,
      ]);
    }
    for (const [index, item] of value.items.entries()) {
      if (item.id)
        await tx.query(
          'UPDATE specific_competencies SET position=$3,code=$4,label=$5,updated_at=now() WHERE owner_id=$1 AND id=$2',
          [ownerId, item.id, index + 1, item.code, item.label],
        );
      else
        await tx.query(
          'INSERT INTO specific_competencies(id,owner_id,course_id,position,code,label) VALUES($1,$2,$3,$4,$5,$6)',
          [randomUUID(), ownerId, value.courseId, index + 1, item.code, item.label],
        );
    }
    const after = await service.specificCompetencies(ownerId, tx, value.courseId);
    await service.log(tx, ownerId, 'specific-competencies.saved', value.courseId, before, after);
    return after;
  });
}

/** Assigns an activity to one specific competency of its course. Grades are not touched, so it works after grading too. */
export async function assignSpecificCompetency(
  service: RegistroService,
  ownerId: string,
  input: unknown,
): Promise<Activity> {
  const value = parse(specificCompetencyAssignSchema, input);
  await service.ensureOwner(ownerId);
  return service.db.transaction(async (tx) => {
    const row = (
      await tx.query(
        `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2 FOR UPDATE`,
        [ownerId, value.activityId],
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'La actividad no pertenece a este registro.', 'NOT_FOUND');
    const current = activity(row);
    if (
      value.specificCompetencyId &&
      !(
        await tx.query(
          'SELECT 1 FROM specific_competencies WHERE owner_id=$1 AND id=$2 AND course_id=$3',
          [ownerId, value.specificCompetencyId, current.courseId],
        )
      ).rows.length
    )
      throw new AppError(400, 'Esa competencia específica no pertenece al curso de la actividad.');
    await tx.query('UPDATE activities SET specific_competency_id=$3 WHERE owner_id=$1 AND id=$2', [
      ownerId,
      value.activityId,
      value.specificCompetencyId,
    ]);
    await service.log(
      tx,
      ownerId,
      'activity.specific-competency.assigned',
      value.activityId,
      { specificCompetencyId: current.specificCompetencyId ?? null },
      { specificCompetencyId: value.specificCompetencyId },
    );
    return service.activityWithCriteria(
      ownerId,
      (
        await tx.query(`SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND id=$2`, [
          ownerId,
          value.activityId,
        ])
      ).rows[0]!,
      tx,
    );
  });
}
