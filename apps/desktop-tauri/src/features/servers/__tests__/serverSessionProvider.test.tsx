import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConvexReactClient } from "convex/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAuthSessionStore,
  createMemoryAuthSessionPersistence,
} from "@/lib/auth-session-store";
import type { ServerAuthClient } from "@/lib/auth-client";
import { createPendingOAuthStore } from "@/lib/deep-link";
import { createServerProfile, type ServerProfile } from "@/lib/server-profile";
import { createServerRegistry } from "@/lib/server-registry";
import { createServerRuntimeManager } from "@/lib/server-runtime";
import { ServerSessionProvider } from "../server-session-provider";
import { ServerSwitcherButton } from "../server-switcher";
import { useServers } from "../servers-context";
import type { DeepLinkSource } from "../use-deep-links";
import { noteActionBus } from "@/features/notes/note-action-bus";

const personal = createServerProfile({
  id: "personal",
  label: "Personal",
  kind: "byoc",
  convexUrl: "https://personal.convex.cloud",
  convexSiteUrl: "https://personal.convex.site",
  lastEmail: "cristian@gmail.com",
});
const company = createServerProfile({
  id: "company1",
  label: "Company 1",
  kind: "invited",
  convexUrl: "https://acme-eng.convex.cloud",
  convexSiteUrl: "https://acme-eng.convex.site",
  lastEmail: "cristian@company1.com",
});

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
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

/** Stands in for the sign-in screen's pasted-link field. */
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

/** The pieces `ServerSessionProvider` shows for the active server. */
function Probe() {
  const servers = useServers();
  return (
    <>
      <p data-testid="active">{servers?.activeServerId}</p>
      <p data-testid="signal">{servers?.signInSignal}</p>
      <p data-testid="google-failure">
        {servers?.googleFailure
          ? `${servers.googleFailure.profileId}: ${servers.googleFailure.title}`
          : "none"}
      </p>
      <p data-testid="invite">
        {servers?.pendingInvite ? servers.pendingInvite.profileId : "none"}
      </p>
      <ServerSwitcherButton />
      <button type="button" onClick={() => void servers?.startGoogleSignIn()}>
        start google
      </button>
      <PasteProbe />
    </>
  );
}

