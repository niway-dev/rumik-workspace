import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  PROFILE,
  ROWS,
  panelOf,
  railButton,
  renderShell,
  seedStore,
  teamIssuesEntry,
} from "@/features/issues/__tests__/harness";
import type { DesktopLocation } from "../desktop-location";
import { clearTabsForProfile, openTabsProfile, tabsStorageKey } from "../tabs-storage";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  localStorage.clear();
  openTabsProfile(PROFILE);
});

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const place = (
  teamId: string,
  peekIssueId: string | null = null,
  layout: "list" | "board" = "list",
): DesktopLocation => ({ kind: "team-issues", teamId, layout, peekIssueId });

type Shell = Awaited<ReturnType<typeof renderShell>>;

/** Drives the tabs the way Layer 3's bar will: through the provider, with no bar in the tree. */
const send = (shell: Shell, action: Parameters<ReturnType<Shell["tabs"]>["dispatch"]>[0]) =>
  act(async () => {
    shell.tabs().dispatch(action);
  });
const firstTab = (shell: Shell) => shell.tabs().state!.activeTabId;
const activeLocation = (shell: Shell) => shell.tabs().active!.location;
const descriptionBox = () => screen.findByRole("textbox", { name: "Description" });
const openBodyCalls = (shell: Shell, id: string) =>
  (shell.engine.openBody as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
    ([issueId]) => issueId === id,
  ).length;

/** Two tabs: `a` (the seeded team t1) and `b` at `second`, with `b` active when asked. */
async function twoTabs(shell: Shell, second: DesktopLocation = place("t2"), activate = false) {
  await screen.findByRole("heading", { name: "Engineering" });
  await send(shell, { type: "new-tab", location: second, id: "b", activate });
  return { a: firstTab(shell) === "b" ? shell.tabs().state!.tabs[0]!.id : firstTab(shell), b: "b" };
}

describe("only the active tab mounts", () => {
  it("mounts the active tab's views, editor and body reader, and none for the others", async () => {
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") } });
    const { a } = await twoTabs(shell);
    await send(shell, { type: "navigate", location: place("t1", "i1"), id: "x" });
    expect(await descriptionBox()).toBeInTheDocument();
    expect(openBodyCalls(shell, "i1")).toBe(1);

    await send(shell, { type: "activate", tabId: "b" });
    expect(await screen.findByRole("heading", { name: "Operations" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Engineering" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Description" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument();
    expect(screen.queryByText("Fix login redirect")).not.toBeInTheDocument();
    expect(openBodyCalls(shell, "i1")).toBe(1);

    await send(shell, { type: "activate", tabId: a });
    expect(await descriptionBox()).toBeInTheDocument();
    expect(openBodyCalls(shell, "i1")).toBe(2);
  });

  it("renders a Settings tab in place of the team screen, and nothing of the team stays mounted", async () => {
    const shell = await renderShell();
    await screen.findByRole("heading", { name: "Engineering" });
    await send(shell, { type: "new-tab", location: { kind: "settings" }, id: "s" });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Preferences" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Engineering" })).not.toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Search issues" })).not.toBeInTheDocument();
    // The rail and panel belong to the shell, so they stay, now on the Settings area.
    expect(await railButton("settings")).toHaveAttribute("aria-current", "page");
    expect(await railButton("issues")).not.toHaveAttribute("aria-current");
    expect(await panelOf("settings")).toBeInTheDocument();
  });
});

