import type { ReactNode } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { I18nProvider, messages, type Locale } from "@rumik/i18n";
import { TranslatedUiCopy } from "@rumik/i18n/ui";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ConvexProvider } from "convex/react";
import { getFunctionName } from "convex/server";
import { vi } from "vitest";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { CommandRegistryProvider, Toaster } from "@rumik/web-ui";
import { I18nRoot } from "@/app/i18n-root";
import { SettingsProvider } from "@/app/settings-context";
import {
  AccountActionsContext,
  AccountIdentityContext,
  WorkspaceActionsContext,
} from "@/features/account/account-actions";
import { DesktopSyncProvider } from "@/features/sync/desktop-sync-provider";
import { ServersContext, type ServersApi } from "@/features/servers/servers-context";
import { DesktopTabsProvider, useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { createTabsState } from "@/features/tabs/tabs-reducer";
import { openTabsProfile, saveTabs, tabsStorageKey } from "@/features/tabs/tabs-storage";
import type { DesktopTabsApi } from "@/features/tabs/desktop-tabs-provider";
import { useChromeShortcuts } from "@/features/tabs/use-desktop-shortcuts";
import { WindowChrome, WindowChromeProvider } from "@/features/tabs/window-chrome";
import { installFakeApi } from "@/test/fake-api";
import { DesktopShell } from "../desktop-shell";

export const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
): LocalRow => ({ table, id, scopeKey, rev: 1, data: { id, ...data } });

const IDLE: SyncStatus = {
  state: "idle",
  pending: 0,
  rejected: 0,
  skippedOps: 0,
  lastSyncedAt: null,
};

export const WORKSPACE_ID = "w1";
export const PROFILE = {
  deploymentUrl: "https://x.convex.cloud",
  userId: "u1",
  workspaceId: WORKSPACE_ID,
};

/** The default ServersContext for shell tests: one Cloud profile with the current workspace. */
export function testServersApi(overrides: Partial<ServersApi> = {}): ServersApi {
  return {
    profiles: [
      {
        id: "default",
        label: "Rumik Cloud",
        kind: "trial",
        mode: "cloud",
        convexUrl: PROFILE.deploymentUrl,
        convexSiteUrl: import.meta.env.VITE_CONVEX_SITE_URL ?? "https://x.convex.site",
        lastEmail: "ada@acme.test",
        logoUrl: null,
        authMethods: ["password", "google"],
        signup: "open",
        identityFetchedAt: 1,
        cachedWorkspaces: [{ workspaceId: WORKSPACE_ID, name: "Acme", slug: "acme" }],
      },
    ],
    activeServerId: "default",
    trustedCloudOrigin: import.meta.env.VITE_CONVEX_SITE_URL ?? "https://x.convex.site",
    preSession: { screen: "signin", hasWorkspace: true },
    sessionStatus: { default: true },
    unsyncedCounts: {},
    openChooser: vi.fn(),
    openJoin: vi.fn(),
    backToPrevious: vi.fn(),
    findJoin: vi.fn(async () => {}),
    continueJoin: vi.fn(),
    selectProfile: vi.fn(),
    copyWorkspaceAddress: vi.fn(async () => {}),
    removeProfile: vi.fn(async () => {}),
    recordWorkspaces: vi.fn(),
    refreshSessionStatus: vi.fn(),
    createCloudWorkspace: vi.fn(),
    goToRumik: vi.fn(),
    inviteCreateAccount: vi.fn(async () => {}),
    inviteGoogleSignIn: vi.fn(async () => {}),
    inviteSignIn: vi.fn(),
    inviteAccept: vi.fn(async () => {}),
    inviteSignOutAndSwitch: vi.fn(async () => {}),
    startGoogleSignIn: vi.fn(async () => ""),
    completeSignInFromLink: vi.fn(async () => {}),
    signInSignal: 0,
    googleHandoff: null,
    googleFailure: null,
    clearGoogleFailure: vi.fn(),
    pendingInvite: null,
    clearPendingInvite: vi.fn(),
    reportError: vi.fn(),
    ...overrides,
  };
}

