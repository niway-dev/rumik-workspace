import {
  optimisticRowList,
  type ILocalStore,
  type LocalBatch,
  type OptimisticRows,
  type OutboxItem,
} from "@rumik/domain/repositories";
import { CorruptReplicaError, NewerSchemaError, WorkerClosedError } from "./errors";
import { isSqliteFull } from "./sql-db";

/** Bumped by any change a tab running the previous build cannot read. */
export const PROTOCOL_VERSION = 1;
/** The leader's beat. A follower treats {@link MISSED_HEARTBEATS} silent beats as a suspect leader. */
export const HEARTBEAT_MS = 2000;
export const MISSED_HEARTBEATS = 3;
/** How long a follower waits for an answer to its direct `ping` before it gives up on the leader. */
export const PING_TIMEOUT_MS = 1000;
/** The code of {@link LeaderChangedError}: the in-flight call is replayed on the next leader. */
export const LEADER_CHANGED = "LEADER_CHANGED";

/**
 * What a follower may call on the leader's store. `clear` is missing on purpose: sign-out wipes
 * the OPFS folders under the workspace locks and never empties a replica over RPC.
 */
export const RPC_METHODS = [
  "getAccessState",
  "setAccessState",
  "getCursors",
  "applyBatch",
  "applyBatchChecked",
  "purgeScope",
  "getChildHead",
  "getRow",
  "getRows",
  "listRows",
  "listBodiesToPrefetch",
  "searchIssues",
  "searchDocs",
  "searchNotes",
  "enqueue",
  "listOutbox",
  "removeOutbox",
  "bumpAttempts",
  "reject",
  "listRejected",
  "countQueues",
  "dismissRejected",
  "listPendingHydration",
  "putOfflineDraft",
  "rebaseOfflineDraft",
  "getOfflineDraft",
  "listOfflineDrafts",
  "deleteOfflineDraft",
  "putOfflineNoteDraft",
  "rebaseOfflineNoteDraft",
  "getOfflineNoteDraft",
  "listOfflineNoteDrafts",
  "deleteOfflineNoteDraft",
] as const satisfies readonly (keyof ILocalStore)[];

export type RpcMethod = (typeof RPC_METHODS)[number];

const RPC_METHOD_SET: ReadonlySet<string> = new Set(RPC_METHODS);

export function isRpcMethod(value: unknown): value is RpcMethod {
  return typeof value === "string" && RPC_METHOD_SET.has(value);
}

// ---- table-scoped change events ---------------------------------------------------------------

/**
 * `store-changed` names tables, not rows, so a follower re-reads only the keys it holds. Entity
 * tables use their own name; everything else a reader can hold has one of these names. `"*"` means
 * any table may have changed (a purge, a clear).
 */
export const META_TABLES = {
  outbox: "$outbox",
  rejected: "$rejected",
  access: "$access",
  cursors: "$cursors",
  hydration: "$hydration",
  childHeads: "$childHeads",
  offlineDrafts: "$offlineDrafts",
  offlineNoteDrafts: "$offlineNoteDrafts",
  all: "*",
} as const;

/**
 * The tables a successful call to `method` may have changed. Reads change nothing. `result` is
 * what the call answered: a checked batch that was not committed changed nothing.
 */