describe("tabs are independent", () => {
  it("keeps a layout and a peek per tab", async () => {
    const shell = await renderShell();
    await twoTabs(shell, place("t1", null, "list"));
    const a = firstTab(shell);
    await send(shell, { type: "replace", location: place("t1", null, "board") });
    await send(shell, { type: "navigate", location: place("t1", "i1", "board"), id: "x" });
    expect(await screen.findByRole("region", { name: "Todo" })).toBeInTheDocument();
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();

    await send(shell, { type: "activate", tabId: "b" });
    await screen.findByRole("button", { name: "Fix login redirect" });
    expect(screen.queryByRole("region", { name: "Issue board" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument();
    expect(activeLocation(shell)).toEqual(place("t1", null, "list"));

    await send(shell, { type: "activate", tabId: a });
    expect(await screen.findByRole("region", { name: "Todo" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
  });

  it("changes layout and peek of the active tab only, through the screen's own controls", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    await twoTabs(shell, place("t1"));
    const a = firstTab(shell);

    await user.click(await screen.findByRole("button", { name: "Board" }));
    await user.click(await screen.findByRole("button", { name: /Fix login redirect/ }));
    expect(activeLocation(shell)).toEqual(place("t1", "i1", "board"));
    const tabs = shell.tabs().state!.tabs;
    expect(tabs.find((tab) => tab.id === "b")!.history).toEqual([place("t1")]);

    await user.click(screen.getByRole("button", { name: "Close peek" }));
    expect(activeLocation(shell)).toEqual(place("t1", null, "board"));
    expect(shell.tabs().state!.activeTabId).toBe(a);
  });

  it("keeps a back and forward history per tab", async () => {
    const shell = await renderShell();
    const { a } = await twoTabs(shell, place("t2"));
    await send(shell, { type: "navigate", location: place("t1", "i1"), id: "x" });
    await send(shell, { type: "navigate", location: place("t1", "i2"), id: "x" });
    await send(shell, { type: "back" });
    expect(activeLocation(shell)).toEqual(place("t1", "i1"));
    expect(
      within(await screen.findByRole("complementary", { name: "Issue peek" })).getByRole(
        "textbox",
        { name: "Title" },
      ),
    ).toHaveValue("Fix login redirect");

    await send(shell, { type: "activate", tabId: "b" });
    await send(shell, { type: "back" });
    expect(activeLocation(shell)).toEqual(place("t2"));
    // Tab b stepped back alone: tab a still has both of its steps, one back and one forward.
    await send(shell, { type: "activate", tabId: a });
    expect(shell.tabs().state!.activeTabId).toBe(a);
    expect(activeLocation(shell)).toEqual(place("t1", "i1"));
    await send(shell, { type: "forward" });
    expect(activeLocation(shell)).toEqual(place("t1", "i2"));
    await send(shell, { type: "back" });
    await send(shell, { type: "back" });
    expect(activeLocation(shell)).toEqual(place("t1"));
  });

  it("remembers each tab's scroll in memory, and restores it when the tab is shown again", async () => {
    const shell = await renderShell();
    await twoTabs(shell, place("t1"));
    const a = firstTab(shell);
    const list = await screen.findByRole("region", { name: "Issue list" });
    list.scrollTop = 120;
    fireEvent.scroll(list);

    await send(shell, { type: "activate", tabId: "b" });
    const other = await screen.findByRole("region", { name: "Issue list" });
    expect(other.scrollTop).toBe(0);
    other.scrollTop = 40;
    fireEvent.scroll(other);

    await send(shell, { type: "activate", tabId: a });
    await waitFor(async () =>
      expect((await screen.findByRole("region", { name: "Issue list" })).scrollTop).toBe(120),
    );
    await send(shell, { type: "activate", tabId: "b" });
    await waitFor(async () =>
      expect((await screen.findByRole("region", { name: "Issue list" })).scrollTop).toBe(40),
    );
    // Scroll is never written to storage.
    expect(localStorage.getItem(tabsStorageKey(PROFILE)) ?? "").not.toMatch(/scroll|120/);
  });

  it("starts a team at the top, and carries the layout over, when a team is clicked", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    await screen.findByRole("heading", { name: "Engineering" });
    await send(shell, { type: "replace", location: place("t1", null, "board") });
    const board = await screen.findByRole("region", { name: "Issue board" });
    board.scrollLeft = 200;
    fireEvent.scroll(board);

    await user.click(teamIssuesEntry(document.body, /Operations/));
    expect(await screen.findByRole("heading", { name: "Operations" })).toBeInTheDocument();
    expect((await screen.findByRole("region", { name: "Issue board" })).scrollLeft).toBe(0);
    expect(activeLocation(shell)).toMatchObject({ teamId: "t2", layout: "board" });
  });

  it("restores a board's horizontal scroll", async () => {
    const shell = await renderShell();
    await twoTabs(shell, place("t2"));
    const a = firstTab(shell);
    await send(shell, { type: "replace", location: place("t1", null, "board") });
    const board = await screen.findByRole("region", { name: "Issue board" });
    board.scrollLeft = 200;
    fireEvent.scroll(board);

    await send(shell, { type: "activate", tabId: "b" });
    await screen.findByRole("heading", { name: "Operations" });
    await send(shell, { type: "activate", tabId: a });
    await waitFor(async () =>
      expect((await screen.findByRole("region", { name: "Issue board" })).scrollLeft).toBe(200),
    );
  });

  it("resets the search text when the tab is shown again", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    await twoTabs(shell, place("t1"));
    const a = firstTab(shell);
    await user.type(await screen.findByRole("searchbox", { name: "Search issues" }), "login");
    expect(screen.getByRole("searchbox", { name: "Search issues" })).toHaveValue("login");

    await send(shell, { type: "activate", tabId: "b" });
    expect(await screen.findByRole("searchbox", { name: "Search issues" })).toHaveValue("");
    await send(shell, { type: "activate", tabId: a });
    expect(await screen.findByRole("searchbox", { name: "Search issues" })).toHaveValue("");
  });

  it("keeps Draft mode workspace-wide across tabs", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", "user:m1"] });
    const shell = await renderShell({ store });
    await twoTabs(shell, place("t2"));
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    expect(screen.getByRole("switch", { name: "My drafts" })).toBeChecked();

    await send(shell, { type: "activate", tabId: "b" });
    await screen.findByRole("heading", { name: "Operations" });
    expect(await screen.findByRole("switch", { name: "My drafts" })).toBeChecked();
  });
});

describe("persistence", () => {
  it("writes every committed action in the same turn, and never the legacy keys", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ landing: "home" });
    await screen.findByRole("heading", { level: 1, name: /Good (morning|afternoon|evening)/ });
    expect(localStorage.getItem(tabsStorageKey(PROFILE))).toBeNull();

    await user.click(await railButton("issues"));
    await user.click(teamIssuesEntry(await panelOf("issues"), /Operations/));
    const saved = JSON.parse(localStorage.getItem(tabsStorageKey(PROFILE))!);
    expect(saved.tabs[0].history.at(-1)).toMatchObject({ teamId: "t2" });
    expect(saved.activeTabId).toBe(shell.tabs().state!.activeTabId);
    expect(localStorage.getItem("rumik.lastTeam:w1")).toBeNull();
    expect(localStorage.getItem("rumik.desktop.view")).toBeNull();
  });

  it("writes nothing for a profile whose local data was removed", async () => {
    const shell = await renderShell();
    await screen.findByRole("heading", { name: "Engineering" });
    clearTabsForProfile(PROFILE);
    await send(shell, { type: "new-tab", location: place("t2"), id: "b" });
    expect(localStorage.getItem(tabsStorageKey(PROFILE))).toBeNull();
    expect(localStorage.getItem("rumik.lastTeam:w1")).toBeNull();
  });

  it("reopens the saved tabs, with their layout and peek", async () => {
    const first = await renderShell();
    await twoTabs(first, place("t2", "i5", "board"), true);
    first.unmount();

    const second = await renderShell();
    expect(await screen.findByRole("heading", { name: "Operations" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Open" })).toBeInTheDocument();
    expect(second.tabs().state!.tabs).toHaveLength(2);
    expect(
      within(await screen.findByRole("complementary", { name: "Issue peek" })).getByRole(
        "textbox",
        { name: "Title" },
      ),
    ).toHaveValue("Rotate login keys");
  });
});

describe("unsaved description text", () => {
  const SAVE_BODY = getFunctionName(api.bodies.saveBody);
  const conflict = () =>
    new ConvexError({ code: "CONFLICT", message: "The body changed since you loaded it." });

  async function dirtyEditor(shell: Shell, user: ReturnType<typeof userEvent.setup>) {
    await send(shell, { type: "navigate", location: place("t1", "i1"), id: "x" });
    const editor = await descriptionBox();
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("More ");
    expect(shell.tabs().dirty.isDirty()).toBe(true);
    return editor;
  }
  const bar = () => screen.findByRole("group", { name: "Unsaved description changes" });

  it("saves the typed text before switching tabs, then switches", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await twoTabs(shell);
    await dirtyEditor(shell, user);

    await send(shell, { type: "activate", tabId: "b" });

    await waitFor(() => expect(shell.tabs().state!.activeTabId).toBe("b"));
    expect(mutation).toHaveBeenCalledTimes(1);
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe(SAVE_BODY);
    expect(JSON.stringify(args.content)).toContain("More Steps");
    expect(screen.queryByRole("group", { name: "Unsaved description changes" })).toBeNull();
    expect(await screen.findByRole("heading", { name: "Operations" })).toBeInTheDocument();
  });

  it("saves before closing the tab, before a history step and before the peek closes", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await twoTabs(shell);
    await dirtyEditor(shell, user);
    await send(shell, { type: "back" });
    await waitFor(() => expect(activeLocation(shell)).toEqual(place("t1")));
    expect(mutation).toHaveBeenCalledTimes(1);

    await send(shell, { type: "navigate", location: place("t1", "i1"), id: "x" });
    const editor = await descriptionBox();
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("Again ");
    await send(shell, { type: "replace", location: place("t1") });
    await waitFor(() => expect(activeLocation(shell)).toEqual(place("t1")));
    expect(mutation).toHaveBeenCalledTimes(2);

    await send(shell, { type: "navigate", location: place("t1", "i1"), id: "y" });
    const third = await descriptionBox();
    await waitFor(() => expect(third).toHaveAttribute("contenteditable", "true"));
    await user.click(third);
    await user.keyboard("Last ");
    await send(shell, { type: "close", tabId: firstTab(shell), now: 1 });
    await waitFor(() => expect(shell.tabs().state!.tabs.map((tab) => tab.id)).toEqual(["b"]));
    expect(mutation).toHaveBeenCalledTimes(3);
  });

  it("asks with the keyboard contract, and Escape keeps the tab and its text", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await twoTabs(shell);
    const a = firstTab(shell);
    const editor = await dirtyEditor(shell, user);
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/tabs/leave-bar.tsx",
      user,
      trigger: () => editor,
      open: () => send(shell, { type: "activate", tabId: "b" }),
      overlay: () => screen.queryByRole("group", { name: "Unsaved description changes" }),
    });
    expect(shell.tabs().state!.activeTabId).toBe(a);
    expect(editor).toHaveTextContent("More Steps");
    expect(shell.tabs().dirty.isDirty()).toBe(true);
  });

  it("keeps the tab and its text, and asks, when the text cannot be saved", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await twoTabs(shell);
    const a = firstTab(shell);
    const editor = await dirtyEditor(shell, user);

    await send(shell, { type: "activate", tabId: "b" });

    expect(await bar()).toHaveTextContent("Unsaved description changes");
    expect(shell.tabs().state!.activeTabId).toBe(a);
    expect(editor).toHaveTextContent("More Steps");

    await user.click(within(await bar()).getByRole("button", { name: "Stay" }));
    expect(screen.queryByRole("group", { name: "Unsaved description changes" })).toBeNull();
    expect(shell.tabs().state!.activeTabId).toBe(a);
    expect(editor).toHaveTextContent("More Steps");

    await send(shell, { type: "activate", tabId: "b" });
    await user.click(within(await bar()).getByRole("button", { name: "Discard & leave" }));
    await waitFor(() => expect(shell.tabs().state!.activeTabId).toBe("b"));
    expect(screen.queryByRole("group", { name: "Unsaved description changes" })).toBeNull();
    expect(await screen.findByRole("heading", { name: "Operations" })).toBeInTheDocument();
    expect(shell.tabs().dirty.isDirty()).toBe(false);
  });

  it("does not ask before a history step or a peek close when offline, as the editor is read-only", async () => {
    const shell = await renderShell({
      body: { rev: 3, content: doc("Steps") },
      status: { state: "offline" },
    });
    await screen.findByRole("heading", { name: "Engineering" });
    await send(shell, { type: "navigate", location: place("t1", "i1"), id: "x" });
    const editor = await descriptionBox();
    // Offline the editor is read-only: nothing can be typed, so the text is clean and leaving is free.
    expect(editor).toHaveAttribute("contenteditable", "false");
    expect(shell.tabs().dirty.isDirty()).toBe(false);
    await send(shell, { type: "replace", location: place("t1") });
    expect(activeLocation(shell)).toEqual(place("t1"));
    await send(shell, { type: "navigate", location: place("t1", "i1"), id: "y" });
    await send(shell, { type: "back" });
    expect(activeLocation(shell)).toEqual(place("t1"));
    expect(screen.queryByRole("group", { name: "Unsaved description changes" })).toBeNull();
  });

  it("saves the typed text before closing or switching the Home peek", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await screen.findByRole("heading", { name: "Engineering" });
    await send(shell, {
      type: "navigate",
      location: { kind: "home", peekIssueId: "i1" },
      id: "home-peek",
    });
    const editor = await descriptionBox();
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("More ");
    expect(shell.tabs().dirty.isDirty()).toBe(true);

    await send(shell, {
      type: "replace",
      location: { kind: "home", peekIssueId: "i2" },
    });
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    expect(activeLocation(shell)).toEqual({ kind: "home", peekIssueId: "i2" });

    const second = await descriptionBox();
    await waitFor(() => expect(second).toHaveAttribute("contenteditable", "true"));
    await user.click(second);
    await user.keyboard("Again ");
    await send(shell, { type: "replace", location: { kind: "home" } });
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(2));
    expect(activeLocation(shell)).toEqual({ kind: "home" });
  });

  it("does not ask for a layout change, a change in another tab, or a tab that is not showing", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await twoTabs(shell);
    const editor = await dirtyEditor(shell, user);

    await send(shell, { type: "replace", location: place("t1", "i1", "board") });
    await send(shell, { type: "close", tabId: "b", now: 1 });
    await send(shell, { type: "pin", tabId: firstTab(shell) });

    expect(mutation).not.toHaveBeenCalled();
    expect(editor).toHaveTextContent("More Steps");
    expect(screen.queryByRole("group", { name: "Unsaved description changes" })).toBeNull();
  });

  it("keeps a layout change made while a peek close is held back", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await screen.findByRole("heading", { name: "Engineering" });
    await dirtyEditor(shell, user);

    // The close is built from the render where the peek was still open and the layout a list.
    await send(shell, { type: "replace", location: place("t1", null, "list") });
    expect(await bar()).toBeInTheDocument();
    // The layout toggle does not unmount the editor, so it commits at once.
    await send(shell, { type: "replace", location: place("t1", "i1", "board") });
    expect(activeLocation(shell)).toEqual(place("t1", "i1", "board"));

    await user.click(within(await bar()).getByRole("button", { name: "Discard & leave" }));
    expect(activeLocation(shell)).toEqual(place("t1", null, "board"));
    expect(localStorage.getItem(tabsStorageKey(PROFILE))).toContain("board");
  });

  it("holds back a guarded step (hide to tray) the same way", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const shell = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await screen.findByRole("heading", { name: "Engineering" });
    await dirtyEditor(shell, user);
    const proceed = vi.fn();

    await act(async () => shell.tabs().runGuarded(proceed));
    expect(await bar()).toBeInTheDocument();
    expect(proceed).not.toHaveBeenCalled();
    await user.click(within(await bar()).getByRole("button", { name: "Discard & leave" }));
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("runs a guarded step at once when nothing is unsaved", async () => {
    const shell = await renderShell();
    await screen.findByRole("heading", { name: "Engineering" });
    const proceed = vi.fn();
    await act(async () => shell.tabs().runGuarded(proceed));
    expect(proceed).toHaveBeenCalledTimes(1);
  });
});