/** Two teams the member is in. `statuses` and `issues` live in the team scopes, the rest in `ws`. */
export const ROWS: LocalRow[] = [
  row("workspaces", WORKSPACE_ID, "ws", { name: "Acme", issuePrefix: "RUM" }),
  row("teams", "t1", "ws", { key: "ENG", name: "Engineering" }),
  row("teams", "t2", "ws", { key: "OPS", name: "Operations" }),
  row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active" }),
  row("members", "m2", "ws", { displayName: "Grace Hopper", status: "active" }),
  row("labels", "l1", "ws", { name: "Bug", color: "#e5484d" }),
  row("statuses", "s-todo", "team:t1", { name: "Todo", category: "unstarted", position: 2 }),
  row("statuses", "s-doing", "team:t1", { name: "In Progress", category: "started", position: 3 }),
  row("statuses", "s-done", "team:t1", { name: "Done", category: "completed", position: 4 }),
  row("statuses", "o-open", "team:t2", { name: "Open", category: "unstarted", position: 1 }),
  row("issues", "i1", "team:t1", {
    teamId: "t1",
    title: "Fix login redirect",
    number: 7,
    statusId: "s-doing",
    priority: 2,
    labelIds: ["l1"],
    assigneeMemberId: "m1",
    sortKey: "a0",
  }),
  row("issues", "i2", "team:t1", {
    teamId: "t1",
    title: "Write the docs",
    number: 8,
    statusId: "s-todo",
    priority: 0,
    labelIds: [],
    sortKey: "a1",
  }),
  row("issues", "i3", "team:t1", {
    teamId: "t1",
    title: "Archived login thing",
    number: 9,
    statusId: "s-todo",
    archivedAt: 5,
    sortKey: "a2",
  }),
  // Created offline: no number yet.
  row("issues", "i4", "team:t1", {
    teamId: "t1",
    title: "Offline draft login",
    statusId: "s-todo",
    priority: 3,
    labelIds: [],
    sortKey: "a3",
  }),
  row("issues", "i5", "team:t2", {
    teamId: "t2",
    title: "Rotate login keys",
    number: 10,
    statusId: "o-open",
    priority: 1,
    labelIds: [],
    sortKey: "a0",
  }),
];

export async function seedStore(
  options: { scopes?: string[]; cursors?: string[]; rows?: LocalRow[] } = {},
) {
  const store = Object.assign(new MemoryLocalStore(), { close: vi.fn(async () => {}) });
  const scopes = options.scopes ?? ["ws", "team:t1", "team:t2"];
  await store.applyBatch({ upserts: options.rows ?? ROWS, deletes: [] });
  await store.setAccessState({ accessVersion: 1, scopes });
  for (const scopeKey of options.cursors ?? scopes) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey, seq: 1 } });
  }
  return store;
}

/**
 * A body session over the fake's `openBody`: the tests keep scripting `openBody`, and the session
 * delivers its answer as a fresh body or its rejection as an error, once, unless closed first.
 */
function sessionOverOpenBody(engine: { openBody: (id: string) => Promise<unknown> }) {
  return vi.fn(
    (
      rootId: string,
      handlers: {
        onData(event: { body: unknown; stale: boolean }): void;
        onError?(e: unknown): void;
      },
    ) => {
      let open = true;
      engine.openBody(rootId).then(
        (body) => open && handlers.onData({ body, stale: false }),
        (error: unknown) => open && handlers.onError?.(error),
      );
      return {
        close: () => {
          open = false;
        },
      };
    },
  );
}

/**
 * A fake engine over the store: `write` upserts the optimistic row, as the real engine's
 * `enqueue` does, and tells the readers. `status` is one stable object (React loops otherwise).
 */
