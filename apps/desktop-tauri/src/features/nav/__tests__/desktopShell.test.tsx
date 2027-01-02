import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { ConvexError } from "convex/values";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { areasForApp } from "@rumik/web-ui";
import {
  PROFILE,
  ROWS,
  WORKSPACE_ID,
  panelOf,
  railButton,
  renderShell,
  row,
  seedStore,
} from "@/features/issues/__tests__/harness";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { MAX_TABS } from "@/features/tabs/tabs-reducer";
import { openTabsProfile } from "@/features/tabs/tabs-storage";

const external = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: external.open }));
vi.mock("@/features/settings/settings-page", () => ({
  SettingsPage: () => <p>settings page</p>,
}));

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
  external.open.mockReset();
});

type Shell = Awaited<ReturnType<typeof renderShell>>;
type Area = "home" | "inbox" | "issues" | "docs" | "notes" | "calendar" | "settings";

const issues = (teamId = "t1", peekIssueId: string | null = null): DesktopLocation => ({
  kind: "team-issues",
  teamId,
  layout: "list",
  peekIssueId,
});
const DOCS: DesktopLocation = { kind: "docs", docId: null, tab: "editor" };
const NOTES: DesktopLocation = { kind: "notes", noteId: null };

const send = (shell: Shell, action: Parameters<ReturnType<Shell["tabs"]>["dispatch"]>[0]) =>
  act(async () => {
    shell.tabs().dispatch(action);
  });
const activeLocation = (shell: Shell) => shell.tabs().active!.location;
const tabCount = (shell: Shell) => shell.tabs().state!.tabs.length;
/** The area the rail marks, read from the DOM, as a member sees it. */
const markedArea = () =>
  (["home", "inbox", "issues", "docs", "notes", "calendar", "settings"] as const).filter(
    (area) => screen.getByTestId(`rail-${area}`).getAttribute("aria-current") === "page",
  );
const open = async (options: Parameters<typeof renderShell>[0] = {}) => {
  const shell = await renderShell({ chrome: true, ...options });
  const team =
    options.landing === undefined || options.landing === "home" ? "Engineering" : "Operations";
  await screen.findByRole("heading", { name: team });
  return shell;
};

