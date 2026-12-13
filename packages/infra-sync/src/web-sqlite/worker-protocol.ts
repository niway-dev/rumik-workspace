import type { OutboxItem, RejectedItem } from "@rumik/domain/repositories";
import type { RpcMethod, SerializedError } from "./protocol";

/** Tab -> worker. */
export type WorkerRequest =
  /** Take the Web Lock `lockName`, then open the replica in `poolDirectory`. */
  | { type: "start"; lockName: string; poolDirectory: string }
  | { type: "call"; id: number; method: RpcMethod | "flushBodyAccess"; args: unknown[] }
  /** Close the database, pause the VFS, release the lock. */
  | { type: "close" };

/** Worker -> tab. */
export type WorkerEvent =
  /** This worker holds the lock: its tab is the leader, and the WASM loads now. */
  | { type: "lock-acquired" }
  /** The replica is open: calls are answered. */
  | { type: "ready" }
  /**
   * The replica did not open (`NewerSchemaError`, no OPFS...), or failed for good while open (a
   * full disk the cached bodies could not relieve, a corrupt file). The worker releases the lock.
   * `queue` is what the replica still owed the server, read before it gave up.
   */
  | {
      type: "failed";
      error: SerializedError;
      queue?: { outbox: OutboxItem[]; rejected: RejectedItem[] };
    }
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: SerializedError }
  | { type: "closed" };