export function fakeEngine(
  store: MemoryLocalStore,
  options: { status?: Partial<SyncStatus>; body?: { rev: number; content: unknown } | null } = {},
) {
  let status: SyncStatus = { ...IDLE, ...options.status };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  const engine = {
    start: vi.fn(),
    stop: vi.fn(),
    idle: vi.fn(async () => {}),
    syncOnce: vi.fn(async () => {}),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
    write: vi.fn(
      async (input: {
        optimistic?: LocalRow;
        optimisticRows?: LocalRow[];
        fn?: string;
        args?: object;
        scopeKey?: string;
      }) => {
        if (input.fn?.startsWith("notes:") === true) {
          // A note write is queued like the real engine does: the note screens read the outbox,
          // and the optimistic row shows at once.
          const args = (input.args ?? {}) as Record<string, unknown>;
          await store.enqueue(
            {
              operationId: String(args.operationId ?? `op-${Math.random()}`),
              fn: input.fn,
              args,
              scopeKey: input.scopeKey ?? "",
              createdAt: 0,
              attempts: 0,
            },
            input.optimistic,
          );
          if (input.optimistic !== undefined) {
            await store.applyBatch({ upserts: [input.optimistic], deletes: [] });
          }
        } else if (input.optimistic !== undefined) {
          await store.applyBatch({ upserts: [input.optimistic], deletes: [] });
        } else if (input.optimisticRows !== undefined) {
          await store.applyBatch({ upserts: input.optimisticRows, deletes: [] });
        }
        emit();
      },
    ),
    listOrphanedNoteDrafts: async () => {
      const access = await store.getAccessState();
      if (access === null) return [];
      const held = new Set(access.scopes);
      return (await store.listOfflineNoteDrafts()).filter((draft) => !held.has(draft.scopeKey));
    },
    openBody: vi.fn(async () => (options.body === undefined ? null : options.body)),
    openBodySession: undefined as unknown,
    dismissRejected: vi.fn(async (operationId: string) => {
      await store.dismissRejected(operationId);
      emit();
    }),
  };
  engine.openBodySession = sessionOverOpenBody(engine);
  /** Replaces the status with a new stable object and tells the readers, as a real transition does. */
  const setStatus = (next: Partial<SyncStatus>) => {
    status = { ...status, ...next };
    emit();
  };
  return { engine: engine as unknown as SyncEngine, emit, setStatus };
}

/** One comment as `comments:listComments` returns it. */
export type FakeComment = {
  id: string;
  author: { kind: string; id: string };
  createdAt: number;
  body: string;
  editedAt?: number;
  deletedAt?: number;
};

/** The Convex socket of the fake client: `count` rises on every (re)connect, as in Convex. */
type FakeSocket = {
  connected: boolean;
  count: number;
  subscribers: Set<(state: unknown) => void>;
};

/**
 * The Convex client the shell runs against: the real `useQuery` reads `watchQuery`, whose result
 * for a function name comes from `results` or `live` (a missing name stays loading, as a pending query does).
 */
function clientWith(
  mutation: (...args: unknown[]) => Promise<unknown>,
  action: (...args: unknown[]) => Promise<unknown>,
  socket: FakeSocket,
  results: Map<string, unknown>,
  listeners: Set<() => void>,
  live?: (ref: unknown, args: unknown) => unknown,
) {
  return {
    connectionState: () => ({
      isWebSocketConnected: socket.connected,
      connectionCount: socket.count,
    }),
    subscribeToConnectionState: (callback: (state: unknown) => void) => {
      socket.subscribers.add(callback);
      return () => socket.subscribers.delete(callback);
    },
    query: async (ref: unknown, args: unknown) => (live === undefined ? {} : live(ref, args)),
    mutation,
    action,
    watchQuery: (ref: never, args?: unknown) => ({
      onUpdate: (callback: () => void) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      localQueryResult: () => {
        const fromMap = results.get(getFunctionName(ref));
        return fromMap !== undefined ? fromMap : live === undefined ? undefined : live(ref, args);
      },
      localQueryLogs: () => undefined,
      journal: () => undefined,
    }),
  } as never;
}

/** Hands the tab API of the tree it sits in to the test, which drives tabs without a tab bar. */
function CaptureTabs({ onTabs }: { onTabs: (api: DesktopTabsApi) => void }) {
  onTabs(useDesktopTabs());
  return null;
}

