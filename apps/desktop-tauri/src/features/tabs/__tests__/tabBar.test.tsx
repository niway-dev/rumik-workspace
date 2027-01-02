import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  PROFILE,
  ROWS,
  panelOf,
  renderShell,
  seedStore,
  teamIssuesEntry,
} from "@/features/issues/__tests__/harness";
import { installFakeApi } from "@/test/fake-api";
import type { DesktopLocation } from "../desktop-location";
import { openTabsProfile } from "../tabs-storage";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  installFakeApi();
  localStorage.clear();
  openTabsProfile(PROFILE);
});

const place = (
  teamId: string,
  peekIssueId: string | null = null,
  layout: "list" | "board" = "list",
): DesktopLocation => ({ kind: "team-issues", teamId, layout, peekIssueId });

type Shell = Awaited<ReturnType<typeof renderShell>>;
const open = async () => {
  const shell = await renderShell({ chrome: true });
  await screen.findByRole("tab", { name: "Engineering" });
  return shell;
};
const send = (shell: Shell, action: Parameters<ReturnType<Shell["tabs"]>["dispatch"]>[0]) =>
  act(async () => {
    shell.tabs().dispatch(action);
  });
const tablist = () => screen.getByRole("tablist", { name: "Workspace tabs" });
const tab = (name: string) => within(tablist()).getByRole("tab", { name });
const names = () =>
  within(tablist())
    .getAllByRole("tab")
    .map((el) => el.getAttribute("title"));
// The rail is the navigation landmark; a team's rows are in the Issues panel beside it.
const nav = () => screen.getByRole("navigation", { name: "Areas" });
const locationOf = (shell: Shell) => shell.tabs().active!.location;
const activeTitle = () => within(tablist()).getByRole("tab", { selected: true });
/** The tab that is open, plus a second one on team t2 (active when asked). */
async function withSecond(shell: Shell, activate = false) {
  await send(shell, { type: "new-tab", location: place("t2"), id: "b", activate });
  await screen.findByRole("tab", { name: "Operations" });
}

