import { useConvex, useConvexAuth } from "convex/react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { createSyncEngine, type SyncEngine } from "@rumik/application/sync";
import { createConvexSyncTransport } from "@rumik/infra-sync";
import { createAppTranslator } from "@rumik/i18n/core";
import { detectLocaleWeb } from "@rumik/i18n/web";
import { SyncContextProvider } from "@rumik/sync-react";
import { BootSplash } from "@/components/boot-splash";
import { env } from "@/env/client";
import { useSession } from "@/hooks/use-session";
import { restoreIdentity } from "@/lib/auth/auth-client";
import { useSyncRecovery } from "./use-sync-recovery";
import { openWebReplica, type WebReplica, type WebReplicaDeps } from "./open-web-replica";
import type { DegradeReason } from "./web-sqlite-coordinator";

let openCount = 0;

/** What the member sees when this tab runs without a local copy; the quiet reasons only log. */
const DEGRADED_NOTICE: Partial<Record<DegradeReason, string>> = {
  "open-failed": "This browser can't keep a local copy of your workspace. Working online.",
  "storage-full": "Your browser has no room for the local copy. Working online.",
  "worker-error": "The local copy stopped unexpectedly. Working online.",
};

/**
 * The web wiring of the sync engine: one replica and one engine per member and workspace. The
 * route renders it with `key={workspaceId}`, so a workspace change remounts it and builds a new
 * engine.
 *
 * The replica is a SQLite file in OPFS behind a tab election (`WebSqliteCoordinator`): one tab
 * leads, runs the engine and owns the file, the others mirror it. A reload of a warm workspace
 * therefore paints from disk before Convex answers, and the engine revalidates in the first
 * round. A browser that cannot keep the file (private mode, a full quota, a corrupt file) runs
 * the same engine online on memory; queued writes survive in the outbox of the database or move
 * with the tab. The member id comes from the SSR session (`userId`), so the replica opens
 * without waiting for the client's `getSession` round trip.
 *
 * Unmounting stops the engine and releases the tab's lock. Only sign-out wipes the folders
 * (`signOutLocal`), and revocation wipes one workspace (`onRevoked`).
 */
export function SyncProvider({
  workspaceId,
  userId: serverUserId,
  onRevoked,
  deps,
  children,
}: {
  workspaceId: string;
  /** The member id the server rendered with (`getAuthSession`); the session fills in when absent. */
  userId?: string | null;
  /** The engine reported `MEMBER_REVOKED`: the workspace is gone for this member. */
  onRevoked?: () => void;
  /** Test seam: replaces the browser services the replica uses. */
  deps?: Partial<WebReplicaDeps>;
  children: ReactNode;
}) {
  const client = useConvex();
  const { session } = useSession();
  // `getSession` answers null on a network error, and an expired session refetches on focus: a
  // member who was seen stays the owner of this replica until a different member shows up or the
  // route unmounts. Sign-out empties the replica itself (`signOutLocal`).
  const sessionUserId = session?.user.id;
  const [userId, setUserId] = useState<string | undefined>(
    serverUserId ?? sessionUserId ?? undefined,
  );
  useEffect(() => {
    const next = sessionUserId ?? serverUserId ?? undefined;
    if (next !== undefined) setUserId(next);
  }, [sessionUserId, serverUserId]);
  // `id` keys the engine to the replica it was built for: a new replica never reuses an engine.
  const [opened, setOpened] = useState<{
    id: number;
    userId: string;
    replica: WebReplica;
    engine: SyncEngine;
  } | null>(null);
  // Read when a replica opens, never a reason to open another one.
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const clientRef = useRef(client);
  clientRef.current = client;
  const { isAuthenticated } = useConvexAuth();
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;

  useEffect(() => {
    if (userId === undefined) return;
    let cancelled = false;
    let current: WebReplica | null = null;
    let engine: SyncEngine | null = null;
    void openWebReplica(
      { deploymentUrl: env.VITE_CONVEX_URL, userId, workspaceId },
      {
        isCancelled: () => cancelled,
        deps: depsRef.current,
        // One tab syncs for all of them; when it cannot, it hands over to one that answers yes here.
        // The connection is read from the client each time: `useConvexConnectionState` can miss the
        // drop of a socket that was closed for a token refresh.
        canSync: () =>
          isAuthenticatedRef.current && clientRef.current.connectionState().isWebSocketConnected,
        onUnrecovered: () => {
          if (cancelled) return;
          toast.warning(createAppTranslator(detectLocaleWeb())("replica.unrecovered"), {
            id: "replica-unrecovered",
            duration: Number.POSITIVE_INFINITY,
          });
        },
        // Records moved out of the legacy IndexedDB outbox are pushed by the next round.
        onMigrated: () => void engine?.syncOnce(),
        onDegraded: (reason) => {
          const notice =
            reason === "corrupt"
              ? createAppTranslator(detectLocaleWeb())("replica.damaged")
              : DEGRADED_NOTICE[reason];
          if (notice !== undefined && !cancelled) toast.warning(notice, { id: "replica-degraded" });
        },
      },
    ).then((next) => {
      if (cancelled) {
        void next.close();
        return;
      }
      current = next;
      // Built here, not while rendering: `attachEngine` registers the engine on the replica, and
      // StrictMode renders twice.
      engine = next.attachEngine(
        createSyncEngine({
          store: next.store,
          roundStore: next.roundStore,
          transport: createConvexSyncTransport(clientRef.current, workspaceId),
          now: Date.now,
        }),
      );
      openCount += 1;
      setOpened({ id: openCount, userId, replica: next, engine });
    });
    return () => {
      cancelled = true;
      setOpened(null);
      // `close()` first stops the engine and lets the round in flight finish.
      if (current !== null) void current.close();
    };
  }, [userId, workspaceId]);

  if (opened === null) return <BootSplash />;
  return (
    <ReplicaSyncProvider
      key={opened.id}
      userId={opened.userId}
      replica={opened.replica}
      engine={opened.engine}
      onRevoked={onRevoked}
    >
      {children}
    </ReplicaSyncProvider>
  );
}

