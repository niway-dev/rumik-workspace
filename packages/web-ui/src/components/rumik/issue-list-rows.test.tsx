import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueList, type IssueListGroup } from "./issue-list";

type Item = { id: string };

const ROW = 38;
const VIEW = 760;
const group = (key: string, count: number): IssueListGroup<Item> => ({
  key,
  label: key,
  items: Array.from({ length: count }, (_, index) => ({ id: `${key}${index}` })),
});
const renderRow = (item: Item) => (
  <button type="button" data-issue-title>
    {item.id}
  </button>
);

let scrollTop = 0;

/** jsdom has no layout: the scroller is `VIEW` tall at 0, and every block is as tall as its rows. */
beforeEach(() => {
  scrollTop = 0;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = this.hasAttribute("data-testid") ? 0 : -scrollTop;
    return { top, bottom: top + VIEW } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

function list(props: Partial<Parameters<typeof IssueList<Item>>[0]> = {}) {
  return (
    <div data-testid="scroller" style={{ overflowY: "auto" }}>
      <IssueList groups={[group("a", 1000)]} renderRow={renderRow} {...props} />
    </div>
  );
}
const scrollToRow = (index: number) => {
  scrollTop = index * ROW;
  act(() => void fireEvent.scroll(screen.getByTestId("scroller")));
};
const drawn = () =>
  [...document.querySelectorAll("[data-issue-row]")].map((row) =>
    row.getAttribute("data-issue-row"),
  );
const height = () => {
  const gaps = [...document.querySelectorAll<HTMLElement>("section [aria-hidden][style*=height]")];
  return gaps.reduce((sum, gap) => sum + parseFloat(gap.style.height), drawn().length * ROW);
};

describe("IssueList with many rows", () => {
  it("draws only the rows near the screen and keeps the full height", () => {
    render(list());
    expect(drawn()).toHaveLength(40);
    expect(height()).toBe(1000 * ROW);
    scrollToRow(500);
    expect(drawn()).toContain("a500");
    expect(drawn()).not.toContain("a0");
    expect(drawn()).toHaveLength(60);
    expect(height()).toBe(1000 * ROW);
  });

  it("keeps the element of a row that stays on screen", () => {
    render(list());
    const row = screen.getByText("a30");
    scrollToRow(20);
    expect(screen.getByText("a30")).toBe(row);
  });

  it("draws every row of a short group", () => {
    render(list({ groups: [group("a", 30)] }));
    expect(drawn()).toHaveLength(30);
  });

  it("reports every row of an open group, drawn or not", () => {
    const onVisibleChange = vi.fn();
    render(list({ onVisibleChange }));
    expect(onVisibleChange.mock.lastCall?.[0]).toHaveLength(1000);
  });

  it("keeps focus on a row that scrolled away, with the rows Tab goes to", () => {
    render(list());
    screen.getByText("a5").focus();
    scrollToRow(500);
    expect(screen.getByText("a5")).toHaveFocus();
    expect(drawn().slice(0, 3)).toEqual(["a4", "a5", "a6"]);
    expect(height()).toBe(1000 * ROW);
  });

  it("draws the open issue wherever the list is, also right after it closes", () => {
    const { rerender } = render(list({ openId: "a800" }));
    expect(drawn()).toContain("a800");
    rerender(list({ openId: null }));
    expect(drawn()).toContain("a800");
  });

  it("draws an issue that is about to take focus", () => {
    render(list({ focusId: "a999" }));
    expect(drawn()).toContain("a999");
  });

  it("keeps the focused row when it moves to another group off screen", () => {
    const { rerender } = render(list());
    screen.getByText("a5").focus();
    const [from, to] = [group("a", 1000), group("b", 1000)];
    const moved = from.items.splice(5, 1);
    rerender(list({ groups: [from, { ...to, items: [...to.items, ...moved] }] }));
    expect(drawn()).toContain("a5");
  });
});
