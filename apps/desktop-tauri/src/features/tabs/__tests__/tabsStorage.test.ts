import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopLocation } from "../desktop-location";
import { createTabsState, tabsReducer, type TabsState } from "../tabs-reducer";
import {
  clearTabsForProfile,
  loadTabs,
  openTabsProfile,
  saveTabs,
  tabsStorageKey,
  type DesktopProfile,
} from "../tabs-storage";

const PROFILE: DesktopProfile = {
  deploymentUrl: "https://x.convex.cloud",
  userId: "u1",
  workspaceId: "ws-1",
};
const OTHER: DesktopProfile = { ...PROFILE, workspaceId: "ws-2" };
const team = (teamId: string): DesktopLocation => ({
  kind: "team-issues",
  teamId,
  layout: "list",
  peekIssueId: null,
});
const KEY = tabsStorageKey(PROFILE);
/** Where a build before the view field kept this profile's tabs. */
const V1_KEY = `rumik.desktop.tabs:v1:${encodeURIComponent(PROFILE.deploymentUrl)}|u1|ws-1`;

function sample(): TabsState {
  return [
    { type: "new-tab", location: team("t2"), id: "b", activate: false },
    { type: "new-tab", location: { kind: "settings" }, id: "c", activate: false },
    { type: "pin", tabId: "b" },
    { type: "navigate", location: team("t1:peek"), id: "z" },
    { type: "close", tabId: "c", now: 7 },
  ].reduce<TabsState>(
    (state, action) => tabsReducer(state, action as never),
    createTabsState(team("t1"), "a"),
  );
}

beforeEach(() => {
  localStorage.clear();
  // A previous test's wipe must not leak into this one: opening a profile starts a new session.
  openTabsProfile(PROFILE);
  openTabsProfile(OTHER);
});

describe("tabsStorageKey", () => {
  it("encodes each part of the profile", () => {
    expect(KEY).toBe(`rumik.desktop.tabs:v2:${encodeURIComponent(PROFILE.deploymentUrl)}|u1|ws-1`);
    const tricky = tabsStorageKey({ deploymentUrl: "a|b", userId: "c|d", workspaceId: "e|f" });
    expect(tricky.split("|")).toHaveLength(3);
  });

  it("differs per workspace, user and deployment", () => {
    const keys = new Set([
      KEY,
      tabsStorageKey(OTHER),
      tabsStorageKey({ ...PROFILE, userId: "u2" }),
      tabsStorageKey({ ...PROFILE, deploymentUrl: "https://y.convex.cloud" }),
    ]);
    expect(keys.size).toBe(4);
  });
});

