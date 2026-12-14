import type { LocalRow } from "@rumik/domain/repositories";

/**
 * Optimistic rows of a private draft, as a client with no connection shows it. Both carry
 * `pendingOperationId`, the outbox operation that will create the row on the server: the draft
 * readers drop a row whose operation was rejected, and the server's row (which has no such key)
 * replaces it.
 */

export type CreateChangesetInput = {
  changesetId: string;
  /** The `operationId` of the queued `changesets:createChangeset`. */
  operationId: string;
  name: string;
  /** The caller's member id: the id of its `user:<memberId>` scope. */
  ownerMemberId: string;
  now: number;
  /** Where the draft came from: `app` (the default) or `file` (an edit read from the desktop mirror). */
  source?: "app" | "file";
};

/** The optimistic `changesets` row of a `createChangeset`: open, empty, `rev` 0 (the server's `rev` 1 replaces it). */
export function buildChangesetRow(input: CreateChangesetInput): LocalRow {
  const scopeKey = `user:${input.ownerMemberId}`;
  return {
    table: "changesets",
    id: input.changesetId,
    scopeKey,
    rev: 0,
    data: {
      id: input.changesetId,
      scopeKey,
      rev: 0,
      createdAt: input.now,
      updatedAt: input.now,
      ownerMemberId: input.ownerMemberId,
      name: input.name,
      status: "open",
      source: input.source ?? "app",
      opCount: 0,
      pendingOperationId: input.operationId,
    },
  };
}

/** One op as `appendChangesetOp` takes it (`args.op`). */
export type ChangesetOpInput = {
  opType: "create" | "update" | "archive";
  targetKind: "issue" | "doc";
  targetId: string;
  targetScopeKey: string;
  baseRev?: number;
  /** An edit with no known base (a file whose base revision is gone): the server flags it a conflict. */
  unknownBase?: true;
  patch: Record<string, unknown>;
};

export type AppendChangesetOpInput = {
  /** The `operationId` of the queued `appendChangesetOp`; it is also the row's id. */
  operationId: string;
  changesetId: string;
  /** The `user:<memberId>` scope of the changeset. */
  scopeKey: string;
  seq: number;
  op: ChangesetOpInput;
  now: number;
};

/**
 * The next `seq` of a changeset: one past the greatest `seq` among its local op rows. The server
 * numbers the op itself (the same number when the outbox pushes in order and nobody else appends).
 */
export function nextOpSeq(ops: readonly LocalRow[], changesetId: string): number {
  let last = 0;
  for (const row of ops) {
    if (row.data.changesetId === changesetId && typeof row.data.seq === "number") {
      last = Math.max(last, row.data.seq);
    }
  }
  return last + 1;
}

/**
 * The optimistic `changesetOps` row of an `appendChangesetOp`. Its id is the operation id: the
 * server names the op row after the operation too, so the server's row replaces this one.
 */
export function buildChangesetOpRow(input: AppendChangesetOpInput): LocalRow {
  return {
    table: "changesetOps",
    id: input.operationId,
    scopeKey: input.scopeKey,
    rev: 0,
    data: {
      id: input.operationId,
      scopeKey: input.scopeKey,
      changesetId: input.changesetId,
      seq: input.seq,
      createdAt: input.now,
      ...input.op,
      pendingOperationId: input.operationId,
    },
  };
}
