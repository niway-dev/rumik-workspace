import { getCookie, getSetCookie } from "@convex-dev/better-auth/client/plugins";
import { OAUTH_ERROR_CODE_PATTERN, signInErrorMessage } from "./oauth-errors";
import { assertValidServerProfileId, type ServerProfile } from "./server-profile";

/**
 * The `rumik://` deep links the desktop accepts, parsed and validated in the renderer. Rust only
 * relays the raw URL (`src-tauri/src/deep_link.rs`); every trust decision lives here.
 *
 * - `rumik://auth/callback?profile=<id>&ott=<token>&state=<nonce>`: RFC 8252 redirect after the
 *   system-browser Google sign-in. Accepted only with the `state` nonce this window created.
 * - `rumik://auth/callback?profile=<id>&state=<nonce>&error=<code>`: the same redirect when Google
 *   sign-in failed (the server appends `error` to the `errorCallbackURL`). Same nonce rule; it only
 *   ever produces a message, never a session.
 * - `rumik://join?server=<https origin>&token=<invite>`: an invite. Never connects by itself: the
 *   member must confirm the exact host first (Host-Trust gate).
 * - `rumik://notes/new`, `/record`, `/open`: the Quick Notes actions. A global shortcut press and
 *   the Wayland fallback (`xdg-open rumik://notes/new` bound in the desktop's keyboard settings)
 *   both arrive as these links. They carry no data and only act on the member's own notes, so
 *   the worst a stranger's link can do is open the window and start an empty private note.
 */

export const DEEP_LINK_SCHEME = "rumik:";

const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{1,512}$/;
const MAX_LINK_LENGTH = 4096;

/** The Quick Notes actions a `rumik://notes/<action>` link names. */
export const NOTE_ACTIONS = ["new", "record", "open"] as const;
export type NoteAction = (typeof NOTE_ACTIONS)[number];

export const isNoteAction = (value: string): value is NoteAction =>
  (NOTE_ACTIONS as readonly string[]).includes(value);

export type DeepLink =
  | { kind: "auth-callback"; profileId: string; ott: string; state: string }
  | { kind: "auth-error"; profileId: string; state: string; code: string }
  | { kind: "join"; serverOrigin: string; inviteToken: string }
  | { kind: "notes"; action: NoteAction };

export type DeepLinkParseResult = { ok: true; link: DeepLink } | { ok: false; reason: string };

const fail = (reason: string): DeepLinkParseResult => ({ ok: false, reason });

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type ServerOriginResult =
  | { ok: true; origin: string; host: string }
  | { ok: false; reason: string };

/**
 * Validates the address of a server the member is about to trust: `https://` only (plain `http://`
 * just for loopback development), a bare origin with no credentials, path, query or fragment.
 * Returns the normalized origin and its host in the form the browser will actually connect to
 * (internationalized names come back as punycode, so a look-alike domain is visible).
 */
export function parseServerOrigin(input: string): ServerOriginResult {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
    return { ok: false, reason: "Enter a server address." };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "That is not a valid address." };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "The address must not contain a username or password." };
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol === "http:") {
    if (!loopback) return { ok: false, reason: "Only https:// servers are accepted." };
  } else if (url.protocol !== "https:") {
    return { ok: false, reason: "Only https:// servers are accepted." };
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    return { ok: false, reason: "Use the server address only, without a path or query." };
  }
  return { ok: true, origin: url.origin, host: url.host };
}

function single(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 ? values[0]! : null;
}

export function parseDeepLink(raw: string): DeepLinkParseResult {
  if (raw.length === 0 || raw.length > MAX_LINK_LENGTH) return fail("Unsupported link.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail("Unsupported link.");
  }
  if (url.protocol !== DEEP_LINK_SCHEME) return fail("Unsupported link.");
  if (url.username !== "" || url.password !== "" || url.port !== "" || url.hash !== "") {
    return fail("Unsupported link.");
  }

  if (url.hostname === "auth" && url.pathname === "/callback") {
    const profileId = single(url.searchParams, "profile");
    const ott = single(url.searchParams, "ott");
    const state = single(url.searchParams, "state");
    const errorCode = single(url.searchParams, "error");
    if (url.searchParams.has("error") && (errorCode === null || ott !== null)) {
      return fail("The sign-in link is malformed.");
    }
    if (profileId === null || state === null || (ott === null && errorCode === null)) {
      return fail("The sign-in link is incomplete.");
    }
    try {
      assertValidServerProfileId(profileId);
    } catch {
      return fail("The sign-in link names an invalid server.");
    }
    if (errorCode !== null) {
      if (!OAUTH_ERROR_CODE_PATTERN.test(errorCode) || !TOKEN_PATTERN.test(state)) {
        return fail("The sign-in link is malformed.");
      }
      return {
        ok: true,
        link: { kind: "auth-error", profileId, state, code: errorCode.toLowerCase() },
      };
    }
    if (ott === null) return fail("The sign-in link is incomplete.");
    if (!TOKEN_PATTERN.test(ott) || !TOKEN_PATTERN.test(state)) {
      return fail("The sign-in link is malformed.");
    }
    return { ok: true, link: { kind: "auth-callback", profileId, ott, state } };
  }

  if (url.hostname === "join" && (url.pathname === "" || url.pathname === "/")) {
    const server = single(url.searchParams, "server");
    const token = single(url.searchParams, "token");
    if (server === null || token === null) return fail("The invite link is incomplete.");
    if (!TOKEN_PATTERN.test(token)) return fail("The invite link is malformed.");
    const origin = parseServerOrigin(server);
    if (!origin.ok) return fail(origin.reason);
    return { ok: true, link: { kind: "join", serverOrigin: origin.origin, inviteToken: token } };
  }

  if (url.hostname === "notes" && url.search === "") {
    const action = url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname;
    if (isNoteAction(action)) return { ok: true, link: { kind: "notes", action } };
  }

  return fail("Unsupported link.");
}

