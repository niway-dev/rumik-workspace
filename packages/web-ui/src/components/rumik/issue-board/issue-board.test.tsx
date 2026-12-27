import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardCardItem, BoardColumnData, BoardMove } from "./board-model";
import type { IssueActionsMenuProps } from "../issue-actions-menu";
import { IssueBoard, type IssueBoardProps } from "./issue-board";

const card = (id: string, statusId: string, sortKey: string, over: Partial<BoardCardItem> = {}) =>
  ({
    id,
    statusId,
    sortKey,
    issueKey: id.toUpperCase(),
    title: `Title ${id}`,
    statusCategory: "unstarted",
    statusName: statusId,
    priority: 0,
    labels: [],
    assigneeName: null,
    draft: false,
    edited: false,
    ...over,
  }) as BoardCardItem;

const makeColumns = (extra: Partial<Record<string, BoardCardItem[]>> = {}): BoardColumnData[] => [
  {
    status: { id: "backlog", name: "Backlog", category: "backlog" },
    items: extra.backlog ?? [card("a", "backlog", "a0")],
  },
  {
    status: { id: "todo", name: "Todo", category: "unstarted" },
    items: extra.todo ?? [card("b", "todo", "a0"), card("c", "todo", "a1")],
  },
  { status: { id: "done", name: "Done", category: "completed" }, items: extra.done ?? [] },
];

// jsdom has no layout: three 200px columns side by side, 40px cards stacked from y = 40.
function mockLayout() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const rect = (left: number, top: number, width: number, height: number) =>
        ({
          left,
          top,
          width,
          height,
          right: left + width,
          bottom: top + height,
          x: left,
          y: top,
        }) as DOMRect;
      if (this.getAttribute("aria-label") === "Issue board") return rect(0, 0, 640, 600);
      const column = this.dataset.boardColumn;
      if (column !== undefined) {
        return rect(["backlog", "todo", "done"].indexOf(column) * 212, 0, 200, 400);
      }
      if (this.dataset.boardCard !== undefined) {
        const col = this.closest<HTMLElement>("[data-board-column]")!.dataset.boardColumn!;
        const all = [...this.closest("[data-board-column]")!.querySelectorAll("[data-board-card]")];
        return rect(
          ["backlog", "todo", "done"].indexOf(col) * 212,
          40 + all.indexOf(this) * 50,
          200,
          40,
        );
      }
      return rect(0, 0, 0, 0);
    },
  );
}

function setup(props: Partial<IssueBoardProps> = {}, columns = makeColumns()) {
  const onMove = vi.fn<(move: BoardMove) => void>();
  const onOpen = vi.fn();
  const utils = render(
    <IssueBoard
      columns={columns}
      ordering="manual"
      onMove={onMove}
      onOpen={onOpen}
      onRefuse={() => undefined}
      {...props}
    />,
  );
  return { onMove, onOpen, ...utils };
}

const cardEl = (id: string) =>
  document.querySelector<HTMLElement>(`[data-board-card="${id}"]`) as HTMLElement;

function pointer(
  type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel",
  x: number,
  y: number,
  target?: Element,
) {
  const init = { clientX: x, clientY: y, pointerId: 1, button: 0, isPrimary: true, bubbles: true };
  if (type === "pointerDown") fireEvent.pointerDown(target!, init);
  else act(() => void fireEvent(window, new PointerEvent(type.toLowerCase(), init)));
}

beforeEach(() => mockLayout());
afterEach(() => vi.restoreAllMocks());

