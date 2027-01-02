import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAreaPanel, type PanelTarget } from "../../lib/navigation/area-panel";
import { AREA_IDS, type AppId, type AreaId } from "../../lib/navigation/areas";
import {
  PANEL_LIMITS,
  PANEL_WIDTH_STORAGE_KEY,
  getPanelWidth,
  resetPanelWidthCache,
} from "../../lib/navigation/panel-width";
import { SIDEBAR_WIDTH_STORAGE_KEY } from "../../lib/sidebar-width-preferences";
import { currentOs, shortcutKeysLabel } from "../../lib/shortcuts/registry";
import { NavShell } from "./nav-shell";
import { RAIL_GAP, RAIL_ITEM_SIZE, RAIL_PADDING, Rail } from "./rail";

const teams = [
  { id: "t1", key: "ENG", name: "Engineering" },
  { id: "t2", key: "DES", name: "Design" },
];

function shell(app: AppId, area: AreaId, extra: { current?: PanelTarget | null } = {}) {
  const onSelect = vi.fn();
  const onIssue = vi.fn();
  const onSearch = vi.fn();
  const view = render(
    <NavShell
      rail={{
        app,
        area,
        resolve: (id) => ({ onClick: () => onSelect(id) }),
        newMenu: {
          teams: [{ id: "t1", label: "Engineering" }],
          onIssue,
          onDoc: vi.fn(),
          ...(app === "desktop" ? { onNote: vi.fn(), onRecord: vi.fn() } : {}),
        },
        onSearch,
        account: <button type="button">Account</button>,
      }}
      panel={{
        model: buildAreaPanel({ area, app, teams, current: extra.current ?? null }),
        resolve: () => ({}),
        slots: { "docs-explorer": <div>Explorer</div>, "notes-list": <div>Notes list</div> },
      }}
    >
      <p>Content</p>
    </NavShell>,
  );
  return { ...view, onSelect, onIssue, onSearch };
}

beforeEach(() => {
  window.localStorage.clear();
  resetPanelWidthCache();
});
afterEach(() => resetPanelWidthCache());

