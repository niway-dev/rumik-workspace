import { describe, expect, it } from "vitest";
import type { DesktopLocation } from "../desktop-location";
import {
  MAX_CLOSED,
  MAX_HISTORY,
  MAX_TABS,
  activeTab,
  canGoBack,
  canGoForward,
  createTabsState,
  currentLocation,
  isAtTabCap,
  pinnedCount,
  tabsReducer,
  type TabsAction,
  type TabsState,
} from "../tabs-reducer";

const team = (teamId: string, peekIssueId: string | null = null): DesktopLocation => ({
  kind: "team-issues",
  teamId,
  layout: "list",
  peekIssueId,
});
const SETTINGS: DesktopLocation = { kind: "settings" };

const run = (state: TabsState, ...actions: TabsAction[]) => actions.reduce(tabsReducer, state);
const ids = (state: TabsState) => state.tabs.map((tab) => tab.id);
const where = (state: TabsState, id: string) =>
  currentLocation(state.tabs.find((tab) => tab.id === id)!);

/** Tabs a, b, c over teams t1..t3, `a` active. */
function three(): TabsState {
  // A new tab opens right after the active one, so build left to right.
  return run(
    createTabsState(team("t1"), "a"),
    { type: "new-tab", location: team("t2"), id: "b" },
    { type: "new-tab", location: team("t3"), id: "c" },
    { type: "activate", tabId: "a" },
  );
}

describe("createTabsState", () => {
  it("starts with one active, unpinned tab at the location", () => {
    const state = createTabsState(team("t1"), "a");
    expect(ids(state)).toEqual(["a"]);
    expect(state.activeTabId).toBe("a");
    expect(state.tabs[0]).toMatchObject({ pinned: false, historyIndex: 0 });
    expect(currentLocation(state.tabs[0]!)).toEqual(team("t1"));
    expect(state.closedStack).toEqual([]);
  });
});

describe("new-tab", () => {
  it("opens right after the active tab and activates it", () => {
    const state = run(
      three(),
      { type: "activate", tabId: "b" },
      { type: "new-tab", location: team("t4"), id: "d" },
    );
    expect(ids(state)).toEqual(["a", "b", "d", "c"]);
    expect(state.activeTabId).toBe("d");
  });

  it("can open in the background", () => {
    const state = run(createTabsState(team("t1"), "a"), {
      type: "new-tab",
      location: team("t2"),
      id: "b",
      activate: false,
    });
    expect(state.activeTabId).toBe("a");
    expect(ids(state)).toEqual(["a", "b"]);
  });

  it("opens an identical tab: it bypasses deduplication", () => {
    const state = run(createTabsState(team("t1"), "a"), {
      type: "new-tab",
      location: team("t1"),
      id: "b",
    });
    expect(ids(state)).toEqual(["a", "b"]);
  });

  it("opens right after the pinned tabs when the active tab is pinned", () => {
    const state = run(
      three(),
      { type: "pin", tabId: "a" },
      { type: "new-tab", location: team("t4"), id: "d" },
    );
    expect(ids(state)).toEqual(["a", "d", "b", "c"]);
  });

  it("refuses the 21st tab and returns the same state", () => {
    let state = createTabsState(team("t0"), "x0");
    for (let n = 1; n < MAX_TABS; n++)
      state = run(state, { type: "new-tab", location: team(`t${n}`), id: `x${n}` });
    expect(state.tabs).toHaveLength(MAX_TABS);
    expect(isAtTabCap(state)).toBe(true);
    expect(run(state, { type: "new-tab", location: team("extra"), id: "extra" })).toBe(state);
    // A pinned active tab cannot be navigated in place, so `go` has nowhere to open either.
    const pinned = run(state, { type: "activate", tabId: "x0" }, { type: "pin", tabId: "x0" });
    expect(run(pinned, { type: "go", location: team("extra"), id: "extra" })).toBe(pinned);
    // An unpinned active tab still navigates in place at the cap.
    const active = run(state, { type: "go", location: team("extra"), id: "extra" });
    expect(where(active, active.activeTabId)).toEqual(team("extra"));
  });

  it("ignores an id that is already a tab", () => {
    const state = three();
    expect(run(state, { type: "new-tab", location: team("t9"), id: "b" })).toBe(state);
  });
});

