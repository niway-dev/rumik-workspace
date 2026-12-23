import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConvexReactClient } from "convex/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAuthSessionStore,
  createMemoryAuthSessionPersistence,
  type AuthSessionPersistence,
} from "@/lib/auth-session-store";
import type { ServerAuthClient } from "@/lib/auth-client";
import { createPendingOAuthStore } from "@/lib/deep-link";
import { createServerProfile, type ServerProfile } from "@/lib/server-profile";
import { createServerRegistry, type RegistryStorage } from "@/lib/server-registry";
import { createServerRuntimeManager, type ServerRuntime } from "@/lib/server-runtime";
import { noteActionBus, type NoteRequest } from "@/features/notes/note-action-bus";
import type { OpenNoteSource } from "@/features/notes/use-open-note-requests";
import { ServerSessionProvider } from "../server-session-provider";
import { PreSessionScreens } from "../pre-session-screens";
import { useServers } from "../servers-context";
import type { DeepLinkSource } from "../use-deep-links";

const TOKEN = "A".repeat(43);
const CLOUD_ORIGIN = import.meta.env.VITE_CONVEX_SITE_URL as string;
const NO_OPEN_NOTES: OpenNoteSource = {
  listen: async () => () => {},
  takePending: async () => null,
};

const cloud = createServerProfile({
  id: "default",
  label: "Rumik Cloud",
  kind: "trial",
  mode: "cloud",
  convexUrl: "https://placeholder.convex.cloud",
  convexSiteUrl: CLOUD_ORIGIN,
  webUrl: "https://app.rumik.dev",
  logoUrl: null,
  authMethods: ["password", "google"],
  signup: "invite-only",
  identityFetchedAt: Date.now(),
});
const personal = createServerProfile({
  id: "personal",
  label: "Personal",
  kind: "byoc",
  mode: "self-hosted",
  convexUrl: "https://personal.convex.cloud",
  convexSiteUrl: "https://personal.convex.site",
  lastEmail: "cristian@gmail.com",
});
const company = createServerProfile({
  id: "company1",
  label: "Company 1",
  kind: "invited",
  mode: "self-hosted",
  convexUrl: "https://acme-eng.convex.cloud",
  convexSiteUrl: "https://acme-eng.convex.site",
  lastEmail: "cristian@company1.com",
});
const acme = createServerProfile({
  id: "acme",
  label: "Acme",
  kind: "invited",
  mode: "self-hosted",
  convexUrl: "https://acme.convex.cloud",
  convexSiteUrl: "https://acme.convex.site",
  lastEmail: "cristian@acme.dev",
});

const identity = (name: string, overrides: Record<string, unknown> = {}) => ({
  name,
  logoUrl: null,
  mode: "self-hosted",
  authMethods: ["password", "google"],
  signup: "invite-only",
  ...overrides,
});

const PREVIEW = {
  workspaceName: "Rumik Core",
  role: "member",
  invitedByName: "Cristian",
  emailHint: "a***@example.com",
  expired: false,
  teamNames: ["Engineering"],
};

function memoryStorage(): RegistryStorage & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

function fakeDeepLinks() {
  let handler: ((url: string) => void) | null = null;
  const source: DeepLinkSource = {
    listen: async (next) => {
      handler = next;
      return () => {
        handler = null;
      };
    },
    takePending: async () => [],
  };
  return { source, emit: (url: string) => act(() => handler?.(url)) };
}

function makeFetch(
  identities: Record<string, unknown | "fail" | "html" | "404">,
  delayIdentity?: (url: string) => Promise<void>,
) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/.well-known/rumik.json")) {
      if (delayIdentity) await delayIdentity(url);
      const origin = new URL(url).origin;
      const spec = identities[origin];
      if (spec === undefined || spec === "fail") throw new TypeError("Failed to fetch");
      if (spec === "html") {
        return new Response("<html>ok</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (spec === "404") {
        return new Response("no", {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(spec), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/auth/cross-domain/one-time-token/verify")) {
      return new Response("{}", {
        status: 200,
        headers: {
          "set-better-auth-cookie": "better-auth.session_token=tok; Max-Age=3600; Path=/",
        },
      });
    }
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, fetchMock: fetchImpl };
}

function Probe({ runtime }: { runtime: ServerRuntime }) {
  const servers = useServers();
  return (
    <>
      <p data-testid="active">{servers?.activeServerId}</p>
      <p data-testid="screen">{servers?.preSession.screen}</p>
      <p data-testid="signal">{servers?.signInSignal}</p>
      <p data-testid="google-failure">
        {servers?.googleFailure
          ? `${servers.googleFailure.profileId}: ${servers.googleFailure.title}`
          : "none"}
      </p>
      <p data-testid="google-handoff">{servers?.googleHandoff?.profileId ?? "none"}</p>
      <p data-testid="invite">{servers?.pendingInvite?.profileId ?? "none"}</p>
      <p data-testid="session">{runtime.auth.sessionStore.hasSession() ? "yes" : "no"}</p>
      <p data-testid="session-status">{JSON.stringify(servers?.sessionStatus ?? {})}</p>
      <button type="button" onClick={() => servers?.refreshSessionStatus("company1")}>
        refresh company session
      </button>
      <p data-testid="unsynced">{JSON.stringify(servers?.unsyncedCounts ?? {})}</p>
      <p data-testid="profiles">
        {servers?.profiles
          .map((profile) => `${profile.id}:${profile.label}:${profile.mode}`)
          .join(",")}
      </p>
      <button type="button" onClick={() => void servers?.startGoogleSignIn()}>
        start google
      </button>
      <button type="button" onClick={() => servers?.openChooser()}>
        open chooser
      </button>
      <PasteProbe />
      <PreSessionScreens />
    </>
  );
}

function PasteProbe() {
  const servers = useServers();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const field = event.currentTarget.elements.namedItem("link") as HTMLInputElement;
        void servers?.completeSignInFromLink(field.value);
      }}
    >
      <input name="link" aria-label="pasted link" />
      <button type="submit">finish from link</button>
    </form>
  );
}

async function seedSession(persistence: AuthSessionPersistence, profileId: string, token: string) {
  const store = createAuthSessionStore(profileId, { persistence });
  await store.hydrate();
  store.allowWrites();
  await store.storage.setItem(
    `${store.storagePrefix}_cookie`,
    JSON.stringify({ "better-auth.session_token": { value: token, expires: null } }),
  );
  await store.flush();
}

