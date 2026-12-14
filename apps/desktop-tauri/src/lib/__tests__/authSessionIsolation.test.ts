import { beforeEach, describe, expect, it, vi } from "vitest";
import { signOutServerSession } from "@/features/account/account-actions";
import {
  clearLastProfile,
  clearLastWorkspace,
  readLastProfile,
  readLastWorkspace,
  writeLastProfile,
  writeLastWorkspace,
} from "@/features/account/account-storage";
import { createAuthClientForServer } from "../auth-client";
import {
  LEGACY_BETTER_AUTH_COOKIE_KEY,
  LEGACY_BETTER_AUTH_SESSION_DATA_KEY,
  createAuthSessionStore,
  createMemoryAuthSessionPersistence,
  type AuthSessionPersistence,
} from "../auth-session-store";
import {
  DEFAULT_SERVER_PROFILE_ID,
  assertValidServerProfileId,
  createServerProfile,
} from "../server-profile";

interface RecordedRequest {
  url: string;
  cookieHeader: string | null;
}

function headerOf(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  return new Headers(headers).get(name);
}

/**
 * Fake Convex Better Auth HTTP handler for one server: issues a per-server session cookie on
 * `/sign-in/email`, echoes session data on `/get-session` when the expected cookie is sent, and
 * records every request's `Better-Auth-Cookie` header.
 */
function createMockAuthFetch(options: {
  serverOrigin: string;
  email: string;
  token: string;
  failSignOut?: boolean;
}) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = vi.fn(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const cookieHeader = headerOf(init?.headers, "better-auth-cookie");
      requests.push({ url, cookieHeader });

      if (url.includes("/sign-in/email")) {
        return new Response(
          JSON.stringify({
            user: { id: `user-${options.token}`, email: options.email },
            session: { id: `sess-${options.token}`, token: options.token },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "set-better-auth-cookie": `better-auth.session_token=${options.token}; Path=/; HttpOnly`,
            },
          },
        );
      }

      if (url.includes("/sign-out")) {
        if (options.failSignOut) {
          throw new TypeError("Failed to fetch (offline)");
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.includes("/get-session")) {
        const hasValidCookie =
          cookieHeader?.includes(`better-auth.session_token=${options.token}`) ?? false;
        const body = hasValidCookie
          ? {
              user: { id: `user-${options.token}`, email: options.email },
              session: { id: `sess-${options.token}`, token: options.token },
            }
          : null;
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      throw new Error(`Unexpected auth request to ${options.serverOrigin}: ${url}`);
    },
  ) as unknown as typeof fetch;

  return { fetchImpl, requests };
}

beforeEach(() => {
  localStorage.clear();
});

