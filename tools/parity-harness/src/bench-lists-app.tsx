import "./harness.css";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  buildBoard,
  listGroupsOf,
  reuseUnchangedItems,
  type BoardColumn,
  type BoardInput,
  type BoardItem,
} from "@rumik/sync-react";
import {
  InboxView,
  IssueBoard,
  IssueList,
  IssueRow,
  type BoardCardItem,
  type BoardColumnData,
  type BoardMove,
  type InboxViewItem,
  type IssueListGroup,
} from "@rumik/web-ui";
import { makeFixture } from "../../../packages/sync-react/scripts/bench-board-overlay";

type Surface = "list" | "board" | "list-cv" | "board-cv" | "inbox";

type ScrollMetrics = {
  frames: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  over20ms: number;
  over50ms: number;
  scrolledPx: number;
};

type DragMetrics = {
  frames: number;
  pointerMoves: number;
  medianFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  over20ms: number;
  over50ms: number;
  movesCommitted: number;
  lastMoveStatusId: string | null;
};

type BenchApi = {
  mount(): Promise<{
    mountSyncMs: number;
    mountPaintMs: number;
    domNodes: number;
    rootNodes: number;
  }>;
  updateFullBuildBoard(): Promise<{
    syncMs: number;
    paintMs: number;
    buildBoardMs: number;
  }>;
  updateStableRef(): Promise<{ syncMs: number; paintMs: number }>;
  expandDone(): Promise<{ syncMs: number; paintMs: number; domNodes: number }>;
  scroll(steps?: number, deltaPx?: number): Promise<ScrollMetrics>;
  startDragProbe(): void;
  stopDragProbe(): DragMetrics;
};

declare global {
  interface Window {
    __bench?: BenchApi;
    __benchReady?: boolean;
  }
}

const noop = () => {};

/** Base-62 digits used by `fractional-indexing` (`c` prefix = 3 integer digits, up to 238,328 keys). */
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
function fractionalKey(index: number): string {
  const d0 = Math.floor(index / (62 * 62)) % 62;
  const d1 = Math.floor(index / 62) % 62;
  const d2 = index % 62;
  return `c${B62[d0]}${B62[d1]}${B62[d2]}`;
}

function nextFrame(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

function afterPaint(): Promise<number> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame((ts) => resolve(ts));
    });
  });
}

function summarizeFrames(deltas: number[]) {
  if (deltas.length === 0) {
    return { medianMs: 0, p95Ms: 0, maxMs: 0, over20ms: 0, over50ms: 0 };
  }
  const sorted = [...deltas].sort((a, b) => a - b);
  const medianMs = sorted[Math.floor(sorted.length / 2)]!;
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
  const maxMs = sorted[sorted.length - 1]!;
  let over20ms = 0;
  let over50ms = 0;
  for (const d of deltas) {
    if (d > 20) over20ms += 1;
    if (d > 50) over50ms += 1;
  }
  return {
    medianMs: Number(medianMs.toFixed(2)),
    p95Ms: Number(p95Ms.toFixed(2)),
    maxMs: Number(maxMs.toFixed(2)),
    over20ms,
    over50ms,
  };
}

function toBoardData(columns: BoardColumn[]): BoardColumnData[] {
  return columns.map(({ status, items }) => ({
    status: { id: status.id, name: status.name, category: status.category },
    items: items.map<BoardCardItem>((item) => ({
      ...item,
      lease: null,
      queued: false,
    })),
  }));
}

function toListGroups(columns: BoardColumn[]): IssueListGroup<BoardItem>[] {
  return listGroupsOf(
    columns.map(({ status, items }) => ({
      key: status.id,
      label: status.name,
      category: status.category,
      statusId: status.id,
      items,
    })),
    columns.map(({ status }) => status),
  );
}

