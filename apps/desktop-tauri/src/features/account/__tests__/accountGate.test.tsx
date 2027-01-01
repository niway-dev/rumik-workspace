import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import type { ReactNode } from "react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncStatus } from "@rumik/sync-react";
import { installFakeApi } from "@/test/fake-api";
import { ReplicaIpcError } from "@/infrastructure/tauri-local-store";
import { AccountMenu } from "../account-menu";
import { ServersContext, type ServersApi } from "@/features/servers/servers-context";
import type { ServerProfile } from "@/lib/server-profile";
import { ACCOUNT_LOAD_TIMEOUT_MS, AccountGate, type GateSessionStore } from "../account-gate";
import { SIGN_OUT_REQUEST_TIMEOUT_MS, useWorkspaceActions } from "../account-actions";
import {
  createAuthSessionStore,
  createMemoryAuthSessionPersistence,
  type AuthSessionPersistence,
} from "@/lib/auth-session-store";
import { openTabsProfile, loadTabs, saveTabs, tabsStorageKey } from "@/features/tabs/tabs-storage";
import { createTabsState } from "@/features/tabs/tabs-reducer";
const googleProbe = vi.hoisted(() => ({
  query: vi.fn(async () => ({ google: true })),
  urls: [] as string[],
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = googleProbe.query;
    constructor(url: string) {
      googleProbe.urls.push(url);
    }
  },
}));

import {
  PENDING,
  Providers,
  SIGNED_IN,
  SIGNED_OUT,
  USER_DOC_ID,
  WORKSPACE_A,
  WORKSPACE_B,
  createFakeAuth,
  createFakeConvex,
  fakeOpenStore,
  type FakeConvex,
} from "./harness";

/**
 * Opens the workspace menu, unless it is already open, and returns one of its rows, as the
 * sidebar's user reaches it. Clicking the trigger of an open menu closes it, so a second lookup
 * while the menu stays open (a disabled row does not close it) must not click again.
 */
async function menuItem(user: UserEvent, name: string): Promise<HTMLElement> {
  if (screen.queryByRole("menu") === null) {
    await user.click(screen.getByRole("button", { name: "Account" }));
    await screen.findByRole("menu", {}, { timeout: 5000 });
  }
  return screen.findByRole("menuitem", { name }, { timeout: 5000 });
}

/** What the workspace area is in the app: the account menu, plus the sync state as text. */
function WorkspaceArea() {
  const { state } = useSyncStatus();
  return (
    <>
      <AccountMenu onOpenPreferences={() => {}} theme="system" onThemeChange={() => {}} />
      <span>{state === "offline" ? "Offline" : state === "syncing" ? "Syncing…" : "Synced"}</span>
      <p>workspace area</p>
    </>
  );
}

const PROFILE = { userId: USER_DOC_ID, workspaceId: WORKSPACE_A.workspaceId };

/** A session store that answers `hasSession` as the keychain slot would, and nothing else. */
function fakeSessionStore(stored: boolean): GateSessionStore {
  const snapshot = {
    hydrationState: "ready",
    hydrationError: null,
    persistenceError: null,
    sealed: false,
  } as const;
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    hasSession: () => stored,
    hydrate: async () => {},
    allowWrites: () => {},
    clear: async () => {},
  };
}

const splash = () => document.querySelector('[data-boot="splash"]');
const skeleton = () => document.querySelector('[data-boot="skeleton"]');

function setup(options: {
  authenticated?: boolean;
  signOutClearsSession?: boolean;
  session?: Parameters<typeof createFakeAuth>[0];
  convex?: FakeConvex;
  openStore?: ReturnType<typeof fakeOpenStore>["openStore"];
  sessionStore?: GateSessionStore;
  onClearSession?: () => Promise<void>;
  onGoogleSignIn?: () => Promise<void>;
  externalSignInSignal?: number;
  onRetry?: () => void;
  serverName?: string;
  serverHost?: string;
  serverProfile?: ServerProfile;
  deploymentUrl?: string;
  webUrl?: string;
  servers?: ServersApi;
  children?: ReactNode;
}) {
  const auth = createFakeAuth(options.session ?? SIGNED_IN, {
    signOutClearsSession: options.signOutClearsSession,
  });
  const convex = options.convex ?? createFakeConvex();
  const store = fakeOpenStore();
  const openStore = options.openStore ?? store.openStore;
  const gate = (
    <AccountGate
      authClient={auth.client}
      convexClient={convex.client}
      sessionStore={options.sessionStore}
      onClearSession={options.onClearSession}
      openStore={openStore}
      webUrl={options.webUrl ?? "https://web.example"}
      onGoogleSignIn={options.onGoogleSignIn}
      externalSignInSignal={options.externalSignInSignal}
      onRetry={options.onRetry}
      serverProfile={options.serverProfile}
      deploymentUrl={options.deploymentUrl}
      workspaceName={options.serverName}
      workspaceHost={options.serverHost}
    >
      {options.children ?? <WorkspaceArea />}
    </AccountGate>
  );
  const view = render(
    <Providers convex={convex} authenticated={options.authenticated}>
      {options.servers ? (
        <ServersContext.Provider value={options.servers}>{gate}</ServersContext.Provider>
      ) : (
        gate
      )}
    </Providers>,
  );
  return { auth, convex, store, openStore, ...view };
}

