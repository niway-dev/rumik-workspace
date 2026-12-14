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

export interface AuthSessionStore {
  readonly profileId: string;
  readonly storagePrefix: string;
  readonly storage: SyncAuthStorage;
  /** Hydrates the in-memory cache from Rust secure storage and runs one-time legacy migration. */
  hydrate(): Promise<void>;
  /** Clears ONLY this profile's in-memory cache and its secure storage slot. */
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
  let generation = 0;
  let writeQueue: Promise<void> = Promise.resolve();

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = writeQueue.then(task, task);
    writeQueue = run.catch(() => {});
    return run;
  };

  const storage: SyncAuthStorage = {
    getItem(key: string): string | null {
      return cache.get(key) ?? null;
    },
    setItem(key: string, value: string): Promise<void> {
      cache.set(key, value);
      const targetGeneration = ++generation;
      const snapshot = serializeCache(cache);
      // `crossDomainClient` calls `setItem` both awaited and fire-and-forget, so swallow
      // persistence errors after reporting them rather than triggering unhandled rejections.
      return enqueue(async () => {
        if (generation !== targetGeneration) return;
        await persistence.set(profileId, snapshot);
      }).catch((error: unknown) => {
        onPersistenceError(error);
      });
    },
  };

  const hydrate = async (): Promise<void> => {
    const startGeneration = generation;
    const raw = await persistence.get(profileId);

    // If a write or clear landed while hydration was in flight, do not clobber the newer state.
    if (generation !== startGeneration) return;

    cache.clear();
    if (raw !== null) {
      const parsed = parseStoredPayload(raw);
      for (const [key, value] of Object.entries(parsed)) {
        cache.set(key, value);
      }
    }

    if (!migrateLegacy) return;

    const legacyCookie = safeReadLocalStorage(LEGACY_BETTER_AUTH_COOKIE_KEY);
    const legacySessionData = safeReadLocalStorage(LEGACY_BETTER_AUTH_SESSION_DATA_KEY);
    if (legacyCookie === null && legacySessionData === null) return;

    // Only copy legacy values when this profile has no secure session yet; either way, delete
    // the plaintext legacy keys from `localStorage` once the secure store holds the session.
    if (raw === null && cache.size === 0) {
      if (legacyCookie !== null) {
        cache.set(cookieKey, legacyCookie);
      }
      if (legacySessionData !== null) {
        cache.set(sessionDataKey, legacySessionData);
      }
      const targetGeneration = ++generation;
      const snapshot = serializeCache(cache);
      await enqueue(async () => {
        if (generation !== targetGeneration) return;
        await persistence.set(profileId, snapshot);
      });
    }

    safeRemoveLocalStorage(LEGACY_BETTER_AUTH_COOKIE_KEY);
    safeRemoveLocalStorage(LEGACY_BETTER_AUTH_SESSION_DATA_KEY);
  };

  const clear = async (): Promise<void> => {
    cache.clear();
    const targetGeneration = ++generation;
    await enqueue(async () => {
      if (generation !== targetGeneration) return;
      await persistence.clear(profileId);
    });
  };

  const flush = async (): Promise<void> => {
    await writeQueue;
  };

  return {
    profileId,
    storagePrefix,
    storage,
    hydrate,
    clear,
    flush,
  };
}
