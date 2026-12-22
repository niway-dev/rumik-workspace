import { describe, expect, it, vi } from "vitest";
import { deriveConvexCloudUrl } from "@rumik/application/byoc";
import {
  buildAuthCallbackUrl,
  completeAuthCallback,
  createPendingOAuthStore,
  parseDeepLink,
  parseServerOrigin,
  startGoogleSignIn,
  type DeepLink,
} from "../deep-link";
import { createAuthSessionStore, createMemoryAuthSessionPersistence } from "../auth-session-store";

const callback = (query: string) => `rumik://auth/callback?${query}`;
const TOKEN = "A".repeat(43);
const join = (server: string, token = TOKEN) =>
  `rumik://join?server=${encodeURIComponent(server)}&token=${token}`;

describe("parseDeepLink: auth callback", () => {
  it("accepts a well-formed callback", () => {
    expect(parseDeepLink(callback("profile=personal&ott=abc123&state=deadbeef"))).toEqual({
      ok: true,
      link: { kind: "auth-callback", profileId: "personal", ott: "abc123", state: "deadbeef" },
    });
  });

  it.each([
    ["no state", "profile=personal&ott=abc"],
    ["no ott", "profile=personal&state=s"],
    ["no profile", "ott=abc&state=s"],
    ["empty ott", "profile=personal&ott=&state=s"],
    ["uppercase profile", "profile=Personal&ott=abc&state=s"],
    ["profile with a slash", "profile=a%2Fb&ott=abc&state=s"],
    ["duplicate state", "profile=personal&ott=abc&state=s&state=t"],
    ["duplicate ott", "profile=personal&ott=abc&ott=def&state=s"],
    ["ott with spaces", "profile=personal&ott=a%20b&state=s"],
  ])("rejects %s", (_name, query) => {
    expect(parseDeepLink(callback(query)).ok).toBe(false);
  });

  it.each([
    "https://auth/callback?profile=personal&ott=a&state=s",
    "rumik://auth/other?profile=personal&ott=a&state=s",
    "rumik://evil/callback?profile=personal&ott=a&state=s",
    "rumik://user:pw@auth/callback?profile=personal&ott=a&state=s",
    "rumik://auth/callback?profile=personal&ott=a&state=s#frag",
    "not a url",
    "",
  ])("rejects an unsupported link: %s", (raw) => {
    expect(parseDeepLink(raw).ok).toBe(false);
  });
});

describe("parseDeepLink: auth failure", () => {
  it("accepts the redirect the server builds from errorCallbackURL", () => {
    expect(
      parseDeepLink(callback("profile=personal&state=deadbeef&error=account_not_linked")),
    ).toEqual({
      ok: true,
      link: {
        kind: "auth-error",
        profileId: "personal",
        state: "deadbeef",
        code: "account_not_linked",
      },
    });
  });

  it("ignores the extra error_description the server may append, and lowercases the code", () => {
    expect(
      parseDeepLink(callback("profile=personal&state=s&error=ACCESS_DENIED&error_description=No")),
    ).toEqual({
      ok: true,
      link: { kind: "auth-error", profileId: "personal", state: "s", code: "access_denied" },
    });
  });

  it.each([
    ["no state", "profile=personal&error=access_denied"],
    ["no profile", "state=s&error=access_denied"],
    ["empty error", "profile=personal&state=s&error="],
    ["error with a space", "profile=personal&state=s&error=a%20b"],
    ["error that is too long", `profile=personal&state=s&error=${"a".repeat(65)}`],
    ["duplicate error", "profile=personal&state=s&error=a&error=b"],
    ["error together with a token", "profile=personal&state=s&ott=abc&error=access_denied"],
    ["invalid profile", "profile=Personal&state=s&error=access_denied"],
  ])("rejects %s", (_name, query) => {
    expect(parseDeepLink(callback(query)).ok).toBe(false);
  });
});