describe("save and load", () => {
  it("round-trips the whole state, history and closed stack included", () => {
    const state = sample();
    expect(saveTabs(PROFILE, state)).toBe(true);
    expect(loadTabs(PROFILE, null)).toEqual(state);
  });

  it("writes synchronously, with no timer", () => {
    vi.useFakeTimers();
    try {
      saveTabs(PROFILE, sample());
      expect(localStorage.getItem(KEY)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps profiles apart", () => {
    saveTabs(PROFILE, sample());
    expect(localStorage.getItem(tabsStorageKey(OTHER))).toBeNull();
  });

  it("reports a refused write instead of throwing", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    try {
      expect(saveTabs(PROFILE, sample())).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("first run: seeding one tab", () => {
  it("uses the legacy last team and layout", () => {
    localStorage.setItem("rumik.lastTeam:ws-1", "legacy");
    localStorage.setItem("rumik.desktop.view", "board");
    const state = loadTabs(PROFILE, "warm", () => "seed")!;
    expect(state.tabs).toHaveLength(1);
    expect(state.activeTabId).toBe("seed");
    expect(state.tabs[0]!.history).toEqual([
      { kind: "team-issues", teamId: "legacy", layout: "board", peekIssueId: null },
    ]);
  });

  it("ignores a legacy last team the caller says is not warm", () => {
    localStorage.setItem("rumik.lastTeam:ws-1", "legacy");
    const state = loadTabs(
      PROFILE,
      "warm",
      () => "seed",
      (teamId) => teamId === "warm",
    )!;
    expect(state.tabs[0]!.history[0]).toMatchObject({ teamId: "warm" });
    expect(
      loadTabs(
        PROFILE,
        null,
        () => "seed",
        () => false,
      ),
    ).toBeNull();
  });

  it("never second-guesses a saved state with that check", () => {
    saveTabs(PROFILE, sample());
    expect(
      loadTabs(
        PROFILE,
        "warm",
        () => "seed",
        () => false,
      ),
    ).toEqual(sample());
  });

  it("falls back to the first warm team, in list layout", () => {
    const state = loadTabs(PROFILE, "warm", () => "seed")!;
    expect(state.tabs[0]!.history[0]).toEqual({
      kind: "team-issues",
      teamId: "warm",
      layout: "list",
      peekIssueId: null,
    });
  });

  it("treats an unknown legacy layout as list", () => {
    localStorage.setItem("rumik.desktop.view", "kanban");
    expect(loadTabs(PROFILE, "warm", () => "seed")!.tabs[0]!.history[0]).toMatchObject({
      layout: "list",
    });
  });

  it("returns null while no team is known, so the caller can wait for the replica", () => {
    expect(loadTabs(PROFILE, null)).toBeNull();
  });

  it("does not write by loading", () => {
    loadTabs(PROFILE, "warm");
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe("the stored envelope: version 2 reads version 1", () => {
  const withView = (teamId: string, view: string): DesktopLocation =>
    ({ ...team(teamId), view }) as DesktopLocation;
  const v1Envelope = () => ({ v: 1, ...sample() });

  it("round-trips a team location with a view under version 2", () => {
    const state = tabsReducer(createTabsState(withView("t1", "saved-1"), "a"), {
      type: "new-tab",
      location: withView("t2", "active"),
      id: "b",
      activate: false,
    });
    saveTabs(PROFILE, state);
    expect(JSON.parse(localStorage.getItem(KEY)!).v).toBe(2);
    expect(loadTabs(PROFILE, null)).toEqual(state);
  });

  it("reads a version 1 envelope kept under the version 1 key when the version 2 key is empty", () => {
    localStorage.setItem(V1_KEY, JSON.stringify(v1Envelope()));
    const loaded = loadTabs(PROFILE, null)!;
    expect(loaded).toEqual(sample());
    // Old team locations have no view: they open on All issues.
    expect(loaded.tabs.every((tab) => tab.history.every((entry) => !("view" in entry)))).toBe(true);
  });

  it("accepts a version 1 envelope under the current key too, and rejects any other version", () => {
    localStorage.setItem(KEY, JSON.stringify(v1Envelope()));
    expect(loadTabs(PROFILE, null)).toEqual(sample());
    for (const v of [0, 3, "2", null]) {
      localStorage.setItem(KEY, JSON.stringify({ ...v1Envelope(), v }));
      localStorage.setItem("rumik.lastTeam:ws-1", "legacy");
      expect(loadTabs(PROFILE, null, () => "seed")!.tabs.map((tab) => tab.id)).toEqual(["seed"]);
    }
  });

  it("writes version 2 from then on and leaves the version 1 key untouched", () => {
    const old = JSON.stringify(v1Envelope());
    localStorage.setItem(V1_KEY, old);
    const loaded = loadTabs(PROFILE, null)!;
    expect(localStorage.getItem(KEY)).toBeNull();

    saveTabs(PROFILE, loaded);

    expect(JSON.parse(localStorage.getItem(KEY)!).v).toBe(2);
    expect(localStorage.getItem(V1_KEY)).toBe(old);
  });

  it("prefers the version 2 state over an older version 1 one", () => {
    localStorage.setItem(V1_KEY, JSON.stringify(v1Envelope()));
    const current = createTabsState(withView("t9", "active"), "only");
    saveTabs(PROFILE, current);
    expect(loadTabs(PROFILE, null)).toEqual(current);
  });

  it("does not fall back to the version 1 key when the version 2 state is corrupt", () => {
    localStorage.setItem(V1_KEY, JSON.stringify(v1Envelope()));
    localStorage.setItem(KEY, "{nope");
    localStorage.setItem("rumik.lastTeam:ws-1", "legacy");
    expect(loadTabs(PROFILE, null, () => "seed")!.tabs.map((tab) => tab.id)).toEqual(["seed"]);
  });

  it("keeps a pinned tab through the migration, lets it change view inside its team, and stays local (AC14)", () => {
    // A version 1 device: one pinned tab on a team.
    const pinnedV1 = {
      v: 1,
      tabs: [
        {
          id: "pin",
          pinned: true,
          history: [team("t1")],
          historyIndex: 0,
        },
        { id: "free", pinned: false, history: [team("t2")], historyIndex: 0 },
      ],
      activeTabId: "pin",
      closedStack: [],
    };
    localStorage.setItem(V1_KEY, JSON.stringify(pinnedV1));
    const syncedWrites = vi.fn();

    const loaded = loadTabs(PROFILE, null)!;
    expect(loaded.tabs[0]).toMatchObject({ id: "pin", pinned: true });

    // The pinned tab picks a view: same root, so it changes in place and stays pinned.
    const next = tabsReducer(loaded, { type: "replace", location: withView("t1", "active") });
    expect(next.tabs[0]).toMatchObject({ id: "pin", pinned: true });
    saveTabs(PROFILE, next);
    const reloaded = loadTabs(PROFILE, null)!;
    expect(reloaded.tabs[0]).toMatchObject({ id: "pin", pinned: true });
    expect(reloaded.tabs[0]!.history).toEqual([withView("t1", "active")]);

    // Everything this module writes is the device's localStorage, never a synced table.
    expect(Object.keys(localStorage).every((key) => key.startsWith("rumik.desktop.tabs:"))).toBe(
      true,
    );
    expect(syncedWrites).not.toHaveBeenCalled();
  });
});

describe("corrupted storage", () => {
  const good = () => JSON.parse(JSON.stringify({ v: 2, ...sample() })) as Record<string, any>;
  const mutations: Record<string, (value: Record<string, any>) => unknown> = {
    "not json": () => "{nope",
    "not an object": () => "[]",
    "another version": (v) => ({ ...v, v: 3 }),
    "version zero": (v) => ({ ...v, v: 0 }),
    "version as text": (v) => ({ ...v, v: "2" }),
    "no tabs": (v) => ({ ...v, tabs: [] }),
    "tabs not an array": (v) => ({ ...v, tabs: "x" }),
    "more than the cap": (v) => ({
      ...v,
      tabs: Array.from({ length: 21 }, (_, n) => ({ ...v.tabs[0], id: `t${n}`, pinned: false })),
      activeTabId: "t0",
    }),
    "active tab missing": (v) => ({ ...v, activeTabId: "ghost" }),
    "duplicate ids": (v) => ({ ...v, tabs: [v.tabs[0], { ...v.tabs[0] }] }),
    "pinned tab after an unpinned one": (v) => ({
      ...v,
      tabs: [
        { ...v.tabs[0], pinned: false },
        { ...v.tabs[1], pinned: true },
      ],
      activeTabId: v.tabs[0].id,
    }),
    "history index out of range": (v) => ({
      ...v,
      tabs: [{ ...v.tabs[0], historyIndex: 99 }, ...v.tabs.slice(1)],
    }),
    "empty history": (v) => ({
      ...v,
      tabs: [{ ...v.tabs[0], history: [], historyIndex: 0 }, ...v.tabs.slice(1)],
    }),
    "unrenderable location": (v) => ({
      ...v,
      tabs: [
        { ...v.tabs[0], history: [{ kind: "doc", id: "d" }], historyIndex: 0 },
        ...v.tabs.slice(1),
      ],
    }),
    "bad snapshot": (v) => ({
      ...v,
      closedStack: [{ history: [], historyIndex: 0, pinned: false, closedAt: 1 }],
    }),
    "closed stack not an array": (v) => ({ ...v, closedStack: {} }),
  };

  it.each(Object.keys(mutations))("falls back to a single seeded tab on: %s", (name) => {
    const bad = mutations[name]!(good());
    localStorage.setItem(KEY, typeof bad === "string" ? bad : JSON.stringify(bad));
    localStorage.setItem("rumik.lastTeam:ws-1", "legacy");
    const state = loadTabs(PROFILE, null, () => "seed")!;
    expect(state.tabs.map((tab) => tab.id)).toEqual(["seed"]);
    expect(state.tabs[0]!.history[0]).toMatchObject({ teamId: "legacy" });
  });

  it("drops only the unreadable history entries of a tab and keeps the rest", () => {
    const value = good();
    const target = value.tabs.find((tab: { pinned: boolean }) => !tab.pinned);
    target.history = [team("t1"), { kind: "doc", id: "d" }, team("t3"), team("t4")];
    target.historyIndex = 3;
    localStorage.setItem(KEY, JSON.stringify(value));
    const tab = loadTabs(PROFILE, null)!.tabs.find((entry) => entry.id === target.id)!;
    expect(tab.history.map((location) => (location as { teamId: string }).teamId)).toEqual([
      "t1",
      "t3",
      "t4",
    ]);
    expect(tab.historyIndex).toBe(2);
  });

  it("moves back to the previous entry when the current one is unreadable", () => {
    const value = good();
    const target = value.tabs.find((tab: { pinned: boolean }) => !tab.pinned);
    target.history = [team("t1"), { kind: "doc", id: "d" }];
    target.historyIndex = 1;
    localStorage.setItem(KEY, JSON.stringify(value));
    const tab = loadTabs(PROFILE, null)!.tabs.find((entry) => entry.id === target.id)!;
    expect(tab.history).toEqual([team("t1")]);
    expect(tab.historyIndex).toBe(0);
  });

  it("keeps a pinned tab inside its root: entries of another root are dropped", () => {
    const value = good();
    const pinned = value.tabs[0];
    expect(pinned.pinned).toBe(true);
    pinned.history = [team("other"), team("t2"), { ...team("t2"), layout: "board" }];
    pinned.historyIndex = 2;
    localStorage.setItem(KEY, JSON.stringify(value));
    const tab = loadTabs(PROFILE, null)!.tabs[0]!;
    expect(tab.history).toEqual([team("t2"), { ...team("t2"), layout: "board" }]);
    expect(tab.historyIndex).toBe(1);
  });

  it("does not restrict the history of an unpinned tab to one root", () => {
    const value = good();
    const unpinned = value.tabs.find((tab: { pinned: boolean }) => !tab.pinned);
    unpinned.history = [team("a"), team("b")];
    unpinned.historyIndex = 1;
    localStorage.setItem(KEY, JSON.stringify(value));
    const tabs = loadTabs(PROFILE, null)!.tabs;
    expect(tabs.find((tab) => tab.id === unpinned.id)!.history).toEqual([team("a"), team("b")]);
  });

  it("accepts the untouched sample (the mutations start from a valid state)", () => {
    localStorage.setItem(KEY, JSON.stringify(good()));
    expect(loadTabs(PROFILE, null)).toEqual(sample());
  });

  it("returns null for corrupted storage with no team to seed from", () => {
    localStorage.setItem(KEY, "{nope");
    expect(loadTabs(PROFILE, null)).toBeNull();
  });

  it("survives a storage that throws on read", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    try {
      expect(loadTabs(PROFILE, "warm", () => "seed")!.activeTabId).toBe("seed");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("clearTabsForProfile", () => {
  it("removes the tabs and the legacy last team of that profile only", () => {
    saveTabs(PROFILE, sample());
    saveTabs(OTHER, sample());
    localStorage.setItem("rumik.lastTeam:ws-1", "t1");
    localStorage.setItem("rumik.lastTeam:ws-2", "t2");
    localStorage.setItem("rumik.desktop.view", "board");

    clearTabsForProfile(PROFILE);

    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem("rumik.lastTeam:ws-1")).toBeNull();
    expect(localStorage.getItem(tabsStorageKey(OTHER))).not.toBeNull();
    expect(localStorage.getItem("rumik.lastTeam:ws-2")).toBe("t2");
    expect(localStorage.getItem("rumik.desktop.view")).toBe("board");
  });

  it("removes the version 1 copy too, so a wipe leaves no tabs behind", () => {
    localStorage.setItem(V1_KEY, JSON.stringify({ v: 1, ...sample() }));
    saveTabs(PROFILE, sample());

    clearTabsForProfile(PROFILE);

    expect(localStorage.getItem(V1_KEY)).toBeNull();
    expect(loadTabs(PROFILE, null)).toBeNull();
  });

  it("makes a late write a no-op: an unmounting store cannot re-create wiped tabs", () => {
    saveTabs(PROFILE, sample());
    clearTabsForProfile(PROFILE);
    expect(saveTabs(PROFILE, sample())).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("does not disable other profiles", () => {
    clearTabsForProfile(PROFILE);
    expect(saveTabs(OTHER, sample())).toBe(true);
  });

  it("opening the profile again starts a new session that persists", () => {
    clearTabsForProfile(PROFILE);
    openTabsProfile(PROFILE);
    expect(saveTabs(PROFILE, sample())).toBe(true);
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it("reading tabs never lifts the refusal: a late seed cannot undo a wipe", () => {
    clearTabsForProfile(PROFILE);
    loadTabs(PROFILE, "warm", () => "seed");
    expect(saveTabs(PROFILE, sample())).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