/**
 * The Convex deployment URL that pairs with a `*.convex.site` address, or `null` when it cannot be
 * derived (self-hosted servers, loopback): the member then enters it by hand.
 */
export function deriveConvexCloudUrl(siteOrigin: string): string | null {
  try {
    const url = new URL(siteOrigin);
    if (url.protocol === "https:" && url.hostname.endsWith(".convex.site")) {
      return `https://${url.hostname.slice(0, -".convex.site".length)}.convex.cloud`;
    }
  } catch {
    // Falls through to null.
  }
  return null;
}

// --- OAuth state nonces -------------------------------------------------------------------------

/** How long a started browser sign-in may take to come back. */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export interface PendingOAuthStore {
  /** Creates (and remembers) a fresh nonce for the profile, replacing any earlier one. */
  begin(profileId: string): string;
  /** `true` once for the nonce this window issued to that profile; never again. */
  consume(profileId: string, state: string): boolean;
}

function randomState(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Nonces of browser sign-ins this window started, in memory only. A `rumik://auth/callback` that
 * carries no matching nonce is unsolicited (login fixation) and is dropped.
 */
export function createPendingOAuthStore(
  options: { now?: () => number; ttlMs?: number; generate?: () => string } = {},
): PendingOAuthStore {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? OAUTH_STATE_TTL_MS;
  const generate = options.generate ?? randomState;
  const pending = new Map<string, { state: string; expiresAt: number }>();
  return {
    begin(profileId) {
      assertValidServerProfileId(profileId);
      const state = generate();
      pending.set(profileId, { state, expiresAt: now() + ttlMs });
      return state;
    },
    consume(profileId, state) {
      const entry = pending.get(profileId);
      if (entry === undefined) return false;
      if (entry.expiresAt < now()) {
        pending.delete(profileId);
        return false;
      }
      if (entry.state !== state) return false;
      pending.delete(profileId);
      return true;
    },
  };
}

/**
 * The `callbackURL` the server redirects the system browser to after Google sign-in. It is also
 * the `errorCallbackURL`: on failure the server appends `error=<code>` to it.
 *
 * It is the sign-in bridge on the profile's own Convex site, not `rumik://auth/callback`: Better
 * Auth's cross-domain plugin appends the one-time token only to a redirect to an exact `http(s)`
 * entry of its `trustedOrigins`, never to a custom scheme. The bridge page then forwards the
 * browser to `rumik://auth/callback?profile=&state=&ott=` (or `&error=`), which `parseDeepLink`
 * accepts.
 *
 * With `loopbackPort` (the app's one-shot listener, RFC 8252 §7.3) the bridge sends the browser to
 * `http://127.0.0.1:<port>/callback?…` instead, which reaches this window in every build: macOS
 * routes `rumik://` only to an installed bundle, never to a `tauri dev` binary.
 */
export function buildAuthCallbackUrl(
  profile: Pick<ServerProfile, "id" | "convexSiteUrl">,
  state: string,
  loopbackPort?: number,
): string {
  assertValidServerProfileId(profile.id);
  const params = new URLSearchParams({ profile: profile.id, state });
  if (loopbackPort !== undefined) {
    if (!Number.isInteger(loopbackPort) || loopbackPort < 1024 || loopbackPort > 65535) {
      throw new Error(`Invalid loopback port: ${loopbackPort}`);
    }
    params.set("port", String(loopbackPort));
  }
  return `${profile.convexSiteUrl.replace(/\/+$/, "")}/auth/desktop/callback?${params.toString()}`;
}

// --- Google sign-in start -----------------------------------------------------------------------

/** The part of the Better Auth client the Google start needs. */
export interface SocialSignInClient {
  signIn: {
    social(input: {
      provider: "google";
      callbackURL: string;
      errorCallbackURL: string;
      disableRedirect: true;
    }): Promise<{
      data: { url?: string | null } | null;
      error: { message?: string; code?: string; status?: number } | null;
    }>;
  };
}

/**
 * Starts the RFC 8252 flow: asks the server for the Google authorization URL (its `state` lives
 * on the server, ours rides in `callbackURL`) and opens it in the system browser, never in the
 * webview. The session arrives later through the server's bridge page: at the app's loopback
 * listener when `startLoopback` gives a port, otherwise through `rumik://auth/callback` (or a link
 * the member pastes). A listener that cannot start falls back to `rumik://`.
 *
 * Returns the authorization URL so the sign-in screen can offer it as a copyable link. It is
 * portable between browser profiles because the OAuth state is kept on the server.
 */
export async function startGoogleSignIn({
  profile,
  authClient,
  pending,
  openExternal,
  startLoopback,
}: {
  profile: Pick<ServerProfile, "id" | "convexSiteUrl">;
  authClient: SocialSignInClient;
  pending: PendingOAuthStore;
  openExternal: (url: string) => Promise<void>;
  /** Opens the app's one-shot `127.0.0.1` listener for this `state` and returns its port. */
  startLoopback?: (state: string) => Promise<number>;
}): Promise<string> {
  const state = pending.begin(profile.id);
  let loopbackPort: number | undefined;
  if (startLoopback) {
    try {
      loopbackPort = await startLoopback(state);
    } catch (error) {
      console.warn("Sign-in loopback listener did not start; using rumik:// instead.", error);
    }
  }
  let callbackUrl: string;
  try {
    callbackUrl = buildAuthCallbackUrl(profile, state, loopbackPort);
  } catch {
    callbackUrl = buildAuthCallbackUrl(profile, state);
  }
  const result = await authClient.signIn.social({
    provider: "google",
    callbackURL: callbackUrl,
    errorCallbackURL: callbackUrl,
    disableRedirect: true,
  });
  const url = result.data?.url;
  if (result.error || typeof url !== "string" || url.length === 0) {
    throw new Error(
      result.error
        ? signInErrorMessage(result.error)
        : "The server did not return a Google sign-in address.",
    );
  }
  await openExternal(url);
  return url;
}

// --- One-time token exchange --------------------------------------------------------------------

/** Where a profile's Better Auth session is persisted (its keychain-backed store). */
export interface ProfileSessionTarget {
  readonly storagePrefix: string;
  readonly storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): Promise<void>;
  };
  allowWrites(): void;
  flush(): Promise<void>;
}