describe("go (clicks inside the window)", () => {
  it("moves the active tab even when another tab shows the place, so Back returns", () => {
    const doc: DesktopLocation = { kind: "docs", docId: "d1", tab: "editor" };
    const state = run(
      three(),
      { type: "new-tab", location: doc, id: "doc", activate: false },
      { type: "go", location: doc, id: "z" },
    );
    expect(state.activeTabId).toBe("a");
    expect(where(state, "a")).toEqual(doc);
    const back = run(state, { type: "back" });
    expect(where(back, "a")).toEqual(team("t1"));
    expect(where(run(back, { type: "forward" }), "a")).toEqual(doc);
  });

  it("leaves a pinned tab alone: it focuses a match, else opens another tab", () => {
    const pinned = run(three(), { type: "pin", tabId: "a" });
    expect(run(pinned, { type: "go", location: team("t3"), id: "z" }).activeTabId).toBe("c");
    const opened = run(pinned, { type: "go", location: team("t9"), id: "z" });
    expect(opened.activeTabId).toBe("z");
    expect(where(opened, "a")).toEqual(team("t1"));
  });
});

describe("peek (opening and closing an issue)", () => {
  const open = (issueId: string | null): TabsAction => ({ type: "peek", issueId });
  const next = (issueId: string): TabsAction => ({ type: "peek", issueId, step: true });
  const start = () => createTabsState(team("t1"), "a");

  it("keeps the list behind the issue, then the issue behind the doc it links to", () => {
    const doc: DesktopLocation = { kind: "docs", docId: "d1", tab: "editor" };
    const state = run(start(), open("i1"), { type: "go", location: doc, id: "z" });
    const issue = run(state, { type: "back" });
    expect(where(issue, "a")).toEqual(team("t1", "i1"));
    expect(where(run(issue, { type: "back" }), "a")).toEqual(team("t1"));
    expect(where(run(issue, { type: "forward" }), "a")).toEqual(doc);
  });

  it("goes back from a sub-issue to its parent", () => {
    const state = run(start(), open("parent"), open("child"), { type: "back" });
    expect(where(state, "a")).toEqual(team("t1", "parent"));
  });

  it("walking with previous and next is one step, so Back returns to the list", () => {
    const state = run(start(), open("i1"), next("i2"), next("i3"));
    expect(where(state, "a")).toEqual(team("t1", "i3"));
    expect(where(run(state, { type: "back" }), "a")).toEqual(team("t1"));
  });

  it("closing goes back to the list, and Forward opens the issue again", () => {
    const state = run(start(), open("i1"), open(null));
    expect(activeTab(state).historyIndex).toBe(0);
    expect(where(run(state, { type: "forward" }), "a")).toEqual(team("t1", "i1"));
  });

  it("closing an issue opened from elsewhere shows its list, with that place still behind", () => {
    const home: DesktopLocation = { kind: "home" };
    const state = run(
      createTabsState(home, "a"),
      { type: "go", location: team("t1", "i1"), id: "z" },
      open(null),
    );
    expect(activeTab(state).history).toEqual([home, team("t1")]);
  });

  it("works inside a pinned tab, and does nothing off a team screen", () => {
    const pinned = run(three(), { type: "pin", tabId: "a" }, open("i1"));
    expect(ids(pinned)).toEqual(["a", "b", "c"]);
    expect(where(pinned, "a")).toEqual(team("t1", "i1"));
    const home = createTabsState({ kind: "home" }, "a");
    expect(run(home, open("i1"))).toBe(home);
  });
});

describe("focus (requests from the tray, links and the recorder)", () => {
  it("focuses the tab that already shows the location", () => {
    const state = run(three(), { type: "focus", location: team("t3"), id: "z" });
    expect(state.activeTabId).toBe("c");
    expect(ids(state)).toEqual(["a", "b", "c"]);
  });

  it("matches an open issue peek in any tab", () => {
    const state = run(
      three(),
      { type: "activate", tabId: "b" },
      { type: "navigate", location: team("t2", "i7"), id: "z" },
      { type: "activate", tabId: "a" },
      { type: "focus", location: team("t2", "i7"), id: "z" },
    );
    expect(state.activeTabId).toBe("b");
  });

  it("navigates the active tab in place when nothing matches", () => {
    const state = run(three(), { type: "focus", location: team("t9"), id: "z" });
    expect(ids(state)).toEqual(["a", "b", "c"]);
    expect(where(state, "a")).toEqual(team("t9"));
    expect(state.tabs[0]!.history).toEqual([team("t1"), team("t9")]);
  });

  it("opens a new tab instead of overwriting a pinned one", () => {
    const state = run(
      three(),
      { type: "pin", tabId: "a" },
      { type: "focus", location: team("t9"), id: "z" },
    );
    expect(where(state, "a")).toEqual(team("t1"));
    expect(ids(state)).toEqual(["a", "z", "b", "c"]);
    expect(state.activeTabId).toBe("z");
  });

  it("focuses a matching tab from a pinned one", () => {
    const state = run(
      three(),
      { type: "pin", tabId: "a" },
      { type: "focus", location: team("t3"), id: "z" },
    );
    expect(state.activeTabId).toBe("c");
    expect(ids(state)).toEqual(["a", "b", "c"]);
  });
});

