import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { clearTabsForProfile, saveTabs } from "@/features/tabs/tabs-storage";
import { createTabsState } from "@/features/tabs/tabs-reducer";
import {
  DesktopSyncProvider,
  useDesktopProfile,
  useDesktopProfileOrNull,
} from "../desktop-sync-provider";

const PROFILE = { deploymentUrl: "https://x.convex.cloud", userId: "u", workspaceId: "ws" };
const client = {
  connectionState: () => ({ isWebSocketConnected: true }),
  query: async () => ({}),
  mutation: async () => ({}),
  watchQuery: () => ({ onUpdate: () => () => {}, localQueryResult: () => undefined }),
} as never;

function Probe() {
  const profile = useDesktopProfile();
  return <p>{`${profile.deploymentUrl}|${profile.userId}|${profile.workspaceId}`}</p>;
}

const openStore = async () =>
  Object.assign(new MemoryLocalStore(), { close: vi.fn(async () => {}) });

describe("DesktopProfileContext", () => {
  it("is provided as soon as the replica is open, before any row arrives", async () => {
    render(
      <DesktopSyncProvider
        profile={PROFILE}
        convexClient={client}
        authenticated={false}
        openStore={openStore}
        onSessionExpired={() => {}}
        onSignOut={() => {}}
      >
        <Probe />
      </DesktopSyncProvider>,
    );
    expect(await screen.findByText("https://x.convex.cloud|u|ws")).toBeInTheDocument();
  });

  it("starts a new session of the profile: tab writes wiped earlier are accepted again", async () => {
    const tabs = createTabsState({ kind: "settings" }, "a");
    clearTabsForProfile(PROFILE);
    expect(saveTabs(PROFILE, tabs)).toBe(false);
    render(
      <DesktopSyncProvider
        profile={PROFILE}
        convexClient={client}
        authenticated={false}
        openStore={openStore}
        onSessionExpired={() => {}}
        onSignOut={() => {}}
      >
        <Probe />
      </DesktopSyncProvider>,
    );
    await screen.findByText("https://x.convex.cloud|u|ws");
    expect(saveTabs(PROFILE, tabs)).toBe(true);
    localStorage.clear();
  });

  it("is absent outside the provider: the optional hook says null, the strict one throws", () => {
    function Optional() {
      return <p>{String(useDesktopProfileOrNull())}</p>;
    }
    render(<Optional />);
    expect(screen.getByText("null")).toBeInTheDocument();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(/DesktopSyncProvider/);
    error.mockRestore();
  });
});