export async function renderShell(
  options: {
    store?: Awaited<ReturnType<typeof seedStore>>;
    /** A real engine over `store`, in place of the fake one: `status` and `emit` do nothing then. */
    engine?: SyncEngine;
    status?: Partial<SyncStatus>;
    body?: { rev: number; content: unknown } | null;
    /** The Convex client's `mutation`, for the live writes (a description save). */
    mutation?: (...args: unknown[]) => Promise<unknown>;
    /** The Convex client's `action` (attachment finalize). */
    action?: (...args: unknown[]) => Promise<unknown>;
    /** Render the window chrome strip too, so the shell's tab bar has a place to mount. */
    chrome?: boolean;
    /** With `chrome`, also mount the strip's own shortcuts, as `AppBody` does in the app. */
    chromeShortcuts?: boolean;
    /** What the Convex client's live queries and `query` return, by function reference. */
    live?: (ref: unknown, args: unknown) => unknown;
    /** The Convex client's socket state; the engine's own status is `status`. Default connected. */
    connected?: boolean;
    /** The UI language of the plain (non-chrome) render. Default `en`. */
    locale?: Locale;
    /** What `comments:listComments` answers. Default: no comments. */
    comments?: FakeComment[];
    /**
     * Where the first tab opens when the profile has no saved tabs. A fresh install opens Home;
     * most screens under test live in a team, so the default is that team's issues (`t1`).
     */
    landing?: "home" | { teamId: string } | { location: DesktopLocation };
    /** The ServersContext values; defaults to one Cloud profile with the current workspace. */
    servers?: Partial<ServersApi>;
    /** The workspace switch action the shell calls for a same-deployment switch. */
    switchWorkspace?: (workspaceId: string) => void;
    /** The gate's close action the account menu and switcher call to sign out. */
    closeProfile?: () => Promise<void>;
    /** Render this inside the providers instead of the desktop shell (surface tests). */
    ui?: ReactNode;
  } = {},
) {
  if (options.landing !== "home" && localStorage.getItem(tabsStorageKey(PROFILE)) === null) {
    openTabsProfile(PROFILE);
    saveTabs(
      PROFILE,
      createTabsState(
        typeof options.landing === "object" && "location" in options.landing
          ? options.landing.location
          : {
              kind: "team-issues",
              teamId: options.landing?.teamId ?? "t1",
              layout: "list",
              peekIssueId: null,
            },
        "seed-tab",
      ),
    );
  }
  const store = options.store ?? (await seedStore());
  const { engine, emit, setStatus } =
    options.engine === undefined
      ? fakeEngine(store, options)
      : { engine: options.engine, emit: () => {}, setStatus: () => {} };
  let tabsApi: DesktopTabsApi | null = null;
  const results = new Map<string, unknown>([
    [getFunctionName(api.comments.listComments), options.comments ?? []],
  ]);
  const listeners = new Set<() => void>();
  const socket: FakeSocket = {
    connected: options.connected ?? true,
    count: 1,
    subscribers: new Set(),
  };
  const publishSocket = () =>
    socket.subscribers.forEach((callback) =>
      callback({ isWebSocketConnected: socket.connected, connectionCount: socket.count }),
    );
  const convexClient = clientWith(
    options.mutation ?? (async () => ({})),
    options.action ?? (async () => ({})),
    socket,
    results,
    listeners,
    options.live,
  );
  const setComments = (comments: FakeComment[]) =>
    act(async () => {
      results.set(getFunctionName(api.comments.listComments), comments);
      listeners.forEach((listener) => listener());
    });
  const closeProfile = options.closeProfile ?? vi.fn(async () => {});
  const servers = testServersApi(options.servers);
  const switchWorkspace = options.switchWorkspace ?? vi.fn();
  const shell = (
    <ConvexProvider client={convexClient}>
      <DesktopSyncProvider
        profile={PROFILE}
        convexClient={convexClient}
        openStore={async () => store}
        engine={engine}
        authenticated
        onSessionExpired={() => {}}
        onSignOut={() => {}}
      >
        <ServersContext.Provider value={servers}>
          <WorkspaceActionsContext.Provider value={{ switchWorkspace }}>
            <AccountActionsContext.Provider value={closeProfile}>
              <AccountIdentityContext.Provider
                value={{ email: "ada@acme.test", name: "Ada Lovelace" }}
              >
                <DesktopTabsProvider>
                  {options.ui === undefined ? (
                    <DesktopShell />
                  ) : (
                    <CommandRegistryProvider>{options.ui}</CommandRegistryProvider>
                  )}
                  <CaptureTabs onTabs={(api) => (tabsApi = api)} />
                </DesktopTabsProvider>
              </AccountIdentityContext.Provider>
            </AccountActionsContext.Provider>
          </WorkspaceActionsContext.Provider>
        </ServersContext.Provider>
      </DesktopSyncProvider>
    </ConvexProvider>
  );
  // The app mounts its one toast host beside the session, outside the shell.
  const tree = (
    <>
      {shell}
      <Toaster />
    </>
  );
  // The shell reads translated labels, so every render has an i18n provider. The chrome strip
  // brings the app's own (settings-backed) one; the rest use a plain English provider.
  // The settings provider reads `window.api.settings`; a test that brings none gets the fake one.
  if (window.api === undefined) installFakeApi();
  const view = render(
    options.chrome === true ? (
      <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
        <I18nRoot>
          <WindowChromeProvider>
            <WindowChrome />
            {options.chromeShortcuts === true ? <ChromeShortcuts /> : null}
            {tree}
          </WindowChromeProvider>
        </I18nRoot>
      </SettingsProvider>
    ) : (
      <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
        <I18nProvider initialLocale={options.locale ?? "en"} messagesByLocale={messages}>
          <TranslatedUiCopy>{tree}</TranslatedUiCopy>
        </I18nProvider>
      </SettingsProvider>
    ),
  );
  return {
    store,
    engine,
    emit,
    setStatus,
    setComments,
    /** The live queries changed on the server: every subscriber reads its result again. */
    notifyQueries: () => act(async () => listeners.forEach((listener) => listener())),
    /** Only the Convex WebSocket drops: the browser and the replica status stay as they were. */
    dropSocket: () =>
      act(async () => {
        socket.connected = false;
        publishSocket();
      }),
    reconnectSocket: () =>
      act(async () => {
        socket.connected = true;
        socket.count += 1;
        publishSocket();
      }),
    ...view,
    refresh: () => act(async () => emit()),
    /** The live tab API; throws before the first render. */
    tabs: (): DesktopTabsApi => tabsApi!,
  };
}