beforeEach(() => {
  installFakeApi();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("account gate routes each state", () => {
  it("shows the splash, never bare Loading text, while the session is pending", () => {
    setup({ session: PENDING });
    expect(splash()).not.toBeNull();
    expect(skeleton()).toBeNull();
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  });

  it("shows the sign-in screen when there is no session", () => {
    setup({ session: SIGNED_OUT });
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New here? Create an account" })).toBeInTheDocument();
    expect(screen.queryByText("https://web.example/auth/signup")).not.toBeInTheDocument();
  });

  describe("the boot frames", () => {
    it("shows sign-in at once when the keychain holds no session, before the socket or any timer", () => {
      const convex = createFakeConvex();
      convex.state.online = false;
      setup({ session: PENDING, convex, sessionStore: fakeSessionStore(false) });
      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
      expect(splash()).toBeNull();
      expect(screen.queryByText("Connect to the internet to sign in.")).not.toBeInTheDocument();
    });

    it("keeps the sign-in screen up past the offline timer when the keychain holds no session", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const convex = createFakeConvex();
      convex.state.online = false;
      setup({ session: PENDING, convex, sessionStore: fakeSessionStore(false) });
      act(() => {
        vi.advanceTimersByTime(3100);
      });
      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.queryByText("Connect to the internet to sign in.")).not.toBeInTheDocument();
    });

    it("shows the app-shell skeleton while a stored session and a remembered profile open the account", () => {
      localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
      setup({ session: PENDING, sessionStore: fakeSessionStore(true) });
      expect(skeleton()).not.toBeNull();
      expect(splash()).toBeNull();
      expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
    });

    it("shows the splash, not a skeleton, when a stored session has no remembered profile", () => {
      setup({ session: PENDING, sessionStore: fakeSessionStore(true) });
      expect(splash()).not.toBeNull();
      expect(skeleton()).toBeNull();
    });

    it("shows the splash, not a skeleton, when a profile is remembered but no session is stored", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
      const convex = createFakeConvex();
      convex.state.online = false;
      setup({ session: PENDING, convex, sessionStore: fakeSessionStore(false) });
      expect(splash()).not.toBeNull();
      expect(skeleton()).toBeNull();
    });

    it("names the server after 600 ms, and not before", () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      setup({ session: PENDING, serverName: "swordfish-552" });
      expect(screen.queryByText(/Reaching/)).not.toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(700);
      });
      expect(screen.getByText("Reaching swordfish-552…")).toBeInTheDocument();
    });

    it("shows Hosted by Rumik instead of the Convex host while reaching a Cloud workspace", () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const profile = {
        id: "default",
        label: "Rumik Cloud",
        kind: "trial" as const,
        mode: "cloud" as const,
        convexUrl: "https://placeholder.convex.cloud",
        convexSiteUrl: import.meta.env.VITE_CONVEX_SITE_URL as string,
        authMethods: ["password" as const],
      };
      const { container } = setup({
        session: PENDING,
        serverProfile: profile,
        serverName: "Rumik Cloud",
        serverHost: new URL(profile.convexSiteUrl).host,
      });
      act(() => {
        vi.advanceTimersByTime(700);
      });
      expect(screen.getByText("Hosted by Rumik")).toBeInTheDocument();
      expect(container.textContent ?? "").not.toContain(".convex.site");
    });

    it("names the server on the skeleton too", () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
      setup({
        session: PENDING,
        sessionStore: fakeSessionStore(true),
        serverName: "swordfish-552",
      });
      act(() => {
        vi.advanceTimersByTime(700);
      });
      expect(skeleton()).not.toBeNull();
      expect(screen.getByText("Reaching swordfish-552…")).toBeInTheDocument();
    });
  });

  it("opens the onboarding flow when a signed-in account has no workspace", async () => {
    setup({
      convex: createFakeConvex({ workspaces: [], currentUser: { _id: USER_DOC_ID } }),
    });
    expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
    expect(screen.queryByText(/create one on the web/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Set up your workspace/)).toBeInTheDocument();
  });

  it("drops a cached profile from another account when a new account signs in", async () => {
    localStorage.setItem(
      "rumik.lastProfile",
      JSON.stringify({ userId: "previous-account", workspaceId: "previous-workspace" }),
    );
    setup({
      convex: createFakeConvex({ workspaces: [], currentUser: { _id: USER_DOC_ID } }),
    });
    expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem("rumik.lastProfile")).toBeNull());
  });

  it("shows who is signed in, with Sign out, on onboarding with no workspace", async () => {
    const { auth } = setup({
      convex: createFakeConvex({ workspaces: [], currentUser: { _id: USER_DOC_ID } }),
    });
    expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
    expect(screen.getByText("a@x.io")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(auth.client.signOut).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("opens the only workspace without a click, with the current user's _id as the profile hash input", async () => {
    const { openStore } = setup({});
    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(openStore).toHaveBeenCalledTimes(1);
    expect(openStore).toHaveBeenCalledWith({
      deploymentUrl: "https://placeholder.convex.cloud",
      ...PROFILE,
    });
    expect(JSON.parse(localStorage.getItem("rumik.lastProfile") ?? "null")).toEqual(PROFILE);
  });

  it("refreshes the active profile's session status after sign-in and sign-out", async () => {
    const refreshSessionStatus = vi.fn();
    const servers = {
      preSession: { screen: "signin", hasWorkspace: false },
      recordWorkspaces: vi.fn(),
      clearGoogleFailure: vi.fn(),
      refreshSessionStatus,
    } as unknown as ServersApi;
    const user = userEvent.setup();
    const { auth } = setup({ session: SIGNED_OUT, servers });

    await user.type(screen.getByLabelText("Email"), "a@x.io");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByText("workspace area");
    expect(refreshSessionStatus).toHaveBeenCalledWith("default");

    refreshSessionStatus.mockClear();
    await user.click(await menuItem(user, "Sign out"));
    await waitFor(() => expect(auth.client.signOut).toHaveBeenCalled());
    expect(refreshSessionStatus).toHaveBeenCalledWith("default");
  });

  describe("a launch that cannot open the account", () => {
    it("names the unreachable server after 3 s and offers Try again and Sign out", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const onRetry = vi.fn();
      // A stored session whose Convex token exchange never succeeds.
      const { auth } = setup({ authenticated: false, onRetry, serverName: "swordfish-552" });

      expect(splash()).not.toBeNull();
      act(() => {
        vi.advanceTimersByTime(ACCOUNT_LOAD_TIMEOUT_MS - 100);
      });
      expect(splash()).not.toBeNull();
      act(() => {
        vi.advanceTimersByTime(200);
      });

      expect(screen.getByText("Can't reach swordfish-552")).toBeInTheDocument();
      expect(splash()).toBeNull();
      expect(screen.getByText("a@x.io")).toBeInTheDocument();
      // No remembered profile, so there is no replica to work from; no switcher outside the provider.
      expect(screen.queryByRole("button", { name: "Work offline" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Switch workspace" })).not.toBeInTheDocument();

      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(onRetry).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: "Sign out" }));
      await waitFor(() => expect(auth.client.signOut).toHaveBeenCalled());
      expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    });

    it("offers Work offline only when a replica exists, and opens it", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
      // The socket is up but the token exchange never finishes: not an offline launch.
      const { openStore } = setup({ authenticated: false, serverName: "swordfish-552" });
      act(() => {
        vi.advanceTimersByTime(ACCOUNT_LOAD_TIMEOUT_MS + 100);
      });

      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: "Work offline" }));
      expect(await screen.findByText("workspace area")).toBeInTheDocument();
      expect(openStore).toHaveBeenCalledTimes(1);
    });

    it("gives way to the workspace when the account opens after the card showed", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const convex = createFakeConvex({ workspaces: undefined, currentUser: undefined });
      setup({ convex });
      act(() => {
        vi.advanceTimersByTime(ACCOUNT_LOAD_TIMEOUT_MS + 100);
      });
      expect(screen.getByText("Can't reach this workspace")).toBeInTheDocument();

      convex.state.results.set("workspaces:listMyWorkspaces", [WORKSPACE_A]);
      convex.state.results.set("auth:getCurrentUser", { _id: USER_DOC_ID });
      // `useQuery` rereads on its own tick in the real client; a rerender stands in for it here.
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      expect(await screen.findByText("workspace area", {}, { timeout: 3000 })).toBeInTheDocument();
    });

    it("clears the stored session on Sign out so the sign-in screen appears", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const onClearSession = vi.fn(async () => {});
      setup({ authenticated: false, onClearSession });
      act(() => {
        vi.advanceTimersByTime(ACCOUNT_LOAD_TIMEOUT_MS + 100);
      });

      await userEvent
        .setup({ advanceTimers: vi.advanceTimersByTime })
        .click(screen.getByRole("button", { name: "Sign out" }));
      await waitFor(() => expect(onClearSession).toHaveBeenCalledTimes(1));
      expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    });

    it("clears the stored session even when the sign-out request never answers", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const onClearSession = vi.fn(async () => {});
      const { auth } = setup({ authenticated: false, onClearSession });
      vi.mocked(auth.client.signOut).mockImplementation(() => new Promise(() => {}));
      act(() => {
        vi.advanceTimersByTime(ACCOUNT_LOAD_TIMEOUT_MS + 100);
      });

      await userEvent
        .setup({ advanceTimers: vi.advanceTimersByTime })
        .click(screen.getByRole("button", { name: "Sign out" }));
      expect(onClearSession).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(SIGN_OUT_REQUEST_TIMEOUT_MS + 100);
      });
      await waitFor(() => expect(onClearSession).toHaveBeenCalledTimes(1));
    });

    it("does not time out an account that opens in time", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      setup({});
      expect(await screen.findByText("workspace area")).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(ACCOUNT_LOAD_TIMEOUT_MS + 100);
      });
      expect(screen.queryByText("Signing in is taking too long")).not.toBeInTheDocument();
      expect(screen.getByText("workspace area")).toBeInTheDocument();
    });

    it("says at once that the server has no account for a signed-in session", async () => {
      const { auth } = setup({
        convex: createFakeConvex({ workspaces: [], currentUser: null }),
      });

      expect(await screen.findByText("Could not open your account")).toBeInTheDocument();
      expect(screen.getByText("a@x.io")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();

      await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
      await waitFor(() => expect(auth.client.signOut).toHaveBeenCalled());
      expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    });
  });

  it("opens the cached replica after 3 s offline, whatever the session says", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
    const convex = createFakeConvex();
    convex.state.online = false;
    const { openStore } = setup({ session: PENDING, convex });

    expect(openStore).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(openStore).toHaveBeenCalledWith({
      deploymentUrl: "https://placeholder.convex.cloud",
      ...PROFILE,
    });
  });

  it("opens the workspace the switcher remembered when offline, for the same account", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
    localStorage.setItem("rumik.lastWorkspace", "remembered-workspace");
    const convex = createFakeConvex();
    convex.state.online = false;
    const { openStore } = setup({ session: PENDING, convex });

    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(openStore).toHaveBeenCalledWith({
      deploymentUrl: "https://placeholder.convex.cloud",
      userId: PROFILE.userId,
      workspaceId: "remembered-workspace",
    });
  });

  it("waits out the connection check before asking an offline launch to sign in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const convex = createFakeConvex();
    convex.state.online = false;
    setup({ session: SIGNED_OUT, convex });
    expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument();
    expect(splash()).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(await screen.findByText("Connect to the internet to sign in.")).toBeInTheDocument();
  });

  it("opens the cached replica but starts no sync until the Convex token is valid", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
    const convex = createFakeConvex();
    convex.state.online = false;
    setup({ session: PENDING, convex, authenticated: false });
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(convex.state.active.get("sync:syncHeads") ?? 0).toBe(0);
  });

  it("does not open the cached replica when the connection is up at 3 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
    const { openStore } = setup({ session: PENDING });
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    // The open is async: give it time to happen before asserting that it did not.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(openStore).not.toHaveBeenCalled();
    expect(screen.queryByText("workspace area")).not.toBeInTheDocument();
  });

  it("asks to connect when offline with no cached replica", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const convex = createFakeConvex();
    convex.state.online = false;
    const { openStore } = setup({ session: SIGNED_OUT, convex });
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(screen.getByText("Connect to the internet to sign in.")).toBeInTheDocument();
    expect(openStore).not.toHaveBeenCalled();
  });

  it("shows the open error, the update line and only Sign out when the replica cannot open", async () => {
    const failing = vi.fn(async () => {
      throw new ReplicaIpcError("NEWER_SCHEMA", "NewerSchema: replica schema 9 is newer than 1");
    });
    const { auth } = setup({ openStore: failing });

    expect(await screen.findByText(/NewerSchema/)).toBeInTheDocument();
    expect(
      screen.getByText(
        "This local data was written by a newer version of Rumik. Update the app to open it.",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);

    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(auth.client.signOut).toHaveBeenCalled());
    expect(localStorage.getItem("rumik.lastProfile")).toBeNull();
  });

  it("does not subscribe to the workspace queries while signed out or once a replica is open", async () => {
    const convex = createFakeConvex();
    const { unmount } = setup({ session: SIGNED_OUT, convex });
    expect(convex.state.active.get("workspaces:listMyWorkspaces") ?? 0).toBe(0);
    expect(convex.state.active.get("auth:getCurrentUser") ?? 0).toBe(0);
    unmount();

    const open = createFakeConvex();
    setup({ convex: open });
    await screen.findByText("workspace area");
    expect(open.state.active.get("workspaces:listMyWorkspaces") ?? 0).toBe(0);
    expect(open.state.active.get("auth:getCurrentUser") ?? 0).toBe(0);
  });

  it("returns to sign-in when the engine meets UNAUTHENTICATED, keeping the cached profile", async () => {
    const convex = createFakeConvex();
    convex.state.query.mockRejectedValue(
      new ConvexError({ code: "UNAUTHENTICATED", message: "Sign in" }),
    );
    const { auth } = setup({ convex });
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("workspace area")).not.toBeInTheDocument();
    expect(localStorage.getItem("rumik.lastProfile")).not.toBeNull();
    // The stale client session is ended too, so a new sign-in does not start from it.
    expect(auth.client.signOut).toHaveBeenCalled();
    // The expired session must not feed the workspace queries: the real `useQuery` would throw.
    expect(convex.state.active.get("workspaces:listMyWorkspaces") ?? 0).toBe(0);
  });

  it("asks to sign in, and does not reopen the cached replica, when an offline launch meets an expired session", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
    const convex = createFakeConvex();
    convex.state.online = false;
    const { openStore } = setup({ session: SIGNED_IN, convex });
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    await screen.findByText("workspace area");

    convex.state.online = true;
    convex.state.query.mockRejectedValue(
      new ConvexError({ code: "UNAUTHENTICATED", message: "Sign in" }),
    );
    act(() => {
      window.dispatchEvent(new Event("online"));
    });

    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(openStore).toHaveBeenCalledTimes(1);
  });
});

