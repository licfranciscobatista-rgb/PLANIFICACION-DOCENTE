import type { Activity, ActivityCategoryKey } from './model';

export const ACTIVITY_CATEGORY_LABELS: Record<ActivityCategoryKey, string> = {
  exam: 'Exámenes',
  participation: 'Participación y conducta',
  notebook: 'Libretas y tareas',
  sequence: 'Actividades de secuencia',
  homework: 'Prácticas para casa',
  extra: 'Puntos extra',
};

export function activityCategoryLabel(category: ActivityCategoryKey | string): string {
  return ACTIVITY_CATEGORY_LABELS[category as ActivityCategoryKey] ?? category;
}

export function activityMethodLabel(activity: Pick<Activity, 'scoringMode'>): string {
  return {
    points: 'puntos directos',
    rubric: 'rúbrica',
    checklist: 'lista de cotejo',
    scale: 'escala de valoración',
  }[activity.scoringMode];
}

export function activityDateLabel(date: string | null | undefined): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return 'Sin fecha';
  return new Intl.DateTimeFormat('es-DO', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(date.slice(0, 10) + 'T12:00:00Z'));
}