function setup(
  options: {
    profiles?: ServerProfile[];
    storage?: RegistryStorage & { entries?: Map<string, string> };
    persistence?: ReturnType<typeof createMemoryAuthSessionPersistence>;
    identities?: Record<string, unknown | "fail" | "html" | "404">;
    preview?: (convexUrl: string, token: string) => Promise<typeof PREVIEW | null>;
    unsynced?: Record<string, number>;
    delayIdentity?: (url: string) => Promise<void>;
    delayUnsynced?: Promise<void>;
    signUpWritesSession?: boolean;
  } = {},
) {
  const storage = options.storage ?? memoryStorage();
  const profiles = options.profiles ?? [personal, company];
  const registry = createServerRegistry({ storage, defaultProfile: null });
  for (const profile of profiles) {
    if (registry.get(profile.id) === null) registry.add(profile);
  }
  const persistence = options.persistence ?? createMemoryAuthSessionPersistence();
  const closed: string[] = [];
  const wiped: string[] = [];
  const social = vi.fn(async (_input: { callbackURL: string }) => ({
    data: { url: "https://accounts.google.com/o/oauth2/v2/auth" },
    error: null,
  }));
  const signInEmail = vi.fn(async () => ({ data: {}, error: null }));
  const signUpEmail = vi.fn(
    async (_input?: {
      name: string;
      email: string;
      password: string;
      callbackURL?: string;
    }): Promise<{
      data: unknown;
      error: { code?: string; status?: number; message?: string } | null;
    }> => ({ data: {}, error: null }),
  );
  const requestPasswordReset = vi.fn(async () => ({ data: {}, error: null }));
  const signOuts = new Map<string, ReturnType<typeof vi.fn>>();
  const manager = createServerRuntimeManager({
    registry,
    persistence,
    createConvexClient: (url) =>
      ({ close: async () => void closed.push(url) }) as unknown as ConvexReactClient,
    wipeReplica: async (profile) => void wiped.push(profile.id),
    createAuth: (profile) => {
      const sessionStore = createAuthSessionStore(profile.id, { persistence });
      const signOut = vi.fn(async () => {
        await sessionStore.clear();
        return {};
      });
      signOuts.set(profile.id, signOut);
      return {
        profileId: profile.id,
        convexSiteUrl: profile.convexSiteUrl,
        storagePrefix: sessionStore.storagePrefix,
        sessionStore,
        authClient: {
          useSession: () => ({ data: null, isPending: false }),
          signIn: { social, email: signInEmail },
          signUp: {
            email: async (input: { name: string; email: string; password: string }) => {
              const result = await signUpEmail(input);
              if (result.error === null && options.signUpWritesSession === true) {
                await sessionStore.storage.setItem(
                  `${sessionStore.storagePrefix}_cookie`,
                  JSON.stringify({
                    "better-auth.session_token": { value: "new-session", expires: null },
                  }),
                );
              }
              return result;
            },
          },
          signOut,
          requestPasswordReset,
          getSession: async () => ({ data: null }),
          updateSession: vi.fn(),
        },
        hydrate: () => sessionStore.hydrate(),
        allowWrites: () => sessionStore.allowWrites(),
        clearSession: () => sessionStore.clear(),
      } as unknown as ServerAuthClient;
    },
  });
  const links = fakeDeepLinks();
  const openExternal = vi.fn(async (_url: string) => undefined);
  const startLoopback = vi.fn(async (_state: string) => 50123);
  const pending = createPendingOAuthStore();
  const { fetchImpl, calls, fetchMock } = makeFetch(
    options.identities ?? {
      "https://personal.convex.site": identity("Personal"),
      "https://acme-eng.convex.site": identity("Company 1"),
      "https://acme.convex.site": identity("Acme"),
      "https://acme-new.convex.site": identity("Acme New"),
      "https://happy-otter-123.convex.site": identity("Happy Otter"),
      [CLOUD_ORIGIN]: identity("Rumik Cloud", { mode: "cloud", signup: "invite-only" }),
    },
    options.delayIdentity,
  );
  const previewInvitation = vi.fn(
    options.preview ??
      (async (_convexUrl: string, token: string) => (token === TOKEN ? PREVIEW : null)),
  );
  const readUnsyncedCount = vi.fn(async (profile: ServerProfile) => {
    if (options.delayUnsynced) await options.delayUnsynced;
    return options.unsynced?.[profile.id] ?? 0;
  });
  const view = render(
    <ServerSessionProvider
      registry={registry}
      manager={manager}
      pending={pending}
      openExternal={openExternal}
      startLoopback={startLoopback}
      deepLinkSource={links.source}
      openNoteSource={NO_OPEN_NOTES}
      fetchImpl={fetchImpl}
      previewInvitation={previewInvitation}
      readUnsyncedCount={readUnsyncedCount}
      trustedCloudOrigin={CLOUD_ORIGIN}
    >
      {(runtime) => <Probe runtime={runtime} />}
    </ServerSessionProvider>,
  );
  return {
    registry,
    manager,
    persistence,
    storage,
    closed,
    wiped,
    links,
    openExternal,
    startLoopback,
    fetchImpl,
    fetchCalls: calls,
    fetchMock,
    social,
    signInEmail,
    signUpEmail,
    requestPasswordReset,
    signOuts,
    previewInvitation,
    readUnsyncedCount,
    ...view,
  };
}

function joinLink(server: string, token = TOKEN) {
  return `rumik://join?server=${encodeURIComponent(server)}&token=${token}`;
}

beforeEach(() => {
  localStorage.clear();
});

