// Behavior under test: docs/features/auth.md, Decisions (the OAuth state cookie).
import { register } from "@convex-dev/better-auth/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newTest } from "./helpers";

const WEB = "http://localhost:3004";
const SITE = "https://deployment.convex.site";
const BRIDGE = `${SITE}/auth/desktop/callback?profile=personal&state=${"a".repeat(64)}`;
const EMAIL = "pat@example.com";
const STATE_COOKIE = "better-auth.state";
const SESSION_COOKIE = "better-auth.session_token";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function idToken(): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { sub: "google-1", email: EMAIL, email_verified: true, name: "Pat" };
  return `${part({ alg: "RS256" })}.${part(claims)}.signature`;
}

function setup() {
  vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
  vi.stubEnv("GOOGLE_CLIENT_ID", "client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "client-secret");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  const requested: string[] = [];
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0]) => {
    const url = input instanceof Request ? input.url : String(input);
    requested.push(url);
    if (url !== "https://oauth2.googleapis.com/token") throw new Error(`unexpected fetch ${url}`);
    return Response.json({ access_token: "access", token_type: "Bearer", id_token: idToken() });
  });
  const t = newTest();
  register(t);
  return { t, requested };
}

type Test = ReturnType<typeof setup>["t"];

function setCookies(response: Response): string[] {
  return (response.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
}

async function start(t: Test, callbackURL: string, extra: Record<string, unknown> = {}) {
  const response = await t.fetch("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json", origin: WEB, "x-forwarded-for": "198.51.100.1" },
    body: JSON.stringify({
      provider: "google",
      callbackURL,
      errorCallbackURL: "/auth/login",
      disableRedirect: true,
      ...extra,
    }),
  });
  const { url } = (await response.json()) as { url: string };
  const state = new URL(url).searchParams.get("state")!;
  const cookie = setCookies(response).find((value) => value.startsWith(`${STATE_COOKIE}=`))!;
  return { state, cookie };
}

const callback = (t: Test, state: string, cookie?: string) =>
  t.fetch(`/api/auth/callback/google?state=${encodeURIComponent(state)}&code=code-1`, {
    headers: {
      "x-forwarded-for": "198.51.100.1",
      ...(cookie === undefined ? {} : { cookie: cookie.split(";")[0]! }),
    },
    redirect: "manual",
  });

const location = (response: Response) => new URL(response.headers.get("location")!);

const sessionCookie = (response: Response) =>
  setCookies(response).find((value) => value.startsWith(`${SESSION_COOKIE}=`));

function expectRefused(response: Response, requested: string[]) {
  expect(response.status).toBe(302);
  expect(location(response).href).toBe(`${WEB}/auth/login?error=state_mismatch`);
  expect(sessionCookie(response)).toBeUndefined();
  expect(requested).toEqual([]);
}

describe("a Google callback needs the state cookie of the browser that started it", () => {
  it("refuses a web callback that arrives without the cookie", async () => {
    const { t, requested } = setup();
    const { state } = await start(t, "/auth/callback");
    expectRefused(await callback(t, state), requested);
  });

  it("refuses a web callback that carries the cookie of another sign-in", async () => {
    const { t, requested } = setup();
    const theirs = await start(t, "/auth/callback");
    const mine = await start(t, "/auth/callback");
    expectRefused(await callback(t, theirs.state, mine.cookie), requested);
  });

  it("signs in when the cookie matches", async () => {
    const { t } = setup();
    const { state, cookie } = await start(t, "/auth/callback");
    const response = await callback(t, state, cookie);
    expect(response.status).toBe(302);
    expect(location(response).origin + location(response).pathname).toBe(`${WEB}/auth/callback`);
    expect(location(response).searchParams.get("error")).toBeNull();
    expect(sessionCookie(response)).toBeDefined();
  });

  it("leaves the state usable by its own browser after refusing a callback without it", async () => {
    const { t } = setup();
    const { state, cookie } = await start(t, "/auth/callback");
    await callback(t, state);
    expect(sessionCookie(await callback(t, state, cookie))).toBeDefined();
  });
});

describe("the state cookie and the state live equally long", () => {
  it("keeps the cookie for the ten minutes the state is valid", async () => {
    const { t } = setup();
    const { cookie } = await start(t, "/auth/callback");
    expect(cookie).toMatch(/Max-Age=600\b/i);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it("sends a consent slower than that back to the sign-in screen, which offers a retry", async () => {
    const { t, requested } = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state, cookie } = await start(t, "/auth/callback");
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expectRefused(await callback(t, state, cookie), requested);
  });

  it("signs in a consent that takes most of those ten minutes", async () => {
    const { t } = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state, cookie } = await start(t, "/auth/callback");
    vi.setSystemTime(Date.now() + 9 * 60_000);
    expect(sessionCookie(await callback(t, state, cookie))).toBeDefined();
  });
});

describe("the desktop bridge callback needs no cookie and gets no web session", () => {
  it("completes in a browser that never started it, and sets no cookie", async () => {
    const { t } = setup();
    const { state } = await start(t, BRIDGE);
    const response = await callback(t, state);

    expect(response.status).toBe(302);
    const target = location(response);
    expect(target.origin + target.pathname).toBe(`${SITE}/auth/desktop/callback`);
    expect(target.searchParams.get("error")).toBeNull();
    expect(setCookies(response)).toEqual([]);

    const ott = target.searchParams.get("ott")!;
    const exchanged = await t.fetch("/api/auth/cross-domain/one-time-token/verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "tauri://localhost",
        "better-auth-cookie": "none=1",
      },
      body: JSON.stringify({ token: ott }),
    });
    expect(exchanged.status).toBe(200);
    expect(((await exchanged.json()) as { user: { email: string } }).user.email).toBe(EMAIL);
    expect(exchanged.headers.get("set-better-auth-cookie")).toContain(`${SESSION_COOKIE}=`);
  });

  it("sets no session cookie even in a browser that does hold the state cookie", async () => {
    const { t } = setup();
    const { state, cookie } = await start(t, BRIDGE);
    const response = await callback(t, state, cookie);
    expect(location(response).searchParams.get("ott")).not.toBeNull();
    expect(setCookies(response)).toEqual([]);
  });

  it.each([
    ["the bridge path on another origin", `${WEB}/auth/desktop/callback`],
    ["a longer path", `${SITE}/auth/desktop/callback/more`],
    ["a trailing slash", `${SITE}/auth/desktop/callback/`],
    ["a path suffix", `${SITE}/auth/desktop/callback-more`],
    ["another path of the deployment", `${SITE}/auth/desktop`],
    ["the bridge named in the query", `${WEB}/auth/callback?to=${SITE}/auth/desktop/callback`],
  ])("does not exempt %s", async (_name, callbackURL) => {
    const { t, requested } = setup();
    const { state } = await start(t, callbackURL);
    expectRefused(await callback(t, state), requested);
  });

  it("does not exempt a sign-in that would send a new account somewhere else", async () => {
    const { t, requested } = setup();
    const { state } = await start(t, BRIDGE, { newUserCallbackURL: "/auth/callback" });
    expectRefused(await callback(t, state), requested);
  });
});
