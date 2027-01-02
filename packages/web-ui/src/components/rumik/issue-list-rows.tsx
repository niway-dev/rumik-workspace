import * as stylex from "@stylexjs/stylex";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";
import { ROW_HEIGHT, drawnRuns, rowWindow, type RowWindow } from "./issue-list-window";

const styles = stylex.create({
  // Keep `minmax(0, 1fr)`, or a long title clips the row: docs/features/issues.md
  item: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    minHeight: "38px",
    minWidth: 0,
  },
  gap: { flexShrink: 0 },
});

const DRAW_ALL_UP_TO = 30;
const FIRST_ROWS = 40;

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
  }
  return null;
}

function issueIdOf(target: EventTarget): string | null {
  const row = target instanceof Element ? target.closest("[data-issue-row]") : null;
  return row?.getAttribute("data-issue-row") ?? null;
}

/** The ids to keep drawn. See "The list draws only the rows near the screen" in docs/features/issues.md. */
export function useKeptRows(always: readonly (string | null | undefined)[]) {
  const lastTouched = useRef<string | null>(null);
  const kept = useRef<ReadonlySet<string>>(new Set());
  const keep = () => {
    const ids = [lastTouched.current, ...always];
    kept.current = new Set(ids.filter((id) => typeof id === "string"));
  };
  keep();
  const touch = (event: SyntheticEvent) => {
    lastTouched.current = issueIdOf(event.target) ?? lastTouched.current;
    keep();
  };
  return { kept, touch };
}

type Props<T extends { id: string }> = {
  items: readonly T[];
  renderRow(item: T): ReactNode;
  /** Ids that stay drawn wherever the list is scrolled: the focused row and the open issue. */
  kept: RefObject<ReadonlySet<string>>;
  /** See "The expanded list draws only the rows near the screen" in docs/features/home.md. */
  rowHeight?: number;
};

/** The rows of one group. See "The list draws only the rows near the screen" in docs/features/issues.md. */
export function IssueListRows<T extends { id: string }>({
  items,
  renderRow,
  kept,
  rowHeight,
}: Props<T>) {
  const body = useRef<HTMLDivElement>(null);
  const count = items.length;
  const windowed = count > DRAW_ALL_UP_TO;
  const [drawn, setDrawn] = useState<RowWindow>({
    from: 0,
    to: FIRST_ROWS,
    height: rowHeight ?? ROW_HEIGHT,
  });

  const measure = useRef(() => {});
  measure.current = () => {
    const element = body.current;
    if (element === null || !windowed) return;
    const scroller = scrollerOf(element);
    const view = scroller?.getBoundingClientRect();
    const next = rowWindow({
      count,
      top: element.getBoundingClientRect().top,
      view: view === undefined ? null : { top: view.top, bottom: view.bottom },
      // Keep the given height over the measured one: docs/features/home.md
      height:
        rowHeight ??
        (element.querySelector<HTMLElement>("[data-issue-row]")?.offsetHeight || ROW_HEIGHT),
    });
    setDrawn((current) =>
      current.from === next.from && current.to === next.to && current.height === next.height
        ? current
        : next,
    );
  };

  // Keep this on every commit: docs/features/issues.md
  useLayoutEffect(() => measure.current());

  useLayoutEffect(() => {
    const scroller = windowed && body.current !== null ? scrollerOf(body.current) : null;
    if (scroller === null) return;
    // Keep flushSync, or a scroll paints a gap first: docs/features/issues.md
    const onScroll = () => flushSync(() => measure.current());
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const resized =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure.current());
    resized?.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      resized?.disconnect();
    };
  }, [windowed]);

  const row = (item: T) => (
    <div
      key={item.id}
      data-issue-row={item.id}
      {...stylex.props(styles.item)}
      style={rowHeight === undefined ? undefined : { minHeight: `${rowHeight}px` }}
    >
      {renderRow(item)}
    </div>
  );
  if (!windowed) return <div ref={body}>{items.map(row)}</div>;

  const keptAt: number[] = [];
  if (kept.current.size > 0) {
    items.forEach((item, index) => {
      if (kept.current.has(item.id)) keptAt.push(index);
    });
  }
  const children: ReactNode[] = [];
  let next = 0;
  const gapTo = (index: number) => {
    if (index === next) return;
    children.push(
      <div
        key={`gap:${children.length === 0 ? "first" : next}`}
        aria-hidden
        {...stylex.props(styles.gap)}
        style={{ height: `${(index - next) * drawn.height}px` }}
      />,
    );
  };
  for (const run of drawnRuns(count, drawn, keptAt)) {
    gapTo(run.from);
    for (const item of items.slice(run.from, run.to)) children.push(row(item));
    next = run.to;
  }
  gapTo(count);
  return <div ref={body}>{children}</div>;
}