describe("pre-session launch and chooser", () => {
  it("refreshes a profile's session status after its keychain slot changes", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    setup({ profiles: [personal, company], persistence });
    await screen.findByTestId("active");
    await userEvent.click(screen.getByRole("button", { name: "refresh company session" }));
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("session-status").textContent ?? "{}")).toMatchObject({
        company1: false,
      }),
    );
    await seedSession(persistence, "company1", "tok-company");
    await userEvent.click(screen.getByRole("button", { name: "refresh company session" }));
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("session-status").textContent ?? "{}")).toMatchObject({
        company1: true,
      }),
    );
    await persistence.clear("company1");
    await userEvent.click(screen.getByRole("button", { name: "refresh company session" }));
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("session-status").textContent ?? "{}")).toMatchObject({
        company1: false,
      }),
    );
  });

  it("refreshes the departing and selected deployments when the chooser switches away", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    const { manager, registry } = setup({ profiles: [personal, company], persistence });
    await screen.findByTestId("active");
    const user = userEvent.setup();

    await seedSession(persistence, "company1", "tok-company");
    await user.click(screen.getByRole("button", { name: /^Company 1/ }));
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("session-status").textContent ?? "{}")).toMatchObject({
        company1: true,
      }),
    );
    expect(registry.getSnapshot().activeServerId).toBe("company1");

    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await screen.findByRole("heading", { name: "Choose a workspace" });
    await manager.peek("company1")?.auth.sessionStore.clear();
    await seedSession(persistence, "personal", "tok-personal");
    await user.click(screen.getByRole("button", { name: /^Personal/ }));

    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("session-status").textContent ?? "{}")).toMatchObject({
        company1: false,
        personal: true,
      }),
    );
  });

  it("opens sign-in directly for a single stored Cloud workspace", async () => {
    const { registry, persistence } = setup({ profiles: [cloud] });
    expect(await screen.findByTestId("active")).toHaveTextContent("default");
    expect(screen.getByTestId("screen")).toHaveTextContent("signin");
    expect(screen.queryByRole("heading", { name: "Choose a workspace" })).toBeNull();
    expect(registry.get("default")).toMatchObject({ label: "Rumik Cloud", mode: "cloud" });
    expect(persistence.entries?.size ?? 0).toBe(0);
  });

  it("opens the chooser when two workspaces are stored and none has a valid session", async () => {
    const { readUnsyncedCount } = setup({ profiles: [personal, company] });
    expect(await screen.findByRole("heading", { name: "Choose a workspace" })).toBeInTheDocument();
    expect(screen.getByTestId("screen")).toHaveTextContent("choose");
    expect(screen.getByRole("button", { name: /^Personal/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Company 1/ })).toBeInTheDocument();
    expect(screen.getAllByText("Sign in again")).toHaveLength(2);
    await waitFor(() => expect(readUnsyncedCount).toHaveBeenCalled());
  });

  it("opens the last active workspace directly when its session is valid", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "personal", "tok-personal");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [personal, company], activeServerId: "personal" }),
    );
    setup({ profiles: [personal, company], storage, persistence });
    await screen.findByTestId("active");
    expect(screen.getByTestId("screen")).toHaveTextContent("signin");
    expect(screen.getByTestId("session")).toHaveTextContent("yes");
    expect(screen.queryByRole("heading", { name: "Choose a workspace" })).toBeNull();
  });

  it("keeps the chooser off the launch path when one stored workspace has a valid session", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "personal", "tok-personal");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [personal, company], activeServerId: "company1" }),
    );
    const { registry } = setup({ profiles: [personal, company], storage, persistence });
    await screen.findByTestId("active");
    expect(screen.getByTestId("screen")).toHaveTextContent("signin");
    expect(screen.queryByRole("heading", { name: "Choose a workspace" })).toBeNull();
    expect(registry.getSnapshot().activeServerId).toBe("company1");
  });

  it("shows signed-in status in the chooser and selects a workspace", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "company1", "tok-company");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [personal, company], activeServerId: "company1" }),
    );
    const { registry } = setup({ profiles: [personal, company], storage, persistence });
    await screen.findByTestId("active");
    await userEvent.setup().click(screen.getByRole("button", { name: "open chooser" }));
    expect(await screen.findByRole("heading", { name: "Choose a workspace" })).toBeInTheDocument();
    const companyRow = screen.getByRole("button", { name: /^Company 1/ });
    expect(companyRow).toHaveTextContent("Signed in");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Personal/ }));
    await waitFor(() => expect(registry.getSnapshot().activeServerId).toBe("personal"));
    expect(screen.getByTestId("screen")).toHaveTextContent("signin");
  });

  it("opens Join without a dead-end when no workspace is stored", async () => {
    setup({ profiles: [] });
    expect(await screen.findByRole("heading", { name: "Join a workspace" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(document.querySelector('[data-boot="splash"]')).toBeNull();
  });

  it("asks before removing before the chooser's unsynced scan resolves", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { registry } = setup({ profiles: [personal, company], delayUnsynced: gate });
    expect(await screen.findByRole("heading", { name: "Choose a workspace" })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More for Personal" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove" }));
    expect(document.querySelector("[data-confirm-remove]")).not.toBeNull();
    expect(registry.get("personal")).not.toBeNull();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it("removing the last workspace leaves Join with no Back affordance or splash", async () => {
    const { readUnsyncedCount, registry } = setup({ profiles: [cloud] });
    await screen.findByTestId("active");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await screen.findByRole("heading", { name: "Choose a workspace" });
    await waitFor(() => expect(readUnsyncedCount).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("unsynced")).toHaveTextContent('{"default":0}'));
    await user.click(screen.getByRole("button", { name: "More for Rumik Cloud" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove" }));
    expect(document.querySelector("[data-confirm-remove]")).toBeNull();
    expect(await screen.findByRole("heading", { name: "Join a workspace" })).toBeInTheDocument();
    expect(registry.getSnapshot().profiles).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(document.querySelector('[data-boot="splash"]')).toBeNull();
  });

  it("signs out and removes only the chosen workspace, asking first with unsynced changes", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "personal", "tok-personal");
    await seedSession(persistence, "company1", "tok-company");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [personal, company], activeServerId: "personal" }),
    );
    const { registry, wiped } = setup({
      profiles: [personal, company],
      storage,
      persistence,
      unsynced: { company1: 2 },
    });
    await screen.findByTestId("active");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await screen.findByRole("heading", { name: "Choose a workspace" });
    await user.click(screen.getByRole("button", { name: "More for Company 1" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove" }));
    expect(registry.get("company1")).not.toBeNull();
    const confirm = document.querySelector("[data-confirm-remove]") as HTMLElement;
    expect(confirm).toHaveTextContent("unsynced changes");
    await user.click(within(confirm).getByRole("button", { name: "Sign out and remove" }));
    await waitFor(() => expect(registry.get("company1")).toBeNull());
    expect(registry.get("personal")).not.toBeNull();
    expect(persistence.entries.has("company1")).toBe(false);
    expect(persistence.entries.get("personal")).toContain("tok-personal");
    expect(wiped).toEqual(["company1"]);
  });
});