export function tablesChangedBy(
  method: string,
  args: readonly unknown[],
  result?: unknown,
): string[] {
  switch (method) {
    case "applyBatchChecked":
    case "applyBatch": {
      // A checked batch that was not committed changed nothing.
      if (
        method === "applyBatchChecked" &&
        !(result as { committed?: boolean } | undefined)?.committed
      ) {
        return [];
      }
      const batch = args[0] as LocalBatch;
      const tables = new Set<string>();
      for (const row of batch.upserts) tables.add(row.table);
      for (const row of batch.deletes) tables.add(row.table);
      if (batch.cursor !== undefined || (batch.cursors?.length ?? 0) > 0) {
        tables.add(META_TABLES.cursors);
      }
      if (batch.hydrate !== undefined || batch.hydrated !== undefined) {
        tables.add(META_TABLES.hydration);
      }
      if (batch.childHeads !== undefined || batch.childHeadDeletes !== undefined) {
        tables.add(META_TABLES.childHeads);
      }
      return [...tables];
    }
    case "setAccessState":
      return [META_TABLES.access];
    case "purgeScope":
    case "clear":
      return [META_TABLES.all];
    case "enqueue": {
      const rows = optimisticRowList(args[1] as OptimisticRows | undefined);
      return [META_TABLES.outbox, ...new Set(rows.map((row) => row.table))];
    }
    case "removeOutbox":
    case "bumpAttempts":
      return [META_TABLES.outbox];
    case "reject":
      return [META_TABLES.outbox, META_TABLES.rejected];
    case "dismissRejected":
      return [META_TABLES.rejected];
    case "putOfflineDraft":
    case "rebaseOfflineDraft":
    case "replaceOfflineDraft":
    case "deleteOfflineDraft":
      return [META_TABLES.offlineDrafts];
    case "putOfflineNoteDraft":
    case "rebaseOfflineNoteDraft":
    case "replaceOfflineNoteDraft":
    case "deleteOfflineNoteDraft":
      return [META_TABLES.offlineNoteDrafts];
    default:
      return [];
  }
}

// ---- BroadcastChannel messages ----------------------------------------------------------------

type Versioned<T> = { protocolVersion: number } & T;

/** One message on `rumik-sqlite-rpc:<profileKey>`. Every message carries `protocolVersion`. */
export type ChannelMessage =
  // follower -> leader
  | Versioned<{ type: "hello"; tabId: string }>
  | Versioned<{ type: "rpc"; reqId: string; tabId: string; method: string; args: unknown[] }>
  | Versioned<{ type: "ping"; pingId: string; tabId: string }>
  | Versioned<{ type: "nudge-sync"; tabId: string }>
  // The answer to `who-can-sync`, only from a tab that has an identity and a connection now.
  | Versioned<{ type: "can-sync"; tabId: string; leaderId: string }>
  // leader -> followers
  | Versioned<{ type: "leader-starting"; leaderId: string }>
  | Versioned<{ type: "leader-ready"; leaderId: string }>
  | Versioned<{ type: "heartbeat"; leaderId: string; ready: boolean }>
  | Versioned<{
      type: "rpc-result";
      reqId: string;
      tabId: string;
      leaderId: string;
      ok: true;
      value: unknown;
    }>
  | Versioned<{
      type: "rpc-result";
      reqId: string;
      tabId: string;
      leaderId: string;
      ok: false;
      error: SerializedError;
    }>
  | Versioned<{ type: "pong"; pingId: string; tabId: string; leaderId: string }>
  | Versioned<{ type: "store-changed"; leaderId: string; tables: string[] }>
  | Versioned<{ type: "sync-status"; leaderId: string; status: unknown }>
  // The leader cannot reach the server as the member: it hands the replica to a tab that can. A tab
  // of an older build ignores the question, so it is never handed the lead on a promise it cannot
  // make, and `PROTOCOL_VERSION` stays.
  | Versioned<{ type: "who-can-sync"; leaderId: string }>
  // The leader's replica failed for good mid-session (disk full, corrupt file) and it fell back to
  // memory: followers must not queue for the lock and reopen the same file.
  | Versioned<{
      type: "leader-fallback";
      leaderId: string;
      reason: "storage-full" | "corrupt";
    }>
  // either side
  | Versioned<{ type: "protocol-mismatch"; to?: string }>;

export function isChannelMessage(data: unknown): data is ChannelMessage {
  if (typeof data !== "object" || data === null) return false;
  const message = data as { protocolVersion?: unknown; type?: unknown };
  return typeof message.protocolVersion === "number" && typeof message.type === "string";
}

/** `Omit` that keeps each member of a union apart. */
type FieldsOf<T> = T extends unknown ? Omit<T, "type" | "protocolVersion"> : never;

export function message<T extends ChannelMessage["type"]>(
  type: T,
  fields: FieldsOf<Extract<ChannelMessage, { type: T }>>,
): Extract<ChannelMessage, { type: T }> {
  return { protocolVersion: PROTOCOL_VERSION, type, ...fields } as unknown as Extract<
    ChannelMessage,
    { type: T }
  >;
}

