import type { Actor, OperationKind } from "../scope";

/** One entry of a scope's feed. Root operations carry the root's new rev, child ones its current rev. */
export type FeedOp = {
  seq: number;
  operationId: string;
  kind: OperationKind;
  scopeKey: string;
  fromScopeKey?: string;
  rootKind: string;
  rootId: string;
  entityKind: string;
  entityId: string;
  patch: Record<string, unknown>;
  rootRev: number;
  actor: Actor;
  createdAt: number;
};

export type SyncPullResult =
  | { kind: "reconcile"; accessVersion: number; scopes: string[] }
  | {
      kind: "ok";
      accessVersion: number;
      scopes: { scopeKey: string; ops: FeedOp[]; hasMore: boolean; needsBootstrap?: true }[];
    };

export type SyncHeadsResult = { accessVersion: number; heads: Record<string, number> };

export type BootstrapPage = { tableIndex: number; cursor: string | null };

export type BootstrapResult = {
  startSeq: number;
  rows: { table: string; row: Record<string, unknown> }[];
  next: BootstrapPage | null;
};

export type FetchRootResult =
  | { kind: "gone" }
  | { kind: "ok"; asOfSeq: number; row: Record<string, unknown> };

/**
 * Every transport call throws this, so neither `domain` nor `application` imports Convex.
 * Codes the engine acts on: OFFLINE, UNAUTHENTICATED, ACCESS_LOST, INTERNAL, MEMBER_REVOKED;
 * any other code is the server's own (VALIDATION, FORBIDDEN, CONFLICT, ...).
 *
 * Recoverable codes (RATE_LIMITED, MIGRATING, SERVICE_UNAVAILABLE) say the request was fine and
 * the server cannot take it right now: the engine keeps the work and retries with a backoff,
 * waiting `retryAfterMs` instead when the server sent one.
 */
export class TransportError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** How long the server asks the client to wait before retrying, when it said. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "TransportError";
  }
}

export interface ISyncTransport {
  pull(args: {
    clientAccessVersion: number;
    cursors: Record<string, number>;
  }): Promise<SyncPullResult>;
  bootstrap(args: { scopeKey: string; page?: BootstrapPage }): Promise<BootstrapResult>;
  fetchRoot(args: { rootKind: string; rootId: string }): Promise<FetchRootResult>;
  /** Runs a query (a body fetch, for instance) and resolves with its value; throws `TransportError`. */
  query(fn: string, args: Record<string, unknown>): Promise<unknown>;
  /** Runs a mutation and resolves with its value. */
  call(fn: string, args: Record<string, unknown>): Promise<unknown>;
  isOnline(): boolean;
  /** Calls `onChange` whenever the server heads change; returns the unsubscribe. */
  watchHeads(onChange: () => void): () => void;
}