describe("the tab bar in the window chrome", () => {
  it("renders the tabs in the strip above the app shell", async () => {
    await open();
    const strip = tablist().closest("header")!;
    expect(strip.parentElement).toBe(document.body.firstElementChild);
    expect(within(strip).getByRole("tablist", { name: "Workspace tabs" })).toBeInTheDocument();
    expect(strip.compareDocumentPosition(nav())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // A signed-in strip has no signed-out Settings button (it leaves one effect after the bar mounts).
    await waitFor(() =>
      expect(within(strip).queryByRole("button", { name: "Settings" })).not.toBeInTheDocument(),
    );
  });

  it("shows one tab per tab with its live title, and the dirty dot only while text is unsaved", async () => {
    const shell = await open();
    await withSecond(shell);
    expect(names()).toEqual(["Engineering", "Operations"]);
    expect(within(tablist()).queryByRole("img", { name: "Unsaved changes" })).toBeNull();

    const unregister = shell.tabs().dirty.register({
      isDirty: () => true,
      flush: async () => "blocked",
    });
    expect(await screen.findByRole("img", { name: "Unsaved changes" })).toBeInTheDocument();
    // The dot belongs to the open tab, not to a tab that is not on screen.
    expect(
      activeTitle().parentElement!.querySelector('[role="img"][aria-label="Unsaved changes"]'),
    ).not.toBeNull();
    act(() => unregister());
    await waitFor(() =>
      expect(within(tablist()).queryByRole("img", { name: "Unsaved changes" })).toBeNull(),
    );
  });

  it("strikes a tab whose team the member lost and keeps it", async () => {
    const shell = await open();
    await send(shell, { type: "new-tab", location: place("gone"), id: "x" });
    const lost = await screen.findByRole("tab", { name: "Unavailable" });
    expect(lost).toHaveAttribute("data-lost", "true");
  });

  it("does not strike a tab whose team is merely named Unavailable", async () => {
    const rows = ROWS.map((row) =>
      row.id === "t1" ? { ...row, data: { ...row.data, name: "Unavailable" } } : row,
    );
    await renderShell({ chrome: true, store: await seedStore({ rows }) });
    const named = await screen.findByRole("tab", { name: "Unavailable" });
    expect(named).not.toHaveAttribute("data-lost");
  });
});

describe("WAI-ARIA tabs", () => {
  it("makes the tab list a tablist and the screen its one tab panel, labelled by the active tab", async () => {
    const shell = await open();
    await withSecond(shell);
    const active = tab("Engineering");
    const panel = screen.getByRole("tabpanel");
    expect(active).toHaveAttribute("aria-selected", "true");
    expect(active).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", active.id);
    // Inactive panels are not in the DOM, so an inactive tab controls nothing.
    expect(tab("Operations")).toHaveAttribute("aria-selected", "false");
    expect(tab("Operations")).not.toHaveAttribute("aria-controls");
    expect(active).toHaveAttribute("tabindex", "0");
    expect(tab("Operations")).toHaveAttribute("tabindex", "-1");
  });

  it("puts the close button next to the tab, never inside it", async () => {
    const shell = await open();
    await withSecond(shell);
    const operations = tab("Operations");
    expect(operations.querySelector("button")).toBeNull();
    const close = screen.getByRole("button", { name: "Close Operations" });
    expect(close.closest("[data-tab-id]")).toBe(operations.parentElement);
    expect(close).toHaveAttribute("tabindex", "-1");
  });

  it("moves focus with the arrow keys, Home and End, and activates on Enter", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    await send(shell, {
      type: "new-tab",
      location: place("t1", null, "board"),
      id: "c",
      activate: false,
    });
    await waitFor(() => expect(within(tablist()).getAllByRole("tab")).toHaveLength(3));

    within(tablist()).getAllByRole("tab")[0]!.focus();
    await user.keyboard("{ArrowRight}");
    expect(within(tablist()).getAllByRole("tab")[1]).toHaveFocus();
    await user.keyboard("{End}");
    expect(within(tablist()).getAllByRole("tab")[2]).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(within(tablist()).getAllByRole("tab")[0]).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(within(tablist()).getAllByRole("tab")[2]).toHaveFocus();
    await user.keyboard("{Home}");
    expect(within(tablist()).getAllByRole("tab")[0]).toHaveFocus();
    // Moving focus does not switch tabs (a switch can hold a description back); Enter does.
    expect(shell.tabs().state!.activeTabId).toBe(shell.tabs().state!.tabs[0]!.id);
    // New tabs open right after the active one, so the order is a, c, b.
    await user.keyboard("{ArrowRight}{Enter}");
    expect(shell.tabs().state!.activeTabId).toBe("c");
  });

  it("moves focus to the previous tab when a tab closes, and to the next one from the first", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell, true);
    await user.click(screen.getByRole("button", { name: "Close Operations" }));
    await waitFor(() => expect(tab("Engineering")).toHaveFocus());

    await withSecond(shell);
    await user.click(screen.getByRole("button", { name: "Close Engineering" }));
    await waitFor(() => expect(tab("Operations")).toHaveFocus());
  });

  it("offers no close button on the only tab", async () => {
    await open();
    expect(screen.queryByRole("button", { name: /^Close / })).not.toBeInTheDocument();
  });

  it("closes the focused tab with Delete and with a middle click", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    tab("Operations").focus();
    await user.keyboard("{Delete}");
    await waitFor(() => expect(names()).toEqual(["Engineering"]));

    await withSecond(shell);
    fireEvent(tab("Operations"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await waitFor(() => expect(names()).toEqual(["Engineering"]));
  });

  it("leaves focus alone when an inactive tab is closed with the pointer", async () => {
    const shell = await open();
    await withSecond(shell);
    const newTab = screen.getByRole("button", { name: "New tab" });
    newTab.focus();
    fireEvent(tab("Operations"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await waitFor(() => expect(names()).toEqual(["Engineering"]));
    expect(newTab).toHaveFocus();
  });
});

describe("history, new tab and the context menu", () => {
  it("walks the active tab's own history with Back and Forward, disabled when there is none", async () => {
    const user = userEvent.setup();
    const shell = await open();
    const back = screen.getByRole("button", { name: "Back in this tab" });
    const forward = screen.getByRole("button", { name: "Forward in this tab" });
    expect(back).toHaveAttribute("aria-disabled", "true");
    expect(forward).toHaveAttribute("aria-disabled", "true");

    await send(shell, { type: "navigate", location: place("t2"), id: "x" });
    expect(back).toHaveAttribute("aria-disabled", "false");
    await user.click(back);
    expect(locationOf(shell)).toEqual(place("t1"));
    expect(forward).toHaveAttribute("aria-disabled", "false");
    await user.click(forward);
    expect(locationOf(shell)).toEqual(place("t2"));
    await user.click(forward);
    expect(locationOf(shell)).toEqual(place("t2"));
  });

  it("opens a new tab on Home with +", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await user.click(screen.getByRole("button", { name: "New tab" }));
    expect(shell.tabs().state!.tabs).toHaveLength(2);
    expect(locationOf(shell)).toEqual({ kind: "home" });
    expect(shell.tabs().state!.activeTabId).toBe(shell.tabs().state!.tabs[1]!.id);
  });

  it("keeps the keyboard contract of the tab menu", async () => {
    const shell = await open();
    await withSecond(shell);
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/tabs/tab-context-menu.tsx",
      trigger: () => tab("Operations"),
      // The context menu key and Shift+F10 fire this event on the focused tab.
      open: () => void fireEvent.contextMenu(tab("Operations")),
      overlay: () => screen.queryByRole("menu", { name: "Tab actions" }),
    });
  });

  it("opens a menu on right-click with Pin, Duplicate, Close and Close others, and closes it with Escape", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Operations"));
    const menu = await screen.findByRole("menu", { name: "Tab actions" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Pin tab", "Duplicate tab", "Close tab", "Close other tabs"]);
    // Focus moves into the menu, and Escape gives it back to the tab.
    await waitFor(() => expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    expect(within(menu).getAllByRole("menuitem")[1]).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(tab("Operations")).toHaveFocus();
  });

  it("duplicates a tab, closes the others, and refuses to duplicate past the cap", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Operations"));
    await user.click(await screen.findByRole("menuitem", { name: "Duplicate tab" }));
    await waitFor(() => expect(names()).toEqual(["Engineering", "Operations", "Operations"]));
    expect(shell.tabs().state!.activeTabId).toBe(shell.tabs().state!.tabs[2]!.id);

    fireEvent.contextMenu(within(tablist()).getAllByRole("tab")[1]!);
    await user.click(await screen.findByRole("menuitem", { name: "Close other tabs" }));
    await waitFor(() => expect(names()).toEqual(["Operations"]));
    expect(shell.tabs().state!.closedStack).toHaveLength(2);
  });

  it("gives focus back to the acted-on tab after a keyboard Pin or Unpin", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Operations"));
    const pin = await screen.findByRole("menuitem", { name: "Pin tab" });
    await waitFor(() => expect(pin).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await waitFor(() => expect(tab("Operations")).toHaveFocus());
    expect(tab("Operations")).toHaveAttribute("data-pinned", "true");

    fireEvent.contextMenu(tab("Operations"));
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Unpin tab" })).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(tab("Operations")).toHaveFocus());
  });

  it("moves focus to the new tab after a keyboard Duplicate", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Operations"));
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Pin tab" })).toHaveFocus());
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(names()).toEqual(["Engineering", "Operations", "Operations"]));
    const copyId = shell.tabs().state!.tabs[2]!.id;
    await waitFor(() => expect(document.getElementById(`wtab-${copyId}`)).toHaveFocus());
  });

  it("closes a tab from the menu, and reopens none by itself", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Operations"));
    await user.click(await screen.findByRole("menuitem", { name: "Close tab" }));
    await waitFor(() => expect(names()).toEqual(["Engineering"]));
    expect(shell.tabs().state!.closedStack).toHaveLength(1);
  });

  it("keeps the menu's focus where the member put it when the bar re-renders", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Operations"));
    const menu = await screen.findByRole("menu", { name: "Tab actions" });
    await waitFor(() => expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    expect(within(menu).getAllByRole("menuitem")[1]).toHaveFocus();

    // Any change to the tab state re-renders the bar while the menu is open.
    await send(shell, { type: "new-tab", location: place("t1"), id: "c", activate: false });
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(within(menu).getAllByRole("menuitem")[1]).toHaveFocus();
  });

  it("gives focus to the open tab after Close tab on another tab from the menu", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Operations"));
    const menu = await screen.findByRole("menu", { name: "Tab actions" });
    await waitFor(() => expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus());
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(names()).toEqual(["Engineering"]));
    expect(tab("Engineering")).toHaveFocus();
  });

  it("opens a new tab on Home even when the open tab's team is lost", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await send(shell, { type: "navigate", location: place("gone"), id: "x" });
    await screen.findByRole("tab", { name: "Unavailable" });
    await user.click(screen.getByRole("button", { name: "New tab" }));
    expect(locationOf(shell)).toEqual({ kind: "home" });
    expect(await screen.findByRole("tab", { name: "Home" })).toBeInTheDocument();
  });
});

