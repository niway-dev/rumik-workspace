import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardCardItem, BoardColumnData } from "./board-model";
import type { IssueActionsMenuProps } from "../issue-actions-menu";
import { firstCard } from "./card-window";
import { IssueBoard } from "./issue-board";

const VIEW = 600;
const BUILT = 120;
const GAP = 8;

const many = (statusId: string, count: number): BoardCardItem[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${statusId}-${index}`,
    statusId,
    sortKey: `a${String(index).padStart(4, "0")}`,
    issueKey: `${statusId}-${index}`.toUpperCase(),
    title: `Title ${statusId} ${index}`,
    statusCategory: "unstarted",
    statusName: statusId,
    priority: 0,
    labels: [],
    assigneeName: null,
    draft: false,
    edited: false,
  }));

const columnsOf = (todo: number, doing: number): BoardColumnData[] => [
  { status: { id: "todo", name: "Todo", category: "unstarted" }, items: many("todo", todo) },
  { status: { id: "doing", name: "Doing", category: "started" }, items: many("doing", doing) },
];

const cardsOf = (statusId: string) => [
  ...document.querySelectorAll<HTMLElement>(`[data-board-card^="${statusId}-"]`),
];
const cardEl = (id: string) => document.querySelector<HTMLElement>(`[data-board-card="${id}"]`)!;
const isBuilt = (card: HTMLElement) => card.childElementCount > 0;
const builtOf = (statusId: string) => cardsOf(statusId).filter(isBuilt).length;
const scrollerOf = (statusId: string) =>
  document.querySelector<HTMLElement>(`[data-board-column="${statusId}"] [data-board-cards]`)!;
const heightOf = (card: HTMLElement) =>
  card.style.height === "" ? BUILT : Number.parseFloat(card.style.height);

// jsdom has no layout: each column is a 600px scroller whose cards stack by their own heights.
function mockLayout(sheet: HTMLStyleElement) {
  sheet.textContent = "[data-board-cards] { overflow-y: auto }";
  document.head.append(sheet);
  const contentOf = (scroller: HTMLElement) =>
    [...scroller.querySelectorAll<HTMLElement>("[data-board-card]")].reduce(
      (sum, card) => sum + heightOf(card) + GAP,
      0,
    );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(VIEW);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return contentOf(this);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches("[data-board-card]")) {
      const scroller = this.closest<HTMLElement>("[data-board-cards]")!;
      let top = -scroller.scrollTop;
      for (const card of scroller.querySelectorAll<HTMLElement>("[data-board-card]")) {
        if (card === this) break;
        top += heightOf(card) + GAP;
      }
      return new DOMRect(0, top, 200, heightOf(this));
    }
    return new DOMRect(0, 0, 200, VIEW);
  });
}

const sheet = document.createElement("style");
beforeEach(() => mockLayout(sheet));
afterEach(() => {
  sheet.remove();
  vi.restoreAllMocks();
});

function setup(todo = 200, doing = 200) {
  const onVisibleChange = vi.fn();
  render(
    <IssueBoard
      columns={columnsOf(todo, doing)}
      ordering="manual"
      onMove={() => undefined}
      onOpen={() => undefined}
      onVisibleChange={onVisibleChange}
      cardActions={() => ({ moveTargets: [] }) as unknown as IssueActionsMenuProps}
    />,
  );
  return { onVisibleChange };
}

function scrollTo(statusId: string, top: number) {
  const scroller = scrollerOf(statusId);
  scroller.scrollTop = top;
  act(() => void fireEvent.scroll(scroller));
}

describe("firstCard", () => {
  it("finds the first accepted index, and the count when there is none", () => {
    expect(firstCard(10, (index) => index >= 7)).toBe(7);
    expect(firstCard(10, () => true)).toBe(0);
    expect(firstCard(10, () => false)).toBe(10);
    expect(firstCard(0, () => true)).toBe(0);
  });
});

describe("the board's card window", () => {
  it("keeps a box for every card and builds only the ones near the screen", () => {
    const { onVisibleChange } = setup();
    expect(cardsOf("todo")).toHaveLength(200);
    expect(builtOf("todo")).toBeGreaterThan(5);
    expect(builtOf("todo")).toBeLessThan(30);
    expect(isBuilt(cardEl("todo-0"))).toBe(true);
    expect(isBuilt(cardEl("todo-199"))).toBe(false);
    expect(cardEl("todo-199")).toHaveAccessibleName("TODO-199, Title todo 199");
    expect(onVisibleChange.mock.lastCall![0]).toHaveLength(400);
  });

  it("gives a menu only to the built cards", () => {
    setup();
    const built = document.querySelectorAll("[data-board-card] [data-issue-title]").length;
    const menus = document.querySelectorAll("[data-slot='context-menu-trigger']").length;
    expect(menus).toBe(built);
  });

  it("builds every card of a short column", () => {
    setup(30, 31);
    expect(builtOf("todo")).toBe(30);
    expect(builtOf("doing")).toBeLessThan(31);
  });

  it("builds the cards a scroll reaches and drops the ones it leaves", () => {
    setup();
    scrollTo("todo", 9000);
    expect(isBuilt(cardEl("todo-80"))).toBe(true);
    expect(isBuilt(cardEl("todo-1"))).toBe(false);
    expect(cardEl("todo-1").style.height).toBe(`${BUILT}px`);
  });

  it("keeps the cards on screen in place when the ones above them change height", () => {
    setup();
    const scroller = scrollerOf("todo");
    scroller.scrollTop = 9000;
    const seen = cardsOf("todo").find((card) => card.getBoundingClientRect().bottom > 0)!;
    const before = seen.getBoundingClientRect().top;
    act(() => void fireEvent.scroll(scroller));
    expect(cardEl(seen.dataset.boardCard!).getBoundingClientRect().top).toBe(before);
    expect(scroller.scrollTop).toBeGreaterThan(9000);
  });

  it("stays at the end when the last cards turn out taller", () => {
    setup();
    const scroller = scrollerOf("todo");
    const guessed = scroller.scrollHeight;
    scrollTo("todo", guessed - VIEW);
    expect(scroller.scrollHeight).toBeGreaterThan(guessed);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  });

  it("moves focus to a card of another column that had no content yet", async () => {
    setup();
    scrollTo("todo", 9000);
    act(() => cardEl("todo-80").focus());
    fireEvent.keyDown(cardEl("todo-80"), { key: "ArrowRight" });
    await waitFor(() => expect(cardEl("doing-80")).toHaveFocus());
    expect(isBuilt(cardEl("doing-80"))).toBe(true);
  });

  it("keeps focus on a far card that something else focuses", async () => {
    setup();
    act(() => cardEl("todo-150").focus());
    await waitFor(() => expect(isBuilt(cardEl("todo-150"))).toBe(true));
    expect(cardEl("todo-150")).toHaveFocus();
  });

  it("keeps the focused card built after it scrolls away", () => {
    setup();
    act(() => cardEl("todo-2").focus());
    scrollTo("todo", 15000);
    expect(isBuilt(cardEl("todo-2"))).toBe(true);
    expect(cardEl("todo-2")).toHaveFocus();
    expect(isBuilt(cardEl("todo-3"))).toBe(false);
  });

  it("opens the menu of a card that a scroll built", async () => {
    setup();
    scrollTo("todo", 9000);
    fireEvent.contextMenu(cardEl("todo-80"));
    expect(await screen.findByRole("menu")).toBeInTheDocument();
  });
});