function setup(profiles: ServerProfile[] = [personal, company]) {
  const registry = createServerRegistry({ storage: memoryStorage(), defaultProfile: null });
  for (const profile of profiles) registry.add(profile);
  const persistence = createMemoryAuthSessionPersistence();
  const closed: string[] = [];
  const social = vi.fn(async (_input: { callbackURL: string }) => ({
    data: { url: "https://accounts.google.com/o/oauth2/v2/auth" },
    error: null,
  }));
  const manager = createServerRuntimeManager({
    registry,
    persistence,
    createConvexClient: (url) =>
      ({ close: async () => void closed.push(url) }) as unknown as ConvexReactClient,
    wipeReplica: async () => {},
    createAuth: (profile) => {
      const sessionStore = createAuthSessionStore(profile.id, { persistence });
      return {
        profileId: profile.id,
        convexSiteUrl: profile.convexSiteUrl,
        storagePrefix: sessionStore.storagePrefix,
        sessionStore,
        authClient: {
          useSession: () => ({ data: null, isPending: false }),
          signIn: { social },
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
  const fetchImpl = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response("{}", {
        status: 200,
        headers: { "set-better-auth-cookie": "better-auth.session_token=tok; Max-Age=3600" },
      }),
  );
  const view = render(
    <ServerSessionProvider
      registry={registry}
      manager={manager}
      pending={pending}
      openExternal={openExternal}
      startLoopback={startLoopback}
      deepLinkSource={links.source}
      fetchImpl={fetchImpl as unknown as typeof fetch}
    >
      {() => <Probe />}
    </ServerSessionProvider>,
  );
  return {
    registry,
    manager,
    persistence,
    closed,
    links,
    openExternal,
    fetchImpl,
    social,
    ...view,
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("Host-Trust gate for rumik://join", () => {
  const joinLink = (server: string) =>
    `rumik://join?server=${encodeURIComponent(server)}&token=invite-abc`;

  it("shows the exact host and contacts nothing until the member confirms", async () => {
    const { links, fetchImpl, registry } = setup();
    await screen.findByTestId("active");

    await links.emit(joinLink("https://acme-new.convex.site"));

    const dialog = await screen.findByRole("dialog", { name: /Trust this server/ });
    expect(within(dialog).getByTestId("trusted-host")).toHaveTextContent("acme-new.convex.site");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(registry.getSnapshot().profiles).toHaveLength(2);
  });

  it("adds the server as invited, makes it active and keeps the invite for sign-in on trust", async () => {
    const user = userEvent.setup();
    const { links, registry } = setup();
    await screen.findByTestId("active");
    await links.emit(joinLink("https://acme-new.convex.site"));

    await user.click(
      await screen.findByRole("button", { name: /Trust acme-new.convex.site and connect/ }),
    );

    const added = registry
      .getSnapshot()
      .profiles.find((p) => p.convexSiteUrl === "https://acme-new.convex.site");
    expect(added).toMatchObject({
      kind: "invited",
      convexUrl: "https://acme-new.convex.cloud",
      id: "acme-new.convex.site",
    });
    expect(registry.getSnapshot().activeServerId).toBe(added!.id);
    await waitFor(() => expect(screen.getByTestId("invite")).toHaveTextContent(added!.id));
    expect(screen.queryByRole("dialog", { name: /Trust this server/ })).not.toBeInTheDocument();
  });

  it("changes nothing when the member cancels", async () => {
    const user = userEvent.setup();
    const { links, registry } = setup();
    await screen.findByTestId("active");
    await links.emit(joinLink("https://acme-new.convex.site"));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(registry.getSnapshot().profiles).toHaveLength(2);
    expect(screen.getByTestId("invite")).toHaveTextContent("none");
  });

  it("asks for the Convex URL when it cannot be derived from the host", async () => {
    const user = userEvent.setup();
    const { links, registry } = setup();
    await screen.findByTestId("active");
    await links.emit(joinLink("https://rumik.acme.example"));

    await user.type(
      await screen.findByLabelText("Convex URL of this server"),
      "https://acme.convex.cloud",
    );
    await user.click(screen.getByRole("button", { name: /Trust rumik.acme.example and connect/ }));

    expect(registry.getSnapshot().profiles.at(-1)).toMatchObject({
      kind: "invited",
      convexUrl: "https://acme.convex.cloud",
      convexSiteUrl: "https://rumik.acme.example",
    });
  });

  it.each(["http://evil.com", "https://user:pw@acme.convex.site", "javascript:alert(1)"])(
    "refuses an invite for %s and never opens the gate",
    async (server) => {
      const { links, fetchImpl } = setup();
      await screen.findByTestId("active");
      await links.emit(joinLink(server));
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: /Trust this server/ })).not.toBeInTheDocument();
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );
});

describe("rumik://notes links", () => {
  it("hands a Quick Notes action to the note action bus without contacting the server", async () => {
    const seen: string[] = [];
    const stop = noteActionBus.subscribe((action) => seen.push(action));
    try {
      const { links, fetchImpl } = setup();
      await screen.findByTestId("active");
      await links.emit("rumik://notes/new");
      expect(seen).toEqual(["new"]);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});

describe("browser sign-in callback", () => {
  it("drops an unsolicited rumik://auth/callback without contacting the server", async () => {
    const { links, fetchImpl, persistence } = setup();
    await screen.findByTestId("active");
    await links.emit("rumik://auth/callback?profile=personal&ott=stolen&state=attacker");
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(persistence.entries.size).toBe(0);
  });

  it("completes a sign-in this window started: opens the browser, exchanges once, stores the session", async () => {
    const user = userEvent.setup();
    const { links, fetchImpl, openExternal, social, persistence } = setup();
    await screen.findByTestId("active");

    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
    const callbackUrl = new URL(social.mock.calls[0]![0].callbackURL);
    expect(callbackUrl.searchParams.get("profile")).toBe("personal");
    // The bridge returns the browser to this window's own loopback listener.
    expect(callbackUrl.searchParams.get("port")).toBe("50123");
    const state = callbackUrl.searchParams.get("state")!;

    await links.emit(`rumik://auth/callback?profile=personal&ott=good-ott&state=${state}`);

    await waitFor(() => expect(screen.getByTestId("signal")).toHaveTextContent("1"));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(
      "https://personal.convex.site/api/auth/cross-domain/one-time-token/verify",
    );
    expect(persistence.entries.get("personal")).toContain("session_token");
    expect(persistence.entries.has("company1")).toBe(false);

    // The same link cannot be replayed.
    await links.emit(`rumik://auth/callback?profile=personal&ott=good-ott&state=${state}`);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("completes a callback for another saved server and switches to it", async () => {
    const user = userEvent.setup();
    const { links, registry, social } = setup();
    await screen.findByTestId("active");
    // Start the flow on `personal`, then the member switches away before the browser returns.
    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(social).toHaveBeenCalled());
    const state = new URL(social.mock.calls[0]![0].callbackURL).searchParams.get("state")!;
    act(() => registry.setActive("company1"));
    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("company1"));

    await links.emit(`rumik://auth/callback?profile=personal&ott=o&state=${state}`);

    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("personal"));
  });
});

describe("browser sign-in from a pasted link", () => {
  const paste = async (user: ReturnType<typeof userEvent.setup>, link: string) => {
    await user.type(screen.getByRole("textbox", { name: "pasted link" }), link);
    await user.click(screen.getByRole("button", { name: "finish from link" }));
  };

  it("completes a sign-in this window started, like a delivered link, and only once", async () => {
    const user = userEvent.setup();
    const { fetchImpl, social, persistence } = setup();
    await screen.findByTestId("active");
    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(social).toHaveBeenCalled());
    const state = new URL(social.mock.calls[0]![0].callbackURL).searchParams.get("state")!;

    // Copied with the surrounding blanks a selection often carries.
    await paste(user, `  rumik://auth/callback?profile=personal&state=${state}&ott=good-ott `);

    await waitFor(() => expect(screen.getByTestId("signal")).toHaveTextContent("1"));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(persistence.entries.get("personal")).toContain("session_token");

    await user.clear(screen.getByRole("textbox", { name: "pasted link" }));
    await paste(user, `rumik://auth/callback?profile=personal&state=${state}&ott=good-ott`);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refuses a pasted link this window did not start, without contacting the server", async () => {
    const user = userEvent.setup();
    const { fetchImpl, persistence } = setup();
    await screen.findByTestId("active");
    await paste(user, "rumik://auth/callback?profile=personal&state=attacker&ott=stolen");
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(persistence.entries.size).toBe(0);
  });

  it("does not treat a pasted invite as a sign-in", async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByTestId("active");
    await paste(user, "rumik://join?server=https%3A%2F%2Facme-new.convex.site&token=invite-abc");
    expect(await screen.findByRole("alert")).toHaveTextContent("That is not a sign-in link");
    expect(screen.queryByText("acme-new.convex.site")).not.toBeInTheDocument();
  });
});

describe("browser sign-in failure", () => {
  async function start(user: ReturnType<typeof userEvent.setup>, ctx: ReturnType<typeof setup>) {
    await screen.findByTestId("active");
    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(ctx.social).toHaveBeenCalled());
    const input = ctx.social.mock.calls[0]![0] as { callbackURL: string; errorCallbackURL: string };
    // Better Auth appends `error=<code>` to this URL, so it must carry the profile and the nonce.
    expect(input.errorCallbackURL).toBe(input.callbackURL);
    return new URL(input.callbackURL).searchParams.get("state")!;
  }

  it("shows why Google sign-in failed for the server that started it, and stores no session", async () => {
    const user = userEvent.setup();
    const ctx = setup();
    const state = await start(user, ctx);

    await ctx.links.emit(
      `rumik://auth/callback?profile=personal&state=${state}&error=account_not_linked`,
    );

    await waitFor(() =>
      expect(screen.getByTestId("google-failure")).toHaveTextContent(
        "personal: This email already has an account",
      ),
    );
    expect(ctx.fetchImpl).not.toHaveBeenCalled();
    expect(ctx.persistence.entries.size).toBe(0);
    expect(screen.getByTestId("signal")).toHaveTextContent("0");
  });

  it("ignores a failure this window did not start", async () => {
    const { links, fetchImpl } = setup();
    await screen.findByTestId("active");
    await links.emit("rumik://auth/callback?profile=personal&state=attacker&error=access_denied");
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);
    expect(screen.getByTestId("google-failure")).toHaveTextContent("none");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("forgets the failure once a sign-in completes", async () => {
    const user = userEvent.setup();
    const ctx = setup();
    const failed = await start(user, ctx);
    await ctx.links.emit(
      `rumik://auth/callback?profile=personal&state=${failed}&error=access_denied`,
    );
    await waitFor(() =>
      expect(screen.getByTestId("google-failure")).toHaveTextContent(
        "Google sign-in was cancelled",
      ),
    );

    await user.click(screen.getByRole("button", { name: "start google" }));
    await waitFor(() => expect(ctx.social).toHaveBeenCalledTimes(2));
    const state = new URL(
      (ctx.social.mock.calls[1]![0] as { callbackURL: string }).callbackURL,
    ).searchParams.get("state")!;
    await ctx.links.emit(`rumik://auth/callback?profile=personal&ott=good-ott&state=${state}`);

    await waitFor(() => expect(screen.getByTestId("signal")).toHaveTextContent("1"));
    expect(screen.getByTestId("google-failure")).toHaveTextContent("none");
  });

  it("uses a failure nonce once", async () => {
    const user = userEvent.setup();
    const ctx = setup();
    const state = await start(user, ctx);
    const link = `rumik://auth/callback?profile=personal&state=${state}&error=access_denied`;
    await ctx.links.emit(link);
    await waitFor(() =>
      expect(screen.getByTestId("google-failure")).toHaveTextContent(
        "Google sign-in was cancelled",
      ),
    );
    // The same URL is dropped before the handler (`useDeepLinks` dedupes); a replay differs in a detail.
    await ctx.links.emit(`${link}&error_description=again`);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not started from this window/);
  });
});

describe("server and account switcher", () => {
  it("shows the active server as a quiet pill: short host, Change, the full URL as its title", async () => {
    setup();
    const pill = await screen.findByRole("button", { name: "Server personal. Change server" });
    expect(pill).toHaveTextContent("Server · personal");
    expect(pill).toHaveTextContent("Change");
    expect(pill).toHaveAttribute("title", "https://personal.convex.site");
    expect(screen.queryByText("Server: Personal")).not.toBeInTheDocument();
  });

  it("lists every server with its host, hosting badge and last account", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole("button", { name: /Change server/ }));

    const dialog = screen.getByRole("dialog", { name: "Servers and accounts" });
    expect(within(dialog).getByText("Personal")).toBeInTheDocument();
    expect(within(dialog).getByText("BYOC")).toBeInTheDocument();
    expect(within(dialog).getByText("personal.convex.site")).toBeInTheDocument();
    expect(within(dialog).getByText("cristian@gmail.com")).toBeInTheDocument();
    expect(within(dialog).getByText("Company 1")).toBeInTheDocument();
    expect(within(dialog).getByText("Invited")).toBeInTheDocument();
    expect(within(dialog).getByText("cristian@company1.com")).toBeInTheDocument();
  });

  it("switches with one click and closes the previous server's Convex client", async () => {
    const user = userEvent.setup();
    const { registry, closed } = setup();
    await user.click(await screen.findByRole("button", { name: /Change server/ }));
    await user.click(screen.getByRole("button", { name: /^Company 1/ }));

    expect(registry.getSnapshot().activeServerId).toBe("company1");
    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("company1"));
    await waitFor(() => expect(closed).toEqual(["https://personal.convex.cloud"]));
  });

  it("removes only the chosen server and wipes only its keychain slot", async () => {
    const user = userEvent.setup();
    const { registry, persistence } = setup();
    await screen.findByTestId("active");
    persistence.entries.set("personal", '{"keep":"me"}');
    persistence.entries.set("company1", '{"wipe":"me"}');

    await user.click(await screen.findByRole("button", { name: /Change server/ }));
    await user.click(screen.getByRole("button", { name: "Remove Company 1" }));
    await user.click(screen.getByRole("button", { name: "Remove and sign out" }));

    await waitFor(() => expect(registry.get("company1")).toBeNull());
    expect(persistence.entries.has("company1")).toBe(false);
    expect(persistence.entries.get("personal")).toBe('{"keep":"me"}');
    expect(registry.getSnapshot().activeServerId).toBe("personal");
  });

  it("adds a BYOC server from the switcher and switches to it", async () => {
    const user = userEvent.setup();
    const { registry } = setup([personal]);
    await user.click(await screen.findByRole("button", { name: /Change server/ }));
    await user.click(screen.getByRole("button", { name: "+ Add server / Join by invite" }));
    await user.click(screen.getByRole("button", { name: "Add BYOC / Self-hosted server" }));
    await user.type(screen.getByLabelText("Label"), "Acme eng");
    await user.type(screen.getByLabelText("Convex Cloud URL"), "https://acme.convex.cloud");
    await user.type(screen.getByLabelText("Convex Site URL"), "https://acme.convex.site");
    await user.click(screen.getByRole("button", { name: "Add server" }));

    expect(registry.getSnapshot().activeServerId).toBe("acme-eng");
    expect(registry.get("acme-eng")).toMatchObject({ label: "Acme eng", kind: "byoc" });
  });
});