describe("account gate with two-step sign-in", () => {
  it("keeps the code step while the session is checked again, then opens the workspace", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rumik.lastProfile", JSON.stringify(PROFILE));
    const { auth } = setup({ session: SIGNED_OUT });
    auth.signIn.email.mockResolvedValueOnce({ data: { twoFactorRedirect: true }, error: null });

    await user.type(screen.getByLabelText("Email"), "a@x.io");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Two-step sign-in" });

    act(() => auth.setSession(PENDING));
    expect(screen.getByRole("heading", { name: "Two-step sign-in" })).toBeInTheDocument();
    act(() => auth.setSession(SIGNED_OUT));
    await user.type(screen.getByLabelText("Code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));

    expect(await screen.findByText("workspace area")).toBeInTheDocument();
  });
});

describe("account gate after the session expired", () => {
  it("reopens the same profile once the member signs in again", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex();
    convex.state.query.mockRejectedValueOnce(
      new ConvexError({ code: "UNAUTHENTICATED", message: "Sign in" }),
    );
    const { openStore, auth } = setup({ convex });
    await screen.findByRole("button", { name: "Sign in" });
    expect(screen.queryByText("workspace area")).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Email"), "a@x.io");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(auth.signIn.email).toHaveBeenCalledTimes(1);
    expect(openStore).toHaveBeenCalledTimes(2);
    expect(openStore).toHaveBeenLastCalledWith({
      deploymentUrl: "https://placeholder.convex.cloud",
      ...PROFILE,
    });
  });
});