describe("desktop per-server auth session isolation", () => {
  it("isolates cookies and headers across two ServerProfile clients and signing out B leaves A intact", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    const profileA = createServerProfile({
      id: "server-a",
      convexUrl: "https://server-a.convex.cloud",
      convexSiteUrl: "https://server-a.convex.site",
    });
    const profileB = createServerProfile({
      id: "server-b",
      convexUrl: "https://server-b.convex.cloud",
      convexSiteUrl: "https://server-b.convex.site",
    });

    const serverA = createMockAuthFetch({
      serverOrigin: profileA.convexSiteUrl,
      email: "cristian@gmail.com",
      token: "tok-gmail-a",
    });
    const serverB = createMockAuthFetch({
      serverOrigin: profileB.convexSiteUrl,
      email: "cristian@company1.com",
      token: "tok-company-b",
    });

    const clientA = createAuthClientForServer(profileA.id, profileA.convexSiteUrl, {
      persistence,
      customFetchImpl: serverA.fetchImpl,
    });
    const clientB = createAuthClientForServer(profileB.id, profileB.convexSiteUrl, {
      persistence,
      customFetchImpl: serverB.fetchImpl,
    });

    await Promise.all([clientA.hydrate(), clientB.hydrate()]);

    // Sign in to both servers.
    await clientA.authClient.signIn.email({
      email: "cristian@gmail.com",
      password: "password-a",
    });
    await clientB.authClient.signIn.email({
      email: "cristian@company1.com",
      password: "password-b",
    });
    await Promise.all([clientA.sessionStore.flush(), clientB.sessionStore.flush()]);

    expect(clientA.authClient.getCookie()).toBe("better-auth.session_token=tok-gmail-a");
    expect(clientB.authClient.getCookie()).toBe("better-auth.session_token=tok-company-b");
    expect(persistence.entries.has(profileA.id)).toBe(true);
    expect(persistence.entries.has(profileB.id)).toBe(true);

    // Requests carry only their own profile's Better-Auth-Cookie header.
    await clientA.authClient.getSession();
    await clientB.authClient.getSession();
    expect(serverA.requests.at(-1)?.cookieHeader).toBe("better-auth.session_token=tok-gmail-a");
    expect(serverB.requests.at(-1)?.cookieHeader).toBe("better-auth.session_token=tok-company-b");

    // crossDomainClient never writes auth cookies or session data to localStorage.
    expect(localStorage.length).toBe(0);

    // Signing out of B clears ONLY B (in memory and in secure persistence); A stays signed in.
    await signOutServerSession({
      signOut: () => clientB.authClient.signOut(),
      clearSession: clientB.clearSession,
    });
    await Promise.all([clientA.sessionStore.flush(), clientB.sessionStore.flush()]);

    expect(clientB.authClient.getCookie()).toBe("");
    expect(persistence.entries.has(profileB.id)).toBe(false);

    expect(clientA.authClient.getCookie()).toBe("better-auth.session_token=tok-gmail-a");
    expect(persistence.entries.has(profileA.id)).toBe(true);

    // Subsequent requests confirm B has no cookie while A still authenticates cleanly.
    await clientB.authClient.getSession();
    await clientA.authClient.getSession();
    expect(serverB.requests.at(-1)?.cookieHeader).toBe("");
    expect(serverA.requests.at(-1)?.cookieHeader).toBe("better-auth.session_token=tok-gmail-a");
    expect(localStorage.length).toBe(0);
  });

  it("clears ONLY the signed-out profile even when signOut fails offline", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    const serverA = createMockAuthFetch({
      serverOrigin: "https://server-a.convex.site",
      email: "cristian@gmail.com",
      token: "tok-gmail-a",
    });
    const serverB = createMockAuthFetch({
      serverOrigin: "https://server-b.convex.site",
      email: "cristian@company1.com",
      token: "tok-company-b",
      failSignOut: true,
    });

    const clientA = createAuthClientForServer("server-a", "https://server-a.convex.site", {
      persistence,
      customFetchImpl: serverA.fetchImpl,
    });
    const clientB = createAuthClientForServer("server-b", "https://server-b.convex.site", {
      persistence,
      customFetchImpl: serverB.fetchImpl,
    });

    await clientA.authClient.signIn.email({ email: "cristian@gmail.com", password: "pw" });
    await clientB.authClient.signIn.email({ email: "cristian@company1.com", password: "pw" });
    await Promise.all([clientA.sessionStore.flush(), clientB.sessionStore.flush()]);

    await signOutServerSession({
      signOut: () => clientB.authClient.signOut(),
      clearSession: clientB.clearSession,
    });

    expect(clientB.authClient.getCookie()).toBe("");
    expect(persistence.entries.has("server-b")).toBe(false);
    expect(clientA.authClient.getCookie()).toBe("better-auth.session_token=tok-gmail-a");
    expect(persistence.entries.has("server-a")).toBe(true);
  });

  it("migrates legacy localStorage cookies once into the default profile's secure store and deletes them", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    const legacyCookie = JSON.stringify({
      "better-auth.session_token": { value: "tok-legacy", expires: null },
    });
    const legacySessionData = JSON.stringify({
      user: { id: "u-legacy", email: "cristian@gmail.com" },
    });
    localStorage.setItem(LEGACY_BETTER_AUTH_COOKIE_KEY, legacyCookie);
    localStorage.setItem(LEGACY_BETTER_AUTH_SESSION_DATA_KEY, legacySessionData);

    const mockServer = createMockAuthFetch({
      serverOrigin: "https://default.convex.site",
      email: "cristian@gmail.com",
      token: "tok-legacy",
    });

    const defaultClient = createAuthClientForServer(
      DEFAULT_SERVER_PROFILE_ID,
      "https://default.convex.site",
      { persistence, customFetchImpl: mockServer.fetchImpl },
    );

    await defaultClient.hydrate();

    // Legacy keys are deleted from localStorage and moved into secure storage.
    expect(localStorage.getItem(LEGACY_BETTER_AUTH_COOKIE_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_BETTER_AUTH_SESSION_DATA_KEY)).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(persistence.entries.has(DEFAULT_SERVER_PROFILE_ID)).toBe(true);

    // Migrated session is immediately readable synchronously and sent on requests.
    expect(defaultClient.authClient.getCookie()).toBe("better-auth.session_token=tok-legacy");
    await defaultClient.authClient.getSession();
    expect(mockServer.requests.at(-1)?.cookieHeader).toBe("better-auth.session_token=tok-legacy");

    // Re-hydrating a fresh client reads from secure storage and never touches localStorage.
    const setSpy = vi.spyOn(persistence, "set");
    const reloaded = createAuthClientForServer(
      DEFAULT_SERVER_PROFILE_ID,
      "https://default.convex.site",
      { persistence, customFetchImpl: mockServer.fetchImpl },
    );
    await reloaded.hydrate();
    expect(reloaded.authClient.getCookie()).toBe("better-auth.session_token=tok-legacy");
    expect(setSpy).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it("keeps legacy localStorage intact if secure persistence fails during migration", async () => {
    const legacyCookie = JSON.stringify({
      "better-auth.session_token": { value: "tok-legacy", expires: null },
    });
    localStorage.setItem(LEGACY_BETTER_AUTH_COOKIE_KEY, legacyCookie);

    const failingPersistence: AuthSessionPersistence = {
      get: async () => null,
      set: async () => {
        throw new Error("keychain locked");
      },
      clear: async () => {},
    };

    const store = createAuthSessionStore(DEFAULT_SERVER_PROFILE_ID, {
      persistence: failingPersistence,
    });

    await expect(store.hydrate()).rejects.toThrow("keychain locked");
    expect(localStorage.getItem(LEGACY_BETTER_AUTH_COOKIE_KEY)).toBe(legacyCookie);
  });

  it("never migrates legacy localStorage into a non-default profile", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    const legacyCookie = JSON.stringify({
      "better-auth.session_token": { value: "tok-legacy", expires: null },
    });
    localStorage.setItem(LEGACY_BETTER_AUTH_COOKIE_KEY, legacyCookie);

    const store = createAuthSessionStore("server-b", { persistence });
    await store.hydrate();

    expect(store.storage.getItem("rumik-auth-server-b_cookie")).toBeNull();
    expect(persistence.entries.has("server-b")).toBe(false);
    // Legacy cookie stays untouched for the default profile to migrate.
    expect(localStorage.getItem(LEGACY_BETTER_AUTH_COOKIE_KEY)).toBe(legacyCookie);
  });

  it("never calls localStorage.setItem when crossDomainClient writes session cookies", async () => {
    const persistence = createMemoryAuthSessionPersistence();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const mockServer = createMockAuthFetch({
      serverOrigin: "https://server-a.convex.site",
      email: "cristian@gmail.com",
      token: "tok-no-localstorage",
    });

    const client = createAuthClientForServer("server-a", "https://server-a.convex.site", {
      persistence,
      customFetchImpl: mockServer.fetchImpl,
    });
    await client.hydrate();
    await client.authClient.signIn.email({ email: "cristian@gmail.com", password: "pw" });
    await client.authClient.getSession();
    await client.sessionStore.flush();

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    setItemSpy.mockRestore();
  });

  it("scopes remembered lastProfile and lastWorkspace per server profile while keeping default keys", () => {
    writeLastProfile({ userId: "u-default", workspaceId: "ws-default" });
    writeLastProfile({ userId: "u-b", workspaceId: "ws-b" }, "server-b");
    writeLastWorkspace("ws-default");
    writeLastWorkspace("ws-b", "server-b");

    expect(localStorage.getItem("rumik.lastProfile")).not.toBeNull();
    expect(localStorage.getItem("rumik.lastWorkspace")).toBe("ws-default");
    expect(readLastProfile()).toEqual({ userId: "u-default", workspaceId: "ws-default" });
    expect(readLastProfile("server-b")).toEqual({ userId: "u-b", workspaceId: "ws-b" });
    expect(readLastWorkspace("server-b")).toBe("ws-b");

    clearLastProfile("server-b");
    clearLastWorkspace("server-b");

    expect(readLastProfile("server-b")).toBeNull();
    expect(readLastWorkspace("server-b")).toBeNull();
    expect(readLastProfile()).toEqual({ userId: "u-default", workspaceId: "ws-default" });
    expect(readLastWorkspace()).toBe("ws-default");
  });

  it("rejects invalid server profile ids before touching persistence", () => {
    for (const bad of ["", ".", "..", "a/b", "a b", "server:1", "x".repeat(129)]) {
      expect(() => assertValidServerProfileId(bad)).toThrow(/Invalid server profile id/);
    }
  });
});