describe("entry screen with no saved server", () => {
  it("offers the two choices, and validates a pasted invite before anything else", async () => {
    const user = userEvent.setup();
    setup([]);
    expect(await screen.findByText("What do you want to do?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Join a server / paste invite link" }));

    await user.type(
      screen.getByLabelText("Invite link"),
      "rumik://join?server=http%3A%2F%2Fevil.com&token=abc",
    );
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/https/);
    expect(screen.queryByRole("dialog", { name: /Trust this server/ })).not.toBeInTheDocument();
  });

  it("rejects a Convex URL that is not https and adds a valid BYOC server", async () => {
    const user = userEvent.setup();
    const { registry } = setup([]);
    await user.click(await screen.findByRole("button", { name: "Add BYOC / Self-hosted server" }));
    await user.type(screen.getByLabelText("Convex Cloud URL"), "http://acme.example");
    await user.type(screen.getByLabelText("Convex Site URL"), "https://acme.convex.site");
    await user.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Convex Cloud URL/);
    expect(registry.getSnapshot().profiles).toHaveLength(0);

    await user.clear(screen.getByLabelText("Convex Cloud URL"));
    await user.type(screen.getByLabelText("Convex Cloud URL"), "https://acme.convex.cloud");
    await user.click(screen.getByRole("button", { name: "Add server" }));
    await waitFor(() => expect(registry.getSnapshot().profiles).toHaveLength(1));
    expect(registry.getSnapshot().activeServerId).toBe("acme.convex.site");
  });
});

describe("a server that cannot be opened", () => {
  it("says what failed and retries, instead of loading for good", async () => {
    const registry = createServerRegistry({ storage: memoryStorage(), defaultProfile: null });
    registry.add(personal);
    const runtime = {
      profile: personal,
      auth: { authClient: { useSession: () => ({ data: null, isPending: false }) } },
    } as unknown as Awaited<ReturnType<ReturnType<typeof createServerRuntimeManager>["acquire"]>>;
    const acquire = vi
      .fn()
      .mockRejectedValueOnce(new Error("keychain exploded"))
      .mockResolvedValue(runtime);
    const manager = {
      acquire,
      peek: () => null,
      release: async () => {},
      remove: async () => {},
    };
    render(
      <ServerSessionProvider
        registry={registry}
        manager={manager}
        deepLinkSource={fakeDeepLinks().source}
      >
        {() => <p>server open</p>}
      </ServerSessionProvider>,
    );

    expect(await screen.findByText("Could not open this server")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Personal did not open: .*keychain exploded/,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch server" })).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("server open")).toBeInTheDocument();
    expect(acquire).toHaveBeenCalledTimes(2);
  });
});