// ---- errors across a process boundary ---------------------------------------------------------

export type SerializedError = {
  name: string;
  message: string;
  userVersion?: number;
  supportedVersion?: number;
  /** The SQLite result code, when the error carries one (`SQLITE_FULL` is told apart by it). */
  resultCode?: number;
};

export function serializeError(error: unknown): SerializedError {
  if (error instanceof NewerSchemaError) {
    return {
      name: error.name,
      message: error.message,
      userVersion: error.userVersion,
      supportedVersion: error.supportedVersion,
    };
  }
  if (error instanceof Error) {
    const resultCode = (error as { resultCode?: unknown }).resultCode;
    return {
      name: error.name,
      message: error.message,
      ...(typeof resultCode === "number" ? { resultCode } : {}),
    };
  }
  return { name: "Error", message: String(error) };
}

export function deserializeError(serialized: SerializedError): Error {
  if (serialized.name === "NewerSchemaError") {
    return new NewerSchemaError(serialized.userVersion ?? 0, serialized.supportedVersion ?? 0);
  }
  if (serialized.name === "CorruptReplicaError") {
    return new CorruptReplicaError(new Error(serialized.message));
  }
  // A call the worker answered after giving up: the tab replays it on the next store.
  if (serialized.name === "WorkerClosedError") return new WorkerClosedError(serialized.message);
  const error = new Error(serialized.message);
  error.name = serialized.name;
  if (serialized.resultCode !== undefined) {
    (error as { resultCode?: number }).resultCode = serialized.resultCode;
  }
  return error;
}

// ---- idempotent enqueue -----------------------------------------------------------------------

const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const OUTBOX_OPERATION_ID = /(?:^|[^a-zA-Z0-9_])outbox\.operation_id(?![a-zA-Z0-9_])/;
const UNIQUE_OUTBOX_OPERATION_ID =
  /(?:^|[^a-zA-Z0-9_])UNIQUE constraint failed: outbox\.operation_id(?![a-zA-Z0-9_])/;
const DUPLICATE_OUTBOX_MEMORY_PREFIX = "Outbox already holds operation ";

type ErrorLike = { name: string; message: string; resultCode?: unknown };

function asErrorLike(error: unknown): ErrorLike | null {
  if (error instanceof Error) return error as ErrorLike;
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as { name?: unknown; message?: unknown; resultCode?: unknown };
  if (typeof candidate.name !== "string" || typeof candidate.message !== "string") return null;
  return candidate as ErrorLike;
}

/**
 * Whether `error` is only the outbox refusing a second row for one `operationId`: SQLite's
 * primary-key constraint on `outbox.operation_id`, or the in-memory store's duplicate error.
 * Every other failure (a full disk, a corrupt replica, another table's constraint) stays an error.
 */
export function isDuplicateOutboxError(error: unknown): boolean {
  if (error instanceof CorruptReplicaError || isSqliteFull(error)) return false;
  const like = asErrorLike(error);
  if (like === null) return false;
  if (like.name === "Error" && like.message.startsWith(DUPLICATE_OUTBOX_MEMORY_PREFIX)) return true;
  if (!OUTBOX_OPERATION_ID.test(like.message)) return false;
  return (
    like.resultCode === SQLITE_CONSTRAINT_PRIMARYKEY ||
    UNIQUE_OUTBOX_OPERATION_ID.test(like.message)
  );
}

/**
 * `enqueue` for a call that may be a replay: an `operationId` the outbox already holds means the
 * first attempt committed, so it is success. `ILocalStore.enqueue` itself stays strict for fresh
 * calls, and its atomic insert means this never has to list the outbox to look first.
 */
export async function enqueueOnce(
  store: ILocalStore,
  item: OutboxItem,
  optimistic?: OptimisticRows,
): Promise<void> {
  try {
    await store.enqueue(item, optimistic);
  } catch (error) {
    if (!isDuplicateOutboxError(error)) throw error;
  }
}
