import { useConvex } from "convex/react";
import { useEffect, useState, type ReactNode } from "react";
import { createSyncEngine } from "@rumik/application/sync";
import { createConvexSyncTransport } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";
import Loader from "@/components/loader";
import { env } from "@/env/client";
import { useSession } from "@/hooks/use-session";
import { openWebReplica, type WebReplica } from "./open-web-replica";

let openCount = 0;

/**
 * The web wiring of the sync engine: one replica and one engine per member and workspace. The
 * route renders it with `key={workspaceId}`, so a workspace change remounts it and builds a new
 * engine. Rows live in memory and bootstrap again on every load; the outbox, the rejected list
 * and the optimistic rows of queued writes live in IndexedDB (`IndexedDbLocalStore`), so a reload
 * keeps the edits that were not pushed yet. The web is reliable, not offline: the page needs the
 * network to load. Unmounting stops the engine and releases the tab's lock; only sign-out clears
 * the stored outbox (`signOutLocal`).
 */
export function SyncProvider({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const { session } = useSession();
  // `getSession` answers null on a network error, and an expired session refetches on focus: a
  // member who was seen stays the owner of this replica until a different member shows up or the
  // route unmounts. Sign-out empties the replica itself (`signOutLocal`).
  const sessionUserId = session?.user.id;
  const [userId, setUserId] = useState(sessionUserId);
  useEffect(() => {
    if (sessionUserId !== undefined) setUserId(sessionUserId);
  }, [sessionUserId]);
  // `id` keys the engine to the replica it was built for: a new replica never reuses an engine.
  const [opened, setOpened] = useState<{ id: number; replica: WebReplica } | null>(null);

  useEffect(() => {
    if (userId === undefined) return;
    let cancelled = false;
    let current: WebReplica | null = null;
    void openWebReplica(
      { deploymentUrl: env.VITE_CONVEX_URL, userId, workspaceId },
      () => cancelled,
    ).then((next) => {
      if (cancelled) {
        void next.close();
        return;
      }
      current = next;
      openCount += 1;
      setOpened({ id: openCount, replica: next });
    });
    return () => {
      cancelled = true;
      setOpened(null);
      // `close()` first drains the engine, which `ReplicaSyncProvider` registered on the replica.
      if (current !== null) void current.close();
    };
  }, [userId, workspaceId]);

  if (opened === null) return <Loader />;
  return (
    <ReplicaSyncProvider key={opened.id} replica={opened.replica} workspaceId={workspaceId}>
      {children}
    </ReplicaSyncProvider>
  );
}

function ReplicaSyncProvider({
  replica,
  workspaceId,
  children,
}: {
  replica: WebReplica;
  workspaceId: string;
  children: ReactNode;
}) {
  const client = useConvex();
  const { store } = replica;
  const [engine] = useState(() =>
    createSyncEngine({
      store,
      transport: createConvexSyncTransport(client, workspaceId),
      now: Date.now,
    }),
  );
  // StrictMode runs this effect twice (start, stop, start): `stop()` then `start()` is valid.
  useEffect(() => {
    engine.start();
    // Queued changes restored from IndexedDB are counted and pushed by the first round.
    if (replica.restored > 0) void engine.syncOnce();
    return () => engine.stop();
  }, [engine, replica]);
  // A reconnect with nothing new on the server does not change the feed heads, so nothing else
  // would flush the changes queued while offline. The offline event lets the footer say so too.
  useEffect(() => {
    const sync = () => void engine.syncOnce();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, [engine]);
  // A tab that was still open when this one started is adopted by the store the moment it closes.
  // Anything else that slipped by (a lock released late) is picked up whenever this tab comes back
  // to the front or the network returns.
  useEffect(() => {
    replica.setDrain(async () => {
      engine.stop();
      await engine.idle();
    });
    replica.setOnAdopted(() => void engine.syncOnce());
    const adopt = () => {
      void replica.adopt().then((adopted) => {
        if (adopted > 0) void engine.syncOnce();
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") adopt();
    };
    window.addEventListener("online", adopt);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      replica.setOnAdopted(null);
      replica.setDrain(null);
      window.removeEventListener("online", adopt);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [engine, replica]);
  return (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
}
