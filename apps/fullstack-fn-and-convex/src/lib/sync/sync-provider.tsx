import { useConvex } from "convex/react";
import { useEffect, useState, type ReactNode } from "react";
import { createSyncEngine } from "@rumik/application/sync";
import { MemoryLocalStore, createConvexSyncTransport } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";

/**
 * The web wiring of the sync engine: one in-memory replica and one engine per workspace. The route
 * renders it with `key={workspaceId}`, so a workspace change remounts it and builds a new engine.
 * Unmounting stops the engine and keeps the replica; only sign-out clears it (`signOutLocal`).
 */
export function SyncProvider({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const client = useConvex();
  const [store] = useState(() => new MemoryLocalStore());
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
    return () => engine.stop();
  }, [engine]);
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
  return (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
}
