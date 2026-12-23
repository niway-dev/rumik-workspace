import { render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEW_ITEM_WINDOW_MS, useEnterOnMount } from "../ui/motion";
import { BoardGhost } from "./issue-board/board-card";
import { IssueCard } from "./issue-card";
import { IssueRow } from "./issue-row";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const props = {
  issueKey: "RMK-1",
  title: "Rotate device keys",
  statusCategory: "started" as const,
  statusName: "In Progress",
  priority: 2 as const,
  labels: [],
  assigneeName: null,
  onOpen: () => {},
};

describe("useEnterOnMount", () => {
  it("is true only for an item created inside the window", () => {
    expect(renderHook(() => useEnterOnMount(NOW - 500)).result.current).toBe(true);
    expect(renderHook(() => useEnterOnMount(NOW - NEW_ITEM_WINDOW_MS - 1)).result.current).toBe(
      false,
    );
  });

  it("is false when the creation time is unknown", () => {
    expect(renderHook(() => useEnterOnMount(undefined)).result.current).toBe(false);
    expect(renderHook(() => useEnterOnMount(null)).result.current).toBe(false);
  });

  it("is fixed at mount, so an item does not animate again on a later render", () => {
    const { result, rerender } = renderHook(({ at }) => useEnterOnMount(at), {
      initialProps: { at: NOW - 100 },
    });
    expect(result.current).toBe(true);
    vi.setSystemTime(NOW + 10_000);
    rerender({ at: NOW - 100 });
    expect(result.current).toBe(true);

    const old = renderHook(({ at }) => useEnterOnMount(at), { initialProps: { at: NOW - 60_000 } });
    rerender({ at: NOW });
    old.rerender({ at: NOW });
    expect(old.result.current).toBe(false);
  });
});

describe.each([
  ["IssueCard", IssueCard],
  ["IssueRow", IssueRow],
])("%s entrance", (_name, Component) => {
  const classesOf = (createdAt?: number | null) => {
    const view = render(<Component {...props} createdAt={createdAt} />);
    const root = view.container.firstElementChild as HTMLElement;
    const classes = root.className.split(" ").sort().join(" ");
    view.unmount();
    return classes;
  };

  it("adds the entrance style for a just-created issue only", () => {
    const resting = classesOf(NOW - 60_000);
    expect(classesOf(undefined)).toBe(resting);
    expect(classesOf(null)).toBe(resting);
    expect(classesOf(NOW - 200)).not.toBe(resting);
  });
});

describe("BoardGhost", () => {
  it("never replays the entrance of a card that was just created", () => {
    const sorted = (el: Element) => el.className.split(" ").sort().join(" ");
    const resting = render(<IssueCard {...props} createdAt={NOW - 60_000} />);
    const restingClasses = sorted(resting.container.firstElementChild!);
    resting.unmount();
    const fresh = render(<IssueCard {...props} createdAt={NOW - 200} />);
    const freshClasses = sorted(fresh.container.firstElementChild!);
    fresh.unmount();
    expect(freshClasses).not.toBe(restingClasses);

    const ghost = render(
      <BoardGhost
        item={{ ...props, id: "i1", statusId: "s1", sortKey: "a", createdAt: NOW - 200 }}
        width={240}
        ghostRef={() => undefined}
      />,
    );
    const card = ghost.container.querySelector("[data-board-ghost]")!.firstElementChild!;
    expect(sorted(card)).toBe(restingClasses);
  });
});