describe("account gate forgets the profile on sign-out", () => {
  it("shows the sign-in screen and forgets the workspace even while the session lingers", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rumik.lastWorkspace", WORKSPACE_A.workspaceId);
    const { auth } = setup({ signOutClearsSession: false });
    await screen.findByText("workspace area");

    await user.click(await menuItem(user, "Sign out"));

    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(auth.client.signOut).toHaveBeenCalled();
    expect(localStorage.getItem("rumik.lastWorkspace")).toBeNull();
    expect(screen.queryByText("workspace area")).not.toBeInTheDocument();
  });

  it("removes rumik.lastProfile, closes the store and shows the offline message on relaunch", async () => {
    const user = userEvent.setup();
    const { store, auth, unmount } = setup({});
    await screen.findByText("workspace area");

    await user.click(await menuItem(user, "Sign out"));

    await waitFor(() => expect(auth.client.signOut).toHaveBeenCalled());
    expect(localStorage.getItem("rumik.lastProfile")).toBeNull();
    await waitFor(() => expect(store.stores[0]?.close).toHaveBeenCalledTimes(1));
    unmount();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    const offline = createFakeConvex();
    offline.state.online = false;
    const relaunch = setup({ session: SIGNED_OUT, convex: offline });
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(screen.getByText("Connect to the internet to sign in.")).toBeInTheDocument();
    expect(relaunch.openStore).not.toHaveBeenCalled();
  });

  it("disables the sign-out rows while the local data is being removed", async () => {
    const user = userEvent.setup();
    const { store } = setup({});
    await screen.findByText("workspace area");
    let finish: () => void = () => {};
    vi.spyOn(store.stores[0]!, "clear").mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );

    await user.click(await menuItem(user, "Sign out and remove local data"));

    expect(await menuItem(user, "Sign out")).toHaveAttribute("aria-disabled", "true");
    expect(await menuItem(user, "Sign out and remove local data")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    finish();
    await waitFor(() => expect(screen.queryByText("workspace area")).not.toBeInTheDocument());
  });

  it("wipes the persisted tabs of the profile, and an unmounting writer cannot bring them back", async () => {
    const user = userEvent.setup();
    const { store } = setup({});
    await screen.findByText("workspace area");
    const profile = {
      deploymentUrl: import.meta.env.VITE_CONVEX_URL as string,
      ...PROFILE,
    };
    const tabs = createTabsState(
      { kind: "team-issues", teamId: "t1", layout: "list", peekIssueId: null },
      "a",
    );
    expect(saveTabs(profile, tabs)).toBe(true);
    localStorage.setItem(`rumik.lastTeam:${PROFILE.workspaceId}`, "t1");
    let finish: () => void = () => {};
    vi.spyOn(store.stores[0]!, "clear").mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );

    await user.click(await menuItem(user, "Sign out and remove local data"));

    // The wipe is already done while the replica is still being emptied, and writes stay refused.
    await waitFor(() => expect(localStorage.getItem(tabsStorageKey(profile))).toBeNull());
    expect(localStorage.getItem(`rumik.lastTeam:${PROFILE.workspaceId}`)).toBeNull();
    expect(saveTabs(profile, tabs)).toBe(false);
    finish();
    await waitFor(() => expect(screen.queryByText("workspace area")).not.toBeInTheDocument());
    expect(localStorage.getItem(tabsStorageKey(profile))).toBeNull();
    // The next session of the profile persists again.
    openTabsProfile(profile);
    expect(saveTabs(profile, tabs)).toBe(true);
  });

  it("keeps the session, replica and tabs while switching workspace inside the deployment", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [WORKSPACE_A, WORKSPACE_B],
      currentUser: { _id: USER_DOC_ID },
    });
    localStorage.setItem("rumik.lastWorkspace", WORKSPACE_A.workspaceId);
    const deploymentUrl = import.meta.env.VITE_CONVEX_URL as string;
    const profileA = { deploymentUrl, ...PROFILE };
    const profileB = { ...profileA, workspaceId: WORKSPACE_B.workspaceId };
    const tabsA = createTabsState(
      { kind: "team-issues", teamId: "t1", layout: "list", peekIssueId: null },
      "a",
    );
    const tabsB = createTabsState({ kind: "docs", docId: "d1", tab: "editor" }, "b");
    openTabsProfile(profileA);
    saveTabs(profileA, tabsA);
    openTabsProfile(profileB);
    saveTabs(profileB, tabsB);
    function SwitchProbe() {
      const actions = useWorkspaceActions();
      return (
        <button type="button" onClick={() => actions?.switchWorkspace(WORKSPACE_B.workspaceId)}>
          switch to beta
        </button>
      );
    }
    const { store, openStore, auth } = setup({ convex, deploymentUrl, children: <SwitchProbe /> });
    await screen.findByRole("button", { name: "switch to beta" });
    const replicaA = store.stores[0]!;
    await replicaA.enqueue({
      operationId: "op-1",
      fn: "issues:update",
      args: {},
      scopeKey: "team:t1",
      createdAt: 1,
      attempts: 0,
    });
    const clear = vi.spyOn(replicaA, "clear");

    await user.click(screen.getByRole("button", { name: "switch to beta" }));

    await waitFor(() => expect(openStore).toHaveBeenCalledTimes(2));
    expect(openStore).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_B.workspaceId, userId: USER_DOC_ID }),
    );
    expect(localStorage.getItem("rumik.lastWorkspace")).toBe(WORKSPACE_B.workspaceId);
    expect(loadTabs(profileB).activeTabId).toBe("b");
    expect(localStorage.getItem(tabsStorageKey(profileA))).not.toBeNull();
    expect(clear).not.toHaveBeenCalled();
    await waitFor(() => expect(replicaA.close).toHaveBeenCalled());
    expect(await replicaA.listOutbox()).toHaveLength(1);
    expect(auth.client.signOut).not.toHaveBeenCalled();
  });

  it("keeps the persisted tabs on a plain sign out, like the replica", async () => {
    const user = userEvent.setup();
    setup({});
    await screen.findByText("workspace area");
    const profile = {
      deploymentUrl: import.meta.env.VITE_CONVEX_URL as string,
      ...PROFILE,
    };
    const tabs = createTabsState(
      { kind: "team-issues", teamId: "t1", layout: "list", peekIssueId: null },
      "a",
    );
    saveTabs(profile, tabs);

    await user.click(await menuItem(user, "Sign out"));
    await waitFor(() => expect(screen.queryByText("workspace area")).not.toBeInTheDocument());

    expect(localStorage.getItem(tabsStorageKey(profile))).not.toBeNull();
  });

  it("clears the profile secure session on sign-out even when signOut rejects offline", async () => {
    const user = userEvent.setup();
    const onClearSession = vi.fn(async () => {});
    const { auth } = setup({ onClearSession });
    await screen.findByText("workspace area");
    vi.mocked(auth.client.signOut).mockRejectedValueOnce(new Error("offline"));

    await user.click(await menuItem(user, "Sign out"));

    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(auth.client.signOut).toHaveBeenCalledTimes(1);
    expect(onClearSession).toHaveBeenCalledTimes(1);
  });

  it("surfaces a visible warning on SignInScreen when clearing the OS keychain fails during sign-out", async () => {
    const user = userEvent.setup();
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onClearSession = vi.fn(async () => {
      throw new Error("keychain locked");
    });
    setup({ onClearSession });
    await screen.findByText("workspace area");

    await user.click(await menuItem(user, "Sign out"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/failed to clear your saved session from the OS keychain/i);
    expect(alert).toHaveTextContent(/keychain locked/i);
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("unseals the session store when submitting SignInScreen after sign-out", async () => {
    const user = userEvent.setup();
    const persistence = createMemoryAuthSessionPersistence();
    const sessionStore = createAuthSessionStore("default", { persistence });
    await sessionStore.hydrate();
    await sessionStore.storage.setItem("rumik-auth-default_cookie", '{"tok":"old"}');
    await sessionStore.flush();

    setup({ sessionStore });
    await screen.findByText("workspace area");

    await user.click(await menuItem(user, "Sign out"));
    await screen.findByRole("button", { name: "Sign in" });
    expect(sessionStore.getSnapshot().sealed).toBe(true);

    // Late in-flight write while on SignInScreen is dropped.
    await sessionStore.storage.setItem("rumik-auth-default_cookie", '{"tok":"stale"}');
    expect(sessionStore.storage.getItem("rumik-auth-default_cookie")).toBeNull();

    // Submitting sign-in calls allowWrites() before signIn.email runs.
    await user.type(screen.getByLabelText("Email"), "a@x.io");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await screen.findByText("workspace area");
    expect(sessionStore.getSnapshot().sealed).toBe(false);
  });

  it("shows a keychain unavailable warning with a Retry keychain button when hydration failed and clears it once retry succeeds", async () => {
    const user = userEvent.setup();
    let locked = true;
    const persistence: AuthSessionPersistence = {
      get: async () => {
        if (locked) throw new Error("Secret Service not running");
        return null;
      },
      set: async () => {},
      clear: async () => {},
    };
    const sessionStore = createAuthSessionStore("default", { persistence });
    await expect(sessionStore.hydrate()).rejects.toThrow("Secret Service not running");

    setup({ session: SIGNED_OUT, sessionStore });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/OS keychain is unavailable or locked/i);
    expect(alert).toHaveTextContent(/Secret Service not running/i);

    const retryButton = screen.getByRole("button", { name: "Retry keychain" });
    locked = false;
    await user.click(retryButton);

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(sessionStore.getSnapshot().hydrationState).toBe("ready");
  });

  it("surfaces a visible warning banner while signed in when session persistence fails", async () => {
    const persistence: AuthSessionPersistence = {
      get: async () => null,
      set: async () => {
        throw new Error("keychain write denied");
      },
      clear: async () => {},
    };
    const sessionStore = createAuthSessionStore("default", {
      persistence,
      onPersistenceError: () => {},
    });
    await sessionStore.hydrate();

    setup({ sessionStore });
    await screen.findByText("workspace area");

    await act(async () => {
      await sessionStore.storage.setItem("rumik-auth-default_cookie", '{"tok":"fresh"}');
      await sessionStore.flush();
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not save your session to the OS keychain/i);
    expect(alert).toHaveTextContent(/keychain write denied/i);
  });

  it("keeps the workspace mounted while the keychain banner appears and disappears", async () => {
    let failWrites = true;
    const persistence: AuthSessionPersistence = {
      get: async () => null,
      set: async () => {
        if (failWrites) throw new Error("keychain write denied");
      },
      clear: async () => {},
    };
    const sessionStore = createAuthSessionStore("default", {
      persistence,
      onPersistenceError: () => {},
    });
    await sessionStore.hydrate();

    const { openStore } = setup({ sessionStore });
    const marker = await screen.findByText("workspace area");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => {
      await sessionStore.storage.setItem("rumik-auth-default_cookie", '{"tok":"one"}');
      await sessionStore.flush();
    });
    await screen.findByRole("alert");
    // The same DOM node and a single replica open: the banner did not remount the provider.
    expect(screen.getByText("workspace area")).toBe(marker);

    failWrites = false;
    await act(async () => {
      await sessionStore.storage.setItem("rumik-auth-default_cookie", '{"tok":"two"}');
      await sessionStore.flush();
    });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

    expect(screen.getByText("workspace area")).toBe(marker);
    expect(openStore).toHaveBeenCalledTimes(1);
  });

  it("confirms before removing local data that has unsynced changes, then clears the store", async () => {
    const user = userEvent.setup();
    const { store, convex } = setup({});
    await screen.findByText("workspace area");
    const replica = store.stores[0]!;
    await replica.enqueue({
      operationId: "op-1",
      fn: "issues:update",
      args: {},
      scopeKey: "team:t1",
      createdAt: 1,
      attempts: 0,
    });
    let finish: () => void = () => {};
    const clear = vi
      .spyOn(replica, "clear")
      .mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    // Offline, the push keeps the item queued and the engine reports it as pending.
    convex.state.online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    await screen.findByText("Offline");

    await user.click(await menuItem(user, "Sign out and remove local data"));
    expect(
      await screen.findByText("1 change has not synced and will be lost."),
    ).toBeInTheDocument();
    expect(clear).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const account = () => screen.getByRole("button", { name: "Account" });
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/account/account-menu.tsx",
      user,
      trigger: account,
      overlay: () => screen.queryByRole("menu"),
    });
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/account/account-menu.tsx",
      user,
      trigger: account,
      open: async () => user.click(await menuItem(user, "Sign out and remove local data")),
      overlay: () => screen.queryByRole("alertdialog"),
      modal: true,
    });
    expect(clear).not.toHaveBeenCalled();
    await user.click(await menuItem(user, "Sign out and remove local data"));

    await user.click(await screen.findByRole("button", { name: "Remove anyway" }));
    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Remove anyway" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    finish();
    await waitFor(() => expect(localStorage.getItem("rumik.lastProfile")).toBeNull());
  });
});

