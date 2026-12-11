import type { FeedOp, LocalBatch, LocalRow } from "@rumik/domain/repositories";
import { ENTITY_TABLES } from "./entity-tables";

/** What applying one feed operation does to the local replica. */
export type ApplyResult = { batch: LocalBatch; unknown: boolean };

function isRootEntity(op: FeedOp): boolean {
  return op.entityKind === op.rootKind && op.entityId === op.rootId;
}

/**
 * Keys of a child entity's patch that belong to its root, not to the child. An append to a
 * changeset logs the new op row together with the changeset's `opCount`.
 */
const ROOT_FIELDS_IN_CHILD_PATCH: Record<string, string[]> = { changesetOp: ["opCount"] };

/**
 * The row data a create or enter patch stands for. `null` means "no value" (the server wrote
 * `undefined`), so the key is left out, as a bootstrap row would leave it.
 */
function rowFromPatch(op: FeedOp, root: boolean): Record<string, unknown> {
  const drop = root ? [] : (ROOT_FIELDS_IN_CHILD_PATCH[op.entityKind] ?? []);
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(op.patch)) {
    if (value !== null && !drop.includes(key)) data[key] = value;
  }
  return data;
}

/**
 * Pure apply rules for one feed operation. The first matching rule wins; every result advances
 * the cursor of the operation's scope in the same batch.
 *
 * `existing` is the local row for `(ENTITY_TABLES[op.entityKind], op.entityId)`, or `null`.
 */
export function applyOp(op: FeedOp, existing: LocalRow | null): ApplyResult {
  const cursor = { scopeKey: op.scopeKey, seq: op.seq };
  const skip = (unknown = false): ApplyResult => ({
    batch: { upserts: [], deletes: [], cursor },
    unknown,
  });

  // Pointers are not entities (issue 16 gives them their own handling), so they come first.
  if (op.kind === "pointer") return skip();
  const table = ENTITY_TABLES[op.entityKind];
  if (table === undefined) return skip(true);

  const root = isRootEntity(op);

  if (op.kind === "exit") {
    const from = op.fromScopeKey ?? op.scopeKey;
    // A row at a higher rev than the exit was moved back into this scope after it: keep it.
    if (existing !== null && existing.scopeKey === from && existing.rev <= op.rootRev) {
      return {
        batch: { upserts: [], deletes: [{ table, id: op.entityId }], cursor },
        unknown: false,
      };
    }
    return skip();
  }

  if (root && existing !== null && existing.rev >= op.rootRev) return skip();

  if (op.kind === "create" || op.kind === "enter") {
    if (existing === null || root) {
      const row: LocalRow = {
        table,
        id: op.entityId,
        scopeKey: op.scopeKey,
        rev: root ? op.rootRev : 0,
        data: rowFromPatch(op, root),
      };
      return { batch: { upserts: [row], deletes: [], cursor }, unknown: false };
    }
    // A non-root entity that is already present keeps its rev.
    return {
      batch: { upserts: [{ ...existing, data: rowFromPatch(op, root) }], deletes: [], cursor },
      unknown: false,
    };
  }

  // update, archive
  if (existing === null) {
    const hydrate = [{ rootKind: op.rootKind, rootId: op.rootId, scopeKey: op.scopeKey }];
    // A child entity (a changeset op) is appended with an `update` of its root that carries the
    // whole new row: keep the row, and fetch the root for its new rev and counters.
    if (!root && typeof op.patch.id === "string") {
      const row: LocalRow = {
        table,
        id: op.entityId,
        scopeKey: op.scopeKey,
        rev: 0,
        data: rowFromPatch(op, root),
      };
      return { batch: { upserts: [row], deletes: [], cursor, hydrate }, unknown: false };
    }
    return { batch: { upserts: [], deletes: [], cursor, hydrate }, unknown: false };
  }
  const data: Record<string, unknown> = { ...existing.data };
  for (const [key, value] of Object.entries(op.patch)) {
    // `null` means the server cleared the field (it wrote `undefined`).
    if (value === null) delete data[key];
    else data[key] = value;
  }
  if (root) {
    // The server's patch never carries `rev` and `updatedAt`: they ride the operation.
    data.rev = op.rootRev;
    if (typeof existing.data.updatedAt === "number") data.updatedAt = op.createdAt;
  }
  const merged: LocalRow = { ...existing, data, rev: root ? op.rootRev : existing.rev };
  return { batch: { upserts: [merged], deletes: [], cursor }, unknown: false };
}