describe("Rail", () => {
  it("lists the web areas including Notes, and Settings in the foot", () => {
    shell("web", "home");
    const rail = screen.getByRole("navigation", { name: "Areas" });
    const names = within(rail)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names).toEqual([
      "New",
      "Home",
      "Inbox",
      "Issues",
      "Docs",
      "Notes",
      "Calendar",
      "Search",
      "Settings",
      "Account",
    ]);
  });

  it("puts New first on the desktop and after the workspace switcher on the web", () => {
    const view = (switcher: boolean) =>
      render(
        <Rail
          app={switcher ? "web" : "desktop"}
          area="home"
          resolve={() => ({})}
          newMenu={{ teams: [], onIssue: vi.fn(), onDoc: vi.fn() }}
          onSearch={vi.fn()}
          account={<button type="button">Account</button>}
          {...(switcher
            ? { workspaceSwitcher: <button type="button">Acme, switch workspace</button> }
            : {})}
        />,
      );
    const namesOf = () =>
      within(screen.getByRole("navigation", { name: "Areas" }))
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    const desktop = view(false);
    expect(namesOf()).toEqual([
      "New",
      "Home",
      "Inbox",
      "Issues",
      "Docs",
      "Notes",
      "Calendar",
      "Search",
      "Settings",
      "Account",
    ]);
    desktop.unmount();
    view(true);
    expect(namesOf()).toEqual([
      "Acme, switch workspace",
      "New",
      "Home",
      "Inbox",
      "Issues",
      "Docs",
      "Notes",
      "Calendar",
      "Search",
      "Settings",
      "Account",
    ]);
  });

  it("fits the rendered rail of each app in 540 px tall", () => {
    const column = (element: Element): number => {
      const children = [...element.children];
      const heights = children.map((child) => {
        if (child.tagName === "SPAN" && child.getAttribute("aria-hidden") === "true") return 1;
        if (child.tagName === "DIV") return column(child);
        return RAIL_ITEM_SIZE;
      });
      return (
        heights.reduce((total, height) => total + height, 0) +
        Math.max(0, children.length - 1) * RAIL_GAP
      );
    };
    const rails = [
      { app: "web" as const, switcher: true },
      { app: "desktop" as const, switcher: false },
    ];
    for (const { app, switcher } of rails) {
      const view = render(
        <Rail
          app={app}
          area="home"
          resolve={() => ({})}
          newMenu={{ teams: [], onIssue: vi.fn(), onDoc: vi.fn() }}
          onSearch={vi.fn()}
          account={<button type="button">Account</button>}
          {...(switcher
            ? { workspaceSwitcher: <button type="button">Acme, switch workspace</button> }
            : {})}
        />,
      );
      const nav = screen.getByRole("navigation", { name: "Areas" });
      expect(RAIL_PADDING * 2 + column(nav)).toBeLessThanOrEqual(540);
      view.unmount();
    }
  });

  it("shows Notes on the desktop too", () => {
    shell("desktop", "home");
    expect(screen.getByRole("button", { name: "Notes" })).toBeInTheDocument();
  });

  it("marks only the area on screen", () => {
    for (const area of AREA_IDS) {
      const { unmount } = shell("desktop", area);
      const current = screen
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "page");
      expect(current.map((b) => b.getAttribute("aria-label"))).toEqual([
        {
          home: "Home",
          inbox: "Inbox",
          issues: "Issues",
          docs: "Docs",
          notes: "Notes",
          calendar: "Calendar",
          settings: "Settings",
        }[area],
      ]);
      unmount();
    }
  });

  it("selects an area, opens the New menu and runs Search", async () => {
    const user = userEvent.setup();
    const { onSelect, onIssue, onSearch } = shell("web", "home");
    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(onSelect).toHaveBeenCalledWith("issues");
    await user.click(screen.getByRole("button", { name: "New" }));
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: /Issue/ }));
    expect(onIssue).toHaveBeenCalledWith("t1");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it("renders a link when the resolver gives an href", () => {
    render(<Rail app="web" area="home" resolve={(id) => ({ href: `/w/x/${id}` })} />);
    expect(screen.getByRole("link", { name: "Issues" })).toHaveAttribute("href", "/w/x/issues");
  });

  it("shows an Inbox dot with the count in the accessible name, and keeps the Docs amber count", () => {
    render(
      <Rail
        app="desktop"
        area="home"
        resolve={() => ({})}
        badges={{ inbox: 3, docs: 2 }}
        badgeLabel={(area, count) => (area === "docs" ? `${count} docs` : `${count} sin leer`)}
      />,
    );
    const inbox = screen.getByRole("button", { name: "Inbox (3 sin leer)" });
    expect(inbox).not.toHaveAttribute("title");
    const dot = screen.getByTestId("rail-inbox-dot");
    expect(dot).toBeEmptyDOMElement();
    expect(dot).toHaveAttribute("data-count", "3");
    const docs = screen.getByRole("button", { name: "Docs (2 docs)" });
    expect(docs).not.toHaveAttribute("title");
    expect(screen.getByTestId("rail-docs-badge")).toHaveTextContent("2");
  });

  it("shows a tooltip to the right with the name and catalog keys on hover and keyboard focus", async () => {
    const user = userEvent.setup();
    const props = {
      app: "web" as const,
      area: "home" as const,
      resolve: () => ({}),
      newMenu: { teams: [], onIssue: vi.fn(), onDoc: vi.fn() },
      onSearch: vi.fn(),
      account: <button type="button">Account</button>,
    };
    const first = render(<Rail {...props} />);
    const home = screen.getByRole("button", { name: "Home" });
    expect(home).not.toHaveAttribute("title");
    await user.hover(home);
    const hoverTip = await screen.findByRole("tooltip");
    expect(hoverTip).toHaveAttribute("data-side", "right");
    expect(hoverTip).toHaveTextContent("Home");
    expect(hoverTip).toHaveTextContent(shortcutKeysLabel("goHome", "web", currentOs())!);
    first.unmount();

    render(<Rail {...props} />);
    const search = screen.getByRole("button", { name: "Search" });
    search.focus();
    const focusTip = await screen.findByRole("tooltip");
    expect(focusTip).toHaveAttribute("data-side", "right");
    expect(focusTip).toHaveTextContent("Search");
    expect(focusTip).toHaveTextContent(shortcutKeysLabel("commandMenu", "web", currentOs())!);
  });

  it("shows catalog keys for the New button and the areas", async () => {
    const user = userEvent.setup();
    render(
      <Rail
        app="desktop"
        area="home"
        resolve={() => ({})}
        newMenu={{ teams: [], onIssue: vi.fn(), onDoc: vi.fn() }}
        onSearch={vi.fn()}
      />,
    );
    await user.hover(screen.getByRole("button", { name: "New" }));
    const newTip = await screen.findByRole("tooltip");
    expect(newTip).toHaveTextContent("New");
    expect(newTip).toHaveTextContent(shortcutKeysLabel("newMenu", "desktop", currentOs())!);
  });

  it("takes translated labels", () => {
    render(
      <Rail
        app="web"
        area="home"
        resolve={() => ({})}
        areaLabels={{ home: "Inicio" }}
        label="Áreas"
      />,
    );
    expect(screen.getByRole("navigation", { name: "Áreas" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Inicio" })).toBeInTheDocument();
  });
});

describe("AreaPanel", () => {
  it("shows the rows of the area and a Sprint (never Cycle) row per team", async () => {
    const user = userEvent.setup();
    shell("web", "issues", { current: { kind: "team-issues", teamId: "t1" } });
    const panel = screen.getByRole("complementary", { name: "Issues" });
    expect(within(panel).getByText("Agents")).toBeInTheDocument();
    // The team on screen is open; the other opens on click.
    expect(within(panel).getByRole("button", { name: /Engineering/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(within(panel).getByText("Sprints")).toBeInTheDocument();
    expect(within(panel).queryByText(/cycle/i)).toBeNull();
    const design = within(panel).getByRole("button", { name: /Design/ });
    expect(design).toHaveAttribute("aria-expanded", "false");
    await user.click(design);
    expect(design).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the team the member navigates to while the panel stays mounted", () => {
    const view = (current: PanelTarget) => (
      <NavShell
        rail={{ app: "web", area: "issues", resolve: () => ({}) }}
        panel={{
          model: buildAreaPanel({ area: "issues", app: "web", teams, current }),
          resolve: () => ({}),
        }}
      >
        <p>Content</p>
      </NavShell>
    );
    const { rerender } = render(view({ kind: "team-issues", teamId: "t1" }));
    expect(screen.getByRole("button", { name: /Design/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    rerender(view({ kind: "team-issues", teamId: "t2" }));
    expect(screen.getByRole("button", { name: /Design/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("renders the app's screen for Docs and Notes", () => {
    shell("desktop", "docs");
    expect(screen.getByText("Explorer")).toBeInTheDocument();
    shell("desktop", "notes");
    expect(screen.getByText("Notes list")).toBeInTheDocument();
  });

  it("leaves the title to a screen that draws its own header, and keeps it for the others", () => {
    shell("web", "docs");
    const docs = screen.getByRole("complementary", { name: "Docs" });
    expect(within(docs).queryByRole("heading", { name: "Docs" })).toBeNull();
    shell("web", "notes");
    const notes = screen.getByRole("complementary", { name: "Notes" });
    expect(within(notes).getByRole("heading", { name: "Notes" })).toBeInTheDocument();
  });

  it("resolves a row to its place", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <NavShell
        rail={{ app: "web", area: "home", resolve: () => ({}) }}
        panel={{
          model: buildAreaPanel({ area: "home", app: "web", teams, current: null }),
          resolve: (target) => ({ onClick: () => onClick(target) }),
        }}
      >
        <p>Content</p>
      </NavShell>,
    );
    await user.click(screen.getByText("Assigned to me"));
    expect(onClick).toHaveBeenCalledWith({ kind: "filter", filter: "assigned" });
  });

  it("unpins a Home pin from its row", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const onUnpinPin = vi.fn();
    render(
      <NavShell
        rail={{ app: "web", area: "home", resolve: () => ({}) }}
        panel={{
          model: buildAreaPanel({
            area: "home",
            app: "web",
            teams,
            current: null,
            pins: [{ id: "team:t1", label: "Engineering" }],
          }),
          resolve: (target) => ({ onClick: () => onClick(target) }),
          onUnpinPin,
        }}
      >
        <p>Content</p>
      </NavShell>,
    );
    const row = screen.getByText("Engineering").closest("[class]") as HTMLElement;
    fireEvent.focus(row);
    const unpin = screen.getByRole("button", { name: "Unpin Engineering" });
    await user.click(unpin);
    expect(onUnpinPin).toHaveBeenCalledWith("team:t1");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("shows an unpin failure next to the pin", async () => {
    const user = userEvent.setup();
    render(
      <NavShell
        rail={{ app: "web", area: "home", resolve: () => ({}) }}
        panel={{
          model: buildAreaPanel({
            area: "home",
            app: "web",
            teams,
            current: null,
            pins: [{ id: "team:t1", label: "Engineering" }],
          }),
          resolve: () => ({}),
          onUnpinPin: () => Promise.reject(new Error("Could not save the pin.")),
        }}
      >
        <p>Content</p>
      </NavShell>,
    );
    await user.click(screen.getByRole("button", { name: "Unpin Engineering" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the pin.");
  });

  it("is as wide as the one stored preference", () => {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "300");
    resetPanelWidthCache();
    shell("web", "home");
    expect(screen.getByRole("complementary", { name: "Home" })).toHaveStyle({ width: "300px" });
  });

  it("defaults to 272 px and ignores the old per-sidebar widths", () => {
    window.localStorage.setItem(
      SIDEBAR_WIDTH_STORAGE_KEY,
      JSON.stringify({ workspace: 240, docs: 256 }),
    );
    resetPanelWidthCache();
    shell("web", "docs");
    expect(screen.getByRole("complementary", { name: "Docs" })).toHaveStyle({ width: "272px" });
  });

  it("resizes from the keyboard within the limits, and resets on a double click", () => {
    shell("web", "home");
    const handle = screen.getByRole("separator", { name: "Resize the panel" });
    expect(handle).toHaveAttribute("aria-valuenow", "272");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(getPanelWidth()).toBe(288);
    fireEvent.keyDown(handle, { key: "End" });
    expect(getPanelWidth()).toBe(PANEL_LIMITS.max);
    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    expect(getPanelWidth()).toBe(PANEL_LIMITS.max);
    fireEvent.keyDown(handle, { key: "Home" });
    expect(getPanelWidth()).toBe(PANEL_LIMITS.min);
    fireEvent.doubleClick(handle);
    expect(getPanelWidth()).toBe(PANEL_LIMITS.default);
  });

  it("resizes by dragging the edge", () => {
    shell("web", "home");
    const handle = screen.getByRole("separator", { name: "Resize the panel" });
    fireEvent.pointerDown(handle, { button: 0, clientX: 300 });
    fireEvent(window, new MouseEvent("pointermove", { clientX: 340 }));
    expect(getPanelWidth()).toBe(312);
    fireEvent(window, new MouseEvent("pointerup"));
    fireEvent(window, new MouseEvent("pointermove", { clientX: 500 }));
    expect(getPanelWidth()).toBe(312);
  });
});

describe("NavShell", () => {
  it("puts the content beside the rail and the panel", () => {
    shell("web", "home");
    expect(screen.getByRole("main")).toHaveTextContent("Content");
  });

  it("hides the panel, keeps it mounted and keeps the rail, when the app hides it", () => {
    render(
      <NavShell
        panelHidden
        rail={{ app: "web", area: "docs", resolve: () => ({}) }}
        panel={{
          model: buildAreaPanel({ area: "docs", app: "web", teams, current: null }),
          resolve: () => ({}),
          slots: { "docs-explorer": <div>Explorer</div> },
        }}
      >
        <p>Content</p>
      </NavShell>,
    );
    expect(screen.getByText("Explorer")).not.toBeVisible();
    expect(screen.getByRole("navigation", { name: "Areas" })).toBeVisible();
  });

  it("shows the app's footer inside the panel", () => {
    render(
      <NavShell
        rail={{ app: "web", area: "home", resolve: () => ({}) }}
        panel={{
          model: buildAreaPanel({ area: "home", app: "web", teams, current: null }),
          resolve: () => ({}),
          footer: <div>Synced</div>,
        }}
      >
        <p>Content</p>
      </NavShell>,
    );
    expect(within(screen.getByRole("complementary")).getByText("Synced")).toBeInTheDocument();
  });

  it("lets an app leave an area out of the rail until it has a screen", () => {
    render(<Rail app="web" area="home" areas={["home", "issues", "docs"]} resolve={() => ({})} />);
    const names = within(screen.getByRole("navigation", { name: "Areas" }))
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Home", "Issues", "Docs", "Settings"]);
  });

  it("gives a stacked area a way back to Home, and only a stacked one", () => {
    const home = vi.fn();
    const view = (stackOnPhone: boolean) => (
      <NavShell
        stackOnPhone={stackOnPhone}
        rail={{ app: "web", area: "settings", resolve: (id) => ({ onClick: () => home(id) }) }}
        panel={{
          model: buildAreaPanel({ area: "settings", app: "web", teams, current: null }),
          resolve: () => ({}),
          slots: { settings: <div>Menu</div> },
          footer: <div>Synced</div>,
        }}
      >
        <p>Content</p>
      </NavShell>
    );
    const { rerender } = render(view(false));
    expect(screen.queryByRole("button", { name: "Back to Home" })).not.toBeInTheDocument();

    rerender(view(true));
    fireEvent.click(screen.getByRole("button", { name: "Back to Home" }));
    expect(home).toHaveBeenCalledWith("home");
    // The footer is still there: only the phone hides it.
    expect(within(screen.getByRole("complementary")).getByText("Synced")).toBeInTheDocument();
  });
});