describe("navigate and replace", () => {
  it("pushes a history entry, dropping the forward ones", () => {
    let state = createTabsState(team("t1"), "a");
    state = run(
      state,
      { type: "navigate", location: team("t1", "i1"), id: "z" },
      { type: "navigate", location: team("t1", "i2"), id: "z" },
      { type: "back" },
    );
    expect(activeTab(state).historyIndex).toBe(1);
    state = run(state, { type: "navigate", location: team("t1", "i3"), id: "z" });
    expect(
      activeTab(state).history.map((l) => (l.kind === "team-issues" ? l.peekIssueId : "s")),
    ).toEqual([null, "i1", "i3"]);
    expect(canGoForward(activeTab(state))).toBe(false);
  });

  it("does not push the current location again", () => {
    const state = createTabsState(team("t1"), "a");
    expect(run(state, { type: "navigate", location: team("t1"), id: "z" })).toBe(state);
  });

  it("bounds the history to 50 entries, dropping the oldest", () => {
    let state = createTabsState(team("t0"), "a");
    for (let n = 1; n <= MAX_HISTORY + 10; n++)
      state = run(state, { type: "navigate", location: team(`t${n}`), id: "z" });
    const tab = activeTab(state);
    expect(tab.history).toHaveLength(MAX_HISTORY);
    expect(tab.historyIndex).toBe(MAX_HISTORY - 1);
    expect(currentLocation(tab)).toEqual(team(`t${MAX_HISTORY + 10}`));
    expect(tab.history[0]).toEqual(team("t11"));
  });

  it("lets a pinned tab change peek and layout inside its team", () => {
    const state = run(
      three(),
      { type: "pin", tabId: "a" },
      { type: "navigate", location: team("t1", "i1"), id: "z" },
    );
    expect(ids(state)).toEqual(["a", "b", "c"]);
    expect(where(state, "a")).toEqual(team("t1", "i1"));
  });

  it("sends a pinned tab's move to another team to a new tab (focusing a match)", () => {
    const pinned = run(three(), { type: "pin", tabId: "a" });
    const opened = run(pinned, { type: "navigate", location: team("t9"), id: "z" });
    expect(ids(opened)).toEqual(["a", "z", "b", "c"]);
    expect(where(opened, "a")).toEqual(team("t1"));
    const focused = run(pinned, { type: "navigate", location: team("t2"), id: "z" });
    expect(focused.activeTabId).toBe("b");
  });

  it("replace rewrites the current entry without growing the history", () => {
    const state = run(createTabsState(team("t1"), "a"), {
      type: "replace",
      location: { ...team("t1"), layout: "board" } as DesktopLocation,
    });
    expect(activeTab(state).history).toHaveLength(1);
    expect(currentLocation(activeTab(state))).toMatchObject({ layout: "board" });
  });

  it("replace rewrites an unpinned tab across roots without growing the history", () => {
    const state = run(createTabsState({ kind: "issues-empty" }, "a"), {
      type: "replace",
      location: team("t1"),
    });
    expect(activeTab(state).history).toEqual([team("t1")]);
    expect(activeTab(state).historyIndex).toBe(0);
  });

  it("replace rewrites a pinned no-team Issues tab in place", () => {
    const state = run(
      createTabsState({ kind: "issues-empty" }, "a"),
      { type: "pin", tabId: "a" },
      { type: "replace", location: team("t1") },
    );
    expect(activeTab(state).history).toEqual([team("t1")]);
    expect(activeTab(state).pinned).toBe(true);
  });

  it("replace never moves a pinned tab off its team", () => {
    const state = run(three(), { type: "pin", tabId: "a" });
    expect(run(state, { type: "replace", location: team("t9") })).toBe(state);
  });
});

