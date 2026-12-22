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
import type { FetchPort } from "./convexManagement";
import { checkServerOrigin } from "./origin";

const IDENTITY_CACHE_KEY_PREFIX = "rumik.deploymentIdentity.v1:";
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 16_384;

export type FetchIdentityResult =
  | { ok: true; identity: DeploymentIdentity; fetchedAt: number }
  | { ok: false; reason: "not-a-rumik-workspace" | "unreachable"; detail: string };

export interface FetchDeploymentIdentityOptions {
  fetchImpl?: FetchPort;
  timeoutMs?: number;
  maxBytes?: number;
}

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

function notARumik(detail: string): FetchIdentityResult {
  return { ok: false, reason: "not-a-rumik-workspace", detail };
}

function unreachable(detail: string): FetchIdentityResult {
  return { ok: false, reason: "unreachable", detail };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function looksLikeRedirect(error: unknown, depth = 0): boolean {
  if (depth > 3 || !(error instanceof Error)) return false;
  if (/redirect/i.test(error.message)) return true;
  const cause = (error as { cause?: unknown }).cause;
  return cause === undefined ? false : looksLikeRedirect(cause, depth + 1);
}

async function readBoundedBody(
  response: Awaited<ReturnType<FetchPort>>,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; detail: string }> {
  if (response.body === undefined || response.body === null) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { ok: false, detail: "The workspace identity response is too large." };
    }
    return { ok: true, text };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, detail: "The workspace identity response is too large." };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

function createDeadline(timeoutMs: number, controller: AbortController) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const error = new Error("The workspace did not answer in time.");
  error.name = "TimeoutError";
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(error);
    }, timeoutMs);
  });
  return {
    error,
    promise,
    clear: () => {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

const defaultFetchPort: FetchPort = (url, init) => fetch(url, init);

/**
 * Credential-less fetch and validation of a deployment's `GET /.well-known/rumik.json`.
 * Enforces a 5 s timeout, a 16 KiB streaming byte cap and `redirect: "error"`; returns a typed
 * result for every failure and never throws.
 */
export async function fetchDeploymentIdentity(
  siteOrigin: string,
  options: FetchDeploymentIdentityOptions = {},
): Promise<FetchIdentityResult> {
  const originCheck = checkServerOrigin(siteOrigin);
  if (!originCheck.ok) return notARumik(originCheck.reason);
  const origin = originCheck.origin;
  const fetchImpl = options.fetchImpl ?? defaultFetchPort;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const controller = new AbortController();
  const deadline = createDeadline(timeoutMs, controller);
  try {
    const response = await Promise.race([
      fetchImpl(`${origin}/.well-known/rumik.json`, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        headers: { accept: "application/json" },
        signal: controller.signal,
      }),
      deadline.promise,
    ]);
    if (response.status >= 300 && response.status < 400) {
      return notARumik("The workspace redirected the identity request.");
    }
    if (!response.ok || response.status !== 200) {
      return notARumik(`The workspace answered with HTTP ${response.status}.`);
    }
    const contentType = response.headers?.get("content-type")?.toLowerCase() ?? "";
    if (!contentType.includes("application/json")) {
      return notARumik("The workspace did not answer with JSON.");
    }
    const body = await Promise.race([readBoundedBody(response, maxBytes), deadline.promise]);
    if (!body.ok) return notARumik(body.detail);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.text);
    } catch {
      return notARumik("The workspace identity is not valid JSON.");
    }
    try {
      return {
        ok: true,
        identity: validateDeploymentIdentity(parsed, origin),
        fetchedAt: Date.now(),
      };
    } catch (error) {
      return notARumik(
        error instanceof ByocError ? error.message : "The workspace identity is not valid.",
      );
    }
  } catch (error) {
    if (error === deadline.error || controller.signal.aborted || isAbortError(error)) {
      return unreachable("The workspace did not answer in time.");
    }
    if (looksLikeRedirect(error)) {
      return notARumik("The workspace redirected the identity request.");
    }
    return unreachable("The workspace could not be reached.");
  } finally {
    deadline.clear();
  }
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

function writeCacheEntry(
  storage: IdentityCacheStorage,
  key: string,
  entry: IdentityCacheEntry,
): void {
  try {
    storage.setItem(key, JSON.stringify(entry));
  } catch {
    return;
  }
}

function removeCacheEntry(storage: IdentityCacheStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    return;
  }
}

function readCacheEntry(
  storage: IdentityCacheStorage,
  siteOrigin: string,
): IdentityCacheEntry | null {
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
}

/**
 * Per-device deployment identity cache over an injected storage (window.localStorage on clients).
 * Keys are normalized site origins; corrupt or schema-invalid entries read as absent.
 */
export function createIdentityCache(storage: IdentityCacheStorage): DeploymentIdentityCache {
  const read = (siteOrigin: string): IdentityCacheEntry | null =>
    readCacheEntry(storage, siteOrigin);
  const write = (
    siteOrigin: string,
    identity: DeploymentIdentity,
    fetchedAt = Date.now(),
  ): IdentityCacheEntry => {
    const key = cacheKey(siteOrigin);
    if (key !== null) writeCacheEntry(storage, key, { identity, fetchedAt });
    return { identity, fetchedAt };
  };
  const clear = (siteOrigin: string): void => {
    const key = cacheKey(siteOrigin);
    if (key !== null) removeCacheEntry(storage, key);
  };
  const isStale = (
    siteOrigin: string,
    now = Date.now(),
    maxAgeMs = IDENTITY_CACHE_MAX_AGE_MS,
  ): boolean => {
    const entry = read(siteOrigin);
    return entry === null || entry.fetchedAt > now || now - entry.fetchedAt > maxAgeMs;
  };
  return { read, write, clear, isStale };
}