function ChromeShortcuts() {
  useChromeShortcuts();
  return null;
}

/** The rail button of an area (Home, Issues, Docs, Notes, Calendar, Settings). */
export async function railButton(
  area: "home" | "inbox" | "issues" | "docs" | "notes" | "calendar" | "settings",
): Promise<HTMLElement> {
  return await screen.findByTestId(`rail-${area}`);
}

/** Opens the rail's New menu from its button and picks `item` (a menu entry that has no sub-menu). */
export async function chooseNew(
  user: { click(element: Element): Promise<void> },
  item: "issue" | "doc" | "note" | "record",
): Promise<void> {
  await user.click(screen.getByTestId("rail-new"));
  await user.click(await screen.findByTestId(`new-${item}`));
}

/** The panel next to the rail, once it shows `area`. */
export async function panelOf(
  area: "home" | "inbox" | "issues" | "docs" | "notes" | "calendar" | "settings",
): Promise<HTMLElement> {
  return await waitForPanel(area);
}

async function waitForPanel(area: string): Promise<HTMLElement> {
  return await vi.waitFor(() => {
    const panel = document.querySelector<HTMLElement>(`aside[data-area="${area}"]`);
    if (panel === null) throw new Error(`The ${area} panel is not on screen`);
    return panel;
  });
}

/**
 * The sidebar team row is a disclosure, so a team's Issues entry is reached by opening the row
 * first. Returns that team's Issues entry, opening the row when it is closed.
 */
export function teamIssuesEntry(scope: HTMLElement, team: RegExp): HTMLElement {
  const teamRow = within(scope).getByRole("button", { name: team });
  if (teamRow.getAttribute("aria-expanded") === "false") fireEvent.click(teamRow);
  return within(teamRow.parentElement as HTMLElement).getByRole("button", { name: /^Issues/ });
}

/**
 * The page header's "New issue" button. The sidebar's compose icon has the same accessible name,
 * so this picks the one that shows the text.
 */
export function headerNewIssueButton(): HTMLElement {
  // The accessible name also carries the `C` shortcut hint, so match on the visible text.
  const match = screen
    .getAllByRole("button", { name: /^New issue/ })
    .find((button) => button.textContent?.startsWith("New issue"));
  if (match === undefined) throw new Error("the header New issue button is not rendered");
  return match;
}