describe("history is independent per tab", () => {
  it("back and forward touch only the active tab", () => {
    let state = three();
    state = run(state, { type: "navigate", location: team("t1", "i1"), id: "z" });
    state = run(
      state,
      { type: "activate", tabId: "b" },
      { type: "navigate", location: team("t2", "i2"), id: "z" },
    );
    state = run(state, { type: "back" });
    expect(where(state, "b")).toEqual(team("t2"));
    expect(where(state, "a")).toEqual(team("t1", "i1"));
    expect(canGoBack(state.tabs[1]!)).toBe(false);
    expect(canGoForward(state.tabs[1]!)).toBe(true);
    state = run(state, { type: "forward" });
    expect(where(state, "b")).toEqual(team("t2", "i2"));
  });

  it("is a no-op at the ends", () => {
    const state = createTabsState(team("t1"), "a");
    expect(run(state, { type: "back" })).toBe(state);
    expect(run(state, { type: "forward" })).toBe(state);
  });
});

describe("close", () => {
  it("activates the previous tab, or the next from the first", () => {
    const fromMiddle = run(
      three(),
      { type: "activate", tabId: "b" },
      { type: "close", tabId: "b", now: 1 },
    );
    expect(ids(fromMiddle)).toEqual(["a", "c"]);
    expect(fromMiddle.activeTabId).toBe("a");
    const fromFirst = run(three(), { type: "close", tabId: "a", now: 1 });
    expect(fromFirst.activeTabId).toBe("b");
  });

  it("keeps the active tab when another one closes", () => {
    const state = run(three(), { type: "close", tabId: "c", now: 1 });
    expect(state.activeTabId).toBe("a");
  });

  it("never closes the last tab", () => {
    const state = createTabsState(team("t1"), "a");
    expect(run(state, { type: "close", tabId: "a", now: 1 })).toBe(state);
  });

  it("refuses a pinned tab, but closes it when asked to unpin first", () => {
    const pinned = run(three(), { type: "pin", tabId: "b" });
    expect(run(pinned, { type: "close", tabId: "b", now: 1 })).toBe(pinned);
    const closed = run(pinned, { type: "close", tabId: "b", now: 5, unpin: true });
    expect(ids(closed)).toEqual(["a", "c"]);
    expect(closed.closedStack.at(-1)).toMatchObject({ pinned: true, closedAt: 5 });
  });

  it("records a snapshot of the tab with its history", () => {
    const state = run(
      three(),
      { type: "activate", tabId: "b" },
      { type: "navigate", location: team("t2", "i1"), id: "z" },
      { type: "close", tabId: "b", now: 42 },
    );
    expect(state.closedStack).toEqual([
      { history: [team("t2"), team("t2", "i1")], historyIndex: 1, pinned: false, closedAt: 42 },
    ]);
  });

  it("bounds the closed stack, dropping the oldest", () => {
    let state = createTabsState(team("t0"), "x0");
    for (let n = 1; n <= MAX_CLOSED + 5; n++) {
      state = run(
        state,
        { type: "new-tab", location: team(`t${n}`), id: `x${n}` },
        { type: "close", tabId: `x${n}`, now: n },
      );
    }
    expect(state.closedStack).toHaveLength(MAX_CLOSED);
    expect(state.closedStack[0]!.closedAt).toBe(6);
    expect(state.closedStack.at(-1)!.closedAt).toBe(MAX_CLOSED + 5);
  });

  it("ignores an unknown tab", () => {
    const state = three();
    expect(run(state, { type: "close", tabId: "nope", now: 1 })).toBe(state);
  });
});

describe("close-others", () => {
  it("closes every unpinned tab but the target, keeping pins, and activates the target", () => {
    const state = run(
      three(),
      { type: "new-tab", location: team("t4"), id: "d", activate: false },
      { type: "pin", tabId: "d" },
      {
        type: "close-others",
        tabId: "b",
        now: 9,
      },
    );
    expect(ids(state)).toEqual(["d", "b"]);
    expect(state.activeTabId).toBe("b");
    expect(state.closedStack.map((s) => s.history[0])).toEqual([team("t1"), team("t3")]);
  });

  it("is a no-op when there is nothing to close", () => {
    const state = createTabsState(team("t1"), "a");
    expect(run(state, { type: "close-others", tabId: "a", now: 1 })).toBe(state);
  });
});