describe("IssueBoard pointer", () => {
  it("opens a card on a plain click and never calls onMove", async () => {
    const { onMove, onOpen } = setup();
    await userEvent.click(within(cardEl("b")).getByRole("button", { name: /Title b/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("focuses the card, not its title, when the title is clicked", async () => {
    const { onOpen } = setup();
    await userEvent.click(within(cardEl("b")).getByRole("button", { name: /Title b/ }));
    expect(cardEl("b")).toHaveFocus();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("opens a card on a click anywhere on it, not only on the title", async () => {
    const { onMove, onOpen } = setup();
    await userEvent.click(cardEl("b"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("does not open a card after a drag", () => {
    const { onOpen } = setup();
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 400, 60);
    pointer("pointerUp", 400, 60);
    fireEvent.click(cardEl("a"));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("does not start a drag below the 4px threshold", () => {
    const { onMove } = setup();
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 22, 62);
    expect(document.querySelector("[data-board-ghost]")).toBeNull();
    pointer("pointerUp", 22, 62);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("drops between two cards of another column with one status and a rank between them", () => {
    const { onMove } = setup();
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 100);
    pointer("pointerMove", 240, 95);
    expect(document.querySelector("[data-board-ghost]")).not.toBeNull();
    expect(document.querySelector("[data-board-insertion]")).not.toBeNull();
    expect(document.querySelector('[data-board-placeholder="a"]')).not.toBeNull();
    pointer("pointerUp", 240, 95);
    expect(onMove).toHaveBeenCalledTimes(1);
    const move = onMove.mock.calls[0]![0];
    expect(move).toMatchObject({ statusId: "todo", fromStatusId: "backlog" });
    expect(move.sortKey! > "a0" && move.sortKey! < "a1").toBe(true);
  });

  it("sends the status only, and draws no insertion line, in a sorted view", () => {
    const { onMove } = setup({ ordering: "sorted" });
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 95);
    expect(document.querySelector("[data-board-insertion]")).toBeNull();
    pointer("pointerUp", 240, 95);
    expect(onMove.mock.calls[0]![0].sortKey).toBeUndefined();
    expect(onMove.mock.calls[0]![0].statusId).toBe("todo");
  });

  it("cancels on Escape and on a drop outside the board, sending nothing", () => {
    const { onMove } = setup();
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 95);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(document.querySelector("[data-board-ghost]")).toBeNull();
    pointer("pointerUp", 240, 95);
    expect(onMove).not.toHaveBeenCalled();

    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 95);
    pointer("pointerMove", 900, 900);
    pointer("pointerUp", 900, 900);
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(/cancelled/i);
  });

  it("refuses to drag a card the guard blocks and says why", () => {
    const onRefuse = vi.fn();
    const { onMove } = setup({ moveBlock: () => "You can only view this team.", onRefuse });
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 95);
    expect(onRefuse).toHaveBeenCalledWith("You can only view this team.");
    expect(document.querySelector("[data-board-ghost]")).toBeNull();
    pointer("pointerUp", 240, 95);
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("You can only view this team.");
  });
});

describe("IssueBoard keyboard", () => {
  it("is one tab stop with roving focus", () => {
    setup();
    const stops = [...document.querySelectorAll<HTMLElement>("[data-board-card]")].filter(
      (el) => el.tabIndex === 0,
    );
    expect(stops).toHaveLength(1);
    expect(cardEl("a")).toHaveAttribute("aria-roledescription", "draggable issue card");
    expect(cardEl("a").getAttribute("aria-describedby")).toBeTruthy();
  });

  it("lifts with Space, moves two columns right and one slot up, and drops with Space", async () => {
    const user = userEvent.setup();
    const columns = makeColumns({ done: [card("d", "done", "a0"), card("e", "done", "a1")] });
    const { onMove } = setup({}, columns);
    await user.click(screen.getByRole("button", { name: "Expand Done" }));
    cardEl("a").focus();
    await user.keyboard(" ");
    expect(screen.getByRole("status")).toHaveTextContent(/Picked up A\. Backlog, position 1 of 1/);
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("status")).toHaveTextContent("Done, position 1 of 3.");
    await user.keyboard("{ArrowDown}{ArrowUp}");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("status")).toHaveTextContent("Done, position 2 of 3.");
    await user.keyboard(" ");
    expect(onMove).toHaveBeenCalledTimes(1);
    const move = onMove.mock.calls[0]![0];
    expect(move.statusId).toBe("done");
    expect(move.sortKey! > "a0" && move.sortKey! < "a1").toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent("A moved to Done, position 2 of 3.");
  });

  it("cancels a lift with Escape and sends no write", async () => {
    const user = userEvent.setup();
    const { onMove } = setup();
    await user.click(screen.getByRole("button", { name: "Expand Done" }));
    cardEl("b").focus();
    await user.keyboard(" {ArrowRight} ");
    expect(onMove).toHaveBeenCalledTimes(1);
    onMove.mockClear();
    cardEl("c").focus();
    await user.keyboard(" {ArrowLeft}{Escape}");
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(/cancelled/i);
    expect(document.activeElement).toBe(cardEl("c"));
  });

  it("opens a card with Enter", async () => {
    const user = userEvent.setup();
    const { onOpen } = setup();
    cardEl("b").focus();
    await user.keyboard("{Enter}");
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("walks cards with the arrows and jumps to the next non-empty column", async () => {
    const user = userEvent.setup();
    setup();
    cardEl("b").focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(cardEl("c"));
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(cardEl("a"));
  });

  it("refuses to lift a blocked card and announces the reason", async () => {
    const user = userEvent.setup();
    const { onMove } = setup({
      moveBlock: () => "This issue is still syncing. Try again shortly.",
    });
    cardEl("a").focus();
    await user.keyboard(" ");
    expect(screen.getByRole("status")).toHaveTextContent("This issue is still syncing");
    await user.keyboard("{ArrowRight} ");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("ignores up and down while lifted in a sorted view", async () => {
    const user = userEvent.setup();
    const { onMove } = setup({ ordering: "sorted" });
    cardEl("b").focus();
    await user.keyboard(" {ArrowDown}{ArrowDown} ");
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe("IssueBoard move menu", () => {
  it("opens with M, moves to a column with a number key, and returns focus to the card", async () => {
    const user = userEvent.setup();
    const { onMove } = setup();
    cardEl("a").focus();
    await user.keyboard("m");
    expect(screen.getByRole("menu", { name: "Move to" })).toBeInTheDocument();
    await user.keyboard("3");
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0]![0]).toMatchObject({ statusId: "done" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("offers Top and Bottom in manual order only", async () => {
    const user = userEvent.setup();
    const { onMove } = setup();
    cardEl("c").focus();
    await user.keyboard("m");
    expect(screen.getByRole("menuitem", { name: /Top of this column/ })).toBeInTheDocument();
    await user.keyboard("t");
    expect(onMove.mock.calls[0]![0].sortKey! < "a0").toBe(true);
  });

  it("omits Top and Bottom in a sorted view", async () => {
    const user = userEvent.setup();
    setup({ ordering: "sorted" });
    cardEl("c").focus();
    await user.keyboard("m");
    expect(screen.queryByRole("menuitem", { name: /Top of this column/ })).toBeNull();
  });

  it("opens on right-click and closes with Escape without moving", async () => {
    const user = userEvent.setup();
    const { onMove } = setup();
    fireEvent.contextMenu(cardEl("b"), { clientX: 30, clientY: 50 });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe("IssueBoard leased card", () => {
  const leased = () =>
    makeColumns({
      backlog: [
        card("a", "backlog", "a0", {
          lease: { agentName: "Claude", expiresAt: Date.now() + 14 * 60_000, runUrlMode: "link" },
        }),
      ],
    });

  it("asks before moving, and Cancel sends no write", async () => {
    const user = userEvent.setup();
    const { onMove } = setup({}, leased());
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    expect(await screen.findByText(/A is leased by Claude/)).toBeInTheDocument();
    expect(onMove).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onMove).not.toHaveBeenCalled();
  });

  it("Move anyway sends the move", async () => {
    const user = userEvent.setup();
    const { onMove } = setup({}, leased());
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    await user.click(await screen.findByRole("button", { name: "Move anyway" }));
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it("Release lease and move releases first, then moves; hidden when the member may not release", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    const onReleaseLease = vi.fn(async () => void order.push("release"));
    const { onMove } = setup({ canReleaseLease: () => true, onReleaseLease }, leased());
    onMove.mockImplementation(() => void order.push("move"));
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    await user.click(await screen.findByRole("button", { name: "Release lease and move" }));
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["release", "move"]);
  });

  it("does not offer Release when the member cannot release", async () => {
    const user = userEvent.setup();
    setup({ canReleaseLease: () => false, onReleaseLease: vi.fn() }, leased());
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    await screen.findByRole("button", { name: "Move anyway" });
    expect(screen.queryByRole("button", { name: "Release lease and move" })).toBeNull();
  });
});

describe("IssueBoard column scroll", () => {
  it("scrolls the cards of the column under a drag near its bottom, not the board", async () => {
    setup();
    const column = document.querySelector<HTMLElement>('[data-board-column="todo"]')!;
    const cards = column.querySelector<HTMLElement>("[data-board-cards]")!;
    // An own property: `spyOn` would reuse the prototype's mock and change every element.
    cards.getBoundingClientRect = () => ({ top: 40, bottom: 400 }) as DOMRect;

    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 300, 200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cards.scrollTop).toBe(0);

    pointer("pointerMove", 300, 390);
    await waitFor(() => expect(cards.scrollTop).toBeGreaterThan(0));
    expect(screen.getByRole("region", { name: "Issue board" }).scrollTop).toBe(0);
    pointer("pointerCancel", 300, 390);
  });
});

describe("IssueBoard scroll memory", () => {
  it("restores the remembered horizontal scroll and reports new positions", () => {
    const onScrollLeft = vi.fn();
    render(
      <IssueBoard
        columns={makeColumns()}
        ordering="manual"
        onMove={vi.fn()}
        onOpen={vi.fn()}
        initialScrollLeft={120}
        onScrollLeft={onScrollLeft}
      />,
    );
    const board = screen.getByRole("region", { name: "Issue board" });
    expect(board.scrollLeft).toBe(120);
    board.scrollLeft = 300;
    fireEvent.scroll(board);
    expect(onScrollLeft).toHaveBeenLastCalledWith(300);
  });
});

describe("IssueBoard drag render isolation", () => {
  it("moves the drag ghost via the DOM and commits 0 times for 50 same-slot pointermoves", () => {
    const onMove = vi.fn();
    const commits = { count: 0 };
    render(
      <Profiler
        id="board"
        onRender={() => {
          commits.count += 1;
        }}
      >
        <IssueBoard columns={makeColumns()} ordering="manual" onMove={onMove} onOpen={vi.fn()} />
      </Profiler>,
    );
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 95);
    const ghost = document.querySelector<HTMLElement>("[data-board-ghost]");
    expect(ghost).not.toBeNull();
    expect(commits.count).toBeGreaterThan(0);
    commits.count = 0;

    const before = ghost!.style.transform;
    for (let index = 0; index < 50; index += 1) {
      pointer("pointerMove", 240 + index * 0.25, 95 + index * 0.1);
    }
    expect(commits.count).toBe(0);
    expect(ghost!.style.transform).not.toBe(before);
    expect(ghost!.style.transform).toContain("translate3d");
    expect(ghost!.style.transform).toContain("scale(1.02)");

    pointer("pointerUp", 250, 98);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0]![0]).toMatchObject({ statusId: "todo", fromStatusId: "backlog" });
  });

  it("recomputes the drop slot right before dropping after the rows changed", () => {
    const onMove = vi.fn();
    const view = (columns: BoardColumnData[]) => (
      <IssueBoard columns={columns} ordering="manual" onMove={onMove} onOpen={vi.fn()} />
    );
    const { rerender } = render(view(makeColumns()));
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 200);
    expect(document.querySelector("[data-board-ghost]")).not.toBeNull();

    // A replica update adds a card to the target column before the pointer lifts.
    rerender(
      view(
        makeColumns({
          todo: [card("b", "todo", "a0"), card("c", "todo", "a1"), card("x", "todo", "a2")],
        }),
      ),
    );
    pointer("pointerUp", 240, 200);
    expect(onMove).toHaveBeenCalledTimes(1);
    const move = onMove.mock.calls[0]![0];
    // Recomputing from the live layout puts it below the new card x (rank after a2).
    expect(move).toMatchObject({ statusId: "todo", position: 4 });
    expect(move.sortKey! > "a2").toBe(true);
  });

  it("cancels the drag when the source card vanished before the drop", () => {
    const onMove = vi.fn();
    const view = (columns: BoardColumnData[]) => (
      <IssueBoard columns={columns} ordering="manual" onMove={onMove} onOpen={vi.fn()} />
    );
    const { rerender } = render(view(makeColumns()));
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 95);

    rerender(view(makeColumns({ backlog: [] })));
    pointer("pointerUp", 240, 95);
    expect(onMove).not.toHaveBeenCalled();
    expect(document.querySelector("[data-board-ghost]")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/cancelled/i);
  });
});

describe("IssueBoard review fixes", () => {
  it("treats a cancelled pointer as a cancel, never a drop", () => {
    const { onMove } = setup();
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 95);
    pointer("pointerCancel", 240, 95);
    expect(onMove).not.toHaveBeenCalled();
    expect(document.querySelector("[data-board-ghost]")).toBeNull();
  });

  it("says why when releasing the lease fails, and does not move", async () => {
    const user = userEvent.setup();
    const onRefuse = vi.fn();
    const onReleaseLease = vi.fn(async () => {
      throw new Error("nope");
    });
    const { onMove } = setup(
      { canReleaseLease: () => true, onReleaseLease, onRefuse },
      makeColumns({
        backlog: [
          card("a", "backlog", "a0", {
            lease: { agentName: "Claude", expiresAt: Date.now() + 60_000, runUrlMode: "link" },
          }),
        ],
      }),
    );
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    await user.click(await screen.findByRole("button", { name: "Release lease and move" }));
    await waitFor(() => expect(onRefuse).toHaveBeenCalledWith(expect.stringMatching(/not moved/)));
    expect(onMove).not.toHaveBeenCalled();
  });

  it("gives focus back to the card when the move remounts it in another column", async () => {
    const user = userEvent.setup();
    const onMove = vi.fn();
    const view = render(
      <IssueBoard columns={makeColumns()} ordering="manual" onMove={onMove} onOpen={vi.fn()} />,
    );
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    expect(onMove).toHaveBeenCalledTimes(1);
    // The replica now holds the card in Todo; the old node is gone and focus fell to the page.
    view.rerender(
      <IssueBoard
        columns={makeColumns({
          backlog: [],
          todo: [card("a", "todo", "a05"), card("b", "todo", "a0"), card("c", "todo", "a1")],
        })}
        ordering="manual"
        onMove={onMove}
        onOpen={vi.fn()}
      />,
    );
    await waitFor(() => expect(document.activeElement).toBe(cardEl("a")));
  });
});

describe("IssueBoard finished drop", () => {
  // The replica applies a write a moment after the drop, so the board holds the move itself.
  const columnOf = (id: string) =>
    document.querySelectorAll(`[data-board-card="${id}"]`).length === 1
      ? cardEl(id).closest<HTMLElement>("[data-board-column]")!.dataset.boardColumn
      : `${document.querySelectorAll(`[data-board-card="${id}"]`).length} cards`;
  const idsIn = (status: string) =>
    [...document.querySelectorAll(`[data-board-column="${status}"] [data-board-card]`)].map(
      (el) => (el as HTMLElement).dataset.boardCard,
    );
  const view = (columns: BoardColumnData[], onMove: IssueBoardProps["onMove"]) => (
    <IssueBoard columns={columns} ordering="manual" onMove={onMove} onOpen={vi.fn()} />
  );

  it("keeps the card in the target column while the write is still in flight", async () => {
    const user = userEvent.setup();
    const onMove = vi.fn(() => new Promise<void>(() => undefined));
    render(view(makeColumns(), onMove));
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(columnOf("a")).toBe("todo");
    expect(idsIn("todo")).toEqual(["a", "b", "c"]);
    expect(idsIn("backlog")).toEqual([]);
  });

  it("places the card at the slot it was dropped in", async () => {
    const user = userEvent.setup();
    render(
      view(
        makeColumns(),
        vi.fn(() => new Promise<void>(() => undefined)),
      ),
    );
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight}{ArrowDown} ");
    expect(idsIn("todo")).toEqual(["b", "a", "c"]);
  });

  it("shows a pointer drop at once too, and lets the next drag start from it", async () => {
    const user = userEvent.setup();
    render(
      view(
        makeColumns(),
        vi.fn(() => new Promise<void>(() => undefined)),
      ),
    );
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 240, 100);
    pointer("pointerMove", 240, 95);
    pointer("pointerUp", 240, 95);
    expect(idsIn("todo")).toEqual(["b", "a", "c"]);
    expect(columnOf("a")).toBe("todo");
    cardEl("a").focus();
    await user.keyboard(" ");
    expect(screen.getByRole("status")).toHaveTextContent(/Picked up A\. Todo, position 2 of 3/);
  });

  it("does not double the card when the rows later show the move", async () => {
    const user = userEvent.setup();
    const onMove = vi.fn(() => new Promise<void>(() => undefined));
    const { rerender } = render(view(makeColumns(), onMove));
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    const { sortKey } = (onMove.mock.calls[0] as unknown as [BoardMove])[0];
    rerender(
      view(
        makeColumns({
          backlog: [],
          todo: [
            card("a", "todo", sortKey!),
            card("b", "todo", "a0"),
            card("c", "todo", "a1"),
          ].sort((x, y) => (x.sortKey < y.sortKey ? -1 : 1)),
        }),
        onMove,
      ),
    );
    expect(document.querySelectorAll('[data-board-card="a"]')).toHaveLength(1);
    expect(columnOf("a")).toBe("todo");
    // The rows are the truth now: a later change of them is not held back by the finished move.
    rerender(view(makeColumns({ backlog: [card("a", "backlog", "a0")] }), onMove));
    expect(columnOf("a")).toBe("backlog");
  });

  it("puts the card back when the write fails", async () => {
    const user = userEvent.setup();
    const onMove = vi.fn(() => Promise.reject(new Error("offline")));
    render(view(makeColumns(), onMove));
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    await waitFor(() => expect(columnOf("a")).toBe("backlog"));
    expect(idsIn("todo")).toEqual(["b", "c"]);
  });

  it("lets a failed older write leave a newer move of the same card alone", async () => {
    const user = userEvent.setup();
    const writes: Array<(error: Error) => void> = [];
    const onMove = vi.fn(() => new Promise<void>((_, reject) => writes.push(reject)));
    render(view(makeColumns(), onMove));
    await user.click(screen.getByRole("button", { name: "Expand Done" }));
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    cardEl("a").focus();
    await user.keyboard(" {ArrowRight} ");
    expect(columnOf("a")).toBe("done");
    await act(async () => writes[0]!(new Error("first failed")));
    expect(columnOf("a")).toBe("done");
    await act(async () => writes[1]!(new Error("second failed")));
    await waitFor(() => expect(columnOf("a")).toBe("backlog"));
  });

  it("gives up on a write that never lands, so the card cannot stay pinned", () => {
    vi.useFakeTimers();
    try {
      render(
        view(
          makeColumns(),
          vi.fn(() => new Promise<void>(() => undefined)),
        ),
      );
      pointer("pointerDown", 20, 60, cardEl("a"));
      pointer("pointerMove", 240, 100);
      pointer("pointerMove", 240, 95);
      pointer("pointerUp", 240, 95);
      expect(columnOf("a")).toBe("todo");
      act(() => void vi.advanceTimersByTime(5000));
      expect(columnOf("a")).toBe("backlog");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("IssueBoard column count", () => {
  it("counts issues without draft creates, and shows the drafts apart as '+N draft'", () => {
    const draft = card("x", "todo", "", { draft: true, issueKey: null });
    setup({}, makeColumns({ todo: [card("b", "todo", "a0"), card("c", "todo", "a1"), draft] }));
    const todo = screen.getByRole("region", { name: "Todo" });
    expect(within(todo).getByText("2")).toBeInTheDocument();
    expect(within(todo).queryByText("3")).toBeNull();
    expect(within(todo).getByText("+1 draft")).toBeInTheDocument();
  });
});

describe("IssueBoard strips", () => {
  it("draws an empty column and a completed one as strips, with a + that adds to that status", async () => {
    const onAdd = vi.fn();
    setup({ onAdd }, makeColumns({ done: [card("d", "done", "a0")] }));
    expect(screen.getByRole("button", { name: "Expand Done" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(cardEl("d")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add issue to Done" }));
    expect(onAdd).toHaveBeenCalledWith("done");
  });

  it("expands a strip on click, and collapses the column again from its chevron", async () => {
    setup({}, makeColumns({ done: [card("d", "done", "a0")] }));
    await userEvent.click(screen.getByRole("button", { name: "Expand Done" }));
    expect(cardEl("d")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Collapse Done" }));
    expect(cardEl("d")).toBeNull();
    expect(screen.getByRole("button", { name: "Expand Done" })).toBeInTheDocument();
  });

  it("collapses a non-empty open column to a rail from its chevron, and expands it again", async () => {
    setup({}, makeColumns());
    expect(cardEl("b")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Collapse Todo" }));
    expect(cardEl("b")).toBeNull();
    expect(screen.getByRole("button", { name: "Expand Todo" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await userEvent.click(screen.getByRole("button", { name: "Expand Todo" }));
    expect(cardEl("b")).not.toBeNull();
    expect(cardEl("c")).not.toBeNull();
  });

  it("keeps a strip a drop target: a card dropped on it lands at the end of that column", () => {
    const { onMove } = setup({}, makeColumns({ done: [card("d", "done", "a0")] }));
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 500, 100);
    pointer("pointerMove", 500, 105);
    pointer("pointerUp", 500, 105);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0]![0]).toMatchObject({
      statusId: "done",
      fromStatusId: "backlog",
      position: 2,
      total: 2,
    });
  });

  it("passes over a strip with the arrow keys, so a card is never lifted into a hidden column", async () => {
    const { onMove } = setup();
    cardEl("c").focus();
    await userEvent.keyboard(" {ArrowRight} ");
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe("IssueBoard column header", () => {
  it("adds an issue to its status from the + at the right of an open column", async () => {
    const onAdd = vi.fn();
    setup({ onAdd });
    await userEvent.click(screen.getByRole("button", { name: "Add issue to Todo" }));
    expect(onAdd).toHaveBeenCalledWith("todo");
  });

  it("collapses an open column from its title, which is the one collapse control", async () => {
    setup({}, makeColumns());
    await userEvent.click(screen.getByRole("button", { name: "Collapse Todo" }));
    expect(cardEl("b")).toBeNull();
    expect(screen.getByRole("button", { name: "Expand Todo" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("marks the peeked card as selected", () => {
    setup({ selectedId: "b" });
    expect(cardEl("b").querySelector('[aria-current="true"]')).not.toBeNull();
    expect(cardEl("c").querySelector('[aria-current="true"]')).toBeNull();
  });
});

describe("IssueBoard card context menu", () => {
  const cardActions = () => ({
    moveTargets: [{ id: "t2", name: "Platform", key: "PLT" }],
    onCopyId: vi.fn(),
    onArchive: vi.fn(),
    onMove: vi.fn(),
    onDelete: vi.fn(),
    properties: {
      status: {
        options: [
          { value: "backlog", label: "Backlog" },
          { value: "todo", label: "Todo" },
          { value: "done", label: "Done" },
        ],
        value: "backlog",
        onChange: vi.fn(),
      },
      priority: { options: [], value: null, onChange: vi.fn() },
      assignee: { options: [], value: "", onChange: vi.fn() },
      labels: { options: [], value: [], onChange: vi.fn() },
    },
  });
  const labels = () =>
    screen
      .getAllByRole("menuitem")
      .map((item) => item.getAttribute("aria-label") ?? item.textContent);

  it("lists properties, Copy, Move to team, Archive and Delete, on right-click", async () => {
    setup({ cardActions });
    fireEvent.contextMenu(cardEl("a"));
    await screen.findByRole("menu", { name: "Issue actions" });
    expect(labels()).toEqual([
      "StatusS",
      "PriorityP",
      "AssigneeA",
      "Labels",
      "Copy",
      "Move to team",
      "Archive issue",
      "Delete issue",
    ]);
    expect(screen.queryByRole("menuitem", { name: "Move to status" })).toBeNull();
    expect(screen.queryByRole("menu", { name: "Move to" })).toBeNull();
  });

  it("moves the card from the Status submenu through moveCardTo, keeping a rank", async () => {
    const user = userEvent.setup();
    const { onMove } = setup({ cardActions });
    cardEl("a").focus();
    await user.keyboard("{ContextMenu}");
    const submenu = await screen.findByRole("menuitem", { name: "Status" });
    act(() => submenu.focus());
    await user.keyboard("{ArrowRight}");
    const done = await screen.findByRole("menuitemradio", { name: "Done" });
    act(() => done.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    expect(onMove.mock.calls[0]![0]).toMatchObject({ statusId: "done" });
    expect(typeof onMove.mock.calls[0]![0].sortKey).toBe("string");
  });

  it("puts focus on the card after a Status pick moves it to another column", async () => {
    const user = userEvent.setup();
    const { onMove } = setup({ cardActions });
    fireEvent.contextMenu(cardEl("a"));
    const submenu = await screen.findByRole("menuitem", { name: "Status" });
    act(() => submenu.focus());
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitemradio", { name: "Todo" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(cardEl("a").closest("[data-board-column]")).toHaveAttribute(
        "data-board-column",
        "todo",
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(cardEl("a"));
  });

  it("keeps focus in the lease dialog after a Status pick on a leased card", async () => {
    const user = userEvent.setup();
    const leased = makeColumns({
      backlog: [
        card("a", "backlog", "a0", {
          lease: { agentName: "Claude", expiresAt: Date.now() + 60_000, runUrlMode: "link" },
        }),
      ],
    });
    const { onMove } = setup({ cardActions }, leased);
    fireEvent.contextMenu(cardEl("a"));
    const submenu = await screen.findByRole("menuitem", { name: "Status" });
    act(() => submenu.focus());
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitemradio", { name: "Todo" }));
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("disables only Status with the moveBlock reason while other properties stay on", async () => {
    setup({ cardActions, moveBlock: () => "This issue is still syncing." });
    fireEvent.contextMenu(cardEl("a"));
    const status = await screen.findByRole("menuitem", { name: "Status" });
    expect(status).toHaveAttribute("aria-disabled", "true");
    expect(status).toHaveAccessibleDescription("This issue is still syncing.");
    expect(within(status).getByText("This issue is still syncing.")).toBeVisible();
    for (const name of ["Priority", "Assignee", "Labels"]) {
      expect(screen.getByRole("menuitem", { name })).not.toHaveAttribute("aria-disabled", "true");
    }
  });

  it("lets propertiesBlock win over moveBlock on the Status entry", async () => {
    const actions = () => ({ ...cardActions(), propertiesBlock: "Publish the draft to edit it." });
    setup({ cardActions: actions, moveBlock: () => "This issue is still syncing." });
    fireEvent.contextMenu(cardEl("a"));
    for (const name of ["Status", "Priority", "Assignee", "Labels"]) {
      const item = await screen.findByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("Publish the draft to edit it.");
    }
    const status = screen.getByRole("menuitem", { name: "Status" });
    expect(within(status).queryByText("This issue is still syncing.")).toBeNull();
  });

  it("keeps Top and Bottom of the column reachable in the Status submenu", async () => {
    const user = userEvent.setup();
    const { onMove } = setup({ cardActions });
    fireEvent.contextMenu(cardEl("c"));
    const submenu = await screen.findByRole("menuitem", { name: "Status" });
    act(() => submenu.focus());
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitem", { name: "Top of this column" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Bottom of this column" })).toBeVisible();
    const top = screen.getByRole("menuitem", { name: "Top of this column" });
    act(() => top.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    expect(onMove.mock.calls[0]![0]).toMatchObject({ statusId: "todo" });
  });

  it("opens with Shift+F10, and M still opens the quick move menu", async () => {
    const user = userEvent.setup();
    setup({ cardActions });
    cardEl("a").focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(await screen.findByRole("menu", { name: "Issue actions" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    cardEl("a").focus();
    await user.keyboard("m");
    expect(screen.getByRole("menu", { name: "Move to" })).toBeInTheDocument();
  });

  it("keeps the properties off with the reason while the card cannot change", async () => {
    const actions = () => ({ ...cardActions(), propertiesBlock: "This issue is still syncing." });
    setup({ cardActions: actions });
    fireEvent.contextMenu(cardEl("a"));
    for (const name of ["Status", "Priority", "Assignee", "Labels"]) {
      const item = await screen.findByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("This issue is still syncing.");
    }
  });

  it("still drags a card to another column", () => {
    const { onMove, onOpen } = setup({ cardActions });
    pointer("pointerDown", 20, 60, cardEl("a"));
    pointer("pointerMove", 250, 60);
    pointer("pointerUp", 250, 60);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0]![0]).toMatchObject({ statusId: "todo" });
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe("IssueBoard property shortcuts", () => {
  function propertyActions() {
    const status = vi.fn();
    const priority = vi.fn();
    const assignee = vi.fn();
    const actions: IssueActionsMenuProps = {
      moveTargets: [],
      onArchive: vi.fn(),
      onMove: vi.fn(),
      properties: {
        status: {
          options: [
            { value: "backlog", label: "Backlog" },
            { value: "todo", label: "Todo" },
            { value: "done", label: "Done" },
          ],
          value: "backlog",
          onChange: status,
        },
        priority: {
          options: [
            { value: "0", label: "No priority" },
            { value: "2", label: "High" },
          ],
          value: "2",
          onChange: priority,
        },
        assignee: {
          options: [
            { value: "", label: "Unassigned" },
            { value: "m1", label: "Ada" },
          ],
          value: "m1",
          onChange: assignee,
        },
      },
    };
    return { actions, status, priority, assignee };
  }

  it("opens Priority and Assignee for the focused card, and returns focus on Escape", async () => {
    const user = userEvent.setup();
    const { actions, priority, assignee } = propertyActions();
    setup({ cardActions: () => actions });
    cardEl("a").focus();
    await user.keyboard("p");
    expect(await screen.findByRole("menu", { name: "Priority" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "High" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByRole("menuitemradio", { name: "Done" })).toBeNull();
    expect(priority).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(cardEl("a")).toHaveFocus());

    await user.keyboard("a");
    expect(await screen.findByRole("menu", { name: "Assignee" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(assignee).not.toHaveBeenCalled();
    expect(cardEl("a")).toHaveFocus();
  });

  it("moves Status through the card move, keeps a rank, and focuses the moved card", async () => {
    const user = userEvent.setup();
    const { actions, status } = propertyActions();
    const { onMove } = setup({ cardActions: () => actions });
    cardEl("a").focus();
    await user.keyboard("s");
    await screen.findByRole("menu", { name: "Status" });
    await user.click(screen.getByRole("menuitemradio", { name: "Todo" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    expect(onMove.mock.calls[0]![0]).toMatchObject({ statusId: "todo" });
    expect(typeof onMove.mock.calls[0]![0].sortKey).toBe("string");
    expect(status).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(cardEl("a").closest("[data-board-column]")).toHaveAttribute(
        "data-board-column",
        "todo",
      ),
    );
    await waitFor(() => expect(cardEl("a")).toHaveFocus());
  });

  it("does nothing while a card is lifted, and keeps the lift", async () => {
    const user = userEvent.setup();
    const { actions, status } = propertyActions();
    const { onMove } = setup({ cardActions: () => actions });
    cardEl("a").focus();
    await user.keyboard(" ");
    expect(cardEl("a")).toHaveAttribute("data-board-lifted", "true");
    await user.keyboard("s");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(cardEl("a")).toHaveAttribute("data-board-lifted", "true");
    expect(status).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
  });

  it("does nothing for a card whose properties are blocked", async () => {
    const user = userEvent.setup();
    const { actions } = propertyActions();
    setup({
      cardActions: () => ({ ...actions, propertiesBlock: "You are not in this team." }),
    });
    cardEl("a").focus();
    await user.keyboard("s");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