describe("parseDeepLink: join", () => {
  it("accepts a https convex.site server and normalizes it to its origin", () => {
    expect(parseDeepLink(join("https://acme.convex.site"))).toEqual({
      ok: true,
      link: {
        kind: "join",
        serverOrigin: "https://acme.convex.site",
        inviteToken: TOKEN,
        derivedConvexUrl: "https://acme.convex.cloud",
      },
    });
  });

  it("accepts loopback http for development only", () => {
    expect(parseDeepLink(join("http://localhost:3211"))).toMatchObject({ ok: true });
    expect(parseDeepLink(join("http://127.0.0.1:3211"))).toMatchObject({ ok: true });
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["plain http", "http://evil.com"],
    ["http lookalike of localhost", "http://localhost.evil.com"],
    ["userinfo", "https://acme.convex.site@evil.com"],
    ["userinfo with password", "https://user:pw@acme.convex.site"],
    ["a path", "https://acme.convex.site/admin"],
    ["a query", "https://acme.convex.site/?x=1"],
    ["a fragment", "https://acme.convex.site/#x"],
    ["file:", "file:///etc/passwd"],
    ["a custom scheme", "rumik://acme"],
    ["no scheme", "acme.convex.site"],
    ["empty", ""],
  ])("rejects a server that is %s", (_name, server) => {
    expect(parseDeepLink(join(server)).ok).toBe(false);
  });

  it("rejects a missing or malformed invite token", () => {
    expect(parseDeepLink("rumik://join?server=https%3A%2F%2Facme.convex.site").ok).toBe(false);
    expect(parseDeepLink(join("https://acme.convex.site", "bad token!")).ok).toBe(false);
    expect(parseDeepLink("rumik://join?server=https%3A%2F%2Facme.convex.site&token=").ok).toBe(
      false,
    );
    expect(parseDeepLink(join("https://acme.convex.site", "invite-123")).ok).toBe(false);
    expect(parseDeepLink(join("https://acme.convex.site", "short-code")).ok).toBe(false);
  });

  it("accepts the v2 fragment form and resolves a deployment slug", () => {
    expect(parseDeepLink(`rumik://join#happy-otter-123/${TOKEN}`)).toEqual({
      ok: true,
      link: {
        kind: "join",
        serverOrigin: "https://happy-otter-123.convex.site",
        inviteToken: TOKEN,
        derivedConvexUrl: "https://happy-otter-123.convex.cloud",
      },
    });
    const custom = parseDeepLink(
      `rumik://join#${encodeURIComponent("https://rumik.acme.example")}/${TOKEN}`,
    );
    expect(custom).toMatchObject({
      ok: true,
      link: {
        kind: "join",
        serverOrigin: "https://rumik.acme.example",
        inviteToken: TOKEN,
        derivedConvexUrl: null,
      },
    });
  });

  it("shows look-alike international hosts in punycode", () => {
    const result = parseServerOrigin("https://аcme.convex.site");
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.host).toMatch(/^xn--/);
  });
});

describe("deriveConvexCloudUrl", () => {
  it("pairs a convex.site address with its convex.cloud deployment", () => {
    expect(deriveConvexCloudUrl("https://acme.convex.site")).toBe("https://acme.convex.cloud");
    expect(deriveConvexCloudUrl("https://rumik.example.com")).toBeNull();
    expect(deriveConvexCloudUrl("http://localhost:3211")).toBeNull();
  });
});

describe("pending OAuth state", () => {
  it("issues a state once and consumes it once", () => {
    const pending = createPendingOAuthStore();
    const state = pending.begin("personal");
    expect(state).toMatch(/^[0-9a-f]{64}$/);
    expect(pending.consume("personal", "wrong")).toBe(false);
    expect(pending.consume("personal", state)).toBe(true);
    expect(pending.consume("personal", state)).toBe(false);
  });

  it("ties a state to the profile that started the flow", () => {
    const pending = createPendingOAuthStore();
    const state = pending.begin("personal");
    expect(pending.consume("company1", state)).toBe(false);
    expect(pending.consume("personal", state)).toBe(true);
  });

  it("never issues the same state twice", () => {
    const pending = createPendingOAuthStore();
    expect(pending.begin("personal")).not.toBe(pending.begin("personal"));
  });

  it("a wrong state does not cancel the real flow", () => {
    const pending = createPendingOAuthStore();
    const state = pending.begin("personal");
    expect(pending.consume("personal", "attacker")).toBe(false);
    expect(pending.consume("personal", state)).toBe(true);
  });

  it("expires a state after its time to live", () => {
    let now = 1_000;
    const pending = createPendingOAuthStore({ now: () => now, ttlMs: 100 });
    const state = pending.begin("personal");
    now += 101;
    expect(pending.consume("personal", state)).toBe(false);
  });
});