describe("desktop onboarding for a signed-in account", () => {
  it("creates a workspace, its team, an invitation and Getting started, then opens it", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [],
      currentUser: { _id: USER_DOC_ID, name: "Cristian" },
    });
    convex.state.results.set("workspaces:getWorkspace", {
      workspaceId: "ws-new",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    });
    convex.state.results.set("teams:listTeams", [
      {
        teamId: "t1",
        name: "Core",
        key: "CORE",
        defaultStatusId: "s",
        isMember: true,
        myRole: "lead",
      },
      {
        teamId: "t2",
        name: "Design",
        key: "DSN",
        defaultStatusId: "s",
        isMember: true,
        myRole: "lead",
      },
    ]);
    const createWorkspace = vi.fn(async (args: { slug: string }) => {
      // The live query gains the workspace while the invite step is still open.
      convex.state.publishResult("workspaces:listMyWorkspaces", [
        { workspaceId: "ws-new", name: "Cristian Tech", slug: args.slug, role: "owner" },
      ]);
      return { workspaceId: "ws-new", slug: args.slug };
    });
    const createTeam = vi.fn(async () => ({ teamId: "t2" }));
    const createInvitation = vi.fn(async () => ({
      invitationId: "i1",
      token: "A".repeat(43),
    }));
    const updatePrefs = vi.fn(async () => null);
    convex.state.mutations.set("workspaces:createWorkspace", createWorkspace);
    convex.state.mutations.set("teams:createTeam", createTeam);
    convex.state.mutations.set("invitations:createInvitation", createInvitation);
    convex.state.mutations.set("memberPrefs:updateMemberPrefs", updatePrefs);

    const { openStore } = setup({ convex });
    expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
    expect(screen.getByLabelText("Your name")).toHaveValue("Cristian");

    await user.click(screen.getByRole("button", { name: /^Get started/ }));
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    expect(screen.getByLabelText("URL")).toHaveValue("cristian-tech");
    expect(screen.getByLabelText("Issue prefix")).toHaveValue("CT");
    await user.click(screen.getByRole("button", { name: /^Continue/ }));

    expect(screen.getByLabelText("First team name")).toHaveValue("Core");
    await user.click(screen.getByRole("button", { name: /^Design/ }));
    await user.click(screen.getByRole("button", { name: /^Create workspace/ }));

    expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();
    // The header and Back affordance keep the state onboarding started with even though the
    // live workspace list now has a row.
    expect(screen.getByText(/Set up your workspace/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to your workspaces" })).toBeNull();
    await waitFor(() => expect(createWorkspace).toHaveBeenCalledTimes(1));
    expect(createWorkspace).toHaveBeenCalledWith({
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      displayName: "Cristian",
      firstTeam: { name: "Core", key: "CORE" },
    });
    expect(createTeam).toHaveBeenCalledWith({
      workspaceId: "ws-new",
      name: "Design",
      key: "DSN",
    });
    expect(updatePrefs).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-new",
        gettingStarted: { done: ["workspace", "teams"] },
      }),
    );

    await user.type(screen.getByLabelText("Email 1"), "ana@example.com");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Create invitation link/i })).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: /^Create link/ }));
    await waitFor(() =>
      expect(createInvitation).toHaveBeenCalledWith({
        workspaceId: "ws-new",
        email: "ana@example.com",
        role: "member",
        teamIds: ["t1"],
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Copy the link for ana@example.com" }),
    ).toBeInTheDocument();
    expect(updatePrefs).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-new",
        gettingStarted: { done: ["invite"] },
      }),
    );

    await user.click(screen.getByRole("button", { name: /^11\s*Done\s*Open your workspace$/ }));
    expect(
      await screen.findByRole("heading", { name: "Cristian Tech is ready" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Open Cristian Tech/ }));

    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(openStore).toHaveBeenCalledWith({
      deploymentUrl: "https://placeholder.convex.cloud",
      userId: USER_DOC_ID,
      workspaceId: "ws-new",
    });
    expect(JSON.parse(localStorage.getItem("rumik.lastProfile") ?? "null")).toEqual({
      userId: USER_DOC_ID,
      workspaceId: "ws-new",
    });
    expect(localStorage.getItem("rumik.lastWorkspace")).toBe("ws-new");
  });

  it("keeps the first team after an extra team fails, so invitations still work", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [],
      currentUser: { _id: USER_DOC_ID, name: "Cristian" },
    });
    convex.state.results.set("workspaces:getWorkspace", {
      workspaceId: "ws-new",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    });
    convex.state.results.set("teams:listTeams", [
      {
        teamId: "t1",
        name: "Core",
        key: "CORE",
        defaultStatusId: "s",
        isMember: true,
        myRole: "lead",
      },
    ]);
    const createInvitation = vi.fn(async () => ({
      invitationId: "i1",
      token: "A".repeat(43),
    }));
    convex.state.mutations.set("workspaces:createWorkspace", async (args: { slug: string }) => ({
      workspaceId: "ws-new",
      slug: args.slug,
    }));
    convex.state.mutations.set("teams:createTeam", async () => {
      throw new Error("team failed");
    });
    convex.state.mutations.set("invitations:createInvitation", createInvitation);
    convex.state.mutations.set("memberPrefs:updateMemberPrefs", async () => null);
    setup({ convex });

    await user.click(await screen.findByRole("button", { name: /^Get started/ }));
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(screen.getByRole("button", { name: /^Continue/ }));
    await user.click(screen.getByRole("button", { name: /^Design/ }));
    await user.click(screen.getByRole("button", { name: /^Create workspace/ }));
    expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Team DSN/i);

    await user.type(screen.getByLabelText("Email 1"), "ana@example.com");
    await user.click(await screen.findByRole("button", { name: /^Create link/ }));
    await waitFor(() =>
      expect(createInvitation).toHaveBeenCalledWith({
        workspaceId: "ws-new",
        email: "ana@example.com",
        role: "member",
        teamIds: ["t1"],
      }),
    );
  });

  it("creates invite links from the Convex site origin even when the profile has no web URL", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [],
      currentUser: { _id: USER_DOC_ID, name: "Cristian" },
    });
    convex.state.results.set("workspaces:getWorkspace", {
      workspaceId: "ws-new",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    });
    convex.state.results.set("teams:listTeams", [
      {
        teamId: "t1",
        name: "Core",
        key: "CORE",
        defaultStatusId: "s",
        isMember: true,
        myRole: "lead",
      },
    ]);
    const createInvitation = vi.fn(async () => ({
      invitationId: "i1",
      token: "A".repeat(43),
    }));
    convex.state.mutations.set("workspaces:createWorkspace", async (args: { slug: string }) => ({
      workspaceId: "ws-new",
      slug: args.slug,
    }));
    convex.state.mutations.set("invitations:createInvitation", createInvitation);
    convex.state.mutations.set("memberPrefs:updateMemberPrefs", async () => null);
    setup({ convex, webUrl: "" });

    await user.click(await screen.findByRole("button", { name: /^Get started/ }));
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(screen.getByRole("button", { name: /^Continue/ }));
    await user.click(screen.getByRole("button", { name: /^Create workspace/ }));
    expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Email 1"), "ana@example.com");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Create invitation link/i })).toBeEnabled(),
    );
    await user.click(await screen.findByRole("button", { name: /^Create link/ }));

    await waitFor(() =>
      expect(createInvitation).toHaveBeenCalledWith({
        workspaceId: "ws-new",
        email: "ana@example.com",
        role: "member",
        teamIds: ["t1"],
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Copy the link for ana@example.com" }),
    ).toBeInTheDocument();
  });

  it("resumes the created workspace on the same step after a transient auth drop", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [],
      currentUser: { _id: USER_DOC_ID, name: "Cristian" },
    });
    convex.state.results.set("workspaces:getWorkspace", {
      workspaceId: "ws-new",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    });
    convex.state.results.set("teams:listTeams", [
      {
        teamId: "t1",
        name: "Core",
        key: "CORE",
        defaultStatusId: "s",
        isMember: true,
        myRole: "lead",
      },
    ]);
    const createWorkspace = vi.fn(async (args: { slug: string }) => ({
      workspaceId: "ws-new",
      slug: args.slug,
    }));
    convex.state.mutations.set("workspaces:createWorkspace", createWorkspace);
    convex.state.mutations.set("memberPrefs:updateMemberPrefs", async () => null);
    const auth = createFakeAuth(SIGNED_IN);
    const store = fakeOpenStore();
    const gate = (authenticated: boolean) => (
      <Providers convex={convex} authenticated={authenticated}>
        <AccountGate
          authClient={auth.client}
          convexClient={convex.client}
          openStore={store.openStore}
          webUrl="https://web.example"
        >
          <WorkspaceArea />
        </AccountGate>
      </Providers>
    );
    const view = render(gate(true));

    await user.click(await screen.findByRole("button", { name: /^Get started/ }));
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(screen.getByRole("button", { name: /^Continue/ }));
    await user.click(screen.getByRole("button", { name: /^Create workspace/ }));
    expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();
    expect(createWorkspace).toHaveBeenCalledTimes(1);

    // A transient auth drop replaces the onboarding subtree, then auth recovers.
    view.rerender(gate(false));
    expect(splash()).not.toBeNull();
    view.rerender(gate(true));

    expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();
    expect(createWorkspace).toHaveBeenCalledTimes(1);
  });

  it("leaves welcome onboarding when a workspace appears before anything is created", async () => {
    const convex = createFakeConvex({
      workspaces: [],
      currentUser: { _id: USER_DOC_ID, name: "Cristian" },
    });
    const { openStore } = setup({ convex });
    expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();

    // An accepted invite (or another device) adds the row while the gate sits on Welcome.
    act(() => {
      convex.state.publishResult("workspaces:listMyWorkspaces", [WORKSPACE_A]);
    });

    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(openStore).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_A.workspaceId }),
    );
  });

  it("keeps the typed draft when a workspace appears after the person left Welcome", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [],
      currentUser: { _id: USER_DOC_ID, name: "Cristian" },
    });
    const { openStore } = setup({ convex });
    expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Get started/ }));
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");

    // The gate cannot see this draft: nothing was created, so no progress reached it.
    act(() => {
      convex.state.publishResult("workspaces:listMyWorkspaces", [WORKSPACE_A]);
    });

    expect(screen.getByLabelText("Workspace name")).toHaveValue("Cristian Tech");
    expect(screen.queryByText("workspace area")).not.toBeInTheDocument();
    expect(openStore).not.toHaveBeenCalled();
  });

  it("drops onboarding progress when another account signs in on the same gate", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [],
      currentUser: { _id: USER_DOC_ID, name: "Cristian" },
    });
    convex.state.results.set("workspaces:getWorkspace", {
      workspaceId: "ws-new",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    });
    convex.state.results.set("teams:listTeams", [
      {
        teamId: "t1",
        name: "Core",
        key: "CORE",
        defaultStatusId: "s",
        isMember: true,
        myRole: "lead",
      },
    ]);
    convex.state.mutations.set("workspaces:createWorkspace", async (args: { slug: string }) => ({
      workspaceId: "ws-new",
      slug: args.slug,
    }));
    convex.state.mutations.set("memberPrefs:updateMemberPrefs", async () => null);
    const auth = createFakeAuth(SIGNED_IN);
    const store = fakeOpenStore();
    render(
      <Providers convex={convex}>
        <AccountGate
          authClient={auth.client}
          convexClient={convex.client}
          openStore={store.openStore}
          webUrl="https://web.example"
        >
          <WorkspaceArea />
        </AccountGate>
      </Providers>,
    );

    await user.click(await screen.findByRole("button", { name: /^Get started/ }));
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(screen.getByRole("button", { name: /^Continue/ }));
    await user.click(screen.getByRole("button", { name: /^Create workspace/ }));
    expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();

    // A's session drops without endSession; B then signs in on the same server profile.
    act(() => auth.setSession(SIGNED_OUT));
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    act(() => {
      convex.state.publishResult("auth:getCurrentUser", { _id: "user-doc-2", name: "Brisa" });
      convex.state.publishResult("workspaces:listMyWorkspaces", [WORKSPACE_B]);
      auth.setSession(SIGNED_IN);
    });

    expect(await screen.findByText("workspace area")).toBeInTheDocument();
    expect(store.openStore).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-doc-2", workspaceId: WORKSPACE_B.workspaceId }),
    );
    expect(screen.queryByRole("heading", { name: "Invite your people" })).not.toBeInTheDocument();
  });

  describe("a createWorkspace still in flight when the view is replaced", () => {
    const stubWorkspace = (convex: ReturnType<typeof createFakeConvex>) => {
      convex.state.results.set("workspaces:getWorkspace", {
        workspaceId: "ws-new",
        name: "Cristian Tech",
        slug: "cristian-tech",
        issuePrefix: "CT",
        timezone: "America/Lima",
        branchNameTemplate: "",
        me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
      });
      convex.state.results.set("teams:listTeams", [
        {
          teamId: "t1",
          name: "Core",
          key: "CORE",
          defaultStatusId: "s",
          isMember: true,
          myRole: "lead",
        },
      ]);
      convex.state.mutations.set("memberPrefs:updateMemberPrefs", async () => null);
      let finish: (value: { workspaceId: string; slug: string }) => void = () => {};
      const pending = new Promise<{ workspaceId: string; slug: string }>((resolve) => {
        finish = resolve;
      });
      convex.state.mutations.set("workspaces:createWorkspace", () => pending);
      return finish;
    };

    const startCreating = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole("button", { name: /^Get started/ }));
      await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
      await user.click(screen.getByRole("button", { name: /^Continue/ }));
      await user.click(screen.getByRole("button", { name: /^Create workspace/ }));
    };

    it("keeps onboarding after a remount even though the new view reports untouched", async () => {
      const user = userEvent.setup();
      const convex = createFakeConvex({
        workspaces: [],
        currentUser: { _id: USER_DOC_ID, name: "Cristian" },
      });
      stubWorkspace(convex);
      const auth = createFakeAuth(SIGNED_IN);
      const store = fakeOpenStore();
      render(
        <Providers convex={convex}>
          <AccountGate
            authClient={auth.client}
            convexClient={convex.client}
            openStore={store.openStore}
            webUrl="https://web.example"
          >
            <WorkspaceArea />
          </AccountGate>
        </Providers>,
      );
      await startCreating(user);

      // The session drops while the request is open and the same account signs back in; the
      // server committed the workspace meanwhile.
      act(() => auth.setSession(SIGNED_OUT));
      expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
      act(() => {
        convex.state.publishResult("workspaces:listMyWorkspaces", [WORKSPACE_A]);
        auth.setSession(SIGNED_IN);
      });

      expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
      expect(screen.queryByText("workspace area")).not.toBeInTheDocument();
      expect(store.openStore).not.toHaveBeenCalled();
    });

    it("drops the late result of an account that signed out before it resolved", async () => {
      const user = userEvent.setup();
      const convex = createFakeConvex({
        workspaces: [],
        currentUser: { _id: USER_DOC_ID, name: "Cristian" },
      });
      const finish = stubWorkspace(convex);
      const auth = createFakeAuth(SIGNED_IN);
      render(
        <Providers convex={convex}>
          <AccountGate
            authClient={auth.client}
            convexClient={convex.client}
            openStore={fakeOpenStore().openStore}
            webUrl="https://web.example"
          >
            <WorkspaceArea />
          </AccountGate>
        </Providers>,
      );
      await startCreating(user);

      act(() => auth.setSession(SIGNED_OUT));
      expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
      // Another account with no workspace signs in on the same gate.
      act(() => {
        convex.state.publishResult("auth:getCurrentUser", { _id: "user-doc-2", name: "Brisa" });
        convex.state.publishResult("workspaces:listMyWorkspaces", []);
        auth.setSession(SIGNED_IN);
      });
      expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();

      await act(async () => {
        finish({ workspaceId: "ws-new", slug: "cristian-tech" });
      });

      expect(screen.getByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Invite your people" })).not.toBeInTheDocument();
    });
  });

  it("offers Create workspace from the picker and returns to the existing workspaces", async () => {
    const user = userEvent.setup();
    setup({
      convex: createFakeConvex({
        workspaces: [WORKSPACE_A, WORKSPACE_B],
        currentUser: { _id: USER_DOC_ID, name: "Cristian" },
      }),
    });
    expect(await screen.findByRole("heading", { name: "Choose a workspace" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
    expect(screen.getByText(/Set up another workspace/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to your workspaces" }));
    expect(await screen.findByRole("heading", { name: "Choose a workspace" })).toBeInTheDocument();
  });
});

describe("workspace picker selects one or lists several", () => {
  it("lists several workspaces, stores the choice on a click and opens it", async () => {
    const user = userEvent.setup();
    const convex = createFakeConvex({
      workspaces: [WORKSPACE_A, WORKSPACE_B],
      currentUser: { _id: USER_DOC_ID },
    });
    const { openStore } = setup({ convex });

    await user.click(await screen.findByRole("button", { name: /Beta/ }));

    expect(localStorage.getItem("rumik.lastWorkspace")).toBe("ws-b");
    await waitFor(() =>
      expect(openStore).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "ws-b", userId: USER_DOC_ID }),
      ),
    );
  });

  it("selects the remembered workspace without a click while it is still in the list", async () => {
    localStorage.setItem("rumik.lastWorkspace", "ws-b");
    const convex = createFakeConvex({
      workspaces: [WORKSPACE_A, WORKSPACE_B],
      currentUser: { _id: USER_DOC_ID },
    });
    const { openStore } = setup({ convex });
    await screen.findByText("workspace area");
    expect(openStore).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "ws-b" }));
  });

  it("lists the workspaces when the remembered one is gone", async () => {
    localStorage.setItem("rumik.lastWorkspace", "ws-gone");
    const convex = createFakeConvex({
      workspaces: [WORKSPACE_A, WORKSPACE_B],
      currentUser: { _id: USER_DOC_ID },
    });
    const { openStore } = setup({ convex });
    expect(await screen.findByRole("button", { name: /Acme/ })).toBeInTheDocument();
    expect(openStore).not.toHaveBeenCalled();
  });
});

