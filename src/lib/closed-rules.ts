import type { DBAdapter } from './db';
import type { EvaluationProfileConfig } from './evaluation-profile';
import { AppError, type EvaluationPlan, type PeriodSheetPlan } from './model';

/**
 * Reglas con las que se cerró un período de un curso. El plan, el cuadro directo y la escala de la
 * cuenta son comunes a todos los cursos del docente: sin esta copia, cambiarlos para un curso
 * abierto modificaría notas ya certificadas en el acta de otro.
 */
export interface ClosedRules {
  plan: EvaluationPlan | null;
  sheet: PeriodSheetPlan | null;
  profile: EvaluationProfileConfig | null;
  /** Vinieron con un curso recibido: rigen también mientras el período sigue abierto. */
  inherited: boolean;
}

const parsed = <T>(value: unknown): T | null =>
  value === null || value === undefined
    ? null
    : ((typeof value === 'string' ? JSON.parse(value) : value) as T);

/** Por período; la clave `ANUAL` existe cuando el curso cerró el año completo. */
export async function readClosedRules(db: DBAdapter, owner: string, courseId: string) {
  const { rows } = await db.query<Record<string, unknown>>(
    'SELECT period,plan,sheet,profile,inherited FROM course_closed_rules WHERE owner_id=$1 AND course_id=$2',
    [owner, courseId],
  );
  return new Map<string, ClosedRules>(
    rows.map((row) => [
      String(row.period),
      {
        plan: parsed<EvaluationPlan>(row.plan),
        sheet: parsed<PeriodSheetPlan>(row.sheet),
        profile: parsed<EvaluationProfileConfig>(row.profile),
        inherited: Boolean(row.inherited),
      },
    ]),
  );
}

/**
 * Se llama dentro del cierre, con el curso y los planes bloqueados. El cierre anual fija también
 * los períodos que no se cerraron uno a uno; los que ya tenían sus reglas las conservan.
 */
export async function freezeRules(
  tx: DBAdapter,
  owner: string,
  courseId: string,
  period: string,
  profile: EvaluationProfileConfig,
) {
  await tx.query(
    `INSERT INTO course_closed_rules(owner_id,course_id,period,plan,sheet,profile)
     SELECT e.owner_id,$2::uuid,e.period,e.config,
       jsonb_build_object('period',e.period,'revision',COALESCE(s.revision,0),'enabled',COALESCE(s.enabled,false),'columns',COALESCE(s.columns,'[]'::jsonb)),
       $4::jsonb
     FROM evaluation_plans e
     LEFT JOIN period_score_plans s ON s.owner_id=e.owner_id AND s.period=e.period
     WHERE e.owner_id=$1 AND e.period IN ('P1','P2','P3','P4') AND ($3='ANUAL' OR e.period=$3)
     ON CONFLICT(owner_id,course_id,period) DO NOTHING`,
    [owner, courseId, period, JSON.stringify(profile)],
  );
  if (period === 'ANUAL')
    await tx.query(
      `INSERT INTO course_closed_rules(owner_id,course_id,period,profile) VALUES($1,$2,'ANUAL',$3::jsonb)
       ON CONFLICT(owner_id,course_id,period) DO NOTHING`,
      [owner, courseId, JSON.stringify(profile)],
    );
}

/** Al reabrir, el período vuelve a seguir las reglas vigentes, salvo que vinieran con el curso. */
export async function releaseRules(
  tx: DBAdapter,
  owner: string,
  courseId: string,
  stillClosed: string[],
) {
  await tx.query(
    'DELETE FROM course_closed_rules WHERE owner_id=$1 AND course_id=$2 AND NOT period=ANY($3::text[]) AND NOT inherited',
    [owner, courseId, stillClosed],
  );
}

/** Rechaza los cambios en un curso archivado o en un período cerrado. */
export async function assertCourseOpen(
  tx: DBAdapter,
  ownerId: string,
  courseId: string,
  period?: string | null,
) {
  const row = (
    await tx.query<{ archived: boolean; closed_periods: string[] }>(
      'SELECT COALESCE(archived,false) AS archived, COALESCE(closed_periods, ARRAY[]::text[]) AS closed_periods FROM courses WHERE owner_id=$1 AND id=$2',
      [ownerId, courseId],
    )
  ).rows[0];
  if (!row) return;
  if (row.archived) {
    throw new AppError(
      409,
      'Este curso está culminado/archivado en modo solo lectura (COURSE_LOCKED). Restáuralo desde Ajustes avanzados para editarlo.',
      'COURSE_LOCKED',
    );
  }
  if (period && (row.closed_periods.includes('ANUAL') || row.closed_periods.includes(period))) {
    throw new AppError(
      409,
      `El período ${period} está cerrado en solo lectura (PERIOD_LOCKED). Reábrelo desde Ajustes avanzados si necesitas corregirlo.`,
      'PERIOD_LOCKED',
    );
  }
}