describe("completeAuthCallback", () => {
  const link = (
    state: string,
    ott = "ott-1",
    profileId = "personal",
  ): Extract<DeepLink, { kind: "auth-callback" }> => ({
    kind: "auth-callback",
    profileId,
    ott,
    state,
  });

  function setup() {
    const persistence = createMemoryAuthSessionPersistence();
    const store = createAuthSessionStore("personal", { persistence });
    const session = {
      storagePrefix: store.storagePrefix,
      storage: store.storage,
      allowWrites: () => store.allowWrites(),
      flush: () => store.flush(),
    };
    const pending = createPendingOAuthStore();
    const profile = { id: "personal", convexSiteUrl: "https://personal.convex.site/" };
    // Like the server: the cross-domain plugin turns the session's `Set-Cookie` (which a browser
    // never shows to script) into `Set-Better-Auth-Cookie` only for a request that carries a
    // `Better-Auth-Cookie` header, even an empty one.
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const marked = new Headers(init?.headers).has("better-auth-cookie");
      return new Response("{}", {
        status: 200,
        headers: marked
          ? { "set-better-auth-cookie": "better-auth.session_token=tok-123; Max-Age=3600; Path=/" }
          : { "set-cookie": "better-auth.session_token=tok-123; Max-Age=3600; Path=/" },
      });
    });
    return { persistence, store, session, pending, profile, fetchImpl };
  }

  it("exchanges a one-time token for the profile's own keychain slot", async () => {
    const { persistence, store, session, pending, profile, fetchImpl } = setup();
    const state = pending.begin("personal");
    await store.clear(); // signed out: writes are sealed until the exchange unseals them
    const stored = vi.fn();

    const outcome = await completeAuthCallback({
      link: link(state),
      profile,
      pending,
      session,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onSessionStored: stored,
    });

    expect(outcome).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://personal.convex.site/api/auth/cross-domain/one-time-token/verify");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ token: "ott-1" });
    // Signed out, so the header is there but empty, as the official cross-domain client sends it.
    expect(new Headers(init?.headers).get("better-auth-cookie")).toBe("");
    expect(persistence.entries.get("personal")).toContain("tok-123");
    expect(store.getSnapshot().sealed).toBe(false);
    expect(stored).toHaveBeenCalledTimes(1);
  });

  it("ignores a callback whose state this window never issued, and sends nothing", async () => {
    const { persistence, session, pending, profile, fetchImpl } = setup();
    pending.begin("personal");
    for (const state of ["attacker-state", ""]) {
      const outcome = await completeAuthCallback({
        link: link(state),
        profile,
        pending,
        session,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      expect(outcome).toMatchObject({ ok: false, reason: "state-mismatch" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(persistence.entries.size).toBe(0);
  });

  it("ignores a callback when no browser sign-in was started", async () => {
    const { session, pending, profile, fetchImpl } = setup();
    const outcome = await completeAuthCallback({
      link: link("anything"),
      profile,
      pending,
      session,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome).toMatchObject({ ok: false, reason: "state-mismatch" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not accept a state that was issued to another profile", async () => {
    const { session, pending, profile, fetchImpl } = setup();
    const otherState = pending.begin("company1");
    const outcome = await completeAuthCallback({
      link: link(otherState),
      profile,
      pending,
      session,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome).toMatchObject({ ok: false, reason: "state-mismatch" });
    expect(fetchImpl).not.toHaveBeenCalled();
    // The other profile's flow is still intact.
    expect(pending.consume("company1", otherState)).toBe(true);
  });

  it("reports an unknown server without a network call", async () => {
    const { pending, fetchImpl } = setup();
    const outcome = await completeAuthCallback({
      link: link("s", "ott", "ghost"),
      profile: null,
      pending,
      session: null,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome).toMatchObject({ ok: false, reason: "unknown-profile" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends the token only to the target server and never to another profile's", async () => {
    const a = setup();
    const b = setup();
    const stateA = a.pending.begin("personal");
    await completeAuthCallback({
      link: link(stateA, "ott-for-a"),
      profile: a.profile,
      pending: a.pending,
      session: a.session,
      fetchImpl: a.fetchImpl as unknown as typeof fetch,
    });
    expect(a.fetchImpl).toHaveBeenCalledTimes(1);
    expect(b.fetchImpl).not.toHaveBeenCalled();
    expect(b.persistence.entries.size).toBe(0);
    expect(String(a.fetchImpl.mock.calls[0]![0])).toContain("personal.convex.site");
    expect(a.persistence.entries.get("personal")).not.toContain("ott-for-a");
  });

  it("consumes the state even when the exchange fails, so the token cannot be replayed", async () => {
    const { session, pending, profile } = setup();
    const state = pending.begin("personal");
    const failing = vi.fn(async () => new Response("no", { status: 400 }));
    const first = await completeAuthCallback({
      link: link(state),
      profile,
      pending,
      session,
      fetchImpl: failing as unknown as typeof fetch,
    });
    expect(first).toMatchObject({ ok: false, reason: "exchange-failed" });
    const second = await completeAuthCallback({
      link: link(state),
      profile,
      pending,
      session,
      fetchImpl: failing as unknown as typeof fetch,
    });
    expect(second).toMatchObject({ ok: false, reason: "state-mismatch" });
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("fails when the server returns no session cookie", async () => {
    const { persistence, session, pending, profile } = setup();
    const state = pending.begin("personal");
    const bare = vi.fn(async () => new Response("{}", { status: 200 }));
    const outcome = await completeAuthCallback({
      link: link(state),
      profile,
      pending,
      session,
      fetchImpl: bare as unknown as typeof fetch,
    });
    expect(outcome).toMatchObject({ ok: false, reason: "exchange-failed" });
    expect(persistence.entries.size).toBe(0);
  });
});

const PERSONAL = { id: "personal", convexSiteUrl: "https://personal.convex.site" };

describe("buildAuthCallbackUrl", () => {
  it("points at the bridge on the profile's own site, with the profile and the state", () => {
    expect(buildAuthCallbackUrl(PERSONAL, "abc123")).toBe(
      "https://personal.convex.site/auth/desktop/callback?profile=personal&state=abc123",
    );
  });

  it("tolerates a trailing slash and a loopback http site", () => {
    expect(buildAuthCallbackUrl({ id: "dev", convexSiteUrl: "http://127.0.0.1:3211/" }, "s")).toBe(
      "http://127.0.0.1:3211/auth/desktop/callback?profile=dev&state=s",
    );
  });

  it("refuses an invalid profile id", () => {
    expect(() => buildAuthCallbackUrl({ ...PERSONAL, id: "Bad Id" }, "s")).toThrow();
  });

  it("names the app's loopback listener port for the bridge", () => {
    expect(buildAuthCallbackUrl(PERSONAL, "abc123", 51234)).toBe(
      "https://personal.convex.site/auth/desktop/callback?profile=personal&state=abc123&port=51234",
    );
  });

  it("refuses a port outside the unprivileged range", () => {
    expect(() => buildAuthCallbackUrl(PERSONAL, "s", 80)).toThrow();
    expect(() => buildAuthCallbackUrl(PERSONAL, "s", 65536)).toThrow();
    expect(() => buildAuthCallbackUrl(PERSONAL, "s", 5000.5)).toThrow();
  });
});

describe("startGoogleSignIn", () => {
  it("opens the system browser with a callback tied to the profile and a fresh state", async () => {
    const pending = createPendingOAuthStore();
    const social = vi.fn(
      async (_input: {
        provider: "google";
        callbackURL: string;
        errorCallbackURL: string;
        disableRedirect: true;
      }) => ({
        data: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" },
        error: null,
      }),
    );
    const openExternal = vi.fn(async (_url: string) => undefined);

    await startGoogleSignIn({
      profile: PERSONAL,
      authClient: { signIn: { social } },
      pending,
      openExternal,
    });

    const input = social.mock.calls[0]![0];
    expect(input).toMatchObject({ provider: "google", disableRedirect: true });
    // A failure comes back through the same link, with `error=<code>` appended by the server.
    expect(input.errorCallbackURL).toBe(input.callbackURL);
    // The server's own bridge, an https origin the cross-domain plugin issues the token to; the
    // bridge then opens rumik://auth/callback.
    const callbackUrl = new URL(input.callbackURL);
    expect(`${callbackUrl.origin}${callbackUrl.pathname}`).toBe(
      "https://personal.convex.site/auth/desktop/callback",
    );
    expect(callbackUrl.searchParams.get("profile")).toBe("personal");
    const state = callbackUrl.searchParams.get("state")!;
    expect(pending.consume("personal", state)).toBe(true);
    expect(openExternal).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?x=1");
    expect(buildAuthCallbackUrl(PERSONAL, state)).toBe(input.callbackURL);
  });

  it("returns the authorization URL it opened, so the screen can offer it as a copyable link", async () => {
    const url = "https://accounts.google.com/o/oauth2/v2/auth?x=2";
    const returned = await startGoogleSignIn({
      profile: PERSONAL,
      authClient: {
        signIn: {
          social: async () => ({ data: { url }, error: null }),
        },
      },
      pending: createPendingOAuthStore(),
      openExternal: async () => undefined,
    });
    expect(returned).toBe(url);
  });

  it("asks the bridge to return to the loopback listener when one starts", async () => {
    const social = vi.fn(async (_input: { callbackURL: string; errorCallbackURL: string }) => ({
      data: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=3" },
      error: null,
    }));
    const startLoopback = vi.fn(async (_state: string) => 49152);
    await startGoogleSignIn({
      profile: PERSONAL,
      authClient: { signIn: { social } },
      pending: createPendingOAuthStore(),
      openExternal: async () => undefined,
      startLoopback,
    });
    const input = social.mock.calls[0]![0];
    const callbackUrl = new URL(input.callbackURL);
    expect(callbackUrl.searchParams.get("port")).toBe("49152");
    // The listener only relays a callback that carries this sign-in's own state.
    expect(startLoopback).toHaveBeenCalledWith(callbackUrl.searchParams.get("state"));
    expect(input.errorCallbackURL).toBe(input.callbackURL);
  });

  it("falls back to rumik:// when the loopback listener cannot start", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const social = vi.fn(async (_input: { callbackURL: string; errorCallbackURL: string }) => ({
      data: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=4" },
      error: null,
    }));
    const openExternal = vi.fn(async (_url: string) => undefined);
    await startGoogleSignIn({
      profile: PERSONAL,
      authClient: { signIn: { social } },
      pending: createPendingOAuthStore(),
      openExternal,
      startLoopback: async () => {
        throw new Error("address in use");
      },
    });
    expect(new URL(social.mock.calls[0]![0].callbackURL).searchParams.has("port")).toBe(false);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails without opening the browser when the server gives no URL", async () => {
    const openExternal = vi.fn(async (_url: string) => undefined);
    await expect(
      startGoogleSignIn({
        profile: PERSONAL,
        authClient: {
          signIn: {
            social: async () => ({ data: null, error: { message: "Google is not enabled" } }),
          },
        },
        pending: createPendingOAuthStore(),
        openExternal,
      }),
    ).rejects.toThrow("Google is not enabled");
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe("parseDeepLink: notes actions", () => {
  it.each(["new", "record", "open"] as const)("accepts rumik://notes/%s", (action) => {
    expect(parseDeepLink(`rumik://notes/${action}`)).toEqual({
      ok: true,
      link: { kind: "notes", action },
    });
  });

  it.each([
    ["an unknown action", "rumik://notes/delete"],
    ["no action", "rumik://notes/"],
    ["a query", "rumik://notes/new?body=hi"],
    ["a nested path", "rumik://notes/new/extra"],
    ["another host", "rumik://note/new"],
    ["a fragment", "rumik://notes/new#x"],
  ])("rejects %s", (_name, url) => {
    expect(parseDeepLink(url).ok).toBe(false);
  });
});