describe("account gate: workspace identity and cached workspaces", () => {
  it("records cachedWorkspaces into the registry when listMyWorkspaces resolves", async () => {
    const recordWorkspaces = vi.fn();
    const servers = {
      profiles: [],
      activeServerId: "default",
      trustedCloudOrigin: import.meta.env.VITE_CONVEX_SITE_URL,
      preSession: { screen: "signin", hasWorkspace: false },
      sessionStatus: {},
      unsyncedCounts: {},
      openChooser: vi.fn(),
      openJoin: vi.fn(),
      recordWorkspaces,
    } as unknown as ServersApi;
    const auth = createFakeAuth(SIGNED_IN);
    const convex = createFakeConvex();
    render(
      <Providers convex={convex}>
        <ServersContext.Provider value={servers}>
          <AccountGate
            authClient={auth.client}
            convexClient={convex.client}
            openStore={fakeOpenStore().openStore}
            webUrl="https://web.example"
            serverProfile={{
              id: "default",
              label: "Rumik Cloud",
              kind: "trial",
              mode: "cloud",
              convexUrl: "https://placeholder.convex.cloud",
              convexSiteUrl: import.meta.env.VITE_CONVEX_SITE_URL as string,
              authMethods: ["password"],
              signup: "open",
            }}
          >
            <WorkspaceArea />
          </AccountGate>
        </ServersContext.Provider>
      </Providers>,
    );
    await waitFor(() =>
      expect(recordWorkspaces).toHaveBeenCalledWith("default", [
        { workspaceId: WORKSPACE_A.workspaceId, name: WORKSPACE_A.name, slug: WORKSPACE_A.slug },
      ]),
    );
  });

  it("keeps the legacy Google probe fallback for a stored profile without rumik.json", async () => {
    googleProbe.query.mockClear();
    googleProbe.urls.length = 0;
    googleProbe.query.mockResolvedValue({ google: true });
    const legacy = {
      id: "legacy",
      label: "Legacy",
      kind: "byoc" as const,
      mode: "self-hosted" as const,
      convexUrl: "https://legacy.convex.cloud",
      convexSiteUrl: "https://legacy.convex.site",
    };
    setup({
      session: SIGNED_OUT,
      onGoogleSignIn: async () => {},
      serverProfile: legacy,
      deploymentUrl: legacy.convexUrl,
    });
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(googleProbe.query).toHaveBeenCalledTimes(1);
    expect(googleProbe.urls).toEqual(["https://legacy.convex.cloud"]);
  });
});

