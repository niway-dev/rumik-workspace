import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { ConvexProvider } from "convex/react";
import type { ConvexReactClient } from "convex/react";
import { useEffect, useState, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/app/app";
import { I18nRoot } from "@/app/i18n-root";
import { SettingsProvider } from "@/app/settings-context";
import OnboardingReplayOverlay from "@/features/dev/onboarding-replay-overlay";
import {
  AccountActionsContext,
  AccountIdentityContext,
  WorkspaceActionsContext,
} from "@/features/account/account-actions";
import {
  fakeEngine,
  PROFILE,
  row,
  ROWS,
  seedStore,
  testServersApi,
} from "@/features/issues/__tests__/harness";
import { ServersContext, type ServersApi } from "@/features/servers/servers-context";
import { DesktopSyncProvider } from "@/features/sync/desktop-sync-provider";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { createTabsState } from "@/features/tabs/tabs-reducer";
import { openTabsProfile, saveTabs } from "@/features/tabs/tabs-storage";
import { installFakeApi } from "@/test/fake-api";

const gate = vi.hoisted(() => ({ mounts: 0, unmounts: 0, children: false }));

vi.mock("@/features/account/account-gate", () => ({
  AccountGate: ({ children }: { children?: ReactNode }) => {
    const [text, setText] = useState("");
    useEffect(() => {
      gate.mounts += 1;
      return () => {
        gate.unmounts += 1;
      };
    }, []);
    return (
      <div data-testid="shell">
        <label>
          Editor text
          <textarea
            aria-label="Editor text"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {gate.children ? children : null}
      </div>
    );
  },
}));

vi.mock("@/features/tabs/native-window", () => ({
  isMac: () => false,
  onFullscreenChange: () => () => {},
  hideMainWindow: async () => {},
  onCloseTabRequested: () => () => {},
}));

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
  gate.mounts = 0;
  gate.unmounts = 0;
  gate.children = false;
});

function convexClient() {
  const socket = {
    connected: true,
    count: 1,
    subscribers: new Set<(state: unknown) => void>(),
  };
  return {
    connectionState: () => ({
      isWebSocketConnected: socket.connected,
      connectionCount: socket.count,
    }),
    subscribeToConnectionState: (callback: (state: unknown) => void) => {
      socket.subscribers.add(callback);
      return () => socket.subscribers.delete(callback);
    },
    query: async () => ({}),
    mutation: async () => ({}),
    watchQuery: () => ({
      onUpdate: () => () => {},
      localQueryResult: () => undefined,
      localQueryLogs: () => undefined,
      journal: () => undefined,
    }),
  } as unknown as ConvexReactClient;
}

function SignedOutApp({ servers }: { servers: ServersApi }) {
  return (
    <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
      <I18nRoot>
        <ServersContext.Provider value={servers}>
          <App serverProfile={servers.profiles[0]} />
        </ServersContext.Provider>
      </I18nRoot>
    </SettingsProvider>
  );
}

async function openSignedOutDeveloper() {
  const servers = testServersApi({ preSession: { screen: "signin", hasWorkspace: false } });
  const view = render(<SignedOutApp servers={servers} />);
  const user = userEvent.setup();
  const banner = screen.getByRole("banner");
  const settingsButton = within(banner).getByRole("button", { name: "Settings" });
  const editor = screen.getByLabelText("Editor text");
  await user.type(editor, "keep me");
  await user.click(settingsButton);
  const nav = screen.getByRole("navigation", { name: /Settings|Ajustes/ });
  await user.click(within(nav).getByText("Developer"));
  const replay = await screen.findByRole("button", { name: "Replay onboarding" });
  return { ...view, user, servers, editor, replay, settingsButton, banner };
}

async function setupSignedIn() {
  gate.children = true;
  openTabsProfile(PROFILE);
  const location: DesktopLocation = { kind: "settings", page: "developer" };
  saveTabs(PROFILE, createTabsState(location, "seed-tab"));
  const store = await seedStore({
    scopes: ["ws", "team:t1", "team:t2", "user:m1"],
    rows: [...ROWS, row("memberPrefs", "m1", "user:m1", { memberId: "m1", pins: [] })],
  });
  const { engine } = fakeEngine(store);
  const client = convexClient();
  const servers = testServersApi();
  const view = render(
    <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
      <I18nRoot>
        <ConvexProvider client={client}>
          <DesktopSyncProvider
            profile={PROFILE}
            convexClient={client}
            openStore={async () => store}
            engine={engine}
            authenticated
            onSessionExpired={() => {}}
            onSignOut={() => {}}
          >
            <ServersContext.Provider value={servers}>
              <WorkspaceActionsContext.Provider value={{ switchWorkspace: () => {} }}>
                <AccountActionsContext.Provider value={async () => {}}>
                  <AccountIdentityContext.Provider
                    value={{ email: "ada@acme.test", name: "Ada Lovelace" }}
                  >
                    <App serverProfile={servers.profiles[0]} convexClient={client as never} />
                  </AccountIdentityContext.Provider>
                </AccountActionsContext.Provider>
              </WorkspaceActionsContext.Provider>
            </ServersContext.Provider>
          </DesktopSyncProvider>
        </ConvexProvider>
      </I18nRoot>
    </SettingsProvider>,
  );
  const replay = await screen.findByRole("button", { name: "Replay onboarding" });
  return { ...view, user: userEvent.setup(), replay, servers };
}

function OverlayHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open replay
      </button>
      {open ? (
        <OnboardingReplayOverlay
          className="replay"
          host="acme.rumik.test"
          onExit={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

describe("the desktop onboarding replay", () => {
  it("keeps the keyboard contract in the overlay", async () => {
    render(
      <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
        <I18nRoot>
          <OverlayHarness />
        </I18nRoot>
      </SettingsProvider>,
    );
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/dev/onboarding-replay-overlay.tsx",
      trigger: () => screen.getByRole("button", { name: "Open replay" }),
      overlay: () => document.querySelector<HTMLElement>("[data-onboarding-replay]"),
    });
  });

  it("opens signed out over the mounted app, inerts the shell and strip, and returns focus", async () => {
    const { user, editor, replay, settingsButton, banner } = await openSignedOutDeveloper();
    expect(screen.getByText(/^DEV · /)).toBeInTheDocument();
    await user.click(replay);
    const dialog = await screen.findByRole("dialog", { name: "Replay onboarding" });
    expect(within(dialog).getByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();

    expect(screen.getByLabelText("Editor text")).toBe(editor);
    expect(editor).toHaveValue("keep me");
    expect(gate).toEqual({ mounts: 1, unmounts: 0, children: false });
    expect(editor.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(replay.closest("[inert]")).not.toBeNull();
    expect(settingsButton).toHaveAttribute("inert");
    const slot = banner.querySelector("div");
    expect(slot).toHaveAttribute("inert");
    expect(screen.getByText(/^DEV · /).closest("[inert]")).toBeNull();

    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(settingsButton).toHaveAttribute("aria-pressed", "true");
    expect(replay.isConnected).toBe(true);
    expect(document.querySelector("[data-command-menu]")).toBeNull();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Replay onboarding" })).toBeNull(),
    );
    await waitFor(() => expect(replay).toHaveFocus());
    expect(screen.getByLabelText("Editor text")).toHaveValue("keep me");
  });

  it("opens from the signed-in Settings tab, inerts the strip slot, and blocks app shortcuts", async () => {
    const { user, replay } = await setupSignedIn();
    const editor = screen.getByLabelText("Editor text");
    await user.type(editor, "keep me");
    const tablist = screen.getByRole("tablist");
    const tabsBefore = screen.getAllByRole("tab").length;
    expect(tablist.closest("[inert]")).toBeNull();

    await user.keyboard("{Control>}k{/Control}");
    expect(document.querySelector("[data-command-menu]")).not.toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[data-command-menu]")).toBeNull());

    await user.click(replay);
    await screen.findByRole("dialog", { name: "Replay onboarding" });
    expect(screen.getByLabelText("Editor text")).toBe(editor);
    expect(editor).toHaveValue("keep me");
    expect(gate).toEqual({ mounts: 1, unmounts: 0, children: true });
    expect(editor.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(tablist.closest("[inert]")).not.toBeNull();

    await user.keyboard("{Control>}k{/Control}");
    expect(document.querySelector("[data-command-menu]")).toBeNull();
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(screen.getAllByRole("tab")).toHaveLength(tabsBefore);

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Replay onboarding" })).toBeNull(),
    );
    await waitFor(() => expect(replay).toHaveFocus());
    expect(screen.getByLabelText("Editor text")).toHaveValue("keep me");
  });

  it("closes the replay when a join link changes the pre-session screen", async () => {
    const { user, replay, servers, rerender } = await openSignedOutDeveloper();
    await user.click(replay);
    expect(await screen.findByRole("dialog", { name: "Replay onboarding" })).toBeInTheDocument();

    await act(async () => {
      rerender(
        <SignedOutApp
          servers={{
            ...servers,
            preSession: {
              screen: "join",
              lookup: { status: "idle" },
              returnTo: { screen: "signin", hasWorkspace: false },
            },
          }}
        />,
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Replay onboarding" })).toBeNull(),
    );
    expect(document.querySelector("[data-pre-session-overlay]")).not.toBeNull();
  });
});
