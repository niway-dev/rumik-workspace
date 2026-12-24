import type { ConvexReactClient } from "convex/react";
import { forgetAllPrivateText } from "@rumik/sync-react";
import { commands } from "@/bindings";
import {
  clearLastProfile,
  clearLastWorkspace,
  readLastProfile,
} from "@/features/account/account-storage";
import {
  createAuthClientForServer,
  type CreateAuthClientForServerOptions,
  type ServerAuthClient,
} from "./auth-client";
import { createAuthSessionStore, type AuthSessionPersistence } from "./auth-session-store";
import { createConvexClientForServer } from "./convex";
import { inReplicaOrder, replicaOwnerOf } from "./replica-lifecycle";
import type { ServerProfile } from "./server-profile";
import type { ServerRegistry } from "./server-registry";

/** Everything one server needs while it is the active one. */
export interface ServerRuntime {
  readonly profile: ServerProfile;
  readonly auth: ServerAuthClient;
  readonly convexClient: ConvexReactClient;
}

export interface ServerRuntimeManager {
  /** Builds (or returns the cached) runtime for a profile and hydrates its keychain slot. */
  acquire(profile: ServerProfile): Promise<ServerRuntime>;
  /** The cached runtime, if one was acquired and not released. */
  peek(profileId: string): ServerRuntime | null;
  /**
   * Reads the profile's keychain slot without opening a Convex client and reports whether it
   * holds a session cookie that has not expired. Used at boot to pick the chooser screen.
   */
  hasStoredSession(profileId: string): Promise<boolean>;
  /** Closes the profile's Convex client and forgets its in-memory runtime. Keychain is untouched. */
  release(profileId: string): Promise<void>;
  /**
   * Removes a server from this device: wipes ONLY its keychain slot and local caches, then drops it
   * from the registry. A keychain failure throws before anything else changes, so the member can
   * retry instead of leaving an orphaned session behind.
   */
  remove(profileId: string): Promise<void>;
}

export interface ServerRuntimeManagerOptions {
  registry: ServerRegistry;
  persistence?: AuthSessionPersistence;
  createConvexClient?: (convexUrl: string) => ConvexReactClient;
  createAuth?: (
    profile: ServerProfile,
    options: CreateAuthClientForServerOptions,
  ) => ServerAuthClient;
  /** Retires the profile's local replica; defaults to the Rust replica commands. */
  wipeReplica?: (profile: ServerProfile) => Promise<void>;
}

/** Opens and empties the replica a profile last used, if this device remembers one. */
async function wipeLastReplica(profile: ServerProfile): Promise<void> {
  const last = readLastProfile(profile.id);
  if (last === null) return;
  await inReplicaOrder(async () => {
    const key = await commands.replicaOpen(profile.convexUrl, last.userId, last.workspaceId);
    try {
      await commands.replicaClear(key);
      forgetAllPrivateText(replicaOwnerOf({ deploymentUrl: profile.convexUrl, ...last }));
    } finally {
      await commands.replicaClose(key);
    }
  });
}

export function createServerRuntimeManager(
  options: ServerRuntimeManagerOptions,
): ServerRuntimeManager {
  const { registry, persistence } = options;
  const createConvexClient = options.createConvexClient ?? createConvexClientForServer;
  const createAuth =
    options.createAuth ??
    ((profile: ServerProfile, authOptions: CreateAuthClientForServerOptions) =>
      createAuthClientForServer(profile.id, profile.convexSiteUrl, authOptions));
  const wipeReplica = options.wipeReplica ?? wipeLastReplica;
  const runtimes = new Map<string, ServerRuntime>();
  const acquiring = new Map<string, Promise<ServerRuntime>>();

  const release = async (profileId: string): Promise<void> => {
    const pending = acquiring.get(profileId);
    if (pending) await pending.catch(() => undefined);
    const runtime = runtimes.get(profileId);
    if (!runtime) return;
    runtimes.delete(profileId);
    try {
      await runtime.auth.sessionStore.flush();
    } finally {
      await runtime.convexClient.close();
    }
  };

  return {
    acquire(profile) {
      const cached = runtimes.get(profile.id);
      if (cached) return Promise.resolve(cached);
      const inFlight = acquiring.get(profile.id);
      if (inFlight) return inFlight;

      const task = (async (): Promise<ServerRuntime> => {
        const auth = createAuth(profile, { persistence });
        // A locked keychain must not block the app: the store records the failure and the gate
        // shows its retry banner. Only an unexpected throw outside that path propagates.
        await auth.hydrate().catch((error: unknown) => {
          console.error(`[server-runtime:${profile.id}] failed to hydrate auth session`, error);
        });
        const runtime: ServerRuntime = {
          profile,
          auth,
          convexClient: createConvexClient(profile.convexUrl),
        };
        runtimes.set(profile.id, runtime);
        return runtime;
      })().finally(() => {
        acquiring.delete(profile.id);
      });
      acquiring.set(profile.id, task);
      return task;
    },
    peek: (profileId) => runtimes.get(profileId) ?? null,
    async hasStoredSession(profileId) {
      const pending = acquiring.get(profileId);
      if (pending) {
        const runtime = await pending.catch(() => null);
        return runtime?.auth.sessionStore.hasSession() ?? false;
      }
      const live = runtimes.get(profileId);
      if (live) return live.auth.sessionStore.hasSession();
      const store = createAuthSessionStore(profileId, { persistence });
      try {
        await store.hydrate();
      } catch {
        return false;
      }
      return store.hasSession();
    },
    release,
    async remove(profileId) {
      const profile = registry.get(profileId);
      if (profile === null) return;
      const pending = acquiring.get(profileId);
      if (pending) await pending.catch(() => undefined);

      const live = runtimes.get(profileId);
      const store = live?.auth.sessionStore ?? createAuthSessionStore(profileId, { persistence });
      await store.clear();
      await release(profileId);

      try {
        await wipeReplica(profile);
      } catch (error: unknown) {
        console.error(`[server-runtime:${profileId}] failed to retire the local replica`, error);
      }
      clearLastProfile(profileId);
      clearLastWorkspace(profileId);
      registry.remove(profileId);
    },
  };
}
