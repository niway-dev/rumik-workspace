import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { createTabsState } from "@/features/tabs/tabs-reducer";
import { saveTabs } from "@/features/tabs/tabs-storage";
import { PROFILE, ROWS, renderShell, row, seedStore } from "./harness";

// The menu primitive reads two pointer APIs jsdom lacks.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];
const LIST_DISPLAY = { layout: "list", groupBy: "none", orderBy: "manual" };

type SeedView = { id: string; scopeKey?: string; data?: Record<string, unknown> };
type SeedOptions = {
  cursors?: string[];
  prefs?: Record<string, unknown>;
  rows?: LocalRow[];
};

/** The replica of a member whose `user:` scope is downloaded, with a finished issue and these views. */
const seed = (views: SeedView[] = [], options: string[] | SeedOptions = {}) => {
  const opts: SeedOptions = Array.isArray(options) ? { cursors: options } : options;
  return seedStore({
    scopes: SCOPES,
    ...(opts.cursors === undefined ? {} : { cursors: opts.cursors }),
    rows: [
      ...ROWS,
      row("issues", "i6", "team:t1", {
        teamId: "t1",
        title: "Shipped the thing",
        number: 11,
        statusId: "s-done",
        priority: 1,
        labelIds: [],
        sortKey: "a4",
      }),
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1", ...opts.prefs }),
      ...(opts.rows ?? []),
      ...views.map((view) =>
        row("views", view.id, view.scopeKey ?? USER_SCOPE, {
          name: `View ${view.id}`,
          filters: { v: 1, teams: ["t1"], priority: [2] },
          display: LIST_DISPLAY,
          ...view.data,
        }),
      ),
    ],
  });
};

const teamTab = (view?: string): DesktopLocation => ({
  kind: "team-issues",
  teamId: "t1",
  layout: "list",
  peekIssueId: null,
  ...(view === undefined ? {} : { view }),
});

/** A tab restored from the device, as after a restart. */
const restoreTab = (view?: string) => saveTabs(PROFILE, createTabsState(teamTab(view), "tab-1"));

// A preset pill also carries its live count in the accessible name ("Needs attention 3").
const pill = (name: string) =>
  screen.findByRole("button", { name: (accessible) => accessible.startsWith(name) });
const issue = (title: string) => screen.findByRole("button", { name: title });
/** Done starts collapsed in the list: opens its section so its rows are drawn. */
async function expandDone() {
  const header = await screen.findByRole("button", { name: /^Done\b/ });
  if (header.getAttribute("aria-expanded") === "false") await userEvent.click(header);
}
const viewOf = (shell: { tabs(): { active: { location: DesktopLocation } | null } }) => {
  const location = shell.tabs().active?.location;
  return location?.kind === "team-issues" ? location.view : undefined;
};

