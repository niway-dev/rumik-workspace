/** The height of a list row in px (design List.dc.html `.lrow`); every row has the same one. */
export const ROW_HEIGHT = 38;
/** Rows drawn past each edge of the visible part, so a normal scroll never reaches a gap. */
const MARGIN_ROWS = 20;
/** The window moves in steps, so a scroll of a few rows draws nothing new. */
const STEP_ROWS = 10;

export type RowRun = { from: number; to: number };
export type RowWindow = RowRun & { height: number };

/** The rows of a group to draw: the visible ones and a margin. `view: null` draws them all. */
export function rowWindow({
  count,
  top,
  view,
  height,
}: {
  count: number;
  /** Where the group's first row starts, on the same axis as `view`. */
  top: number;
  view: { top: number; bottom: number } | null;
  height: number;
}): RowWindow {
  if (view === null) return { from: 0, to: count, height };
  const clamp = (index: number) => Math.min(Math.max(index, 0), count);
  const first = Math.floor((view.top - top) / height) - MARGIN_ROWS;
  const last = Math.ceil((view.bottom - top) / height) + MARGIN_ROWS;
  return {
    from: clamp(Math.floor(first / STEP_ROWS) * STEP_ROWS),
    to: clamp(Math.ceil(last / STEP_ROWS) * STEP_ROWS),
    height,
  };
}

/**
 * The runs of rows to draw, in order and without overlap: the window, and each kept row with its
 * neighbours, so Tab from a kept row still reaches the next one.
 */
export function drawnRuns(count: number, window: RowRun, keptAt: readonly number[]): RowRun[] {
  const wanted = [window, ...keptAt.map((index) => ({ from: index - 1, to: index + 2 }))]
    .map((run) => ({ from: Math.max(run.from, 0), to: Math.min(run.to, count) }))
    .filter((run) => run.from < run.to)
    .sort((left, right) => left.from - right.from);
  const runs: RowRun[] = [];
  for (const run of wanted) {
    const last = runs.at(-1);
    if (last !== undefined && run.from <= last.to) last.to = Math.max(last.to, run.to);
    else runs.push({ ...run });
  }
  return runs;
}