describe("the rail and panel sit inside the window chrome (AC6)", () => {
  it("has no axe violations", async () => {
    await open();
    await panelOf("issues");
    await expectNoAxeViolations(document.body);
  });

  it("puts New first in the rail, with the six areas and the foot after it", async () => {
    await open();
    const rail = screen.getByRole("navigation", { name: "Areas" });
    const names = within(rail)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(names[0]).toBe("New");
    expect(names.slice(1, 7)).toEqual(["Home", "Inbox", "Issues", "Docs", "Notes", "Calendar"]);
    expect(names.slice(-3)).toEqual(["Search", "Settings", "Account"]);
  });

  it("draws the rail and the panel below the tab bar", async () => {
    await open();
    const strip = screen.getByRole("tablist", { name: "Workspace tabs" }).closest("header")!;
    const rail = screen.getByRole("navigation", { name: "Areas" });
    const panel = await panelOf("issues");

    expect(strip.compareDocumentPosition(rail)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(rail.compareDocumentPosition(panel)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(strip.contains(rail)).toBe(false);
  });

  it.each<[string, DesktopLocation, Area]>([
    ["Home", { kind: "home" }, "home"],
    ["Inbox", { kind: "inbox" }, "inbox"],
    ["Today", { kind: "my-day", view: "today" }, "home"],
    ["a team's issues", issues("t2"), "issues"],
    ["a team's sprints", { kind: "sprints", teamId: "t1" }, "issues"],
    ["Docs", DOCS, "docs"],
    ["Notes", NOTES, "notes"],
    ["the Calendar", { kind: "calendar" }, "calendar"],
    ["Settings", { kind: "settings" }, "settings"],
    ["the Workspace page", { kind: "workspace" }, "settings"],
  ])("marks the area of a tab showing %s", async (_name, location, area) => {
    const shell = await open();
    await send(shell, { type: "new-tab", location, id: "x" });

    await waitFor(() => expect(markedArea()).toEqual([area]));
    expect((await panelOf(area)).getAttribute("data-area")).toBe(area);
  });

  it("follows the active tab when the tab changes, never a stored area", async () => {
    const shell = await open();
    await send(shell, { type: "new-tab", location: DOCS, id: "docs", activate: false });
    expect(markedArea()).toEqual(["issues"]);

    await send(shell, { type: "activate", tabId: "docs" });
    await waitFor(() => expect(markedArea()).toEqual(["docs"]));

    await send(shell, { type: "activate", tabId: shell.tabs().state!.tabs[0]!.id });
    await waitFor(() => expect(markedArea()).toEqual(["issues"]));
  });

  it("shows the Calendar screen in a Calendar tab, under the Calendar rail button", async () => {
    const shell = await open();
    await send(shell, { type: "new-tab", location: { kind: "calendar" }, id: "cal" });

    expect(await screen.findByRole("heading", { level: 1, name: "Calendar" })).toBeInTheDocument();
    await waitFor(() => expect(markedArea()).toEqual(["calendar"]));
    expect(screen.getByRole("navigation", { name: "Areas" })).toBeInTheDocument();
  });
});

describe("a rail click is the guarded go (AC7)", () => {
  it("moves the active tab in place and keeps a history entry for Back and Forward", async () => {
    const user = userEvent.setup();
    const shell = await open();

    await user.click(await railButton("docs"));
    await waitFor(() => expect(activeLocation(shell)).toMatchObject({ kind: "docs" }));
    expect(tabCount(shell)).toBe(1);
    expect(markedArea()).toEqual(["docs"]);

    await send(shell, { type: "back" });
    await waitFor(() => expect(markedArea()).toEqual(["issues"]));
    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t1" });

    await send(shell, { type: "forward" });
    await waitFor(() => expect(markedArea()).toEqual(["docs"]));
  });

  it("moves this tab even when another one shows the destination, so Back returns", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await send(shell, { type: "new-tab", location: DOCS, id: "docs", activate: false });

    await user.click(await railButton("docs"));

    expect(shell.tabs().state!.activeTabId).not.toBe("docs");
    expect(activeLocation(shell)).toEqual(DOCS);
    expect(tabCount(shell)).toBe(2);
    await send(shell, { type: "back" });
    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t1" });
  });

  it("keeps a pinned tab where it is and opens the destination in another tab", async () => {
    const user = userEvent.setup();
    const shell = await open();
    const pinnedId = shell.tabs().state!.activeTabId;
    await send(shell, { type: "pin", tabId: pinnedId });

    await user.click(await railButton("home"));

    await waitFor(() => expect(tabCount(shell)).toBe(2));
    expect(shell.tabs().state!.tabs.find((tab) => tab.id === pinnedId)!.history).toHaveLength(1);
    expect(activeLocation(shell)).toEqual({ kind: "home" });
    expect(markedArea()).toEqual(["home"]);
  });

  it("refuses at the tab cap: a pinned tab still stays put and no 21st tab opens", async () => {
    const user = userEvent.setup();
    const shell = await open();
    const pinnedId = shell.tabs().state!.activeTabId;
    await send(shell, { type: "pin", tabId: pinnedId });
    for (let index = 1; index < MAX_TABS; index += 1) {
      await send(shell, {
        type: "new-tab",
        location: issues("t2", `i${index}`),
        id: `filler-${index}`,
        activate: false,
      });
    }
    expect(tabCount(shell)).toBe(MAX_TABS);
    await send(shell, { type: "activate", tabId: pinnedId });

    await user.click(await railButton("docs"));

    expect(tabCount(shell)).toBe(MAX_TABS);
    expect(shell.tabs().state!.activeTabId).toBe(pinnedId);
    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t1" });
  });

  it("opens a new tab on a Ctrl-click, and on a middle click", async () => {
    const user = userEvent.setup();
    const shell = await open();

    await user.keyboard("{Control>}");
    await user.click(await railButton("docs"));
    await user.keyboard("{/Control}");
    await waitFor(() => expect(tabCount(shell)).toBe(2));
    expect(activeLocation(shell)).toMatchObject({ kind: "docs" });

    fireEvent(await railButton("notes"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await waitFor(() => expect(tabCount(shell)).toBe(3));
  });

  it("keeps the team on screen when Issues is clicked from that team's sprints", async () => {
    const user = userEvent.setup();
    const shell = await open({ landing: { teamId: "t2" } });
    await send(shell, { type: "navigate", location: { kind: "sprints", teamId: "t2" }, id: "s" });
    await waitFor(() => expect(activeLocation(shell)).toMatchObject({ kind: "sprints" }));

    await user.click(await railButton("issues"));

    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t2" }),
    );
  });
});

describe("a rail click with unsaved text (AC7)", () => {
  const conflict = () =>
    new ConvexError({ code: "CONFLICT", message: "The body changed since you loaded it." });
  const body = {
    rev: 3,
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Steps" }] }],
    },
  };
  const bar = () => screen.findByRole("group", { name: "Unsaved description changes" });

  async function dirty(shell: Shell, user: ReturnType<typeof userEvent.setup>) {
    await send(shell, { type: "navigate", location: issues("t1", "i1"), id: "x" });
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("More ");
    expect(shell.tabs().dirty.isDirty()).toBe(true);
    return editor;
  }

  it("asks Stay or Discard when the text cannot be saved, and the area waits for the answer", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const shell = await open({ body, mutation });
    const editor = await dirty(shell, user);

    await user.click(await railButton("docs"));

    expect(await bar()).toHaveTextContent("Unsaved description changes");
    expect(markedArea()).toEqual(["issues"]);
    expect(editor).toHaveTextContent("More Steps");

    await user.click(within(await bar()).getByRole("button", { name: "Stay" }));
    expect(markedArea()).toEqual(["issues"]);
    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues" });

    await user.click(await railButton("docs"));
    await user.click(within(await bar()).getByRole("button", { name: "Discard & leave" }));
    await waitFor(() => expect(markedArea()).toEqual(["docs"]));
  });

  it("does not run an area chord while the leave bar is up", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const shell = await open({ body, mutation });
    await dirty(shell, user);
    await user.click(await railButton("docs"));
    const stay = within(await bar()).getByRole("button", { name: "Stay" });
    stay.focus();

    await user.keyboard("gn");

    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues" });
    expect(await bar()).toBeInTheDocument();
  });
});