describe("account gate: browser sign-in", () => {
  it("unseals the session store, then starts the Google flow from the sign-in screen", async () => {
    const calls: string[] = [];
    const snapshot = {
      hydrationState: "ready",
      hydrationError: null,
      persistenceError: null,
      sealed: true,
    } as const;
    const sessionStore: GateSessionStore = {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      hasSession: () => false,
      hydrate: async () => {},
      allowWrites: () => void calls.push("allowWrites"),
      clear: async () => {},
    };
    const onGoogleSignIn = vi.fn(async () => void calls.push("google"));
    const user = userEvent.setup();
    setup({ session: SIGNED_OUT, sessionStore, onGoogleSignIn });

    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));

    expect(calls).toEqual(["allowWrites", "google"]);
  });

  it("offers no Google button when the app provides no browser flow", async () => {
    setup({ session: SIGNED_OUT });
    expect(await screen.findByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).not.toBeInTheDocument();
  });

  it("leaves the sign-in screen when a browser sign-in stored a session", async () => {
    const auth = createFakeAuth(SIGNED_OUT);
    const convex = createFakeConvex();
    const { openStore } = fakeOpenStore();
    const gate = (signal: number) => (
      <Providers convex={convex}>
        <AccountGate
          authClient={auth.client}
          convexClient={convex.client}
          openStore={openStore}
          webUrl="https://web.example"
          externalSignInSignal={signal}
        >
          <p>workspace area</p>
        </AccountGate>
      </Providers>
    );
    const { rerender } = render(gate(0));
    expect(await screen.findByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();

    // The deep link stored a session: the Better Auth atom now reports the user and the signal moves.
    act(() => auth.setSession(SIGNED_IN));
    rerender(gate(1));

    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Sign in to Rumik" })).not.toBeInTheDocument(),
    );
  });
});
