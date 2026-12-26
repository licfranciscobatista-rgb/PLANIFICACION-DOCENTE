/** Cuadro del docente: la nota de cada estudiante por categoría en un período. */
import { readClosedRules } from '../closed-rules';
import { type Activity, COMPETENCY_GROUPS, type TeacherLedgerSummary } from '../model';
import { round } from '../engine';
import { readPeriodSheet } from '../period-sheet';
import { str } from '../values';
import {
  normalizedPlan,
  activityFields,
  defaultForCategory,
  criterionMaximum,
  recordedPartsTotal,
} from './shared';
import type { RegistroService } from '../service';

export async function teacherLedger(
  service: RegistroService,
  ownerId: string,
  requestedPeriod?: string,
  requestedCourseId?: string,
): Promise<TeacherLedgerSummary> {
  await service.ensureOwner(ownerId);
  if (requestedCourseId) await service.requireCourse(ownerId, requestedCourseId);
  const selectedPeriod = requestedPeriod ?? (await service.currentPlan(ownerId)).period;
  const closed = requestedCourseId
    ? (await readClosedRules(service.db, ownerId, requestedCourseId)).get(selectedPeriod)
    : undefined;
  const directPlan = closed?.sheet ?? (await readPeriodSheet(service.db, ownerId, selectedPeriod));
  const availablePeriods = (
    await service.db.query(
      'SELECT period FROM evaluation_plans WHERE owner_id=$1 UNION SELECT period FROM period_score_plans WHERE owner_id=$1 ORDER BY period',
      [ownerId],
    )
  ).rows.map((row) => str(row.period));
  const courseRows = requestedCourseId
    ? (
        await service.db.query(
          'SELECT id,code,name FROM courses WHERE owner_id=$1 AND id=$2 ORDER BY code',
          [ownerId, requestedCourseId],
        )
      ).rows
    : (
        await service.db.query(
          'SELECT id,code,name FROM courses WHERE owner_id=$1 AND NOT archived ORDER BY code',
          [ownerId],
        )
      ).rows;
  if (directPlan.enabled && !directPlan.columns.some((column) => Boolean(column.category))) {
    const rows: TeacherLedgerSummary['rows'] = [];
    for (const course of courseRows) {
      // En la vista de todos los cursos, uno cerrado conserva su propia forma de cálculo.
      if (
        !requestedCourseId &&
        (await readClosedRules(service.db, ownerId, str(course.id))).has(selectedPeriod)
      ) {
        rows.push(...(await service.teacherLedger(ownerId, selectedPeriod, str(course.id))).rows);
        continue;
      }
      const sheet = await service.periodSheet(ownerId, selectedPeriod, str(course.id));
      for (const row of sheet.rows)
        rows.push({
          course: { id: str(course.id), code: str(course.code), name: str(course.name) },
          student: row.student,
          categories: [],
          scores: directPlan.columns.map((column) => ({
            key: column.id,
            points: row.result.scores[column.id],
            possible: column.maxPoints,
            state: row.result.scores[column.id] === null ? 'pending' : 'graded',
            pending: row.result.scores[column.id] === null ? 1 : 0,
          })),
          rawTotal: row.result.accumulated ?? 0,
          rawPossible: row.result.plannedPoints,
          bonusPoints: 0,
          bonusPossible: 0,
          weightedTotal: row.result.accumulated,
          finalized: row.result.total !== null,
          observations: row.result.pending ? [`${row.result.pending} valoraciones pendientes`] : [],
        });
    }
    return {
      period: selectedPeriod,
      availablePeriods,
      categories: [],
      groups: [],
      rows,
      directPlan,
      note: 'El cuadro del período es la fuente de la nota. Sus columnas suman directamente hasta 100; las actividades anteriores se conservan sin añadirse otra vez.',
    };
  }
  const p = closed?.plan
    ? normalizedPlan(closed.plan)
    : requestedPeriod
      ? await service.planForPeriod(ownerId, requestedPeriod)
      : await service.currentPlan(ownerId);
  const activityRowsRaw = requestedCourseId
    ? (
        await service.db.query(
          `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND period=$2 AND course_id=$3 AND active_for_grading=true ORDER BY activity_date,title,id`,
          [ownerId, p.period, requestedCourseId],
        )
      ).rows
    : (
        await service.db.query(
          `SELECT ${activityFields} FROM activities WHERE owner_id=$1 AND period=$2 AND active_for_grading=true ORDER BY activity_date,title,id`,
          [ownerId, p.period],
        )
      ).rows;
  const activityRows = await service.activitiesWithCriteria(ownerId, activityRowsRaw);
  const categoryLabels = new Map<string, string>([
    ...p.categories.map((category) => [category.key, category.label] as const),
    ['extra', 'Puntos extra'],
  ]);
  const columns = new Map<string, TeacherLedgerSummary['groups'][number]['columns'][number]>();
  const columnKeysByActivity = new Map<string, string[]>();
  const sharedKey = (item: Activity) =>
    item.sharedId ? `shared:${item.sharedId}` : `activity:${item.id}`;
  const activityCompetency = (item: Activity) =>
    item.competency ??
    p.categories.find((category) => category.key === item.category)?.competency ??
    defaultForCategory(item.category);

  for (const item of activityRows) {
    const baseKey = sharedKey(item);
    const rubricMaximumPoints = item.rubric.reduce(
      (sum, criterion) =>
        sum + Math.max(...criterion.levels.map((level) => level.points)) * (criterion.weight ?? 1),
      0,
    );
    const activityColumnKeys: string[] = [];
    if (item.scoringMode === 'rubric' && item.rubric.length) {
      for (const criterion of item.rubric) {
        const key = `${baseKey}:criterion:${criterion.id}`;
        const criterionMax = criterionMaximum(criterion);
        const allocation = item.indicatorPoints.find(
          (row) => row.indicatorId === criterion.indicatorId,
        );
        const groupMaximum = allocation
          ? item.rubric
              .filter((row) => row.indicatorId === allocation.indicatorId)
              .reduce((sum, row) => sum + criterionMaximum(row), 0)
          : rubricMaximumPoints;
        const columnMaximum = allocation
          ? (allocation.points * criterionMax) / (groupMaximum || 1)
          : (item.maxPoints * criterionMax) / (rubricMaximumPoints || 1);
        const column = columns.get(key);
        const courseIds = column?.courseIds ?? [];
        if (!courseIds.includes(item.courseId)) courseIds.push(item.courseId);
        columns.set(key, {
          key,
          label: `${item.title} · ${criterion.label}`,
          category: item.category,
          categoryLabel: categoryLabels.get(item.category) ?? item.category,
          competency: allocation?.competency ?? criterion.competency ?? activityCompetency(item),
          kind: 'criterion',
          date: item.date,
          maxPoints: round(columnMaximum),
          courseIds,
        });
        activityColumnKeys.push(key);
      }
    } else if (item.indicatorPoints.length) {
      for (const allocation of item.indicatorPoints) {
        const key = `${baseKey}:indicator:${allocation.indicatorId}`;
        const column = columns.get(key);
        const courseIds = column?.courseIds ?? [];
        if (!courseIds.includes(item.courseId)) courseIds.push(item.courseId);
        columns.set(key, {
          key,
          label: `${item.title} · ${allocation.code || allocation.label}`,
          category: item.category,
          categoryLabel: categoryLabels.get(item.category) ?? item.category,
          competency: allocation.competency,
          kind: 'activity',
          date: item.date,
          maxPoints: allocation.points,
          courseIds,
        });
        activityColumnKeys.push(key);
      }
    } else {
      const key = baseKey;
      const column = columns.get(key);
      const courseIds = column?.courseIds ?? [];
      if (!courseIds.includes(item.courseId)) courseIds.push(item.courseId);
      columns.set(key, {
        key,
        label: item.title,
        category: item.category,
        categoryLabel: categoryLabels.get(item.category) ?? item.category,
        competency: activityCompetency(item),
        kind: 'activity',
        date: item.date,
        maxPoints: item.maxPoints,
        courseIds,
      });
      activityColumnKeys.push(key);
    }
    columnKeysByActivity.set(item.id, activityColumnKeys);
  }

  const directCategories = new Set(
    directPlan.enabled
      ? directPlan.columns.flatMap((column) =>
          column.category &&
          column.captureKey !== 'participation' &&
          column.captureKey !== 'discipline'
            ? [column.category]
            : [],
        )
      : [],
  );
  if (directPlan.enabled)
    for (const item of directPlan.columns) {
      if (!item.category) continue;
      const key = `period:${item.id}`;
      columns.set(key, {
        key,
        label: item.label,
        category: item.category,
        categoryLabel: categoryLabels.get(item.category) ?? item.category,
        competency: item.competency ?? null,
        ...(item.group ? { group: item.group } : {}),
        kind: 'period-score',
        date: item.date,
        maxPoints: item.maxPoints,
        courseIds: courseRows.map((course) => str(course.id)),
      });
    }

  const participation = p.categories.find((category) => category.key === 'participation');
  const participationKey = 'participation:period',
    disciplineKey = 'discipline:period';
  columns.set(participationKey, {
    key: participationKey,
    label: 'Participación diaria',
    category: 'participation',
    categoryLabel: 'Valoración diaria',
    competency: participation?.competency ?? defaultForCategory('participation'),
    kind: 'participation',
    date: null,
    maxPoints: participation?.dailyMax ?? 10,
    courseIds: courseRows.map((course) => str(course.id)),
  });
  // Comportamiento y disciplina son lo mismo: una sola columna que cuenta una sola vez.
  columns.set(disciplineKey, {
    key: disciplineKey,
    label: 'Comportamiento y disciplina diaria',
    category: 'discipline',
    categoryLabel: 'Valoración diaria',
    competency: participation?.competency ?? defaultForCategory('participation'),
    kind: 'discipline',
    date: null,
    maxPoints: participation?.dailyMax ?? 10,
    courseIds: courseRows.map((course) => str(course.id)),
  });
  const allColumns = [...columns.values()];
  const groupMap = new Map<
    string,
    { key: string; label: string; columns: TeacherLedgerSummary['groups'][number]['columns'] }
  >();
  for (const column of allColumns) {
    const competency = column.competency
      ? COMPETENCY_GROUPS.find((item) => item.key === column.competency)
      : undefined;
    const label = column.group?.trim() || competency?.label || column.categoryLabel;
    const key = column.group?.trim()
      ? `custom:${column.group.trim().toLocaleLowerCase()}`
      : (column.competency ?? `category:${column.category}`);
    const group = groupMap.get(key) ?? { key, label, columns: [] };
    group.columns.push(column);
    groupMap.set(key, group);
  }
  const groups = [...groupMap.values()].map((group) => ({
    ...group,
    columns: group.columns.sort(
      (a, b) =>
        (a.date ?? '').localeCompare(b.date ?? '') ||
        a.category.localeCompare(b.category) ||
        a.label.localeCompare(b.label),
    ),
  }));

  const rows: TeacherLedgerSummary['rows'] = [];
  for (const c of courseRows) {
    const course = { id: str(c.id), code: str(c.code), name: str(c.name) };
    const roster = await service.roster(ownerId, course.id);
    const reader = service.forStudents(roster);
    for (const student of roster) {
      const report = await reader.report(ownerId, course.id, student.id, p.period);
      const scores: TeacherLedgerSummary['rows'][number]['scores'] = allColumns.map((column) => ({
        key: column.key,
        points: null,
        possible: column.maxPoints,
        state: column.courseIds.includes(course.id) ? 'pending' : 'not_applicable',
        pending: column.courseIds.includes(course.id) ? 1 : 0,
      }));
      const scoreByKey = new Map(scores.map((score) => [score.key, score]));
      for (const grade of report.grades) {
        const gradeColumnKeys = columnKeysByActivity.get(grade.activityId) ?? [];
        if (directCategories.has(grade.category) || grade.countedInPeriod === false) {
          for (const key of gradeColumnKeys) {
            const column = columns.get(key);
            if (!column || !scoreByKey.has(key)) continue;
            scoreByKey.set(key, {
              key,
              points: grade.score,
              possible: column.maxPoints,
              state: grade.included ? 'not_counted' : 'excluded',
              pending: 0,
              comment: grade.comment || undefined,
            });
          }
          continue;
        }
        if (grade.rubric.length && gradeColumnKeys.length) {
          grade.rubric.forEach((criterion, index) => {
            const key = gradeColumnKeys[index],
              column = columns.get(key);
            if (!column || !scoreByKey.has(key)) return;
            const selected = grade.criterionLevels?.[criterion.id];
            const level = Number.isInteger(selected) ? criterion.levels[selected!] : undefined;
            const allocation = grade.indicatorPoints.find(
              (row) => row.indicatorId === criterion.indicatorId,
            );
            const group = allocation
              ? grade.rubric.filter((row) => row.indicatorId === allocation.indicatorId)
              : grade.rubric;
            const maximum = group.reduce((sum, item) => sum + criterionMaximum(item), 0);
            const selectedPoints = level
              ? round(
                  ((allocation?.points ?? grade.maxPoints) *
                    (level.points * (criterion.weight ?? 1))) /
                    (maximum || 1),
                )
              : null;
            scoreByKey.set(key, {
              key,
              points: selectedPoints,
              possible: column.maxPoints,
              state: !grade.included ? 'excluded' : selectedPoints === null ? 'pending' : 'graded',
              pending: selectedPoints === null ? 1 : 0,
              comment: grade.comment || undefined,
            });
          });
        } else if (grade.indicatorPoints.length && gradeColumnKeys.length > 1) {
          grade.indicatorPoints.forEach((allocation, index) => {
            const key = gradeColumnKeys[index],
              column = columns.get(key);
            if (!column || !scoreByKey.has(key)) return;
            const points =
              grade.score === null
                ? null
                : round((grade.score * allocation.points) / grade.maxPoints);
            scoreByKey.set(key, {
              key,
              points,
              possible: column.maxPoints,
              state: !grade.included ? 'excluded' : points === null ? 'pending' : 'graded',
              pending: points === null ? 1 : 0,
              comment: grade.comment || undefined,
            });
          });
        } else {
          const key = gradeColumnKeys[0],
            column = columns.get(key);
          if (!column || !scoreByKey.has(key)) continue;
          scoreByKey.set(key, {
            key,
            points: grade.score,
            possible: column.maxPoints,
            state: !grade.included ? 'excluded' : grade.score === null ? 'pending' : 'graded',
            pending: grade.score === null ? 1 : 0,
            comment: grade.comment || undefined,
          });
        }
      }
      const sessions = report.timeline.filter(
        (item) =>
          item.sessionStatus === 'impartida' && item.status !== 'R' && item.inDailyWindow !== false,
      );
      const dailyMax = participation?.dailyMax ?? 10;
      const participationValues = sessions
        .filter((item) => !item.skipped?.includes('participation'))
        .map((item) => (item.status === 'A' || item.status === 'E' ? 0 : item.participation));
      const participationPoints = round(
        participationValues.reduce<number>((sum, value) => sum + (value ?? 0), 0),
      );
      const participationPossible = round(participationValues.length * dailyMax);
      const participationPending = participationValues.filter((value) => value === null).length;
      const participationGraded = participationValues.length - participationPending;
      scoreByKey.set(participationKey, {
        key: participationKey,
        points: participationGraded ? participationPoints : null,
        possible: participationPossible,
        state:
          participationPossible === 0
            ? 'not_applicable'
            : participationPending
              ? 'pending'
              : 'graded',
        pending: participationPending,
      });
      const behaviorSessions = sessions.filter(
        (item) => item.status === 'P' || item.status === 'T' || item.status === null,
      );
      // Un solo valor de conducta por clase; las clases que no la evaluaron no cuentan.
      const disciplineValues = behaviorSessions
        .filter((item) => !item.skipped?.includes('behavior'))
        .map((item) => item.discipline ?? item.behavior);
      const disciplinePoints = round(
        disciplineValues.reduce<number>((sum, value) => sum + (value ?? 0), 0),
      );
      const disciplinePossible = round(disciplineValues.length * dailyMax);
      const disciplinePending = disciplineValues.filter((value) => value === null).length;
      const disciplineGraded = disciplineValues.length - disciplinePending;
      scoreByKey.set(disciplineKey, {
        key: disciplineKey,
        points: disciplineGraded ? disciplinePoints : null,
        possible: disciplinePossible,
        state:
          disciplinePossible === 0 ? 'not_applicable' : disciplinePending ? 'pending' : 'graded',
        pending: disciplinePending,
      });
      if (report.directEvaluation)
        for (const item of report.directEvaluation.columns) {
          if (!item.category) continue;
          const key = `period:${item.id}`,
            points = report.directEvaluation.scores[item.id] ?? null;
          const componentCapture =
            item.captureKey === 'participation' || item.captureKey === 'discipline';
          scoreByKey.set(key, {
            key,
            points,
            possible: item.maxPoints,
            state: componentCapture ? 'not_counted' : points === null ? 'pending' : 'graded',
            pending: componentCapture ? 0 : points === null ? 1 : 0,
          });
        }
      const finalScores = [...scoreByKey.values()];
      const counted = finalScores.filter(
        (score) =>
          score.state !== 'excluded' &&
          score.state !== 'not_applicable' &&
          score.state !== 'not_counted',
      );
      const rawTotal = round(counted.reduce((sum, score) => sum + (score.points ?? 0), 0));
      const rawPossible = round(counted.reduce((sum, score) => sum + score.possible, 0));
      const observations = [
        ...report.grades
          .filter((item) => item.comment.trim())
          .map((item) => `${item.title}: ${item.comment.trim()}`),
        ...report.timeline
          .filter((item) => item.comment.trim())
          .map((item) => `${item.date} · Registro diario: ${item.comment.trim()}`),
      ];
      const parts = report.parts ?? null;
      rows.push({
        course,
        student,
        categories: report.categories,
        scores: finalScores,
        ...(report.profileGrade ? { profileGrade: report.profileGrade } : {}),
        ...(parts ? { parts } : {}),
        rawTotal,
        rawPossible,
        bonusPoints: parts ? 0 : report.bonusPoints,
        bonusPossible: parts ? 0 : report.bonusPossible,
        weightedTotal: parts
          ? recordedPartsTotal(parts)
          : (report.total ?? report.provisionalTotal),
        finalized: parts ? parts.every((part) => part.points !== null) : report.total !== null,
        observations: parts
          ? [
              ...observations,
              'El total oficial de este curso se toma de cuatro partes de 25; las categorías se conservan como respaldo.',
            ]
          : observations,
      });
    }
  }
  return {
    period: p.period,
    availablePeriods,
    categories: p.categories.map(({ key, label, group, weight, expectedRaw }) => ({
      key,
      label,
      group,
      weight,
      expectedRaw,
    })),
    groups,
    rows,
    ...(directPlan.enabled ? { directPlan } : {}),
    note: directPlan.enabled
      ? 'El cuadro directo y las actividades alimentan la misma matriz. Una categoría con columnas directas no vuelve a sumar sus actividades; las demás categorías siguen su cálculo habitual. Los puntos extra se agregan aparte.'
      : 'El libro conserva cada actividad y cada criterio bajo su competencia. El resumen convierte cada categoría a su peso asignado; las categorías con el mismo grupo se muestran en una columna y conservan su desglose. Las valoraciones diarias usan solo sesiones impartidas. Los pendientes no son cero y las clases no impartidas no entran en esos promedios.',
  };
}