describe("saved views in a team tab", () => {
  it("hides a completed issue under Active and sends no write", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ store: await seed() });
    expect(await issue("Fix login redirect")).toBeInTheDocument();
    await expandDone();
    expect(await issue("Shipped the thing")).toBeInTheDocument();

    await user.click(await pill("Active"));

    await waitFor(() => expect(screen.queryByText("Shipped the thing")).toBeNull());
    expect(screen.getByRole("button", { name: "Fix login redirect" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Active" })).toHaveAttribute("aria-pressed", "true");
    expect(shell.engine.write).not.toHaveBeenCalled();
  });

  it("picking a pill is a step of the tab's history, and All issues removes the key", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ store: await seed() });
    await issue("Fix login redirect");
    expect(viewOf(shell)).toBeUndefined();

    await user.click(await pill("Needs attention"));
    await waitFor(() => expect(viewOf(shell)).toBe("needs-attention"));
    // The same tab, and Back returns to the view before.
    expect(shell.tabs().state!.tabs).toHaveLength(1);
    act(() => shell.tabs().dispatch({ type: "back" }));
    expect(viewOf(shell)).toBeUndefined();
    act(() => shell.tabs().dispatch({ type: "forward" }));
    expect(viewOf(shell)).toBe("needs-attention");

    await user.click(await pill("All issues"));
    await waitFor(() => expect(viewOf(shell)).toBeUndefined());
    expect(shell.tabs().active!.location).not.toHaveProperty("view");
    expect(shell.engine.write).not.toHaveBeenCalled();
  });

  it("restores the saved view stored in the tab and lists it after the presets", async () => {
    restoreTab("mine");
    await renderShell({ store: await seed([{ id: "mine" }]) });

    // The view narrows the list to priority 2 (High) once its row has loaded.
    await waitFor(() => expect(screen.queryByText("Write the docs")).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Fix login redirect" })).toBeInTheDocument(),
    );
    expect(screen.queryByText("Shipped the thing")).toBeNull();
    await waitFor(async () =>
      expect(await pill("View mine")).toHaveAttribute("aria-pressed", "true"),
    );
  });

  it("opens All issues for an unknown or archived view (AC13)", async () => {
    for (const view of ["never-existed", "gone"]) {
      localStorage.clear();
      restoreTab(view);
      const shell = await renderShell({
        store: await seed([{ id: "gone", data: { archivedAt: 5 } }]),
      });
      expect(await issue("Write the docs")).toBeInTheDocument();
      await expandDone();
      expect(screen.getByRole("button", { name: "Shipped the thing" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "All issues" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      shell.unmount();
    }
  });

  it("opens a view made by a newer version with a notice and no rows (AC6)", async () => {
    restoreTab("future");
    await renderShell({ store: await seed([{ id: "future", data: { filters: { v: 2 } } }]) });

    expect(await screen.findByText(/Made by a newer version of Rumik/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fix login redirect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Write the docs" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
  });

  it("tells an empty Agent leases view in the agreed words and does not throw (AC23)", async () => {
    restoreTab("agent-leases");
    await renderShell({ store: await seed() });

    expect(await screen.findByText("No issue is held by an agent right now.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fix login redirect" })).toBeNull();
  });

  it("says it is syncing until the member's scope has a cursor, for a view on me", async () => {
    restoreTab("my-active-work");
    await renderShell({ store: await seed([], ["ws", "team:t1", "team:t2"]) });

    expect(await screen.findByText("Syncing your workspace")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fix login redirect" })).toBeNull();
  });

  it("offers the board only when the view groups by status", async () => {
    const user = userEvent.setup();
    restoreTab("by-priority");
    await renderShell({
      store: await seed([
        {
          id: "by-priority",
          data: {
            filters: { v: 1, teams: ["t1"] },
            display: { layout: "list", groupBy: "priority", orderBy: "manual" },
          },
        },
      ]),
    });
    await issue("Fix login redirect");
    expect(screen.queryByRole("button", { name: "Board" })).toBeNull();

    await user.click(await pill("All issues"));
    expect(await screen.findByRole("button", { name: "Board" })).toBeInTheDocument();
  });

  it("saves the bar's filters as a view in the member's scope and opens it in the tab", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ store: await seed() });
    await issue("Fix login redirect");
    expect(screen.queryByRole("button", { name: "Save as view" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Filter" }));
    await user.click(await screen.findByRole("tab", { name: /^Priority/ }));
    await user.click(await screen.findByRole("checkbox", { name: /^High/ }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Write the docs")).toBeNull());
    // Editing the bar never writes a view.
    expect(shell.engine.write).not.toHaveBeenCalled();

    await user.click(await screen.findByRole("button", { name: "Save as view" }));
    await user.type(screen.getByLabelText("View name"), "High only");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(shell.engine.write).toHaveBeenCalledTimes(1));
    const call = vi.mocked(shell.engine.write).mock.calls[0]![0] as unknown as {
      fn: string;
      scopeKey: string;
      args: { name: string; filters: unknown };
    };
    expect(call.fn).toBe("views:createView");
    expect(call.scopeKey).toBe(USER_SCOPE);
    expect(call.args).toMatchObject({
      name: "High only",
      filters: { v: 1, teams: ["t1"], priority: [2] },
    });
    await waitFor(() => expect(viewOf(shell)).toEqual(expect.any(String)));
  });

  it("keeps a pinned tab pinned and local when it changes view", async () => {
    const user = userEvent.setup();
    const store = await seed();
    const shell = await renderShell({ store });
    await issue("Fix login redirect");
    const before = await store.listRows("memberPrefs");

    shell.tabs().dispatch({ type: "pin", tabId: shell.tabs().active!.tab.id });
    await user.click(await pill("Active"));

    await waitFor(() => expect(viewOf(shell)).toBe("active"));
    expect(shell.tabs().active!.tab.pinned).toBe(true);
    expect(shell.tabs().state!.tabs).toHaveLength(1);
    // Pins are the device's: nothing was sent and the synced preferences did not change.
    expect(shell.engine.write).not.toHaveBeenCalled();
    expect(await store.listRows("memberPrefs")).toEqual(before);
    const saved = JSON.parse(
      localStorage.getItem(
        Object.keys(localStorage).find((key) => key.startsWith("rumik.desktop.tabs:v2:"))!,
      )!,
    );
    expect(saved.tabs[0]).toMatchObject({ pinned: true });
    expect(saved.tabs[0].history.at(-1)).toMatchObject({ view: "active" });
  });

  it("titles two tabs on different views of one team apart", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ store: await seed() });
    await issue("Fix login redirect");
    await user.click(await pill("Active"));
    await waitFor(() => expect(viewOf(shell)).toBe("active"));

    expect(shell.tabs().titles.get(shell.tabs().active!.tab.id)).toBe("Engineering · Active");
  });

  it("opens the team default view when the tab has no explicit view, and explicit wins", async () => {
    restoreTab();
    const shell = await renderShell({
      store: await seed([], {
        prefs: { defaultViewsByTeam: { t1: { kind: "preset", id: "active", teamId: "t1" } } },
      }),
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Active" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    expect(screen.queryByText("Shipped the thing")).toBeNull();
    shell.unmount();

    localStorage.clear();
    restoreTab("all-issues");
    await renderShell({
      store: await seed([], {
        prefs: { defaultViewsByTeam: { t1: { kind: "preset", id: "active", teamId: "t1" } } },
      }),
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "All issues" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
  });

  it("pins the active preset to Home through memberPrefs", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ store: await seed() });
    await issue("Fix login redirect");
    await user.click(screen.getByRole("button", { name: "Pin" }));
    await waitFor(() => expect(shell.engine.write).toHaveBeenCalled());
    const call = vi.mocked(shell.engine.write).mock.calls[0]![0] as unknown as {
      fn: string;
      args: Record<string, unknown>;
    };
    expect(call.fn).toBe("memberPrefs:updateMemberPrefs");
    expect(call.args).toMatchObject({
      pins: [{ kind: "preset", id: "all-issues", teamId: "t1" }],
    });
  });

  it("unpins a pin from Home's Pinned tab", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      store: await seed([], { prefs: { pins: [{ kind: "team", teamId: "t1" }] } }),
      landing: "home",
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("tab", { name: /Pinned/ }));
    await user.click(await within(main).findByRole("button", { name: "Unpin Engineering" }));
    await waitFor(() => expect(shell.engine.write).toHaveBeenCalled());
    const call = vi.mocked(shell.engine.write).mock.calls[0]![0] as unknown as {
      fn: string;
      args: Record<string, unknown>;
    };
    expect(call.fn).toBe("memberPrefs:updateMemberPrefs");
    expect(call.args).toMatchObject({ pins: [] });
  });

  it("edits display live and saves changes back to the saved view", async () => {
    const user = userEvent.setup();
    restoreTab("mine");
    const shell = await renderShell({ store: await seed([{ id: "mine" }]) });
    await waitFor(async () =>
      expect(await pill("View mine")).toHaveAttribute("aria-pressed", "true"),
    );
    await user.click(screen.getByRole("button", { name: "Display" }));
    const ordering = within(screen.getByRole("radiogroup", { name: "Ordering" }));
    await user.click(ordering.getByRole("radio", { name: /^Last updated/ }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(shell.engine.write).toHaveBeenCalled());
    const call = vi.mocked(shell.engine.write).mock.calls[0]![0] as unknown as {
      fn: string;
      args: Record<string, unknown>;
    };
    expect(call.fn).toBe("views:updateView");
    expect(call.args).toMatchObject({
      viewId: "mine",
      display: { layout: "list", groupBy: "none", orderBy: "updatedAt" },
    });
  });

  it("saves a shared team view and lets its creator make it personal", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      store: await seed([
        {
          id: "shared",
          scopeKey: "team:t1",
          data: {
            teamId: "t1",
            createdBy: { kind: "member", id: "m1" },
            filters: { v: 1, teams: ["t1"] },
          },
        },
      ]),
    });
    await issue("Fix login redirect");
    await user.click(screen.getByRole("button", { name: "Display" }));
    const grouping = within(screen.getByRole("radiogroup", { name: "Grouping" }));
    await user.click(grouping.getByRole("radio", { name: /^Priority/ }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Save as view" }));
    await user.click(screen.getByRole("radio", { name: "Shared with team" }));
    await user.type(screen.getByLabelText("View name"), "Team priority");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(shell.engine.write).toHaveBeenCalled());
    const created = vi.mocked(shell.engine.write).mock.calls[0]![0] as unknown as {
      fn: string;
      scopeKey: string;
      args: Record<string, unknown>;
    };
    expect(created).toMatchObject({
      fn: "views:createView",
      scopeKey: "team:t1",
      args: { scopeKey: "team:t1", filters: { v: 1, teams: ["t1"] } },
    });
    shell.unmount();

    localStorage.clear();
    restoreTab("shared");
    const viewShell = await renderShell({
      store: await seed([
        {
          id: "shared",
          scopeKey: "team:t1",
          data: {
            teamId: "t1",
            createdBy: { kind: "member", id: "m1" },
            filters: { v: 1, teams: ["t1"] },
          },
        },
      ]),
    });
    await waitFor(async () =>
      expect(await pill("View shared")).toHaveAttribute("aria-pressed", "true"),
    );
    await user.click(screen.getByRole("button", { name: "Make personal" }));
    await waitFor(() => expect(viewShell.engine.write).toHaveBeenCalled());
    const moved = vi.mocked(viewShell.engine.write).mock.calls[0]![0] as unknown as {
      fn: string;
      args: Record<string, unknown>;
    };
    expect(moved).toMatchObject({
      fn: "views:moveView",
      args: { viewId: "shared", toScopeKey: "user:m1" },
    });
    viewShell.unmount();
  });
});