describe("the G area chords", () => {
  it.each<[string, Area]>([
    ["gh", "home"],
    ["gd", "docs"],
    ["gn", "notes"],
    ["gc", "calendar"],
    ["gs", "settings"],
  ])("%s goes to %s", async (keys, area) => {
    const user = userEvent.setup();
    const shell = await open();

    await user.keyboard(keys);

    await waitFor(() => expect(markedArea()).toEqual([area]));
    expect(tabCount(shell)).toBe(1);
    // A chord such as `G C` must not also fire the bare `C` create-issue key.
    expect(screen.queryByRole("dialog", { name: /New issue/ })).not.toBeInTheDocument();
  });

  it("goes to Issues with G I: the team on screen, else the first team", async () => {
    const user = userEvent.setup();
    const shell = await open({ landing: { teamId: "t2" } });
    await send(shell, { type: "navigate", location: { kind: "sprints", teamId: "t2" }, id: "s" });
    await waitFor(() => expect(activeLocation(shell)).toMatchObject({ kind: "sprints" }));

    await user.keyboard("gi");
    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t2" }),
    );

    await user.keyboard("gh");
    await waitFor(() => expect(markedArea()).toEqual(["home"]));
    await user.keyboard("gi");
    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t1" }),
    );
  });

  it("stands down while the member types in a field", async () => {
    const user = userEvent.setup();
    const shell = await open();
    const search = await screen.findByRole("searchbox", { name: "Search issues" });
    await user.click(search);

    await user.keyboard("gd");

    expect(search).toHaveValue("gd");
    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues" });
    expect(markedArea()).toEqual(["issues"]);
  });

  it("stands down while a dialog is open", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.keyboard("{Control>}n{/Control}");
    await user.click(await screen.findByTestId("new-issue"));
    await screen.findByRole("dialog", { name: /New issue/ });
    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "d" });

    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues" });
  });
});