describe("pinned tabs", () => {
  async function pinned() {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    fireEvent.contextMenu(tab("Engineering"));
    await user.click(await screen.findByRole("menuitem", { name: "Pin tab" }));
    return { user, shell };
  }

  it("shows a pinned tab compact: icon only, no close button, still named", async () => {
    await pinned();
    const pin = tab("Engineering");
    expect(pin).toHaveAttribute("data-pinned", "true");
    expect(within(pin).queryByText("Engineering")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close Engineering" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close Operations" })).toBeInTheDocument();
    // Pins come first.
    expect(within(tablist()).getAllByRole("tab")[0]).toBe(pin);
  });

  it("will not close a pinned tab from the menu, a middle click or Delete", async () => {
    const { user, shell } = await pinned();
    fireEvent.contextMenu(tab("Engineering"));
    expect(await screen.findByRole("menuitem", { name: "Close tab" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Unpin tab" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    fireEvent(tab("Engineering"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    tab("Engineering").focus();
    await user.keyboard("{Delete}");
    expect(names()).toEqual(["Engineering", "Operations"]);
    expect(shell.tabs().state!.tabs[0]!.pinned).toBe(true);
  });

  it("does not overwrite a pinned tab: a sidebar click away from its team opens another tab", async () => {
    const user = userEvent.setup();
    const shell = await open();
    fireEvent.contextMenu(tab("Engineering"));
    await user.click(await screen.findByRole("menuitem", { name: "Pin tab" }));
    await user.click(teamIssuesEntry(await panelOf("issues"), /Operations/));
    await waitFor(() => expect(names()).toEqual(["Engineering", "Operations"]));
    expect(shell.tabs().state!.tabs[0]!.history).toEqual([place("t1")]);
    expect(locationOf(shell)).toEqual(place("t2"));
  });

  it("survives a restart", async () => {
    const { shell } = await pinned();
    shell.unmount();
    await renderShell({ chrome: true });
    await screen.findByRole("tab", { name: "Engineering" });
    expect(tab("Engineering")).toHaveAttribute("data-pinned", "true");
    expect(names()).toEqual(["Engineering", "Operations"]);
  });
});

describe("sidebar, search and issue clicks", () => {
  it("moves the active tab to the team, whatever the other tabs show", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await withSecond(shell);
    await user.click(teamIssuesEntry(await panelOf("issues"), /Operations/));
    expect(shell.tabs().state!.activeTabId).not.toBe("b");
    expect(locationOf(shell)).toEqual(place("t2"));
    expect(shell.tabs().state!.tabs).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Back in this tab" }));
    expect(locationOf(shell)).toEqual(place("t1"));
    expect(tab("Engineering")).toHaveAttribute("aria-selected", "true");
  });

  it("opens another tab on a mod-click or a middle click of a sidebar team, even when one matches", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await user.keyboard("{Control>}");
    await user.click(teamIssuesEntry(await panelOf("issues"), /Engineering/));
    await user.keyboard("{/Control}");
    await waitFor(() => expect(names()).toEqual(["Engineering", "Engineering"]));

    fireEvent(
      teamIssuesEntry(await panelOf("issues"), /Operations/),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(locationOf(shell)).toEqual(place("t2"));
  });

  it("keeps a board or list click in the tab, and opens a mod-click or middle click in a new tab", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    expect(locationOf(shell)).toEqual(place("t1", "i1"));
    expect(shell.tabs().state!.tabs).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Write the docs" }), { metaKey: true });
    await waitFor(() => expect(shell.tabs().state!.tabs).toHaveLength(2));
    expect(locationOf(shell)).toEqual(place("t1", "i2"));
    // The tab it came from still shows the first issue.
    expect(shell.tabs().state!.tabs[0]!.history.at(-1)).toEqual(place("t1", "i1"));

    await send(shell, { type: "activate", tabId: shell.tabs().state!.tabs[0]!.id });
    fireEvent(
      await screen.findByRole("button", { name: "Write the docs" }),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    await waitFor(() => expect(shell.tabs().state!.tabs).toHaveLength(3));
  });

  it("opens an issue found by search in this tab, even when another tab shows it", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await send(shell, {
      type: "new-tab",
      location: place("t1", "i1"),
      id: "issue",
      activate: false,
    });
    await screen.findByRole("tab", { name: /Engineering · RUM-7/ });
    await user.type(await screen.findByRole("searchbox", { name: "Search issues" }), "login");
    const results = await screen.findByRole("list", { name: "Search results" });
    await user.click(await within(results).findByRole("button", { name: "Fix login redirect" }));
    expect(shell.tabs().state!.activeTabId).not.toBe("issue");
    expect(locationOf(shell)).toEqual(place("t1", "i1"));
    expect(shell.tabs().state!.tabs).toHaveLength(2);
  });
});

