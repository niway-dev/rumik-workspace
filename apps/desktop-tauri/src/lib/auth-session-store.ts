import { commands } from "@/bindings";
import {
  DEFAULT_SERVER_PROFILE_ID,
  assertValidServerProfileId,
  serverProfileStoragePrefix,
} from "./server-profile";

/** Legacy global `crossDomainClient` keys written to `localStorage` before keychain isolation. */
export const LEGACY_BETTER_AUTH_COOKIE_KEY = "better-auth_cookie";
export const LEGACY_BETTER_AUTH_SESSION_DATA_KEY = "better-auth_session_data";

/** Async persistence backend for one profile's serialized session blob (OS keychain in Tauri). */
export interface AuthSessionPersistence {
  get(profileId: string): Promise<string | null>;
  set(profileId: string, value: string): Promise<void>;
  clear(profileId: string): Promise<void>;
}

/** Synchronous storage contract required by `@convex-dev/better-auth`'s `crossDomainClient`. */
export interface SyncAuthStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): Promise<void>;
}

export type AuthSessionHydrationState = "idle" | "ready" | "failed";

export interface AuthSessionStoreSnapshot {
  readonly hydrationState: AuthSessionHydrationState;
  readonly hydrationError: string | null;
  readonly persistenceError: string | null;
  readonly sealed: boolean;
}

export interface AuthSessionStore {
  readonly profileId: string;
  readonly storagePrefix: string;
  readonly storage: SyncAuthStorage;
  /** Current observable state (compatible with React's `useSyncExternalStore`). */
  getSnapshot(): AuthSessionStoreSnapshot;
  /** Subscribes to hydration, persistence error, and sealed-state changes. */
  subscribe(listener: () => void): () => void;
  /**
   * Whether the cache holds a session cookie that has not expired. It reads the in-memory cache
   * only (no network, no keychain call), so it is a local fact the boot sequence can act on at
   * once. A stored cookie the server has since revoked still answers `true`: the server decides.
   */
  hasSession(): boolean;
  /** Hydrates the in-memory cache from Rust secure storage and runs one-time legacy migration. */
  hydrate(): Promise<void>;
  /** Unseals the store so an explicit new sign-in can write cookies after `clear()`. */
  allowWrites(): void;
  /** Clears ONLY this profile's in-memory cache and its secure storage slot, sealing writes. */
  clear(): Promise<void>;
  /** Waits for every queued async persistence write for this profile to finish. */
  flush(): Promise<void>;
}

export interface CreateAuthSessionStoreOptions {
  /** Persistence backend; defaults to the Rust OS keychain Tauri commands. */
  persistence?: AuthSessionPersistence;
  /**
   * Whether `hydrate()` migrates legacy `better-auth_cookie` / `better-auth_session_data` entries
   * from `localStorage`. Defaults to `true` for the default server profile only.
   */
  migrateLegacyLocalStorage?: boolean;
  /** Called if a fire-and-forget `setItem` persistence write fails. */
  onPersistenceError?: (error: unknown) => void;
}

export const tauriAuthSessionPersistence: AuthSessionPersistence = {
  get: (profileId) => commands.authSessionGet(profileId),
  set: async (profileId, value) => {
    await commands.authSessionSet(profileId, value);
  },
  clear: async (profileId) => {
    await commands.authSessionClear(profileId);
  },
};

/** In-memory persistence backend for unit tests (never touches an OS keychain or `localStorage`). */
export function createMemoryAuthSessionPersistence(): AuthSessionPersistence & {
  readonly entries: Map<string, string>;
} {
  const entries = new Map<string, string>();
  return {
    entries,
    async get(profileId) {
      return entries.get(profileId) ?? null;
    },
    async set(profileId, value) {
      entries.set(profileId, value);
    },
    async clear(profileId) {
      entries.delete(profileId);
    },
  };
}

function parseStoredPayload(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const entries: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        entries[key] = value;
      }
    }
    return entries;
  } catch {
    return {};
  }
}

function serializeCache(cache: Map<string, string>): string {
  const entries: Record<string, string> = {};
  for (const [key, value] of cache.entries()) {
    entries[key] = value;
  }
  return JSON.stringify(entries);
}

function safeReadLocalStorage(key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeRemoveLocalStorage(key: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(key);
  } catch {
    // Best-effort cleanup when localStorage is unavailable.
  }
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unknown secure storage error";
}

/**
 * Per-profile synchronous in-memory storage adapter for `crossDomainClient`.
 *
 * `crossDomainClient` reads cookies synchronously (`getItem`), so this adapter keeps one isolated
 * in-memory `Map` per `profileId`, hydrates it asynchronously from Rust secure storage before the
 * auth provider mounts, persists every `setItem` write asynchronously through a serialized queue,
 * and never writes auth cookies to `localStorage`.
 */
