export type QuickGradeHeader = {
  label: string;
  maxPoints: number;
  partNumber: number | null;
  category: string | null;
};

export function quickGradeHeaderChanged(
  current: QuickGradeHeader,
  draft: QuickGradeHeader,
): boolean {
  return (
    current.label !== draft.label ||
    current.maxPoints !== draft.maxPoints ||
    current.partNumber !== draft.partNumber ||
    current.category !== draft.category
  );
}
