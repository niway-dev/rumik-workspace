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

export interface ServerProfile {
  /** Stable identifier scoping auth sessions and local caches for one server/account slot. */
  readonly id: string;
  /** Convex deployment URL (`*.convex.cloud`). */
  readonly convexUrl: string;
  /** Convex HTTP site URL (`*.convex.site`) where Better Auth routes are hosted. */
  readonly convexSiteUrl: string;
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
}): ServerProfile {
  assertValidServerProfileId(input.id);
  return {
    id: input.id,
    convexUrl: input.convexUrl,
    convexSiteUrl: input.convexSiteUrl,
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
  });
}
