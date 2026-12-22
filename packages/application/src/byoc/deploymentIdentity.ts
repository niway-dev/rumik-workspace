import {
  hasControlCharacters,
  MAX_DEPLOYMENT_NAME_LENGTH,
  sanitizeLogoUrl,
  type AuthMethod,
  type DeploymentIdentity,
  type DeploymentMode,
  type SignupPolicy,
} from "@rumik/domain/deployment";

import { ByocError } from "./errors";
import { checkServerOrigin } from "./origin";

const IDENTITY_CACHE_KEY_PREFIX = "rumik.deploymentIdentity.v1:";

/** Cached deployment identity metadata is refreshed after five minutes. */
export const IDENTITY_CACHE_MAX_AGE_MS = 5 * 60 * 1000;

export interface IdentityCacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface IdentityCacheEntry {
  readonly identity: DeploymentIdentity;
  readonly fetchedAt: number;
}

export interface DeploymentIdentityCache {
  read(siteOrigin: string): IdentityCacheEntry | null;
  write(siteOrigin: string, identity: DeploymentIdentity, fetchedAt?: number): IdentityCacheEntry;
  clear(siteOrigin: string): void;
  isStale(siteOrigin: string, now?: number, maxAgeMs?: number): boolean;
}

function invalidIdentity(message: string): ByocError {
  return new ByocError("INVALID_RESPONSE", message);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireName(raw: unknown): string {
  if (typeof raw !== "string") throw invalidIdentity("The workspace name is missing.");
  const name = raw.trim();
  if (name.length < 1 || name.length > MAX_DEPLOYMENT_NAME_LENGTH || hasControlCharacters(name)) {
    throw invalidIdentity("The workspace name is not valid.");
  }
  return name;
}

function requireAuthMethods(raw: unknown): AuthMethod[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalidIdentity("The workspace needs at least one sign-in method.");
  }
  const methods: AuthMethod[] = [];
  for (const method of raw) {
    if (method !== "password" && method !== "google") {
      throw invalidIdentity("The workspace lists an unknown sign-in method.");
    }
    if (!methods.includes(method)) methods.push(method);
  }
  return methods;
}

function requireOptionalOrigin(raw: unknown, field: "webUrl" | "convexUrl"): string | undefined {
  if (raw === undefined) return undefined;
  const check = checkServerOrigin(raw);
  if (!check.ok) throw invalidIdentity(`The workspace ${field} is not a valid origin.`);
  return check.origin;
}

function requireLogoUrl(raw: unknown, deploymentOrigin: string): string | null {
  if (raw === null) return null;
  if (typeof raw !== "string") throw invalidIdentity("The workspace logo URL is not valid.");
  return sanitizeLogoUrl(raw, deploymentOrigin);
}

/**
 * Validates a `rumik.json` document. Throws `ByocError("INVALID_RESPONSE")` on any schema
 * violation; a cross-origin or malformed `logoUrl` is the one tolerated bad value and becomes
 * `null`.
 */
export function validateDeploymentIdentity(
  raw: unknown,
  deploymentOrigin: string,
): DeploymentIdentity {
  if (!isPlainRecord(raw)) throw invalidIdentity("The workspace identity is not an object.");
  const name = requireName(raw.name);
  const mode = raw.mode;
  if (mode !== "cloud" && mode !== "self-hosted") {
    throw invalidIdentity("The workspace mode is not valid.");
  }
  const authMethods = requireAuthMethods(raw.authMethods);
  const signup = raw.signup;
  if (signup !== "open" && signup !== "invite-only") {
    throw invalidIdentity("The workspace signup policy is not valid.");
  }
  const logoUrl = requireLogoUrl(raw.logoUrl, deploymentOrigin);
  const webUrl = requireOptionalOrigin(raw.webUrl, "webUrl");
  const convexUrl = requireOptionalOrigin(raw.convexUrl, "convexUrl");
  return {
    name,
    logoUrl,
    mode: mode satisfies DeploymentMode,
    authMethods,
    signup: signup satisfies SignupPolicy,
    ...(webUrl === undefined ? {} : { webUrl }),
    ...(convexUrl === undefined ? {} : { convexUrl }),
  };
}

function normalizeOrigin(siteOrigin: string): string | null {
  try {
    const url = new URL(siteOrigin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function cacheKey(siteOrigin: string): string | null {
  const origin = normalizeOrigin(siteOrigin);
  return origin === null ? null : `${IDENTITY_CACHE_KEY_PREFIX}${origin}`;
}

/**
 * Per-device deployment identity cache over an injected storage (window.localStorage on clients).
 * Keys are normalized site origins; corrupt or schema-invalid entries read as absent.
 */
export function createIdentityCache(storage: IdentityCacheStorage): DeploymentIdentityCache {
  return {
    read(siteOrigin) {
      const origin = normalizeOrigin(siteOrigin);
      const key = cacheKey(siteOrigin);
      if (origin === null || key === null) return null;
      try {
        const raw = storage.getItem(key);
        if (raw === null) return null;
        const parsed: unknown = JSON.parse(raw);
        if (!isPlainRecord(parsed) || typeof parsed.fetchedAt !== "number") return null;
        if (!Number.isFinite(parsed.fetchedAt)) return null;
        return {
          identity: validateDeploymentIdentity(parsed.identity, origin),
          fetchedAt: parsed.fetchedAt,
        };
      } catch {
        return null;
      }
    },
    write(siteOrigin, identity, fetchedAt = Date.now()) {
      const key = cacheKey(siteOrigin);
      if (key !== null) {
        try {
          storage.setItem(key, JSON.stringify({ identity, fetchedAt }));
        } catch {
          // A refused storage write leaves the in-memory identity usable; caching is best effort.
        }
      }
      return { identity, fetchedAt };
    },
    clear(siteOrigin) {
      const key = cacheKey(siteOrigin);
      if (key === null) return;
      try {
        storage.removeItem(key);
      } catch {
        // A refused removal is harmless; the next read treats a corrupt entry as absent.
      }
    },
    isStale(siteOrigin, now = Date.now(), maxAgeMs = IDENTITY_CACHE_MAX_AGE_MS) {
      const entry = this.read(siteOrigin);
      return entry === null || now - entry.fetchedAt > maxAgeMs;
    },
  };
}