export function createAuthSessionStore(
  profileId: string,
  options: CreateAuthSessionStoreOptions = {},
): AuthSessionStore {
  assertValidServerProfileId(profileId);

  const persistence = options.persistence ?? tauriAuthSessionPersistence;
  const migrateLegacy =
    options.migrateLegacyLocalStorage ?? profileId === DEFAULT_SERVER_PROFILE_ID;
  const onPersistenceError =
    options.onPersistenceError ??
    ((error: unknown) => {
      console.error(`[auth-session-store:${profileId}] persistence failed`, error);
    });
  const storagePrefix = serverProfileStoragePrefix(profileId);
  const cookieKey = `${storagePrefix}_cookie`;
  const sessionDataKey = `${storagePrefix}_session_data`;

  const cache = new Map<string, string>();
  const listeners = new Set<() => void>();
  let snapshot: AuthSessionStoreSnapshot = {
    hydrationState: "idle",
    hydrationError: null,
    persistenceError: null,
    sealed: false,
  };
  let generation = 0;
  let writeQueue: Promise<void> = Promise.resolve();
  // True from `clear()` until the keychain slot is confirmed deleted (or overwritten by a newer
  // successful write). While set, `hydrate()` retries the delete instead of re-importing the
  // session that sign-out failed to remove.
  let pendingClear = false;

  const updateSnapshot = (patch: Partial<AuthSessionStoreSnapshot>): void => {
    const next: AuthSessionStoreSnapshot = { ...snapshot, ...patch };
    if (
      next.hydrationState === snapshot.hydrationState &&
      next.hydrationError === snapshot.hydrationError &&
      next.persistenceError === snapshot.persistenceError &&
      next.sealed === snapshot.sealed
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) {
      listener();
    }
  };

  const reportPersistenceError = (error: unknown): void => {
    updateSnapshot({ persistenceError: formatErrorMessage(error) });
    onPersistenceError(error);
  };

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = writeQueue.then(task, task);
    writeQueue = run.catch(() => {});
    return run;
  };

  const getSnapshot = (): AuthSessionStoreSnapshot => snapshot;

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const allowWrites = (): void => {
    updateSnapshot({ sealed: false });
  };

  const storage: SyncAuthStorage = {
    getItem(key: string): string | null {
      return cache.get(key) ?? null;
    },
    setItem(key: string, value: string): Promise<void> {
      // Drop late in-flight writes after sign-out until an explicit new sign-in or hydrate.
      if (snapshot.sealed) {
        return Promise.resolve();
      }
      cache.set(key, value);
      const targetGeneration = ++generation;
      // If hydration failed (keychain locked/unavailable), keep in-session memory usable without
      // overwriting the unreadable keychain slot until a retry hydrate() succeeds.
      if (snapshot.hydrationState === "failed") {
        return Promise.resolve();
      }
      const serialized = serializeCache(cache);
      // `crossDomainClient` calls `setItem` both awaited and fire-and-forget, so swallow
      // persistence errors after reporting them rather than triggering unhandled rejections.
      return enqueue(async () => {
        if (
          generation !== targetGeneration ||
          snapshot.sealed ||
          snapshot.hydrationState === "failed"
        ) {
          return;
        }
        await persistence.set(profileId, serialized);
        // A successful write replaces whatever a failed sign-out left in the keychain slot.
        pendingClear = false;
        if (snapshot.persistenceError !== null) {
          updateSnapshot({ persistenceError: null });
        }
      }).catch((error: unknown) => {
        reportPersistenceError(error);
      });
    },
  };

  /** Persists the whole in-memory cache as the keychain slot's new value. */
  const persistCache = async (): Promise<void> => {
    const targetGeneration = ++generation;
    const serialized = serializeCache(cache);
    try {
      await enqueue(async () => {
        if (generation !== targetGeneration || snapshot.sealed) return;
        await persistence.set(profileId, serialized);
        pendingClear = false;
      });
    } catch (error: unknown) {
      reportPersistenceError(error);
      throw error;
    }
  };

  const hydrate = async (): Promise<void> => {
    // A sign-out that could not delete the keychain slot left the old session behind. Retry the
    // delete before reading, or the read would re-import that session and unseal the store.
    if (pendingClear) {
      try {
        await enqueue(async () => {
          await persistence.clear(profileId);
          pendingClear = false;
        });
      } catch (error: unknown) {
        updateSnapshot({
          hydrationState: "failed",
          hydrationError: formatErrorMessage(error),
        });
        throw error;
      }
    }

    const startGeneration = generation;
    const wasFailed = snapshot.hydrationState === "failed";
    let raw: string | null;
    try {
      raw = await persistence.get(profileId);
    } catch (error: unknown) {
      updateSnapshot({
        hydrationState: "failed",
        hydrationError: formatErrorMessage(error),
      });
      throw error;
    }

    if (generation !== startGeneration) {
      // A write or clear landed while the keychain was being read.
      if (snapshot.sealed) {
        // Sign-out won: never import the session it removed. Once its delete has settled, the
        // keychain is known readable, so leave "failed" unless that delete itself failed.
        await writeQueue;
        if (!pendingClear) {
          updateSnapshot({ hydrationState: "ready", hydrationError: null });
        }
        return;
      }
      // A newer in-memory session won: keep it (the keychain value may be older), leave "failed"
      // and persist it over the slot.
      updateSnapshot({
        hydrationState: "ready",
        hydrationError: null,
        persistenceError: null,
      });
      await persistCache();
    } else if (raw !== null) {
      cache.clear();
      const parsed = parseStoredPayload(raw);
      for (const [key, value] of Object.entries(parsed)) {
        cache.set(key, value);
      }
      updateSnapshot({
        hydrationState: "ready",
        hydrationError: null,
        persistenceError: null,
        sealed: false,
      });
    } else if (wasFailed && cache.size > 0) {
      // Retry succeeded and confirmed the keychain slot is empty: unseal/ready and persist the
      // in-memory session accumulated while the keychain was unavailable.
      updateSnapshot({
        hydrationState: "ready",
        hydrationError: null,
        persistenceError: null,
        sealed: false,
      });
      await persistCache();
    } else {
      cache.clear();
      updateSnapshot({
        hydrationState: "ready",
        hydrationError: null,
        persistenceError: null,
        sealed: false,
      });
    }

    if (!migrateLegacy) return;

    const legacyCookie = safeReadLocalStorage(LEGACY_BETTER_AUTH_COOKIE_KEY);
    const legacySessionData = safeReadLocalStorage(LEGACY_BETTER_AUTH_SESSION_DATA_KEY);
    if (legacyCookie === null && legacySessionData === null) return;

    // Only copy legacy values when this profile has no secure session yet; either way, delete
    // the plaintext legacy keys from `localStorage` only after secure persistence succeeds.
    if (raw === null && cache.size === 0) {
      if (legacyCookie !== null) {
        cache.set(cookieKey, legacyCookie);
      }
      if (legacySessionData !== null) {
        cache.set(sessionDataKey, legacySessionData);
      }
      const targetGeneration = ++generation;
      const serialized = serializeCache(cache);
      let persisted = false;
      try {
        await enqueue(async () => {
          if (generation !== targetGeneration || snapshot.sealed) return;
          await persistence.set(profileId, serialized);
          persisted = true;
        });
      } catch (error: unknown) {
        reportPersistenceError(error);
        throw error;
      }
      if (!persisted) return;
    }

    safeRemoveLocalStorage(LEGACY_BETTER_AUTH_COOKIE_KEY);
    safeRemoveLocalStorage(LEGACY_BETTER_AUTH_SESSION_DATA_KEY);
  };

  const clear = async (): Promise<void> => {
    updateSnapshot({ sealed: true });
    cache.clear();
    pendingClear = true;
    const targetGeneration = ++generation;
    await enqueue(async () => {
      if (generation !== targetGeneration) {
        // A newer unsealed write overwrites the slot; a newer clear owns the delete.
        if (!snapshot.sealed) pendingClear = false;
        return;
      }
      await persistence.clear(profileId);
      pendingClear = false;
      if (snapshot.persistenceError !== null) {
        updateSnapshot({ persistenceError: null });
      }
    });
  };

  const flush = async (): Promise<void> => {
    await writeQueue;
  };

  const hasSession = (): boolean => {
    const raw = cache.get(cookieKey);
    if (raw === undefined) return false;
    try {
      const cookies: unknown = JSON.parse(raw);
      if (typeof cookies !== "object" || cookies === null) return false;
      const now = Date.now();
      return Object.entries(cookies).some(([name, entry]) => {
        if (!name.includes("session_token")) return false;
        if (typeof entry !== "object" || entry === null) return false;
        const { value, expires } = entry as { value?: unknown; expires?: unknown };
        if (typeof value !== "string" || value === "") return false;
        if (typeof expires === "string") {
          const at = Date.parse(expires);
          if (!Number.isNaN(at) && at <= now) return false;
        }
        return true;
      });
    } catch {
      return false;
    }
  };

  return {
    profileId,
    storagePrefix,
    storage,
    getSnapshot,
    subscribe,
    hasSession,
    hydrate,
    allowWrites,
    clear,
    flush,
  };
}
