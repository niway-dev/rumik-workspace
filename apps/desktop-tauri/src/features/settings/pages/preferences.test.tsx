import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { findSettingsPage, visibleSettings } from "@rumik/web-ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { PreferencesSettings } from "./preferences";

const state = vi.hoisted(() => ({
  prefs: {
    ready: true,
    timezone: undefined as string | undefined,
    weekStartsOn: undefined as number | undefined,
    workspaceTimezone: "Europe/London",
    effectiveZone: "Europe/London",
    zoneNotice: null as string | null,
    setTimezone: vi.fn(async () => {}),
    setWeekStartsOn: vi.fn(async () => {}),
  },
}));

vi.mock("@rumik/sync-react", () => ({
  deviceTimeZone: () => "Europe/Madrid",
  useMemberPrefs: () => state.prefs,
}));

const page = findSettingsPage(
  visibleSettings({ app: "desktop", signedIn: true, role: "member", teams: [] }),
  { page: "preferences" },
)!.page;

const render = () => renderWithProviders(<PreferencesSettings page={page} />);
const useDevice = { name: "Use this device’s zone" };
const useWorkspace = { name: "Use the workspace’s zone" };

describe("Preferences page, dates", () => {
  beforeEach(() => {
    installFakeApi();
    Object.assign(state.prefs, {
      ready: true,
      timezone: undefined,
      effectiveZone: "Europe/London",
      zoneNotice: null,
    });
    state.prefs.setTimezone = vi.fn(async () => {});
  });

  it("says a stored zone this device does not know is not used", () => {
    Object.assign(state.prefs, { timezone: "Mars/Olympus", zoneNotice: "invalid" });
    render();

    expect(screen.getByRole("note")).toHaveTextContent(
      "Your saved time zone “Mars/Olympus” is not available on this device, so Rumik uses Europe/London.",
    );
  });

  it("switches to this device's zone, offered only when the zone in use differs", async () => {
    const user = userEvent.setup();
    const { unmount } = render();
    await user.click(screen.getByRole("button", useDevice));
    expect(state.prefs.setTimezone).toHaveBeenCalledWith("Europe/Madrid");
    expect(screen.queryByRole("button", useWorkspace)).not.toBeInTheDocument();
    unmount();

    Object.assign(state.prefs, { timezone: "Europe/Madrid", effectiveZone: "Europe/Madrid" });
    render();
    expect(screen.queryByRole("button", useDevice)).not.toBeInTheDocument();
  });

  it("goes back to the workspace's zone by clearing the member's own", async () => {
    const user = userEvent.setup();
    Object.assign(state.prefs, { timezone: "Europe/Madrid", effectiveZone: "Europe/Madrid" });
    render();

    await user.click(screen.getByRole("button", useWorkspace));
    expect(state.prefs.setTimezone).toHaveBeenCalledWith(null);
  });

  it("says when the time zone could not be saved", async () => {
    const user = userEvent.setup();
    state.prefs.setTimezone = vi.fn(async () => {
      throw new Error("offline");
    });
    render();

    await user.click(screen.getByRole("button", useDevice));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the time zone.");
  });
});