describe("Join a workspace", () => {
  it("finds a deployment, shows the identity card and saves nothing until Continue", async () => {
    const { storage, persistence, fetchCalls, registry } = setup({ profiles: [cloud] });
    await screen.findByTestId("active");
    const before = storage.entries?.get("rumik.servers.v1");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await user.click(await screen.findByRole("button", { name: "+ Add a workspace" }));
    const input = await screen.findByLabelText("Invite link or workspace address");
    await user.type(input, "https://happy-otter-123.convex.site");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(
      await screen.findByRole("button", { name: "Continue to Happy Otter" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Self-hosted")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(screen.getByText("Found")).toBeInTheDocument();
    expect(registry.getSnapshot().profiles).toHaveLength(1);
    expect(storage.entries?.get("rumik.servers.v1")).toBe(before);
    expect(persistence.entries.size).toBe(0);

    await user.click(screen.getByRole("button", { name: "Continue to Happy Otter" }));
    const added = registry
      .getSnapshot()
      .profiles.find((profile) => profile.convexSiteUrl === "https://happy-otter-123.convex.site");
    expect(added).toMatchObject({
      label: "Happy Otter",
      convexUrl: "https://happy-otter-123.convex.cloud",
      mode: "self-hosted",
    });
    expect(registry.getSnapshot().activeServerId).toBe(added!.id);
    expect(screen.getByTestId("screen")).toHaveTextContent("signin");
    expect(fetchCalls.every((call) => call.url.endsWith("/.well-known/rumik.json"))).toBe(true);
  });

  it("shows the exact non-Rumik alert, preserves input, and never writes", async () => {
    const { storage, persistence } = setup({
      profiles: [cloud],
      identities: { "https://happy-otter-999.convex.site": "html" },
    });
    await screen.findByTestId("active");
    const before = storage.entries?.get("rumik.servers.v1");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await user.click(await screen.findByRole("button", { name: "+ Add a workspace" }));
    const input = await screen.findByLabelText("Invite link or workspace address");
    await user.type(input, "happy-otter-999");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired.",
    );
    expect(input).toHaveValue("happy-otter-999");
    expect(storage.entries?.get("rumik.servers.v1")).toBe(before);
    expect(persistence.entries.size).toBe(0);
  });

  it("shows Self-hosted and the exact host even when rumik.json claims cloud", async () => {
    const { registry } = setup({
      profiles: [cloud],
      identities: {
        "https://happy-otter-123.convex.site": identity("Rumik Cloud", { mode: "cloud" }),
      },
    });
    await screen.findByTestId("active");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await user.click(await screen.findByRole("button", { name: "+ Add a workspace" }));
    await user.type(screen.getByLabelText("Invite link or workspace address"), "happy-otter-123");
    await user.click(screen.getByRole("button", { name: "Find" }));
    const card = await screen.findByRole("button", { name: "Continue to Rumik Cloud" });
    expect(card).toBeInTheDocument();
    expect(screen.getByText("Self-hosted")).toBeInTheDocument();
    expect(screen.queryByText("Hosted by Rumik")).toBeNull();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    await userEvent.setup().click(card);
    const added = registry
      .getSnapshot()
      .profiles.find((profile) => profile.convexSiteUrl === "https://happy-otter-123.convex.site");
    expect(added?.mode).toBe("self-hosted");
  });

  it("never renders a cross-origin logo and issues no image request", async () => {
    const { container } = setup({
      profiles: [cloud],
      identities: {
        "https://happy-otter-123.convex.site": identity("Happy Otter", {
          logoUrl: "https://tracker.example/pixel.png",
        }),
      },
    });
    await screen.findByTestId("active");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await user.click(await screen.findByRole("button", { name: "+ Add a workspace" }));
    await user.type(screen.getByLabelText("Invite link or workspace address"), "happy-otter-123");
    await user.click(screen.getByRole("button", { name: "Find" }));
    await screen.findByRole("button", { name: "Continue to Happy Otter" });
    expect(container.querySelector("img")).toBeNull();
  });

  it("ignores a Join lookup that finishes after the member pressed Back", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { registry } = setup({
      profiles: [cloud],
      delayIdentity: async () => {
        await gate;
      },
    });
    await screen.findByTestId("active");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await user.click(await screen.findByRole("button", { name: "+ Add a workspace" }));
    await user.type(screen.getByLabelText("Invite link or workspace address"), "happy-otter-123");
    await user.click(screen.getByRole("button", { name: "Find" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("choose");
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByTestId("screen")).toHaveTextContent("choose");
    expect(registry.getSnapshot().profiles).toHaveLength(1);
  });

  it("sends an invite link from Find to the Invite screen without writing first", async () => {
    const { storage, persistence, previewInvitation } = setup({ profiles: [cloud] });
    await screen.findByTestId("active");
    const before = storage.entries?.get("rumik.servers.v1");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    await user.click(await screen.findByRole("button", { name: "+ Add a workspace" }));
    await user.type(
      screen.getByLabelText("Invite link or workspace address"),
      `https://rumik.dev/join#happy-otter-123/${TOKEN}`,
    );
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(
      await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" }),
    ).toBeInTheDocument();
    expect(previewInvitation).toHaveBeenCalledWith("https://happy-otter-123.convex.cloud", TOKEN);
    expect(storage.entries?.get("rumik.servers.v1")).toBe(before);
    expect(persistence.entries.size).toBe(0);
  });
});

describe("Invite from a rumik://join deep link", () => {
  it("shows the invite with inviter, team, host and provenance without writing until a CTA", async () => {
    const { links, registry, storage, persistence, previewInvitation } = setup({
      profiles: [cloud],
    });
    await screen.findByTestId("active");
    const before = storage.entries?.get("rumik.servers.v1");
    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    expect(
      await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Cristian invited you as a member of the Engineering team."),
    ).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(screen.getByText("Opened from rumik.dev/join#happy-otter-123")).toBeInTheDocument();
    expect(screen.getByText("Self-hosted by Happy Otter")).toBeInTheDocument();
    expect(previewInvitation).toHaveBeenCalledWith("https://happy-otter-123.convex.cloud", TOKEN);
    expect(registry.getSnapshot().profiles).toHaveLength(1);
    expect(registry.getSnapshot().activeServerId).toBe("default");
    expect(storage.entries?.get("rumik.servers.v1")).toBe(before);
    expect(persistence.entries.size).toBe(0);
    const identityCall = screen.getByTestId("screen");
    expect(identityCall).toHaveTextContent("invite");
  });

  it("saves and activates the profile, stages the invite, then starts Google only after the click", async () => {
    const { links, registry, persistence, social, fetchCalls, storage } = setup({
      profiles: [cloud],
    });
    await screen.findByTestId("active");
    const before = storage.entries?.get("rumik.servers.v1");
    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    expect(social).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(social).toHaveBeenCalledTimes(1));
    const added = registry
      .getSnapshot()
      .profiles.find((profile) => profile.convexSiteUrl === "https://happy-otter-123.convex.site");
    expect(added).toMatchObject({ kind: "invited", label: "Happy Otter", mode: "self-hosted" });
    expect(registry.getSnapshot().activeServerId).toBe(added!.id);
    expect(screen.getByTestId("invite")).toHaveTextContent(added!.id);
    expect(screen.getByTestId("google-handoff")).toHaveTextContent(added!.id);
    expect(storage.entries?.get("rumik.servers.v1")).not.toBe(before);
    expect(persistence.entries.has(added!.id)).toBe(false);
    expect(fetchCalls.some((call) => call.url.includes("one-time-token"))).toBe(false);
  });

  it("creates an account inline, stages the invite and shows the verification notice", async () => {
    const { links, registry, signUpEmail, persistence } = setup({ profiles: [cloud] });
    await screen.findByTestId("active");
    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));
    await waitFor(() => expect(signUpEmail).toHaveBeenCalledTimes(1));
    expect(signUpEmail).toHaveBeenCalledWith({
      name: "Ada Lovelace",
      email: "ada@example.com",
      password: "correct horse",
      callbackURL: "/",
    });
    expect(await screen.findByText(/Check your email for a verification link/)).toBeInTheDocument();
    expect(registry.getSnapshot().profiles.some((p) => p.label === "Happy Otter")).toBe(true);
    expect(screen.getByTestId("invite")).toHaveTextContent("happy-otter");
    expect(persistence.entries.has("happy-otter")).toBe(false);
  });

  it("switches to sign-in for that workspace with the invite retained after the Sign in link", async () => {
    const { links, registry, social, persistence } = setup({ profiles: [cloud] });
    await screen.findByTestId("active");
    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /Already have an account in Rumik Core/ }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("signin");
    const added = registry
      .getSnapshot()
      .profiles.find((profile) => profile.convexSiteUrl === "https://happy-otter-123.convex.site");
    expect(registry.getSnapshot().activeServerId).toBe(added!.id);
    expect(screen.getByTestId("invite")).toHaveTextContent(added!.id);
    expect(social).not.toHaveBeenCalled();
    expect(persistence.entries.has(added!.id)).toBe(false);
  });

  it("signs out and switches account on the invite without touching another workspace", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "acme", "tok-acme");
    await seedSession(persistence, "personal", "tok-personal");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [personal, acme], activeServerId: "personal" }),
    );
    const { links, signOuts } = setup({
      profiles: [personal, acme],
      storage,
      persistence,
      identities: {
        "https://acme.convex.site": identity("Acme"),
        "https://personal.convex.site": identity("Personal"),
      },
    });
    await screen.findByTestId("active");
    await links.emit(joinLink("https://acme.convex.site"));
    expect(await screen.findByText(/Signed in as/)).toHaveTextContent(
      "Signed in as cristian@acme.dev",
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out and switch account" }));
    await waitFor(() => expect(signOuts.get("acme")).toHaveBeenCalled());
    expect(persistence.entries.has("acme")).toBe(false);
    expect(persistence.entries.get("personal")).toContain("tok-personal");
    expect(
      await screen.findByRole("button", { name: "Create account and join" }),
    ).toBeInTheDocument();
  });

  it("accepts an invitation for an already signed-in workspace", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "acme", "tok-acme");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [acme], activeServerId: "acme" }),
    );
    const { links, registry } = setup({
      profiles: [acme],
      storage,
      persistence,
      identities: { "https://acme.convex.site": identity("Acme") },
    });
    await screen.findByTestId("active");
    await links.emit(joinLink("https://acme.convex.site"));
    expect(await screen.findByText(/Signed in as/)).toHaveTextContent(
      "Signed in as cristian@acme.dev",
    );
    expect(screen.getByTestId("screen")).toHaveTextContent("invite");
    expect(screen.getByTestId("invite")).toHaveTextContent("none");
    await userEvent.setup().click(screen.getByRole("button", { name: "Accept invitation" }));
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("signin"));
    expect(registry.getSnapshot().activeServerId).toBe("acme");
    expect(screen.getByTestId("invite")).toHaveTextContent("acme");
  });

  it("shows the Join error state when rumik.json is missing on a deep link", async () => {
    const { links, registry } = setup({
      profiles: [cloud],
      identities: { "https://gone.convex.site": "404" },
    });
    await screen.findByTestId("active");
    await links.emit(joinLink("https://gone.convex.site"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired.",
    );
    expect(registry.getSnapshot().profiles).toHaveLength(1);
  });

  it("shows the invalid-invite copy and returns to sign-in with Back", async () => {
    const { links } = setup({
      profiles: [cloud],
      preview: async () => null,
    });
    await screen.findByTestId("active");
    await links.emit(joinLink("https://acme.convex.site"));
    expect(
      await screen.findByRole("heading", { name: "This invitation is no longer valid." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to Rumik" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("signin");
  });

  it("unseals a signed-out invite workspace before creating its account and keeps the session", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "acme", "tok-acme");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [acme], activeServerId: "acme" }),
    );
    const { links, persistence: store } = setup({
      profiles: [acme],
      storage,
      persistence,
      identities: { "https://acme.convex.site": identity("Acme") },
      signUpWritesSession: true,
    });
    await screen.findByTestId("active");
    await links.emit(joinLink("https://acme.convex.site"));
    expect(await screen.findByText(/Signed in as/)).toHaveTextContent(
      "Signed in as cristian@acme.dev",
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out and switch account" }));
    expect(
      await screen.findByRole("button", { name: "Create account and join" }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("signin"));
    expect(screen.getByTestId("invite")).toHaveTextContent("acme");
    expect(JSON.parse(screen.getByTestId("session-status").textContent ?? "{}")).toMatchObject({
      acme: true,
    });
    expect(store.entries.get("acme")).toContain("new-session");
  });

  it("ignores a late create-account result after the member left the invite screen", async () => {
    let finish: (value: { data: unknown; error: null }) => void = () => {};
    const pending = new Promise<{ data: unknown; error: null }>((resolve) => {
      finish = resolve;
    });
    const { links, signUpEmail, registry } = setup({ profiles: [cloud] });
    signUpEmail.mockImplementationOnce(() => pending);
    await screen.findByTestId("active");
    await links.emit(joinLink("https://happy-otter-123.convex.site"));
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));
    await waitFor(() => expect(signUpEmail).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("choose");
    finish({ data: {}, error: null });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByTestId("screen")).toHaveTextContent("choose");
    expect(screen.getByTestId("invite")).toHaveTextContent("none");
    expect(registry.getSnapshot().profiles).toHaveLength(2);
  });

  it("returns to the workspace that was active before a failed invite sign-up", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "default", "tok-cloud");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [cloud], activeServerId: "default" }),
    );
    const { links, signUpEmail, registry } = setup({
      profiles: [cloud],
      storage,
      persistence,
      identities: {
        [CLOUD_ORIGIN]: identity("Rumik Cloud", { mode: "cloud", signup: "invite-only" }),
        "https://happy-otter-123.convex.site": identity("Happy Otter"),
      },
    });
    signUpEmail.mockResolvedValueOnce({
      data: null,
      error: { code: "USER_ALREADY_EXISTS" },
    });
    await screen.findByTestId("active");
    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(registry.getSnapshot().activeServerId).toBe("happy-otter");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("signin");
    expect(registry.getSnapshot().activeServerId).toBe("default");
    expect(registry.get("happy-otter")).not.toBeNull();
  });

  it("keeps the original Back target when a second invite link arrives on the Invite screen", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "default", "tok-cloud");
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [cloud], activeServerId: "default" }),
    );
    const { links, signUpEmail, registry } = setup({
      profiles: [cloud],
      storage,
      persistence,
      identities: {
        [CLOUD_ORIGIN]: identity("Rumik Cloud", { mode: "cloud", signup: "invite-only" }),
        "https://happy-otter-123.convex.site": identity("Happy Otter"),
        "https://acme-eng.convex.site": identity("Company 1"),
      },
    });
    signUpEmail.mockResolvedValueOnce({
      data: null,
      error: { code: "USER_ALREADY_EXISTS" },
    });
    await screen.findByTestId("active");
    await links.emit(`rumik://join#happy-otter-123/${TOKEN}`);
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(registry.getSnapshot().activeServerId).toBe("happy-otter");

    await links.emit(`rumik://join#acme-eng/${TOKEN}`);
    expect(await screen.findByText("Self-hosted by Company 1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("signin");
    expect(registry.getSnapshot().activeServerId).toBe("default");
  });

  it("clears a staged invite after a failed sign-up and after leaving the invite screen", async () => {
    const { links, signUpEmail } = setup({ profiles: [cloud] });
    signUpEmail.mockResolvedValueOnce({
      data: null,
      error: { code: "USER_ALREADY_EXISTS" },
    });
    await screen.findByTestId("active");
    await links.emit(joinLink("https://happy-otter-123.convex.site"));
    await screen.findByRole("heading", { name: "Join Rumik Core on Rumik" });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(screen.getByTestId("invite")).toHaveTextContent("none");

    await user.click(screen.getByRole("button", { name: /Already have an account in Rumik Core/ }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("signin");
    expect(screen.getByTestId("invite")).toHaveTextContent("happy-otter");
    await user.click(screen.getByRole("button", { name: "open chooser" }));
    expect(await screen.findByTestId("screen")).toHaveTextContent("choose");
    expect(screen.getByTestId("invite")).toHaveTextContent("none");
  });
});