function makeInboxItems(count: number): InboxViewItem[] {
  const kinds = ["assigned", "mentioned", "commented", "status_changed", "agent_lease"] as const;
  const base = 1_766_500_000_000;
  return Array.from({ length: count }, (_, index) => ({
    id: `n-${index}`,
    actorName: `Member ${index % 40}`,
    kind: kinds[index % kinds.length]!,
    bucket: index % 3 === 0 ? "waiting" : "subscribed",
    issueId: `i-${index}`,
    teamId: "team-bench",
    teamKey: "RMK",
    issueKey: `RMK-${index + 1}`,
    issueTitle: `Issue number ${index} with realistic summary text`,
    preview: index % 2 === 0 ? `Comment preview text for notification ${index}` : null,
    readAt: index % 4 === 0 ? null : base - index * 1000,
    createdAt: base - index * 60_000,
  }));
}

/** Matches desktop's `IssueRowView`: stable callback wrapper so `IssueRow`'s `memo` holds. */
const BenchIssueRow = memo(function BenchIssueRow({
  item,
  onOpenId,
}: {
  item: BoardItem;
  onOpenId(id: string): void;
}) {
  const idRef = useRef(item.id);
  idRef.current = item.id;
  const openRef = useRef(onOpenId);
  openRef.current = onOpenId;
  const handleOpen = useCallback(() => openRef.current(idRef.current), []);
  return (
    <IssueRow
      issueKey={item.issueKey}
      title={item.title}
      statusCategory={item.statusCategory}
      statusName={item.statusName}
      priority={item.priority}
      labels={item.labels}
      assigneeName={item.assigneeName}
      specReview={item.specReview}
      unsynced={item.unsynced}
      createdAt={item.createdAt}
      project={item.project}
      parentName={item.parentName}
      subIssues={item.subIssues}
      draft={item.draft}
      edited={item.edited}
      selected={false}
      lease={null}
      onOpen={handleOpen}
    />
  );
});

const params = new URLSearchParams(window.location.search);
const surface = (params.get("surface") ?? "list") as Surface;
const count = Number(params.get("count") ?? "500");

if (surface === "list-cv" || surface === "board-cv") {
  const style = document.createElement("style");
  style.textContent =
    surface === "list-cv"
      ? `#bench-scroll section > div:not(:first-child) { content-visibility: auto; contain-intrinsic-size: auto 38px; }`
      : `#bench-scroll [data-board-card] { content-visibility: auto; contain-intrinsic-size: auto 116px; }`;
  document.head.append(style);
}

// Reuse `makeFixture`, replacing sort keys with valid fractional-indexing keys so manual board drops resolve.
const rawFixture = makeFixture(count);
const baseFixture: BoardInput = {
  ...rawFixture,
  ops: [],
  issues: rawFixture.issues.map((issue, index) => ({
    ...issue,
    sortKey: fractionalKey(index + 1),
  })),
};
const initialColumns: BoardColumn[] = buildBoard(baseFixture);
const initialBoardData: BoardColumnData[] = toBoardData(initialColumns);
const initialListGroups: IssueListGroup<BoardItem>[] = toListGroups(initialColumns);
const initialInboxItems: InboxViewItem[] = surface === "inbox" ? makeInboxItems(count) : [];

// The previous items of the two passes production runs (`useStableItems`), seeded with the mounted data.
let columnsById = reuseUnchangedItems<BoardColumn>(new Map(), initialColumns).byId;
let cardsById = reuseUnchangedItems<BoardColumnData>(new Map(), initialBoardData).byId;

let moveCount = 0;
let lastMoveStatusId: string | null = null;
let dragProbeActive = false;
let dragRafId = 0;
let dragFrameDeltas: number[] = [];
let dragPointerMoves = 0;
let dragLastTs = 0;

function onWindowPointerMove() {
  if (dragProbeActive) dragPointerMoves += 1;
}

