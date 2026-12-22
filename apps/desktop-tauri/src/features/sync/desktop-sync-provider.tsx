import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createSyncEngine, type SyncEngine } from "@rumik/application/sync";
import type { ILocalStore } from "@rumik/domain/repositories";
import { createConvexSyncTransport, type ConvexSyncClient } from "@rumik/infra-sync";
import { SyncContextProvider, useSyncStatus } from "@rumik/sync-react";
import {
  ReplicaIpcError,
  TauriLocalStore,
  type ReplicaErrorCode,
  type ReplicaProfile,
} from "@/infrastructure/tauri-local-store";
import { openTabsProfile, type DesktopProfile } from "@/features/tabs/tabs-storage";
import { useOnline } from "@/lib/use-online";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import styles from "../account/account.module.css";

export type ReplicaStore = ILocalStore & {
  close(): Promise<void>;
  /** The Rust core's key of the open replica; a test store has none. */
  readonly key?: string;
  /** The tables its writes changed, coalesced; a test store reports none. */
  subscribeTables?(listener: (tables: readonly string[]) => void): () => void;
};
export type OpenStore = (profile: ReplicaProfile) => Promise<ReplicaStore>;

const defaultOpenStore: OpenStore = (profile) => TauriLocalStore.open(profile);

/**
 * Opening and closing a replica never overlap. The Rust connection is keyed by the profile's file
 * name, so a close that lands after the next open of the same profile would drop the new
 * connection: React StrictMode (start, stop, start) and a quick sign-out then sign-in both do it.
 */
let lifecycle: Promise<unknown> = Promise.resolve();
function inOrder<T>(task: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(task, task);
  lifecycle = run.catch(() => {});
  return run;
}

type Live = { store: ReplicaStore; engine: SyncEngine };

/**
 * The engine `ReplicaReader` follows. When the store reports the tables its writes changed, the
 * reader re-reads only the keys that depend on them; the bare engine makes it re-read every held
 * key after every engine event, an issue list of thousands of rows included.
 */
export function readerEngineOf(engine: SyncEngine, store: ReplicaStore): SyncEngine {
  const { subscribeTables } = store;
  if (subscribeTables === undefined) return engine;
  const withTables = {
    ...engine,
    subscribeTables: (listener: (tables: readonly string[]) => void) =>
      subscribeTables.call(store, listener),
  };
  return withTables;
}

/** What the person can do about a replica that would not open, by the code Rust reported. */
function failureGuidance(failure: Error): string {
  const code: ReplicaErrorCode | null = failure instanceof ReplicaIpcError ? failure.code : null;
  switch (code) {
    case "NEWER_SCHEMA":
      return "This local data was written by a newer version of Rumik. Update the app to open it.";
    case "BUSY":
      return "The local data is in use by another process. Close other Rumik windows, then try again.";
    case "FULL":
      return "The disk is full. Free some space, then try again.";
    case "CORRUPT":
      return "The local data file looks damaged and could not be opened. Changes already synced are safe on the server. Try again, or remove the local replica folder from the app data folder.";
    default:
      return "Try again. If it keeps failing, sign out to switch accounts, or remove the local replica folder from the app data folder.";
  }
}

const ConvexClientContext = createContext<ConvexSyncClient | null>(null);

/**
 * The Convex client the provider syncs through, for the few writes that are live mutations and
 * never outbox items (a description save).
 */
export function useConvexClient(): ConvexSyncClient {
  const client = useContext(ConvexClientContext);
  if (client === null) throw new Error("useConvexClient needs a DesktopSyncProvider");
  return client;
}

/**
 * Which profile the open replica belongs to. The provider sets it as soon as it renders its
 * children, never waiting for a replica row, so per-profile state (the desktop tabs) can be keyed
 * and wiped by it.
 */
export const DesktopProfileContext = createContext<DesktopProfile | null>(null);

/** The Rust core's key of the open replica (what dictation names its audio by), or null. */
const ReplicaKeyContext = createContext<string | null>(null);

export const useReplicaKey = (): string | null => useContext(ReplicaKeyContext);

export const useDesktopProfileOrNull = () => useContext(DesktopProfileContext);

export function useDesktopProfile(): DesktopProfile {
  const profile = useContext(DesktopProfileContext);
  if (profile === null) throw new Error("useDesktopProfile needs a DesktopSyncProvider");
  return profile;
}

/**
 * Engine lifetime for one profile: opens its replica, starts the engine over it, and on unmount
 * stops the engine, waits for the round in flight and only then closes the store. It never clears
 * the replica: only an explicit "remove local data" does (`signOutLocal`).
 */
