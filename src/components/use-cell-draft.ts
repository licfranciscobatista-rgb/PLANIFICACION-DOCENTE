'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  cellId,
  sameScore,
  scoreAt,
  withCells,
  type ScoreCell,
  type Scores,
} from '@/lib/score-cells';

type Update = Omit<ScoreCell, 'before'>;
/** Sin `before`, la persona ya sabe qué hay guardado y quiere reemplazarlo. */
type Typed = Update & { before?: number | null };

const isCell = (cell: Partial<Typed> | null) =>
  Boolean(cell?.studentId && cell.columnId) &&
  (cell!.score === null || Number.isFinite(cell!.score));
function stored(key: string): Typed[] {
  try {
    const cells: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return Array.isArray(cells) ? cells.filter(isCell) : [];
  } catch {
    return [];
  }
}

/**
 * Notas escritas en una tabla y todavía sin guardar. Quedan en este navegador aunque se cambie de
 * pantalla o se cierre la página, y de cada una se recuerda el valor que había al empezar a cambiarla.
 * `saved` y `maximums` deben conservar su referencia mientras no cambien.
 */
export function useCellDraft(name: string, saved: Scores, maximums: Record<string, number>) {
  const key = `notas-sueltas:${name}`;
  const [state, setState] = useState(() => ({
    key,
    saved,
    accepted: [] as Update[],
    typed: stored(key),
  }));
  let current = state;
  if (state.key !== key || state.saved !== saved) {
    // Otra tabla, o la misma recién consultada: lo que se guardó desde aquí ya viene incluido.
    const typed = state.key === key ? state.typed : stored(key);
    current = {
      key,
      saved,
      accepted: [],
      typed: typed.filter((cell) => !sameScore(cell.score, scoreAt(saved, cell))),
    };
    setState(current);
  }
  const { accepted, typed } = current;
  const base = useMemo(() => withCells(saved, accepted), [saved, accepted]);
  /** Lo que falta por guardar. Lo de un renglón que ya no se edita aquí se conserva, pero no cuenta. */
  const cells = useMemo(
    () =>
      typed.flatMap((cell): ScoreCell[] => {
        const now = scoreAt(base, cell);
        const editable = cell.studentId in saved && cell.columnId in maximums;
        if (!editable || sameScore(cell.score, now)) return [];
        return [{ ...cell, before: cell.before === undefined ? now : cell.before }];
      }),
    [typed, base, saved, maximums],
  );
  const scores = useMemo(() => withCells(base, cells), [base, cells]);
  useEffect(() => {
    try {
      if (typed.length) localStorage.setItem(key, JSON.stringify(typed));
      else localStorage.removeItem(key);
    } catch {
      // Sin espacio en el navegador se puede seguir escribiendo; solo falta la copia.
    }
  }, [key, typed]);
  const dirty = cells.length > 0;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function write(updates: Update[]) {
    setState((now) => {
      const next = new Map(now.typed.map((cell) => [cellId(cell), cell]));
      const known = withCells(now.saved, now.accepted);
      for (const { studentId, columnId, score } of updates) {
        const place = { studentId, columnId };
        const earlier = next.get(cellId(place));
        const before = earlier ? earlier.before : scoreAt(known, place);
        if (before !== undefined && sameScore(before, score)) next.delete(cellId(place));
        else next.set(cellId(place), { ...place, score, before });
      }
      return { ...now, typed: [...next.values()] };
    });
  }
  return {
    scores,
    cells,
    dirty,
    write,
    /** Ya se guardaron: dejan de ser un borrador. */
    accept: (sent: readonly ScoreCell[]) =>
      setState((now) => {
        const done = new Map(sent.map((cell) => [cellId(cell), cell.score]));
        return {
          ...now,
          accepted: [...now.accepted, ...sent],
          typed: now.typed.filter((cell) => done.get(cellId(cell)) !== cell.score),
        };
      }),
    /** Tras el aviso de que otra sesión cambió alguna: guardar otra vez deja las de esta persona. */
    insist: () =>
      setState((now) => ({
        ...now,
        typed: now.typed.map(({ studentId, columnId, score }) => ({ studentId, columnId, score })),
      })),
    discard: () => setState((now) => ({ ...now, typed: [] })),
  };
}