describe("reopen", () => {
  it("restores the last closed tab, with its history, as the active tab", () => {
    const closed = run(
      three(),
      { type: "navigate", location: team("t1", "i1"), id: "z" },
      { type: "close", tabId: "a", now: 1 },
    );
    const state = run(closed, { type: "reopen", id: "a2" });
    expect(state.activeTabId).toBe("a2");
    expect(state.closedStack).toEqual([]);
    expect(state.tabs.find((tab) => tab.id === "a2")).toMatchObject({
      pinned: false,
      historyIndex: 1,
      history: [team("t1"), team("t1", "i1")],
    });
  });

  it("reopens most recent first", () => {
    const state = run(
      three(),
      { type: "close", tabId: "b", now: 1 },
      { type: "close", tabId: "c", now: 2 },
      { type: "reopen", id: "n" },
    );
    expect(where(state, "n")).toEqual(team("t3"));
  });

  it("restores a pinned tab among the pins", () => {
    const state = run(
      three(),
      { type: "pin", tabId: "b" },
      { type: "close", tabId: "b", now: 1, unpin: true },
      { type: "reopen", id: "b2" },
    );
    expect(state.tabs[0]).toMatchObject({ id: "b2", pinned: true });
  });

  it("does nothing with an empty stack", () => {
    const state = three();
    expect(run(state, { type: "reopen", id: "n" })).toBe(state);
  });

  it("keeps the snapshot when the cap refuses it", () => {
    let state = createTabsState(team("t0"), "x0");
    for (let n = 1; n < MAX_TABS; n++)
      state = run(state, { type: "new-tab", location: team(`t${n}`), id: `x${n}` });
    state = run(state, { type: "close", tabId: "x5", now: 1 });
    state = run(state, { type: "new-tab", location: team("again"), id: "fill" });
    expect(state.tabs).toHaveLength(MAX_TABS);
    const refused = run(state, { type: "reopen", id: "n" });
    expect(refused).toBe(state);
    expect(refused.closedStack).toHaveLength(1);
  });
});