describe("revoked and moved places degrade cleanly", () => {
  it("shows the existing no-access screen when a revoked tab is shown again, and rewrites nothing", async () => {
    const store = await seedStore();
    const shell = await renderShell({ store });
    await twoTabs(shell, place("t2", "i5"));
    const before = JSON.stringify(shell.tabs().state);
    expect(shell.tabs().titles.get("b")).toBe("Operations · RUM-10");

    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t1"] });
    await shell.refresh();
    // Nothing moved the inactive tab or deleted its peek.
    expect(JSON.stringify(shell.tabs().state)).toBe(before);
    expect(shell.tabs().titles.get("b")).toBe("Unavailable");

    await send(shell, { type: "activate", tabId: "b" });
    expect(await screen.findByText("You no longer have access to this team.")).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument();
    expect(openBodyCalls(shell, "i5")).toBe(0);
    expect(activeLocation(shell)).toEqual(place("t2", "i5"));
  });

  it("omits a peek whose scope was purged, without reading its body", async () => {
    const store = await seedStore();
    const shell = await renderShell({ store, body: { rev: 1, content: doc("Keys") } });
    await screen.findByRole("heading", { name: "Engineering" });
    // A search result of another team opens in the peek of this team's tab.
    await send(shell, { type: "navigate", location: place("t1", "i5"), id: "x" });
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
    expect(openBodyCalls(shell, "i5")).toBe(1);

    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t1"] });
    await store.applyBatch({ upserts: [], deletes: [{ table: "issues", id: "i5" }] });
    await shell.refresh();
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(openBodyCalls(shell, "i5")).toBe(1);
    expect(shell.tabs().titles.get(firstTab(shell))).toBe("Engineering");
  });

  it("follows an issue that moved to another warm team, and keeps its key in the title", async () => {
    const store = await seedStore();
    const shell = await renderShell({ store });
    await screen.findByRole("heading", { name: "Engineering" });
    await send(shell, { type: "navigate", location: place("t1", "i2"), id: "x" });
    expect(shell.tabs().titles.get(firstTab(shell))).toBe("Engineering · RUM-8");

    await store.applyBatch({
      upserts: [
        {
          table: "issues",
          id: "i2",
          scopeKey: "team:t2",
          rev: 2,
          data: { id: "i2", teamId: "t2", title: "Write the docs", number: 8, statusId: "o-open" },
        },
      ],
      deletes: [],
    });
    await shell.refresh();
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
    expect(activeLocation(shell)).toEqual(place("t1", "i2"));
    // The issue is still readable in a warm scope, so the title keeps naming it.
    expect(shell.tabs().titles.get(firstTab(shell))).toBe("Engineering · RUM-8");
  });
});

