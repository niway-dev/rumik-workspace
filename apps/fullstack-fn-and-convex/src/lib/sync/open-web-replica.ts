import type { ILocalStore } from "@rumik/domain/repositories";
import { IndexedDbLocalStore, MemoryLocalStore, type OutboxProfile } from "@rumik/infra-sync";

/** The web's local store plus what the provider does with it besides reading and writing. */
export type WebReplica = {
  store: ILocalStore;
  /** How many closed tabs' outboxes this tab took over while opening. */
  restored: number;
  /** Takes over the outboxes of tabs closed since; resolves with how many. */
  adopt(): Promise<number>;
  /** What to do when a tab that was still open closes and its queue is adopted (run a sync round). */
  setOnAdopted(handler: (() => void) | null): void;
  /**
   * What `close()` waits for before it releases anything: stop the engine and let the round in
   * flight finish, so no push or sign-out clear runs on a closed store.
   */
  setDrain(drain: (() => Promise<void>) | null): void;
  /** Releases this tab's lock so another tab can adopt what is still queued. */
  close(): Promise<void>;
};

/**
 * Opens the replica of one member in one workspace: rows in memory, the outbox, the rejected list
 * and the optimistic rows of queued writes in IndexedDB. A browser without IndexedDB or Web Locks
 * (or one that refuses to open the database, as private modes sometimes do) gets a plain memory
 * store: the web works as before, and a reload loses what was still queued.
 *
 * `isCancelled` is checked before any adoption, so a mount that was already replaced (StrictMode's
 * first effect) opens and closes without taking another mount's records.
 */
export async function openWebReplica(
  profile: OutboxProfile,
  isCancelled: () => boolean,
): Promise<WebReplica> {
  try {
    let onAdopted: (() => void) | null = null;
    // An adoption that lands before the provider has a handler is not lost: it runs on arrival.
    let adoptedEarly = false;
    let drain: (() => Promise<void>) | null = null;
    const store = await IndexedDbLocalStore.open({
      ...profile,
      adoptOnOpen: false,
      onAdopted: () => {
        if (onAdopted === null) adoptedEarly = true;
        else onAdopted();
      },
    });
    const restored = isCancelled() ? 0 : await store.adoptOrphans();
    return {
      store,
      restored,
      adopt: () => store.adoptOrphans(),
      setOnAdopted: (handler) => {
        onAdopted = handler;
        if (handler !== null && adoptedEarly) {
          adoptedEarly = false;
          handler();
        }
      },
      setDrain: (next) => {
        drain = next;
      },
      close: async () => {
        await drain?.();
        await store.close();
      },
    };
  } catch (error) {
    console.warn("Queued changes cannot be kept across reloads in this browser", error);
    return {
      store: new MemoryLocalStore(),
      restored: 0,
      adopt: async () => 0,
      setOnAdopted: () => {},
      setDrain: () => {},
      close: async () => {},
    };
  }
}