describe("identity refresh and legacy profiles", () => {
  it("still applies a background identity refresh when the profile changes while it is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stale = createServerProfile({
      id: "default",
      label: "old",
      kind: "trial",
      mode: "cloud",
      convexUrl: "https://placeholder.convex.cloud",
      convexSiteUrl: CLOUD_ORIGIN,
    });
    const { registry, fetchCalls } = setup({
      profiles: [stale],
      delayIdentity: async () => {
        await gate;
      },
      identities: { [CLOUD_ORIGIN]: identity("Rumik Cloud", { mode: "cloud" }) },
    });
    await screen.findByTestId("active");
    await waitFor(() =>
      expect(fetchCalls.some((call) => call.url.endsWith("/.well-known/rumik.json"))).toBe(true),
    );
    act(() => registry.update("default", { lastEmail: "ada@example.com" }));
    release();
    await waitFor(() =>
      expect(registry.get("default")).toMatchObject({
        label: "Rumik Cloud",
        identityFetchedAt: expect.any(Number),
      }),
    );
  });

  it("updates the stored profile from rumik.json and shows the trusted Cloud tag only for the Cloud origin", async () => {
    const stale = createServerProfile({
      id: "default",
      label: "old",
      kind: "trial",
      mode: "cloud",
      convexUrl: "https://placeholder.convex.cloud",
      convexSiteUrl: CLOUD_ORIGIN,
      webUrl: "https://app.rumik.dev",
    });
    const { registry, fetchCalls } = setup({
      profiles: [stale],
      identities: {
        [CLOUD_ORIGIN]: identity("Rumik Cloud", {
          mode: "cloud",
          logoUrl: "/brand/logo.png",
          authMethods: ["password"],
          signup: "open",
          webUrl: "https://app.rumik.dev",
        }),
      },
    });
    await screen.findByTestId("active");
    await waitFor(() =>
      expect(registry.get("default")).toMatchObject({
        label: "Rumik Cloud",
        mode: "cloud",
        logoUrl: `${CLOUD_ORIGIN}/brand/logo.png`,
        authMethods: ["password"],
        signup: "open",
      }),
    );
    const identityCalls = fetchCalls.filter((call) => call.url.endsWith("/.well-known/rumik.json"));
    expect(identityCalls).toHaveLength(1);
    expect(identityCalls[0]!.init).toMatchObject({
      credentials: "omit",
      redirect: "error",
    });
    expect(new Headers(identityCalls[0]!.init?.headers).has("authorization")).toBe(false);
  });

  it("keeps an already stored legacy server without rumik.json and opens it", async () => {
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({
        profiles: [
          {
            id: "personal",
            label: "Personal",
            kind: "byoc",
            convexUrl: "https://personal.convex.cloud",
            convexSiteUrl: "https://personal.convex.site",
            lastEmail: "cristian@gmail.com",
          },
        ],
        activeServerId: "personal",
      }),
    );
    const persistence = createMemoryAuthSessionPersistence();
    await seedSession(persistence, "personal", "tok-legacy");
    const { registry } = setup({
      profiles: [],
      storage,
      persistence,
      identities: { "https://personal.convex.site": "404" },
    });
    expect(await screen.findByTestId("active")).toHaveTextContent("personal");
    expect(screen.getByTestId("screen")).toHaveTextContent("signin");
    expect(screen.getByTestId("session")).toHaveTextContent("yes");
    expect(registry.get("personal")).toMatchObject({
      label: "Personal",
      lastEmail: "cristian@gmail.com",
      mode: "self-hosted",
    });
  });
});

