import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardCardItem, BoardColumnData, BoardMove } from "./board-model";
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
