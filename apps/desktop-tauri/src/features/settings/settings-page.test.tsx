import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReadingPreferences, visibleSettings, type SettingsRole } from "@rumik/web-ui";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openExternalUrl } from "@/lib/open-external-url";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { agentsUrlOf, accountsUrlOf } from "./agents-url";
import { SettingsPage, type SettingsHighlight } from "./settings-page";
import type { SettingsShell } from "./settings-shell";

vi.mock("@rumik/sync-react", () => ({
  deviceTimeZone: () => "UTC",
  useMemberPrefs: () => ({
    ready: true,
    timezone: undefined,
    weekStartsOn: undefined,
    workspaceTimezone: "UTC",
    effectiveZone: "UTC",
    zoneNotice: null,
    setTimezone: async () => {},
    setWeekStartsOn: async () => {},
  }),
}));
vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: vi.fn() }));

const TEAM = { id: "t1", key: "ENG", name: "Engineering" };

const visibleTo = (role: SettingsRole) =>
  visibleSettings({
    app: "desktop",
    signedIn: true,
    role,
    teams: [{ ...TEAM, canManage: role !== "member", isMember: true }],
  });

function shell(change: Partial<SettingsShell> = {}): SettingsShell {
  return {
    syncing: false,
    workspaceId: "w1",
    workspace: { name: "Acme Labs", slug: "acme", timezone: "UTC" },
    teams: [{ ...TEAM, memberCount: 3 }],
    webUrl: "https://web.example/",
    siteUrl: "https://site.example",
    open: vi.fn(),
    ...change,
  };
}

function renderPage(
  location: Parameters<typeof SettingsPage>[0]["location"],
  {
    role = "owner",
    highlight = null,
    ...change
  }: { role?: SettingsRole; highlight?: SettingsHighlight | null } & Partial<SettingsShell> = {},
) {
  const value = shell(change);
  const result = renderWithProviders(
    <SettingsPage
      visible={visibleTo(role)}
      location={location}
      highlight={highlight}
      shell={value}
    />,
  );
  return { ...result, shell: value };
}

const theme = () => screen.queryByRole("radiogroup", { name: "Theme" });

describe("SettingsPage", () => {
  beforeEach(() => {
    installFakeApi();
    vi.mocked(openExternalUrl).mockClear();
  });

  it("is Preferences when no page is named, with the synced dates", async () => {
    renderPage({});
    expect(theme()).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Dates" })).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });

  it("applies a reading choice to open editors even when storage refuses it", async () => {
    // The open editors read the same store as this probe.
    function Editor() {
      const { size, font } = useReadingPreferences();
      return <output aria-label="editor text">{`${size} ${font}`}</output>;
    }
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    try {
      renderPage({});
      renderWithProviders(<Editor />);
      await userEvent.click(screen.getByRole("button", { name: "Text size: Default" }));
      await userEvent.click(await screen.findByRole("menuitemradio", { name: "Large" }));
      await userEvent.click(screen.getByRole("button", { name: "Font: Sans" }));
      await userEvent.click(await screen.findByRole("menuitemradio", { name: "Serif" }));
      expect(screen.getByLabelText("editor text")).toHaveTextContent("large serif");
      expect(screen.getByRole("button", { name: "Text size: Large" })).toBeInTheDocument();
    } finally {
      refuse.mockRestore();
    }
  });

  it("falls back to Preferences with a notice for a team that is gone", () => {
    renderPage({ page: "team-general", teamId: "gone" });
    expect(screen.getByText(/That settings page is not available to you/)).toBeInTheDocument();
    expect(theme()).toBeInTheDocument();
  });

  it("does the same for a page only admins can open", () => {
    renderPage({ page: "usage" }, { role: "member" });
    expect(screen.getByText(/That settings page is not available to you/)).toBeInTheDocument();
    expect(theme()).toBeInTheDocument();
  });

  it("waits for the workspace on its pages, and not on the pages of this computer", () => {
    const { unmount } = renderPage({ page: "general" }, { syncing: true });
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByText("Acme Labs")).not.toBeInTheDocument();
    unmount();

    renderPage({ page: "preferences" }, { syncing: true });
    expect(theme()).toBeInTheDocument();
  });

  it("shows what the replica knows and opens the web page that changes it", async () => {
    const user = userEvent.setup();
    const { shell: value } = renderPage({ page: "general" });

    expect(screen.getByText("Acme Labs")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Name on the web" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://web.example/w/acme/settings/general");

    await user.click(screen.getByRole("button", { name: "Open Workspace overview" }));
    expect(value.open).toHaveBeenCalledWith({ kind: "workspace" });
  });

  it("disables the way to the web on a server without a web app, and says why", () => {
    renderPage({ page: "general" }, { webUrl: "" });
    expect(screen.getByRole("button", { name: "Open Name on the web" })).toBeDisabled();
    expect(screen.getByText(/This server has no web app/)).toBeInTheDocument();
  });

  it("copies the link to the web's Agents page", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPage({ page: "agents" });

    await user.click(screen.getAllByRole("button", { name: /^Copy the link to/ })[0]!);
    expect(writeText).toHaveBeenCalledWith("https://web.example/w/acme/settings/agents");
  });

  it("opens a team's sprints and overview inside the app", async () => {
    const user = userEvent.setup();
    const first = renderPage({ page: "team-sprints", teamId: "t1" });
    await user.click(screen.getByRole("button", { name: "Open sprints" }));
    expect(first.shell.open).toHaveBeenCalledWith({ kind: "sprints", teamId: "t1" });
    first.unmount();

    const second = renderPage({ page: "team-general", teamId: "t1" });
    await user.click(screen.getByRole("button", { name: "Open Team overview" }));
    expect(second.shell.open).toHaveBeenCalledWith({ kind: "team", teamId: "t1" });
  });

  it("takes the reader to the row a search result pointed at", () => {
    renderPage(
      { page: "preferences" },
      { highlight: { page: "preferences", settingId: "language", seq: 1 } },
    );
    const row = document.querySelector<HTMLElement>('[data-setting-id="language"]')!;
    expect(row).toContainElement(document.activeElement as HTMLElement);
    expect(within(row).getByRole("button", { name: /Language/ })).toHaveFocus();
  });
});

describe("agentsUrlOf", () => {
  it("joins the web root and the slug, and falls back to the root without one", () => {
    expect(agentsUrlOf("https://web.example/", "acme")).toBe(
      "https://web.example/w/acme/settings/agents",
    );
    expect(agentsUrlOf("https://web.example", null)).toBe("https://web.example");
  });
});

describe("accountsUrlOf", () => {
  it("points at the web's Connected accounts page, or at the web root without a workspace", () => {
    expect(accountsUrlOf("https://web.example/", "acme")).toBe(
      "https://web.example/w/acme/settings/accounts",
    );
    expect(accountsUrlOf("https://web.example", null)).toBe("https://web.example");
  });
});