export type AuthCallbackOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: "unknown-profile" | "state-mismatch" | "exchange-failed";
      message: string;
    };

/**
 * Completes a browser sign-in. The nonce must be one this window issued to `link.profileId`; the
 * one-time token is then sent only to that profile's `convexSiteUrl`, and the cookie the server
 * returns is stored only in that profile's keychain-backed session store.
 */
export async function completeAuthCallback({
  link,
  profile,
  pending,
  session,
  fetchImpl = fetch,
  onSessionStored,
}: {
  link: Extract<DeepLink, { kind: "auth-callback" }>;
  /** The profile named by the link, or `null` when this device has no such server. */
  profile: Pick<ServerProfile, "id" | "convexSiteUrl"> | null;
  pending: PendingOAuthStore;
  session: ProfileSessionTarget | null;
  fetchImpl?: typeof fetch;
  /** Called after the cookie is stored, to refresh the Better Auth session atom. */
  onSessionStored?: () => void;
}): Promise<AuthCallbackOutcome> {
  if (profile === null || session === null) {
    return { ok: false, reason: "unknown-profile", message: "That server is not on this device." };
  }
  if (!pending.consume(profile.id, link.state)) {
    return {
      ok: false,
      reason: "state-mismatch",
      message: "That sign-in was not started from this window, so it was ignored.",
    };
  }

  try {
    session.allowWrites();
    const cookieKey = `${session.storagePrefix}_cookie`;
    const base = profile.convexSiteUrl.replace(/\/+$/, "");
    const response = await fetchImpl(`${base}/api/auth/cross-domain/one-time-token/verify`, {
      method: "POST",
      // `Better-Auth-Cookie` (empty when signed out) is what makes the cross-domain plugin return
      // the session as `Set-Better-Auth-Cookie`. Without it the session comes back only as
      // `Set-Cookie`, which a browser never lets script read: the exchange succeeds on the server
      // and the app still gets no session. The official cross-domain client always sends it.
      headers: {
        "content-type": "application/json",
        "Better-Auth-Cookie": getCookie(session.storage.getItem(cookieKey) ?? "{}"),
      },
      credentials: "omit",
      body: JSON.stringify({ token: link.ott }),
    });
    if (!response.ok) throw new Error(`The server refused the sign-in (${response.status}).`);
    const setCookie = response.headers.get("set-better-auth-cookie");
    if (!setCookie) throw new Error("The server did not return a session.");

    await session.storage.setItem(
      cookieKey,
      getSetCookie(setCookie, session.storage.getItem(cookieKey) ?? undefined),
    );
    await session.flush();
    onSessionStored?.();
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      reason: "exchange-failed",
      message: error instanceof Error && error.message ? error.message : "Sign-in failed.",
    };
  }
}