describe("the Inbox area", () => {
  it("opens the Inbox with G B, shows the unread badge and draws the Inbox panel", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", "user:m1"],
      rows: [
        ...ROWS,
        row("notifications", "n1", "user:m1", {
          workspaceId: WORKSPACE_ID,
          recipientMemberId: "m1",
          actorMemberId: "m2",
          kind: "assigned",
          bucket: "waiting",
          issueId: "i1",
          teamId: "t1",
          issueKey: "RUM-7",
          issueTitle: "Fix login redirect",
          createdAt: 100,
          updatedAt: 100,
        }),
      ],
    });
    const shell = await open({ store });
    const dot = await screen.findByTestId("rail-inbox-dot");
    expect(dot).toBeEmptyDOMElement();
    const inbox = screen.getByTestId("rail-inbox");
    expect(inbox).not.toHaveAttribute("title");
    expect(inbox).toHaveAttribute("aria-label", "Inbox (1 unread)");

    await user.keyboard("gb");
    await waitFor(() => expect(activeLocation(shell)).toEqual({ kind: "inbox" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Inbox" })).toBeInTheDocument();
    expect((await panelOf("inbox")).getAttribute("data-area")).toBe("inbox");
    expect(markedArea()).toEqual(["inbox"]);
  });

  it("opens the issue in its team's peek from an Inbox row", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", "user:m1"],
      rows: [
        ...ROWS,
        row("notifications", "n1", "user:m1", {
          workspaceId: WORKSPACE_ID,
          recipientMemberId: "m1",
          actorMemberId: "m2",
          kind: "assigned",
          bucket: "waiting",
          issueId: "i1",
          teamId: "t1",
          issueKey: "RUM-7",
          issueTitle: "Fix login redirect",
          createdAt: 100,
          updatedAt: 100,
        }),
      ],
    });
    const shell = await renderShell({ chrome: true, store, landing: "home" });
    await screen.findByRole("main");
    await user.click(await railButton("inbox"));
    fireEvent.click(await screen.findByRole("button", { name: "Open Fix login redirect" }));
    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({
        kind: "team-issues",
        teamId: "t1",
        peekIssueId: "i1",
      }),
    );
  });
});

describe("the Notes area (AC9)", () => {
  it("draws the Notes list in the panel, not as a column of its own", async () => {
    const shell = await open();
    await send(shell, { type: "go", location: NOTES, id: "n" });

    const panel = await panelOf("notes");
    const list = await within(panel).findByRole("navigation", { name: "Notes" });
    expect(screen.getAllByRole("navigation", { name: "Notes" })).toEqual([list]);
    expect(screen.getByTestId("rail-notes")).toHaveAttribute("aria-current", "page");
  });

  it("is an area on both apps", () => {
    expect(areasForApp("desktop").map((area) => area.id)).toContain("notes");
    expect(areasForApp("web").map((area) => area.id)).toContain("notes");
  });

  it("puts the docs explorer in the panel too, with the doc beside it", async () => {
    const user = userEvent.setup();
    await open();

    await user.click(await railButton("docs"));

    const panel = await panelOf("docs");
    expect(await within(panel).findByRole("navigation", { name: "Docs explorer" })).toBeVisible();
    expect(screen.getAllByRole("navigation", { name: "Docs explorer" })).toHaveLength(1);
  });
});