describe("pin, unpin and reorder", () => {
  it("keeps pinned tabs first", () => {
    const state = run(three(), { type: "pin", tabId: "c" });
    expect(ids(state)).toEqual(["c", "a", "b"]);
    expect(pinnedCount(state)).toBe(1);
    const both = run(state, { type: "pin", tabId: "b" });
    expect(ids(both)).toEqual(["c", "b", "a"]);
    expect(both.tabs.map((t) => t.pinned)).toEqual([true, true, false]);
  });

  it("unpinning drops the tab right after the remaining pins", () => {
    const state = run(
      three(),
      { type: "pin", tabId: "c" },
      { type: "pin", tabId: "b" },
      { type: "unpin", tabId: "c" },
    );
    expect(ids(state)).toEqual(["b", "c", "a"]);
    expect(state.tabs.map((t) => t.pinned)).toEqual([true, false, false]);
  });

  it("pins the current location only: a pin never walks back off its team", () => {
    const state = run(
      three(),
      { type: "navigate", location: team("t7"), id: "z" },
      { type: "pin", tabId: "a" },
    );
    expect(state.tabs[0]).toMatchObject({
      id: "a",
      pinned: true,
      historyIndex: 0,
      history: [team("t7")],
    });
  });

  it("is a no-op to pin a pinned tab or unpin an unpinned one", () => {
    const pinned = run(three(), { type: "pin", tabId: "a" });
    expect(run(pinned, { type: "pin", tabId: "a" })).toBe(pinned);
    expect(run(pinned, { type: "unpin", tabId: "b" })).toBe(pinned);
  });

  it("reorders inside its own region only", () => {
    const state = run(
      three(),
      { type: "pin", tabId: "a" },
      { type: "activate", tabId: "c" },
      { type: "new-tab", location: team("t4"), id: "d", activate: false },
    );
    // a | b c d
    expect(ids(run(state, { type: "reorder", tabId: "d", toIndex: 1 }))).toEqual([
      "a",
      "d",
      "b",
      "c",
    ]);
    expect(ids(run(state, { type: "reorder", tabId: "d", toIndex: 0 }))).toEqual([
      "a",
      "d",
      "b",
      "c",
    ]);
    expect(ids(run(state, { type: "reorder", tabId: "b", toIndex: 99 }))).toEqual([
      "a",
      "c",
      "d",
      "b",
    ]);
    const second = run(state, { type: "pin", tabId: "b" });
    expect(ids(run(second, { type: "reorder", tabId: "b", toIndex: 5 }))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(ids(run(second, { type: "reorder", tabId: "b", toIndex: 0 }))).toEqual([
      "b",
      "a",
      "c",
      "d",
    ]);
  });

  it("ignores an index that is not a number", () => {
    const state = run(three(), { type: "pin", tabId: "a" });
    for (const toIndex of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(run(state, { type: "reorder", tabId: "c", toIndex })).toBe(state);
    }
  });

  it("keeps the active tab through every move", () => {
    const state = run(
      three(),
      { type: "activate", tabId: "c" },
      { type: "pin", tabId: "b" },
      { type: "reorder", tabId: "c", toIndex: 1 },
    );
    expect(state.activeTabId).toBe("c");
  });
});

describe("duplicate and activate", () => {
  it("duplicates the current location, unpinned, right after its source", () => {
    const state = run(
      three(),
      { type: "navigate", location: team("t1", "i1"), id: "z" },
      { type: "pin", tabId: "a" },
      { type: "duplicate", tabId: "a", id: "d" },
    );
    expect(ids(state)).toEqual(["a", "d", "b", "c"]);
    expect(state.tabs[1]).toMatchObject({
      pinned: false,
      history: [team("t1", "i1")],
      historyIndex: 0,
    });
    expect(state.activeTabId).toBe("d");
  });

  it("activates only existing tabs", () => {
    const state = three();
    expect(run(state, { type: "activate", tabId: "nope" })).toBe(state);
    expect(run(state, { type: "activate", tabId: "a" })).toBe(state);
  });
});

describe("settings tabs", () => {
  it("asking again while on Settings changes nothing", () => {
    const state = run(
      three(),
      { type: "go", location: SETTINGS, id: "s" },
      { type: "go", location: SETTINGS, id: "s2" },
    );
    expect(state.tabs.filter((tab) => currentLocation(tab).kind === "settings")).toHaveLength(1);
  });
});

describe("settings pages", () => {
  const members: DesktopLocation = { kind: "settings", page: "members" };
  const usage: DesktopLocation = { kind: "settings", page: "usage" };
  const go = (location: DesktopLocation): TabsAction => ({ type: "go", location, id: "z" });
  const focus = (location: DesktopLocation): TabsAction => ({ type: "focus", location, id: "z" });

  it("changes the page of the tab already on Settings", () => {
    const state = run(createTabsState(SETTINGS, "a"), go(members));
    expect(ids(state)).toEqual(["a"]);
    expect(where(state, "a")).toEqual(members);
  });

  it("focuses the Settings tab and takes it to the page asked for", () => {
    const state = run(three(), { type: "new-tab", location: usage, id: "s" });
    const moved = run(state, { type: "activate", tabId: "a" }, focus(members));
    expect(moved.activeTabId).toBe("s");
    expect(where(moved, "s")).toEqual(members);
    expect(where(moved, "a")).toEqual(team("t1"));
  });

  it("only focuses it when no page is named, keeping the page the member was on", () => {
    const state = run(
      three(),
      { type: "new-tab", location: usage, id: "s" },
      { type: "activate", tabId: "a" },
      focus(SETTINGS),
    );
    expect(state.activeTabId).toBe("s");
    expect(where(state, "s")).toEqual(usage);
  });

  it("opens in this tab from a click, and keeps the page when none is named", () => {
    const state = run(three(), { type: "new-tab", location: usage, id: "s", activate: false });
    const moved = run(state, go(members), go(SETTINGS));
    expect(moved.activeTabId).toBe("a");
    expect(where(moved, "a")).toEqual(members);
    expect(where(moved, "s")).toEqual(usage);
  });

  it("lets a pinned Settings tab change page", () => {
    const state = run(createTabsState(SETTINGS, "a"), { type: "pin", tabId: "a" }, go(members));
    expect(ids(state)).toEqual(["a"]);
    expect(where(state, "a")).toEqual(members);
  });

  it("takes a pinned team tab's request to Settings in another tab, on that page", () => {
    const state = run(createTabsState(team("t1"), "a"), { type: "pin", tabId: "a" }, go(members));
    expect(where(state, "a")).toEqual(team("t1"));
    expect(where(state, "z")).toEqual(members);
  });

  it("goes back and forward between pages", () => {
    const state = run(createTabsState(SETTINGS, "a"), go(members), go(usage), { type: "back" });
    expect(where(state, "a")).toEqual(members);
    expect(where(run(state, { type: "forward" }), "a")).toEqual(usage);
  });
});
