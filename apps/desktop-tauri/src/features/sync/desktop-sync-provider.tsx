import { useEffect, useState, type ReactNode } from "react";
import { createSyncEngine, type SyncEngine } from "@rumik/application/sync";
import type { ILocalStore } from "@rumik/domain/repositories";
import { createConvexSyncTransport, type ConvexSyncClient } from "@rumik/infra-sync";
import { SyncContextProvider, useSyncStatus } from "@rumik/sync-react";
import { TauriLocalStore, type ReplicaProfile } from "@/infrastructure/tauri-local-store";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import styles from "../account/account.module.css";

export type ReplicaStore = ILocalStore & { close(): Promise<void> };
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
 * Engine lifetime for one profile: opens its replica, starts the engine over it, and on unmount
 * stops the engine, waits for the round in flight and only then closes the store. It never clears
 * the replica: only an explicit "remove local data" does (`signOutLocal`).
 */
export function DesktopSyncProvider({
  profile,
  convexClient,
  openStore = defaultOpenStore,
  engine: providedEngine,
  onSessionExpired,
  onSignOut,
  children,
}: {
  profile: ReplicaProfile;
  convexClient: ConvexSyncClient;
  openStore?: OpenStore;
  /** Tests give a ready engine; the app builds one over the opened store. */
  engine?: SyncEngine;
  onSessionExpired: () => void;
  /** The error state's only action: the gate drops the cached profile and signs out. */
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [live, setLive] = useState<Live | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);
  const { deploymentUrl, userId, workspaceId } = profile;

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
        engine.start();
        if (active) setLive({ store, engine });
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

  // A reconnect with nothing new on the server changes no feed head, so nothing else would flush
  // the changes queued while offline. The events also let the status say "Offline" at once.
  useEffect(() => {
    if (live === null) return;
    const sync = () => void live.engine.syncOnce();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, [live]);

  if (failure !== null) {
    return (
      <div className={styles.center}>
        <Card title="Could not open your local data">
          <p role="alert">{failure.message}</p>
          <p>This local data was written by a newer version of Rumik. Update the app to open it.</p>
          <Button variant="primary" onClick={onSignOut}>
            Sign out
          </Button>
        </Card>
      </div>
    );
  }
  if (live === null) return <p className={styles.splash}>Opening your workspace…</p>;

  return (
    <SyncContextProvider engine={live.engine} store={live.store}>
      <SessionWatcher onSessionExpired={onSessionExpired} />
      {children}
    </SyncContextProvider>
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
