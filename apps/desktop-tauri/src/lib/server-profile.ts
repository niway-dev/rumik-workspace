/**
 * Server profile scoping for the desktop client.
 *
 * Today the desktop launches against the build's default server (`VITE_CONVEX_URL` /
 * `VITE_CONVEX_SITE_URL`) under `DEFAULT_SERVER_PROFILE_ID`. Scoping auth storage, Better Auth
 * clients and remembered account caches by `ServerProfile.id` keeps single-server flows unchanged
 * while letting multiple servers/accounts stay strictly isolated.
 */

export const DEFAULT_SERVER_PROFILE_ID = "default";

const PROFILE_ID_PATTERN = /^[a-z0-9._-]{1,128}$/;

/** How the member reached a server; shown as a badge in the switcher. */
export type ServerKind = "byoc" | "invited" | "trial" | "self-hosted";

export const SERVER_KINDS: readonly ServerKind[] = ["byoc", "invited", "trial", "self-hosted"];

export function isServerKind(value: unknown): value is ServerKind {
  return typeof value === "string" && (SERVER_KINDS as readonly string[]).includes(value);
}

/**
 * Non-secret connection metadata for one server. Auth tokens never live here: they stay in the OS
 * keychain slot `rumik.auth.<id>` (`auth-session-store.ts`).
 */
export interface ServerProfile {
  /** Stable identifier scoping auth sessions and local caches for one server/account slot. */
  readonly id: string;
  /** Name the member sees in the switcher. */
  readonly label: string;
  readonly kind: ServerKind;
  /** Convex deployment URL (`*.convex.cloud`). */
  readonly convexUrl: string;
  /** Convex HTTP site URL (`*.convex.site`) where Better Auth routes are hosted. */
  readonly convexSiteUrl: string;
  /** The web app of this server, where an account is created. */
  readonly webUrl?: string;
  /** Email of the last account that signed in here; a display hint, never a credential. */
  readonly lastEmail?: string;
}

/** The host of a profile's Convex site, or the raw value when it is not a URL. */
export function serverHost(profile: Pick<ServerProfile, "convexSiteUrl">): string {
  try {
    return new URL(profile.convexSiteUrl).host;
  } catch {
    return profile.convexSiteUrl ?? "";
  }
}

/**
 * Matches the Rust `auth_session::account_key` validation so invalid ids fail fast before IPC.
 * Strictly lowercase ASCII prevents case-insensitive collisions on Windows Credential Manager.
 */
export function assertValidServerProfileId(profileId: string): void {
  if (!PROFILE_ID_PATTERN.test(profileId) || profileId === "." || profileId === "..") {
    throw new Error(
      `Invalid server profile id "${profileId}": expected 1..128 lowercase ASCII letters, digits, '.', '_' or '-'.`,
    );
  }
}

/**
 * Better Auth `crossDomainClient` storage prefix for a server profile.
 */
export function serverProfileStoragePrefix(profileId: string): string {
  assertValidServerProfileId(profileId);
  return `rumik-auth-${profileId}`;
}

export function createServerProfile(input: {
  id: string;
  convexUrl: string;
  convexSiteUrl: string;
  label?: string;
  kind?: ServerKind;
  webUrl?: string;
  lastEmail?: string;
}): ServerProfile {
  assertValidServerProfileId(input.id);
  const label = input.label?.trim();
  return {
    id: input.id,
    label: label ? label : serverHost({ convexSiteUrl: input.convexSiteUrl }),
    kind: input.kind ?? "byoc",
    convexUrl: input.convexUrl,
    convexSiteUrl: input.convexSiteUrl,
    ...(input.webUrl ? { webUrl: input.webUrl } : {}),
    ...(input.lastEmail ? { lastEmail: input.lastEmail } : {}),
  };
}

export function createDefaultServerProfile(
  env: {
    convexUrl?: string;
    convexSiteUrl?: string;
  } = {},
): ServerProfile {
  return createServerProfile({
    id: DEFAULT_SERVER_PROFILE_ID,
    convexUrl: env.convexUrl ?? import.meta.env.VITE_CONVEX_URL,
    convexSiteUrl: env.convexSiteUrl ?? import.meta.env.VITE_CONVEX_SITE_URL,
    webUrl: import.meta.env.VITE_WEB_URL,
  });
}
