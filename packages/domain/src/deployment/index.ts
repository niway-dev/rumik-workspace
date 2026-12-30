// Deployment identity published by `GET /.well-known/rumik.json` and the same-origin logo rule.
// Pure TypeScript: no React, no DOM, no I/O. Exposed as `@rumik/domain/deployment`.

export const RUMIK_CLOUD_SITE_URL = "https://adamant-lion-638.convex.site";

export type DeploymentMode = "cloud" | "self-hosted";
export type AuthMethod = "password" | "google";
export type SignupPolicy = "open" | "invite-only";

export interface DeploymentIdentity {
  /** Human-readable name of this deployment (1..80 chars, no control chars). */
  readonly name: string;
  /** Same-origin logo URL relative to this deployment's site origin, or null. */
  readonly logoUrl: string | null;
  /** "cloud" only when RUMIK_INSTANCE_MODE === "cloud"; otherwise "self-hosted". */
  readonly mode: DeploymentMode;
  /** Enabled sign-in methods; always includes "password", includes "google" when OAuth env is set. */
  readonly authMethods: readonly AuthMethod[];
  /** "invite-only" when SIGNUP_INVITE_ONLY === "true"; otherwise "open". */
  readonly signup: SignupPolicy;
  /** Optional customer/cloud web app origin (https, or loopback http in dev). Omitted/undefined when desktop-only. */
  readonly webUrl?: string;
  /** Optional Convex deployment URL (*.convex.cloud or custom) when non-derivable from the site host. */
  readonly convexUrl?: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const DEPLOYMENT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;

/** Longest deployment display name accepted in `DeploymentIdentity.name`. */
export const MAX_DEPLOYMENT_NAME_LENGTH = 80;

/** True when `value` is a hyphenated bare Convex deployment slug (`happy-otter-123`). */
export function isDeploymentSlug(value: string): boolean {
  return value.includes("-") && DEPLOYMENT_SLUG_PATTERN.test(value);
}

/** True when `value` contains an ASCII control character. */
export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value);
}

function isAllowedOriginProtocol(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Resolves `raw` against `deploymentOrigin` and returns the absolute URL only when it stays on that
 * origin, uses `https:` (or `http:` on loopback development hosts) and carries no credentials.
 * Cross-origin, malformed or blank input returns `null` (fail closed).
 */
export function sanitizeLogoUrl(raw: string, deploymentOrigin: string): string | null {
  const value = raw.trim();
  if (value === "" || hasControlCharacters(value)) return null;
  let base: URL;
  try {
    base = new URL(deploymentOrigin);
  } catch {
    return null;
  }
  if (!isAllowedOriginProtocol(base) || base.username !== "" || base.password !== "") return null;
  let resolved: URL;
  try {
    resolved = new URL(value, base.origin);
  } catch {
    return null;
  }
  if (!isAllowedOriginProtocol(resolved)) return null;
  if (resolved.username !== "" || resolved.password !== "") return null;
  if (resolved.origin !== base.origin) return null;
  return resolved.href;
}

/** Boolean form of `sanitizeLogoUrl`; `null` is never a valid logo. */
export function isSameOriginLogoUrl(url: string | null, deploymentOrigin: string): boolean {
  return url !== null && sanitizeLogoUrl(url, deploymentOrigin) !== null;
}

function normalizedOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.origin === "null") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Decides how a deployment is shown. Only a deployment whose JSON says `"cloud"` AND whose origin
 * is one the client build trusts as Rumik Cloud gets the Cloud tag and "Hosted by Rumik"; every
 * other deployment renders as self-hosted with its exact host.
 */
export function resolveDisplayMode(
  identity: Pick<DeploymentIdentity, "mode">,
  deploymentOrigin: string,
  trustedCloudOrigins: readonly string[],
): DeploymentMode {
  if (identity.mode !== "cloud") return "self-hosted";
  const origin = normalizedOrigin(deploymentOrigin);
  if (origin === null) return "self-hosted";
  return trustedCloudOrigins.some((trusted) => normalizedOrigin(trusted) === origin)
    ? "cloud"
    : "self-hosted";
}

/**
 * Builds the canonical v2 web join-link text: `https://rumik.dev/join#<slug>/<token>` for a
 * `*.convex.site` origin and `https://rumik.dev/join#<encoded-origin>/<token>` otherwise.
 * Callers validate the origin and token first.
 */
export function formatJoinLink(serverOrigin: string, token: string): string {
  let target = serverOrigin;
  try {
    const url = new URL(serverOrigin);
    if (
      url.protocol === "https:" &&
      url.port === "" &&
      url.origin === serverOrigin &&
      url.hostname.endsWith(".convex.site")
    ) {
      const slug = url.hostname.slice(0, -".convex.site".length);
      if (isDeploymentSlug(slug)) target = slug;
    }
  } catch {
    target = serverOrigin;
  }
  const encodedTarget = target === serverOrigin ? encodeURIComponent(serverOrigin) : target;
  return `https://rumik.dev/join#${encodedTarget}/${token}`;
}