function ReplicaSyncProvider({
  userId,
  replica,
  engine,
  onRevoked,
  children,
}: {
  userId: string;
  replica: WebReplica;
  engine: SyncEngine;
  onRevoked: (() => void) | undefined;
  children: ReactNode;
}) {
  // The engine runs only while the Convex client has an identity: a round sent before the token
  // reads as an expired session, and the engine stops itself on that. Losing the identity stops it
  // here too, so that its return is a real restart and pushes what the outbox kept, this tab's
  // changes and its followers'. StrictMode runs this effect twice: `stop()` then `start()` is valid.
  const { isAuthenticated, isLoading } = useConvexAuth();
  useEffect(() => {
    if (!isAuthenticated) return;
    engine.start();
    return () => engine.stop();
  }, [engine, isAuthenticated]);

  // A stopped engine keeps its last status, which may be "Synced". One round without an identity
  // changes nothing and makes the footer of every tab say why the changes wait.
  useEffect(() => {
    if (!isAuthenticated && !isLoading) void engine.syncOnce();
  }, [engine, isAuthenticated, isLoading]);

  // A reconnect with nothing new on the server does not change the feed heads, so nothing else
  // would flush the changes queued while offline.
  useEffect(() => {
    if (!isAuthenticated) return;
    const sync = () => void engine.syncOnce();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [engine, isAuthenticated]);

  // Without a network a token never arrives, so this one does not wait for an identity: the round
  // ends at once and the footer says "Offline".
  useEffect(() => {
    const sync = () => void engine.syncOnce();
    window.addEventListener("offline", sync);
    return () => window.removeEventListener("offline", sync);
  }, [engine]);

  useSyncRecovery({ engine, isAuthenticated, isLoading, restoreIdentity });

  // The worker keeps body read times in memory; persist them best-effort when the tab goes out of
  // sight (`visibilitychange`). There is no `pagehide` flush: the coordinator's own `pagehide`
  // listener terminates the worker synchronously, so a flush on that event would find it gone.
  useEffect(() => {
    const flush = () => void replica.flushBodyAccess();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [replica]);

  // The server stopped answering this member for this workspace. Every tab sees the status (the
  // leader mirrors it), so each one hands over to the route, which wipes the folder once this
  // provider has released its lock.
  const status = useSyncExternalStore(engine.subscribe, engine.getStatus, engine.getStatus);
  const revoked = status.errorCode === "MEMBER_REVOKED";
  const handledRevocation = useRef(false);
  useEffect(() => {
    if (!revoked || handledRevocation.current) return;
    handledRevocation.current = true;
    engine.stop();
    onRevoked?.();
  }, [revoked, engine, onRevoked]);

  // The default sign-out clears the store; the OPFS replica refuses that (its folders are wiped
  // under the workspace locks instead) and the memory replica clears itself in `signOut`.
  const signOutLocal = useCallback(async () => {
    engine.stop();
    // A round in flight would write its rows back after the wipe.
    await engine.idle();
    const result = await replica.signOut();
    if (result.failed.length > 0) {
      console.warn("Some replica folders could not be deleted on sign-out", result.failed);
    }
  }, [engine, replica]);

  return (
    <SyncContextProvider
      engine={engine}
      store={replica.store}
      replicaOwner={userId}
      signOutLocal={signOutLocal}
    >
      {children}
    </SyncContextProvider>
  );
}