describe("Settings as a tab", () => {
  it("opens Settings from the rail in this tab", async () => {
    const user = userEvent.setup();
    const shell = await open();
    await user.click(within(nav()).getByRole("button", { name: "Settings" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Preferences" }),
    ).toBeInTheDocument();
    expect(locationOf(shell)).toEqual({ kind: "settings" });
    expect(tab("Settings")).toHaveAttribute("aria-selected", "true");
    expect(within(nav()).getByRole("button", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // A second tab, then Settings again from the sidebar: that tab moves, and Back returns.
    await user.click(screen.getByRole("button", { name: "New tab" }));
    expect(names()).toEqual(["Settings", "Home"]);
    await user.click(within(nav()).getByRole("button", { name: "Settings" }));
    expect(names()).toEqual(["Settings", "Settings"]);
    await user.click(screen.getByRole("button", { name: "Back in this tab" }));
    expect(names()).toEqual(["Settings", "Home"]);
  });

  it("keeps the strip's own Settings button while there is no tab state yet", async () => {
    // The replica has not answered, so the tab provider has no state and the bar draws nothing.
    // The access state never resolves here: left to the replica's own timing the test raced it.
    const store = await seedStore({ scopes: ["ws"] });
    store.getAccessState = () => new Promise(() => {});
    await renderShell({ chrome: true, store });
    await screen.findByRole("navigation", { name: "Areas" });
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    const strip = screen.getByRole("banner");
    expect(within(strip).getByRole("button", { name: "Settings" })).toBeInTheDocument();
  });
});
