import { createContext, useMemo, type ReactNode } from "react";
import type { SyncEngine } from "@rumik/application/sync";
import type { ILocalStore } from "@rumik/domain/repositories";
import { forgetAllPrivateText } from "./private-draft-mark";
import { ReplicaReader } from "./replica-reader";

export type SyncContextValue = {
  engine: SyncEngine;
  store: ILocalStore;
  /** Sign-out: stops the engine and empties the replica, outbox and rejected list included. */
  signOutLocal(): Promise<void>;
  /** What `signOutLocal` empties: marks kept outside the store are filed under it. */
  replicaOwner: string;
  /** Internal: the hooks read through it. */
  reader: ReplicaReader;
};

export const SyncContext = createContext<SyncContextValue | null>(null);

/**
 * Provides the reader and the engine to the hooks. It never starts or stops the engine: the app
 * that owns it does (the web's `SyncProvider`, the desktop's own). Tests render it with fakes.
 */
export function SyncContextProvider({
  engine,
  store,
  replicaOwner = "",
  signOutLocal,
  children,
}: {
  engine: SyncEngine;
  store: ILocalStore;
  replicaOwner?: string;
  /**
   * Replaces the default sign-out (stop the engine, wait for the round, `store.clear()`) for a
   * store that cannot clear itself: the web's OPFS replica wipes its folders under locks instead.
   */
  signOutLocal?: () => Promise<void>;
  children: ReactNode;
}) {
  const value = useMemo<SyncContextValue>(
    () => ({
      engine,
      store,
      reader: new ReplicaReader(store, engine),
      replicaOwner,
      signOutLocal: async () => {
        if (signOutLocal !== undefined) await signOutLocal();
        else {
          engine.stop();
          // A round in flight would write its rows back into the store after it is cleared.
          await engine.idle();
          await store.clear();
        }
        forgetAllPrivateText(replicaOwner);
      },
    }),
    [engine, store, replicaOwner, signOutLocal],
  );
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}
