import type { RpcMethod, SerializedError } from "./protocol";
import type { RescuedQueue } from "./rescue";

/** Tab -> worker. */
export type WorkerRequest =
  /** Take the Web Lock `lockName`, then open the replica in `poolDirectory`. */
  | { type: "start"; lockName: string; poolDirectory: string }
  | { type: "call"; id: number; method: RpcMethod | WorkerOnlyMethod; args: unknown[] }
  /** Close the database, pause the VFS, release the lock. */
  | { type: "close" };

/** Calls only the leader's own tab sends to its worker, never a follower's RPC channel. */
export type WorkerOnlyMethod =
  | "flushBodyAccess"
  | "replaceOfflineDraft"
  | "replaceOfflineNoteDraft";

/** Worker -> tab. */
export type WorkerEvent =
  /** This worker holds the lock: its tab is the leader, and the WASM loads now. */
  | { type: "lock-acquired" }
  /** The replica is open: calls are answered. */
  | { type: "ready"; unrecovered?: boolean }
  /**
   * The replica did not open (`NewerSchemaError`, no OPFS...), or failed for good while open (a
   * full disk the cached bodies could not relieve, a corrupt file). The worker releases the lock.
   * `queue` is what the replica still owed the server and its offline drafts, read before it gave
   * up.
   */
  | {
      type: "failed";
      error: SerializedError;
      queue?: RescuedQueue;
    }
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: SerializedError }
  | { type: "closed" };