export function DesktopSyncProvider({
  profile,
  convexClient,
  openStore = defaultOpenStore,
  engine: providedEngine,
  authenticated,
  onSessionExpired,
  onSignOut,
  children,
}: {
  profile: ReplicaProfile;
  convexClient: ConvexSyncClient;
  openStore?: OpenStore;
  /** Tests give a ready engine; the app builds one over the opened store. */
  engine?: SyncEngine;
  /**
   * Whether the Convex client holds a valid token. The replica opens at once, so an offline launch
   * reads it, but the engine starts only once this is true: after a reconnect the socket can come
   * back before the token does, and a round sent then would read as an expired session.
   */
  authenticated: boolean;
  onSessionExpired: () => void;
  /** The error state's only action: the gate drops the cached profile and signs out. */
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [live, setLive] = useState<Live | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);
  const { deploymentUrl, userId, workspaceId } = profile;
  const profileValue = useMemo(
    () => ({ deploymentUrl, userId, workspaceId }),
    [deploymentUrl, userId, workspaceId],
  );

  // A new session of this profile: tab writes wiped by "remove local data" are accepted again.
  useEffect(() => openTabsProfile(profileValue), [profileValue]);

  useEffect(() => {
    let active = true;
    const opened = inOrder(async (): Promise<Live | null> => {
      // Cleanup ran before this task did (StrictMode's first pass): open nothing.
      if (!active) return null;
      try {
        const store = await openStore({ deploymentUrl, userId, workspaceId });
        const engine =
          providedEngine ??
          createSyncEngine({
            store,
            transport: createConvexSyncTransport(convexClient, workspaceId),
            now: Date.now,
            prefetchBodies: true,
          });
        if (!active) {
          // Unmounted while the store opened: nothing used it, so close it and start nothing.
          await store.close();
          return null;
        }
        setLive({ store, engine });
        return { store, engine };
      } catch (error) {
        if (active) setFailure(error instanceof Error ? error : new Error(String(error)));
        return null;
      }
    });
    return () => {
      active = false;
      void inOrder(async () => {
        const current = await opened;
        if (current === null) return;
        current.engine.stop();
        await current.engine.idle();
        await current.store.close();
      });
    };
  }, [deploymentUrl, userId, workspaceId, openStore, providedEngine, convexClient]);

  useEffect(() => {
    if (live !== null && authenticated) live.engine.start();
  }, [live, authenticated]);
  const readerEngine = useMemo(
    () => (live === null ? null : readerEngineOf(live.engine, live.store)),
    [live],
  );

  // A reconnect with nothing new on the server changes no feed head, so nothing else would flush
  // the changes queued while offline. The window events can fire before the socket is back, so the
  // connection state's own return is a trigger too.
  const online = useOnline(convexClient);
  const wasOnline = useRef(online);
  useEffect(() => {
    const returned = online && !wasOnline.current;
    wasOnline.current = online;
    if (returned && live !== null && authenticated) void live.engine.syncOnce();
  }, [online, live, authenticated]);
  useEffect(() => {
    if (live === null || !authenticated) return;
    const sync = () => void live.engine.syncOnce();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, [live, authenticated]);

  if (failure !== null) {
    return (
      <div className={styles.center}>
        <Card title="Could not open your local data">
          <p role="alert">{failure.message}</p>
          <p>{failureGuidance(failure)}</p>
          <Button variant="primary" onClick={onSignOut}>
            Sign out
          </Button>
        </Card>
      </div>
    );
  }
  if (live === null) return <p className={styles.splash}>Opening your workspace…</p>;

  return (
    <DesktopProfileContext.Provider value={profileValue}>
      <ConvexClientContext.Provider value={convexClient}>
        <ReplicaKeyContext.Provider value={live.store.key ?? null}>
          <SyncContextProvider engine={readerEngine ?? live.engine} store={live.store}>
            <SessionWatcher onSessionExpired={onSessionExpired} />
            {children}
          </SyncContextProvider>
        </ReplicaKeyContext.Provider>
      </ConvexClientContext.Provider>
    </DesktopProfileContext.Provider>
  );
}

/** The engine stops itself on `UNAUTHENTICATED` and keeps the outbox: the gate asks to sign in again. */
function SessionWatcher({ onSessionExpired }: { onSessionExpired: () => void }) {
  const { errorCode } = useSyncStatus();
  useEffect(() => {
    if (errorCode === "UNAUTHENTICATED") onSessionExpired();
  }, [errorCode, onSessionExpired]);
  return null;
}