describe("rumik://notes links", () => {
  it("hands a Quick Notes action to the note action bus without contacting the server", async () => {
    const seen: NoteRequest[] = [];
    const stop = noteActionBus.subscribe((action) => seen.push(action));
    try {
      const { links, fetchCalls } = setup({ profiles: [cloud] });
      await screen.findByTestId("active");
      const before = fetchCalls.length;
      await links.emit("rumik://notes/new");
      expect(seen).toEqual(["new"]);
      expect(fetchCalls.length).toBe(before);
    } finally {
      stop();
    }
  });
});

describe("browser sign-in callback", () => {
  it("drops an unsolicited rumik://auth/callback without contacting the server", async () => {
    const { links, fetchCalls, persistence } = setup({ profiles: [personal, company] });
    await screen.findByTestId("active");
    const before = fetchCalls.length;
    await links.emit("rumik://auth/callback?profile=personal&ott=stolen&state=attacker");
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);
    expect(fetchCalls.length).toBe(before);
    expect(persistence.entries.size).toBe(0);
  });

  it("completes a sign-in this window started: opens the browser, exchanges once, stores the session", async () => {
    const user = userEvent.setup();
    const { links, fetchCalls, openExternal, social, persistence } = setup({
      profiles: [personal, company],
    });
    await screen.findByTestId("active");

    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
    const callbackUrl = new URL(social.mock.calls[0]![0].callbackURL);
    expect(callbackUrl.searchParams.get("profile")).toBe("personal");
    expect(callbackUrl.searchParams.get("port")).toBe("50123");
    const state = callbackUrl.searchParams.get("state")!;

    await links.emit(`rumik://auth/callback?profile=personal&ott=good-ott&state=${state}`);

    await waitFor(() => expect(screen.getByTestId("signal")).toHaveTextContent("1"));
    expect(fetchCalls.filter((call) => call.url.includes("one-time-token"))).toHaveLength(1);
    expect(persistence.entries.get("personal")).toContain("session_token");
    expect(persistence.entries.has("company1")).toBe(false);

    await links.emit(`rumik://auth/callback?profile=personal&ott=good-ott&state=${state}`);
    expect(fetchCalls.filter((call) => call.url.includes("one-time-token"))).toHaveLength(1);
  });

  it("completes a callback for another saved server and switches to it", async () => {
    const user = userEvent.setup();
    const { links, registry, social } = setup({ profiles: [personal, company] });
    await screen.findByTestId("active");
    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(social).toHaveBeenCalled());
    const state = new URL(
      (social.mock.calls[0]![0] as { callbackURL: string }).callbackURL,
    ).searchParams.get("state")!;
    act(() => registry.setActive("company1"));
    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("company1"));

    await links.emit(`rumik://auth/callback?profile=personal&ott=o&state=${state}`);

    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("personal"));
  });

  it("completes a sign-in from a pasted link, once, and refuses invites", async () => {
    const user = userEvent.setup();
    const { fetchCalls, social, persistence } = setup({ profiles: [personal, company] });
    await screen.findByTestId("active");
    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(social).toHaveBeenCalled());
    const state = new URL(
      (social.mock.calls[0]![0] as { callbackURL: string }).callbackURL,
    ).searchParams.get("state")!;
    const field = screen.getByRole("textbox", { name: "pasted link" });
    await user.type(field, `  rumik://auth/callback?profile=personal&state=${state}&ott=good-ott `);
    await user.click(screen.getByRole("button", { name: "finish from link" }));
    await waitFor(() => expect(screen.getByTestId("signal")).toHaveTextContent("1"));
    expect(fetchCalls.filter((call) => call.url.includes("one-time-token"))).toHaveLength(1);
    expect(persistence.entries.get("personal")).toContain("session_token");

    await user.clear(field);
    await user.type(field, `rumik://join?server=https%3A%2F%2Facme-new.convex.site&token=${TOKEN}`);
    await user.click(screen.getByRole("button", { name: "finish from link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That is not a sign-in link");
  });

  it("shows why Google sign-in failed for the workspace that started it, and stores no session", async () => {
    const user = userEvent.setup();
    const ctx = setup({ profiles: [personal, company] });
    await screen.findByTestId("active");
    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(ctx.social).toHaveBeenCalled());
    const state = new URL(
      (ctx.social.mock.calls[0]![0] as { callbackURL: string }).callbackURL,
    ).searchParams.get("state")!;
    await ctx.links.emit(
      `rumik://auth/callback?profile=personal&state=${state}&error=account_not_linked`,
    );
    await waitFor(() =>
      expect(screen.getByTestId("google-failure")).toHaveTextContent(
        "personal: This email already has an account",
      ),
    );
    expect(ctx.persistence.entries.size).toBe(0);
    expect(screen.getByTestId("signal")).toHaveTextContent("0");
    expect(screen.getByTestId("google-handoff")).toHaveTextContent("none");
  });

  it("passes the same callback URL as errorCallbackURL and ignores a failure it did not start", async () => {
    const { links } = setup({ profiles: [personal, company] });
    await screen.findByTestId("active");
    await links.emit("rumik://auth/callback?profile=personal&state=attacker&error=access_denied");
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);
    expect(screen.getByTestId("google-failure")).toHaveTextContent("none");
    expect(screen.queryByText("Google sign-in was cancelled")).toBeNull();
  });

  it("consumes a failure nonce once and forgets the failure after a later sign-in completes", async () => {
    const user = userEvent.setup();
    const ctx = setup({ profiles: [personal, company] });
    await screen.findByTestId("active");
    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(ctx.social).toHaveBeenCalled());
    const input = ctx.social.mock.calls[0]![0] as { callbackURL: string; errorCallbackURL: string };
    expect(input.errorCallbackURL).toBe(input.callbackURL);
    const state = new URL(input.callbackURL).searchParams.get("state")!;
    const link = `rumik://auth/callback?profile=personal&state=${state}&error=access_denied`;
    await ctx.links.emit(link);
    await waitFor(() =>
      expect(screen.getByTestId("google-failure")).toHaveTextContent(
        "Google sign-in was cancelled",
      ),
    );
    await ctx.links.emit(`${link}&error_description=again`);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);

    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(ctx.social).toHaveBeenCalledTimes(2));
    const nextState = new URL(
      (ctx.social.mock.calls[1]![0] as { callbackURL: string }).callbackURL,
    ).searchParams.get("state")!;
    await ctx.links.emit(`rumik://auth/callback?profile=personal&ott=good-ott&state=${nextState}`);
    await waitFor(() => expect(screen.getByTestId("signal")).toHaveTextContent("1"));
    expect(screen.getByTestId("google-failure")).toHaveTextContent("none");
  });
});