describe("the desktop rail account control (AC2)", () => {
  it("keeps the avatar AccountMenu in the rail foot and the workspace switcher in the title bar", async () => {
    const user = userEvent.setup();
    await open();

    const rail = screen.getByRole("navigation", { name: "Areas" });
    const account = within(rail).getByRole("button", { name: "Account" });
    expect(account).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Account" })).toHaveLength(1);
    const panel = await panelOf("issues");
    expect(within(panel).queryByRole("button", { name: "Account" })).toBeNull();
    expect(await within(panel).findByRole("status")).toHaveTextContent("Synced");

    expect(within(panel).queryByRole("button", { name: "Acme" })).toBeNull();
    expect(within(rail).queryByTestId("workspace-switcher-trigger")).toBeNull();
    const strip = screen.getByRole("tablist", { name: "Workspace tabs" }).closest("header")!;
    const trigger = within(strip).getByTestId("workspace-switcher-trigger");
    expect(trigger).toHaveTextContent("Acme");
    const mark = within(strip).getByTestId("chrome-brand-mark");
    expect(trigger.contains(mark)).toBe(false);
    expect(mark.nextElementSibling).toBe(trigger);
    expect(
      trigger.compareDocumentPosition(within(strip).getByRole("button", { name: /back/i })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(trigger).toHaveAccessibleName("Acme, switch workspace");
    await user.click(trigger);
    expect(await screen.findByText("Workspaces on this device")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add a workspace" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Workspace settings" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("Workspaces on this device")).not.toBeInTheDocument(),
    );

    await user.click(account);
    expect(await screen.findByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
    expect(await screen.findByRole("menuitem", { name: "Preferences" })).toBeInTheDocument();
    expect(
      await screen.findByRole("menuitem", { name: "Sign out and remove local data" }),
    ).toBeInTheDocument();
  });
});

describe("the title bar before the tabs load", () => {
  it("shows the switcher with the strip's own brand, and no second mark", async () => {
    const store = await seedStore({ scopes: [], cursors: [], rows: [] });
    // The first download has not brought the access state, so the tabs cannot open yet.
    store.getAccessState = async () => null;
    const shell = await renderShell({ chrome: true, landing: "home", store });

    expect(await screen.findByTestId("workspace-switcher-trigger")).toBeInTheDocument();
    expect(shell.tabs().state).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Rumik" })).toBeInTheDocument();
    expect(screen.queryByTestId("chrome-brand-mark")).toBeNull();

    await userEvent.click(screen.getByTestId("workspace-switcher-trigger"));
    await userEvent.click(await screen.findByRole("button", { name: "Workspace settings" }));
    expect(screen.getByRole("button", { name: "Settings", pressed: true })).toBeInTheDocument();
  });
});

describe("the no-team Issues destination (AC3)", () => {
  const noTeamStore = async () =>
    await seedStore({
      scopes: ["ws"],
      cursors: ["ws"],
      rows: [
        row("workspaces", WORKSPACE_ID, "ws", {
          name: "Acme",
          slug: "acme",
          issuePrefix: "RUM",
        }),
      ],
    });

  async function openNoTeam() {
    const store = await noTeamStore();
    const shell = await renderShell({ chrome: true, landing: "home", store });
    await screen.findByText("Acme");
    await waitFor(() => expect(shell.tabs().active).not.toBeNull());
    return shell;
  }

  it("makes the rail Issues button open the empty state with Workspace/Teams and Agents actions", async () => {
    const user = userEvent.setup();
    const shell = await openNoTeam();

    await user.click(await railButton("issues"));

    await waitFor(() => expect(activeLocation(shell)).toEqual({ kind: "issues-empty" }));
    expect(await screen.findByRole("heading", { name: "No teams yet" })).toBeInTheDocument();
    await waitFor(() => expect(markedArea()).toEqual(["issues"]));
    const panel = await panelOf("issues");
    expect(within(panel).getByRole("button", { name: /Agents/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Agents" }));
    await waitFor(() =>
      expect(activeLocation(shell)).toEqual({ kind: "settings", page: "agents" }),
    );
    expect(external.open).not.toHaveBeenCalled();
    await user.click(await railButton("issues"));
    await screen.findByRole("heading", { name: "No teams yet" });

    await user.click(screen.getByRole("button", { name: "Open Workspace & Teams" }));
    await waitFor(() => expect(activeLocation(shell)).toEqual({ kind: "workspace" }));
  });

  it("makes the G I chord open the empty state instead of doing nothing", async () => {
    const user = userEvent.setup();
    const shell = await openNoTeam();

    await user.keyboard("gi");

    await waitFor(() => expect(activeLocation(shell)).toEqual({ kind: "issues-empty" }));
    expect(await screen.findByRole("heading", { name: "No teams yet" })).toBeInTheDocument();
  });

  it("moves a pinned issues-empty tab in place, so it can be selected again", async () => {
    const shell = await renderShell({ landing: { teamId: "t1" } });
    await screen.findByRole("heading", { name: "Engineering" });
    await send(shell, {
      type: "new-tab",
      location: { kind: "issues-empty" },
      id: "empty",
      activate: false,
    });
    await send(shell, { type: "pin", tabId: "empty" });
    await send(shell, { type: "activate", tabId: "empty" });

    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t1" }),
    );
    expect(shell.tabs().state!.activeTabId).toBe("empty");
    expect(tabCount(shell)).toBe(2);
  });

  it("moves a restored issues-empty tab to the first team once teams exist", async () => {
    const shell = await renderShell({
      landing: { location: { kind: "issues-empty" } },
    });

    expect(await screen.findByRole("heading", { name: "Engineering" })).toBeInTheDocument();
    await waitFor(() =>
      expect(activeLocation(shell)).toEqual({
        kind: "team-issues",
        teamId: "t1",
        layout: "list",
        peekIssueId: null,
      }),
    );
    expect(screen.queryByText("No teams yet")).not.toBeInTheDocument();
  });
});