describe("the sidebar drives the active tab", () => {
  it("opens the first warm team on first run and navigates the active tab on a team click", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    expect(await screen.findByRole("heading", { name: "Engineering" })).toBeInTheDocument();
    expect(shell.tabs().state!.tabs).toHaveLength(1);

    await user.click(teamIssuesEntry(document.body, /Operations/));
    expect(await screen.findByRole("heading", { name: "Operations" })).toBeInTheDocument();
    expect(shell.tabs().state!.tabs).toHaveLength(1);
    expect(teamIssuesEntry(document.body, /Operations/)).toHaveAttribute("aria-current", "page");
  });

  it("moves this tab to the team even when another tab shows it", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    await twoTabs(shell, place("t2"));
    const a = firstTab(shell);

    await user.click(teamIssuesEntry(document.body, /Operations/));
    await waitFor(() => expect(shell.tabs().active!.location).toEqual(place("t2")));
    expect(shell.tabs().state!.activeTabId).toBe(a);
    expect(shell.tabs().state!.tabs).toHaveLength(2);
  });

  it("opens Home on a first launch, whatever the old single-view desktop remembered", async () => {
    localStorage.setItem(`rumik.lastTeam:w1`, "t2");
    await renderShell({ landing: "home" });
    expect(
      await screen.findByRole("heading", { level: 1, name: /Good (morning|afternoon|evening)/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("heading", { name: "Operations" })).toBeNull();
  });

  it("opens Home for a member who is in no team yet", async () => {
    await renderShell({
      landing: "home",
      store: await seedStore({ scopes: ["ws", "user:m1"], rows: ROWS }),
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: /Good (morning|afternoon|evening)/ }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Start here" })).toBeInTheDocument();
  });
});