/** The element that really scrolls: the host for a list, the first tall column for a board. */
function verticalScroller(host: HTMLElement | null): HTMLElement | null {
  if (host === null) return null;
  for (const el of [host, ...host.querySelectorAll<HTMLElement>("*")]) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

function BenchHarness() {
  const [mounted, setMounted] = useState(false);
  const [listGroups, setListGroups] = useState<IssueListGroup<BoardItem>[]>(initialListGroups);
  const [boardData, setBoardData] = useState<BoardColumnData[]>(initialBoardData);
  const [inboxItems, setInboxItems] = useState<InboxViewItem[]>(initialInboxItems);
  const scrollRef = useRef<HTMLDivElement>(null);
  const updateCounter = useRef(0);

  const openId = useCallback((_id: string) => {}, []);
  const renderRow = useCallback(
    (item: BoardItem) => <BenchIssueRow item={item} onOpenId={openId} />,
    [openId],
  );
  const handleMove = useCallback((move: BoardMove) => {
    moveCount += 1;
    lastMoveStatusId = move.statusId;
  }, []);

  const unreadCount = useMemo(
    () => inboxItems.filter((item) => item.readAt === null).length,
    [inboxItems],
  );

  const apiRef = useRef<BenchApi | null>(null);
  if (apiRef.current === null) {
    apiRef.current = {
      async mount() {
        await nextFrame();
        const started = performance.now();
        flushSync(() => setMounted(true));
        // Force style recalc + layout so mountSyncMs captures React render + commit + full layout.
        void scrollRef.current?.scrollHeight;
        const mountSyncMs = Number((performance.now() - started).toFixed(2));
        await afterPaint();
        const mountPaintMs = Number((performance.now() - started).toFixed(2));
        const domNodes = document.querySelectorAll("*").length;
        const rootNodes = scrollRef.current?.querySelectorAll("*").length ?? 0;
        return { mountSyncMs, mountPaintMs, domNodes, rootNodes };
      },

      async updateFullBuildBoard() {
        updateCounter.current += 1;
        const rev = updateCounter.current;
        await nextFrame();
        if (surface === "inbox") {
          const started = performance.now();
          flushSync(() => {
            setInboxItems((prev) =>
              prev.map((item, idx) =>
                idx === 0 ? { ...item, issueTitle: `Updated inbox item ${rev}` } : { ...item },
              ),
            );
          });
          void scrollRef.current?.scrollHeight;
          const syncMs = Number((performance.now() - started).toFixed(2));
          await afterPaint();
          return {
            syncMs,
            paintMs: Number((performance.now() - started).toFixed(2)),
            buildBoardMs: 0,
          };
        }
        const started = performance.now();
        const nextIssues = baseFixture.issues.slice();
        nextIssues[0] = { ...nextIssues[0]!, title: `Updated issue ${rev}` };
        const nextInput: BoardInput = { ...baseFixture, issues: nextIssues };
        const t0 = performance.now();
        const nextCols = buildBoard(nextInput);
        const buildBoardMs = Number((performance.now() - t0).toFixed(2));
        // As the screens do: unchanged issues keep their objects, and the board compares its cards again.
        const stable = reuseUnchangedItems(columnsById, nextCols);
        columnsById = stable.byId;
        flushSync(() => {
          if (surface === "list" || surface === "list-cv") {
            setListGroups(toListGroups(stable.groups));
          } else {
            const cards = reuseUnchangedItems(cardsById, toBoardData(stable.groups));
            cardsById = cards.byId;
            setBoardData(cards.groups);
          }
        });
        void scrollRef.current?.scrollHeight;
        const syncMs = Number((performance.now() - started).toFixed(2));
        await afterPaint();
        return {
          syncMs,
          paintMs: Number((performance.now() - started).toFixed(2)),
          buildBoardMs,
        };
      },

      async updateStableRef() {
        updateCounter.current += 1;
        const rev = updateCounter.current;
        await nextFrame();
        const started = performance.now();
        flushSync(() => {
          if (surface === "inbox") {
            setInboxItems((prev) => {
              const next = prev.slice();
              next[0] = { ...next[0]!, issueTitle: `Stable inbox item ${rev}` };
              return next;
            });
          } else if (surface === "list" || surface === "list-cv") {
            setListGroups((prev) => {
              const next = prev.slice();
              const g0 = next[0]!;
              const items = g0.items.slice();
              items[0] = { ...items[0]!, title: `Stable issue ${rev}` };
              next[0] = { ...g0, items };
              return next;
            });
          } else {
            setBoardData((prev) => {
              const next = prev.slice();
              const c0 = next[0]!;
              const items = c0.items.slice();
              items[0] = { ...items[0]!, title: `Stable issue ${rev}` };
              next[0] = { ...c0, items };
              return next;
            });
          }
        });
        void scrollRef.current?.scrollHeight;
        const syncMs = Number((performance.now() - started).toFixed(2));
        await afterPaint();
        return { syncMs, paintMs: Number((performance.now() - started).toFixed(2)) };
      },

      async expandDone() {
        const doneButton =
          document.querySelector<HTMLButtonElement>('button[aria-label="Expand Done"]') ??
          document.querySelector<HTMLButtonElement>('section[aria-label="Done"] button');
        if (doneButton === null) {
          return { syncMs: 0, paintMs: 0, domNodes: document.querySelectorAll("*").length };
        }
        await nextFrame();
        const started = performance.now();
        flushSync(() => doneButton.click());
        void scrollRef.current?.scrollHeight;
        const syncMs = Number((performance.now() - started).toFixed(2));
        await afterPaint();
        return {
          syncMs,
          paintMs: Number((performance.now() - started).toFixed(2)),
          domNodes: document.querySelectorAll("*").length,
        };
      },

      async scroll(steps = 60, deltaPx = 600) {
        const scroller = verticalScroller(scrollRef.current);
        if (scroller === null) {
          return {
            frames: 0,
            medianMs: 0,
            p95Ms: 0,
            maxMs: 0,
            over20ms: 0,
            over50ms: 0,
            scrolledPx: 0,
          };
        }
        scroller.scrollTop = 0;
        await afterPaint();
        const deltas: number[] = [];
        const startTop = scroller.scrollTop;
        await new Promise<void>((resolve) => {
          let i = 0;
          let prev = performance.now();
          const tick = (now: number) => {
            if (i > 0) deltas.push(now - prev);
            prev = now;
            if (i >= steps) {
              resolve();
              return;
            }
            scroller.scrollTop += deltaPx;
            i += 1;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        const scrolledPx = scroller.scrollTop - startTop;
        scroller.scrollTop = 0;
        await afterPaint();
        return { frames: deltas.length, ...summarizeFrames(deltas), scrolledPx };
      },

      startDragProbe() {
        moveCount = 0;
        lastMoveStatusId = null;
        dragFrameDeltas = [];
        dragPointerMoves = 0;
        dragProbeActive = true;
        dragLastTs = performance.now();
        window.addEventListener("pointermove", onWindowPointerMove, true);
        const tick = (now: number) => {
          if (!dragProbeActive) return;
          dragFrameDeltas.push(now - dragLastTs);
          dragLastTs = now;
          dragRafId = requestAnimationFrame(tick);
        };
        dragRafId = requestAnimationFrame(tick);
      },

      stopDragProbe() {
        dragProbeActive = false;
        cancelAnimationFrame(dragRafId);
        window.removeEventListener("pointermove", onWindowPointerMove, true);
        const summary = summarizeFrames(dragFrameDeltas);
        return {
          frames: dragFrameDeltas.length,
          pointerMoves: dragPointerMoves,
          medianFrameMs: summary.medianMs,
          p95FrameMs: summary.p95Ms,
          maxFrameMs: summary.maxMs,
          over20ms: summary.over20ms,
          over50ms: summary.over50ms,
          movesCommitted: moveCount,
          lastMoveStatusId,
        };
      },
    };
    window.__bench = apiRef.current;
    window.__benchReady = true;
  }

  return (
    <div
      id="bench-scroll"
      ref={scrollRef}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        overflow: "auto",
        width: "100vw",
      }}
    >
      {!mounted ? null : surface === "list" || surface === "list-cv" ? (
        <IssueList groups={listGroups} renderRow={renderRow} onAdd={noop} />
      ) : surface === "board" || surface === "board-cv" ? (
        <IssueBoard
          columns={boardData}
          ordering="manual"
          onMove={handleMove}
          onOpen={noop}
          onAdd={noop}
        />
      ) : (
        <InboxView
          loading={false}
          items={inboxItems}
          unreadCount={unreadCount}
          nowMs={1_766_500_000_000}
          formatAgo={() => "2m"}
          onOpenIssue={noop}
          onMarkRead={noop}
          onMarkUnread={noop}
          onMarkAllRead={noop}
          onArchive={noop}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<BenchHarness />);
