// Deployment identity published by `GET /.well-known/rumik.json` and the same-origin logo rule.
// Pure TypeScript: no React, no DOM, no I/O. Exposed as `@rumik/domain/deployment`.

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

/** Longest deployment display name accepted in `DeploymentIdentity.name`. */
export const MAX_DEPLOYMENT_NAME_LENGTH = 80;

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