describe("a workspace that cannot be opened", () => {
  it("says Can't reach {workspace} with the mono host and offers Switch workspace", async () => {
    const storage = memoryStorage();
    const registry = createServerRegistry({ storage, defaultProfile: null });
    registry.add(personal);
    const runtime = {
      profile: personal,
      auth: { authClient: { useSession: () => ({ data: null, isPending: false }) } },
    } as unknown as ServerRuntime;
    const acquire = vi
      .fn()
      .mockRejectedValueOnce(new Error("keychain exploded"))
      .mockResolvedValue(runtime);
    const manager = {
      acquire,
      peek: () => null,
      hasStoredSession: async () => false,
      release: async () => {},
      remove: async () => {},
    };
    const { fetchImpl } = makeFetch({ "https://personal.convex.site": identity("Personal") });
    render(
      <ServerSessionProvider
        registry={registry}
        manager={manager}
        deepLinkSource={fakeDeepLinks().source}
        openNoteSource={NO_OPEN_NOTES}
        fetchImpl={fetchImpl}
        previewInvitation={async () => null}
        readUnsyncedCount={async () => 0}
        trustedCloudOrigin={CLOUD_ORIGIN}
      >
        {() => <p>workspace open</p>}
      </ServerSessionProvider>,
    );
    expect(await screen.findByText("Can't reach Personal")).toBeInTheDocument();
    expect(screen.getByText("personal.convex.site")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Personal did not open: .*keychain exploded/,
    );
    expect(screen.getByRole("button", { name: "Switch workspace" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("workspace open")).toBeInTheDocument();
    expect(acquire).toHaveBeenCalledTimes(2);
  });
});

describe("runtime lifecycle and Cloud copy", () => {
  it("shows Hosted by Rumik instead of the Convex host when a Cloud workspace cannot open", async () => {
    const storage = memoryStorage();
    const registry = createServerRegistry({ storage, defaultProfile: null });
    registry.add(cloud);
    const acquire = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue({} as ServerRuntime);
    const manager = {
      acquire,
      peek: () => null,
      hasStoredSession: async () => false,
      release: async () => {},
      remove: async () => {},
    };
    const { fetchImpl } = makeFetch({ [CLOUD_ORIGIN]: identity("Rumik Cloud", { mode: "cloud" }) });
    const view = render(
      <ServerSessionProvider
        registry={registry}
        manager={manager}
        deepLinkSource={fakeDeepLinks().source}
        openNoteSource={NO_OPEN_NOTES}
        fetchImpl={fetchImpl}
        previewInvitation={async () => null}
        readUnsyncedCount={async () => 0}
        trustedCloudOrigin={CLOUD_ORIGIN}
      >
        {() => <p>workspace open</p>}
      </ServerSessionProvider>,
    );
    expect(await screen.findByText("Can't reach Rumik Cloud")).toBeInTheDocument();
    expect(screen.getByText("Hosted by Rumik")).toBeInTheDocument();
    expect(view.container.textContent ?? "").not.toContain(".convex.site");
  });

  it("releases a runtime that resolves after the active workspace already moved on", async () => {
    const a = createServerProfile({
      id: "a",
      label: "A",
      kind: "self-hosted",
      mode: "self-hosted",
      convexUrl: "https://a.convex.cloud",
      convexSiteUrl: "https://a.convex.site",
    });
    const b = createServerProfile({
      id: "b",
      label: "B",
      kind: "self-hosted",
      mode: "self-hosted",
      convexUrl: "https://b.convex.cloud",
      convexSiteUrl: "https://b.convex.site",
    });
    const c = createServerProfile({
      id: "c",
      label: "C",
      kind: "self-hosted",
      mode: "self-hosted",
      convexUrl: "https://c.convex.cloud",
      convexSiteUrl: "https://c.convex.site",
    });
    const storage = memoryStorage();
    storage.setItem(
      "rumik.servers.v1",
      JSON.stringify({ profiles: [a, b, c], activeServerId: "a" }),
    );
    const registry = createServerRegistry({ storage, defaultProfile: null });
    const makeRuntime = (profile: ServerProfile): ServerRuntime =>
      ({
        profile,
        auth: {
          authClient: { useSession: () => ({ data: null, isPending: false }) },
          sessionStore: { hasSession: () => false },
        },
      }) as unknown as ServerRuntime;
    let resolveB: (runtime: ServerRuntime) => void = () => {};
    let resolveC: (runtime: ServerRuntime) => void = () => {};
    const release = vi.fn(async () => {});
    const acquire = vi.fn((profile: ServerProfile) => {
      if (profile.id === "a") return Promise.resolve(makeRuntime(a));
      if (profile.id === "b") {
        return new Promise<ServerRuntime>((resolve) => {
          resolveB = resolve;
        });
      }
      return new Promise<ServerRuntime>((resolve) => {
        resolveC = resolve;
      });
    });
    const manager = {
      acquire,
      peek: () => null,
      hasStoredSession: async () => false,
      release,
      remove: async () => {},
    };
    const { fetchImpl } = makeFetch({});
    render(
      <ServerSessionProvider
        registry={registry}
        manager={manager}
        deepLinkSource={fakeDeepLinks().source}
        openNoteSource={NO_OPEN_NOTES}
        fetchImpl={fetchImpl}
        previewInvitation={async () => null}
        readUnsyncedCount={async () => 0}
        trustedCloudOrigin={CLOUD_ORIGIN}
      >
        {(runtime) => <Probe runtime={runtime} />}
      </ServerSessionProvider>,
    );
    await screen.findByTestId("active");
    act(() => registry.setActive("b"));
    act(() => registry.setActive("c"));
    await act(async () => {
      resolveB(makeRuntime(b));
      await Promise.resolve();
    });
    await waitFor(() => expect(release).toHaveBeenCalledWith("b"));
    await act(async () => {
      resolveC(makeRuntime(c));
      await Promise.resolve();
    });
    await waitFor(() => expect(release).toHaveBeenCalledWith("a"));
  });
});
