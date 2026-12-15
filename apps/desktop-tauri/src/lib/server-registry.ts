import {
  DEFAULT_SERVER_PROFILE_ID,
  assertValidServerProfileId,
  createDefaultServerProfile,
  createServerProfile,
  isServerKind,
  type ServerProfile,
} from "./server-profile";

/** `localStorage` key of the registry. Holds connection metadata only, never a token or cookie. */
export const SERVER_REGISTRY_KEY = "rumik.servers.v1";

export interface ServerRegistrySnapshot {
  readonly profiles: readonly ServerProfile[];
  /** `null` only while the registry is empty (no configured server and none added yet). */
  readonly activeServerId: string | null;
}

/** The part of `Storage` the registry uses, so tests can inject a throwaway one. */
export type RegistryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface ServerRegistry {
  getSnapshot(): ServerRegistrySnapshot;
  subscribe(listener: () => void): () => void;
  get(id: string): ServerProfile | null;
  /** Adds a profile; throws when its id is taken. Does not change the active server. */
  add(profile: ServerProfile): void;
  /** Merges non-secret metadata (label, last email, web URL) into an existing profile. */
  update(id: string, patch: Partial<Pick<ServerProfile, "label" | "lastEmail" | "webUrl">>): void;
  setActive(id: string): void;
  /**
   * Drops the profile from the list only. Wiping its keychain slot and local caches is the
   * runtime manager's job (`server-runtime.ts`), so this stays a pure metadata store.
   */
  remove(id: string): void;
  /** A free profile id derived from `base` (lowercase, `[a-z0-9._-]`). */
  uniqueId(base: string): string;
}

function readProfile(value: unknown): ServerProfile | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const { id, label, kind, convexUrl, convexSiteUrl, webUrl, lastEmail } = raw;
  if (
    typeof id !== "string" ||
    typeof convexUrl !== "string" ||
    typeof convexSiteUrl !== "string"
  ) {
    return null;
  }
  try {
    assertValidServerProfileId(id);
    return createServerProfile({
      id,
      convexUrl,
      convexSiteUrl,
      label: typeof label === "string" ? label : undefined,
      kind: isServerKind(kind) ? kind : undefined,
      webUrl: typeof webUrl === "string" ? webUrl : undefined,
      lastEmail: typeof lastEmail === "string" ? lastEmail : undefined,
    });
  } catch {
    return null;
  }
}

function readStored(storage: RegistryStorage): ServerRegistrySnapshot {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(SERVER_REGISTRY_KEY) ?? "null");
    if (typeof parsed !== "object" || parsed === null)
      return { profiles: [], activeServerId: null };
    const { profiles, activeServerId } = parsed as Record<string, unknown>;
    const list: ServerProfile[] = [];
    if (Array.isArray(profiles)) {
      for (const entry of profiles) {
        const profile = readProfile(entry);
        if (profile !== null && !list.some((known) => known.id === profile.id)) list.push(profile);
      }
    }
    const active =
      typeof activeServerId === "string" && list.some((profile) => profile.id === activeServerId)
        ? activeServerId
        : (list[0]?.id ?? null);
    return { profiles: list, activeServerId: active };
  } catch {
    return { profiles: [], activeServerId: null };
  }
}

function hasConnection(profile: ServerProfile): boolean {
  return profile.convexUrl.length > 0 && profile.convexSiteUrl.length > 0;
}

/**
 * The local list of servers this device knows, and which one is active.
 *
 * It persists connection metadata only. Better Auth sessions stay in the OS keychain slot
 * `rumik.auth.<id>`, so the same person can be signed in as `cristian@gmail.com` on one server and
 * `cristian@company1.com` on another, each isolated from the other.
 *
 * The build's configured server (`VITE_CONVEX_*`) is seeded as `default` when present, so a
 * single-server install behaves exactly as before.
 */
export function createServerRegistry(
  options: {
    storage?: RegistryStorage;
    /** The configured default server; `undefined` seeds from the Vite environment. */
    defaultProfile?: ServerProfile | null;
  } = {},
): ServerRegistry {
  const storage = options.storage ?? localStorage;
  const seed =
    options.defaultProfile === undefined ? createDefaultServerProfile() : options.defaultProfile;

  let snapshot = readStored(storage);
  if (seed !== null && hasConnection(seed) && !snapshot.profiles.some((p) => p.id === seed.id)) {
    snapshot = {
      profiles: [seed, ...snapshot.profiles],
      activeServerId: snapshot.activeServerId ?? seed.id,
    };
  } else if (seed !== null && hasConnection(seed)) {
    // The build's own configuration wins over a stale stored copy of the default server.
    snapshot = {
      ...snapshot,
      profiles: snapshot.profiles.map((profile) =>
        profile.id === seed.id
          ? { ...seed, ...(profile.lastEmail ? { lastEmail: profile.lastEmail } : {}) }
          : profile,
      ),
    };
  }

  const listeners = new Set<() => void>();

  const commit = (next: ServerRegistrySnapshot): void => {
    snapshot = next;
    try {
      storage.setItem(
        SERVER_REGISTRY_KEY,
        JSON.stringify({ profiles: next.profiles, activeServerId: next.activeServerId }),
      );
    } catch (error: unknown) {
      console.error("[server-registry] failed to persist the server list", error);
    }
    for (const listener of listeners) listener();
  };
  // Persist the seeded state once so the stored copy matches what the app runs with.
  commit(snapshot);

  const requireProfile = (id: string): ServerProfile => {
    const profile = snapshot.profiles.find((candidate) => candidate.id === id);
    if (!profile) throw new Error(`Unknown server "${id}".`);
    return profile;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (id) => snapshot.profiles.find((profile) => profile.id === id) ?? null,
    add(profile) {
      assertValidServerProfileId(profile.id);
      if (snapshot.profiles.some((known) => known.id === profile.id)) {
        throw new Error(`A server with id "${profile.id}" already exists.`);
      }
      commit({
        profiles: [...snapshot.profiles, profile],
        activeServerId: snapshot.activeServerId ?? profile.id,
      });
    },
    update(id, patch) {
      const current = requireProfile(id);
      const next: ServerProfile = {
        ...current,
        ...(patch.label?.trim() ? { label: patch.label.trim() } : {}),
        ...(patch.lastEmail ? { lastEmail: patch.lastEmail } : {}),
        ...(patch.webUrl ? { webUrl: patch.webUrl } : {}),
      };
      commit({
        ...snapshot,
        profiles: snapshot.profiles.map((profile) => (profile.id === id ? next : profile)),
      });
    },
    setActive(id) {
      requireProfile(id);
      if (snapshot.activeServerId === id) return;
      commit({ ...snapshot, activeServerId: id });
    },
    remove(id) {
      requireProfile(id);
      const profiles = snapshot.profiles.filter((profile) => profile.id !== id);
      const activeServerId =
        snapshot.activeServerId === id ? (profiles[0]?.id ?? null) : snapshot.activeServerId;
      commit({ profiles, activeServerId });
    },
    uniqueId(base) {
      const slug =
        base
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^[-.]+|[-.]+$/g, "")
          .slice(0, 48) || "server";
      let candidate = slug === DEFAULT_SERVER_PROFILE_ID ? `${slug}-2` : slug;
      let counter = 2;
      while (snapshot.profiles.some((profile) => profile.id === candidate)) {
        candidate = `${slug}-${counter++}`;
      }
      return candidate;
    },
  };
}
