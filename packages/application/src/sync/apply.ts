import type { FeedOp, LocalBatch, LocalRow } from "@rumik/domain/repositories";
import { ENTITY_TABLES } from "./entity-tables";

/** What applying one feed operation does to the local replica. */
export type ApplyResult = { batch: LocalBatch; unknown: boolean };

function isRootEntity(op: FeedOp): boolean {
  return op.entityKind === op.rootKind && op.entityId === op.rootId;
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
    if (existing !== null && existing.scopeKey === from) {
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
        data: { ...op.patch },
      };
      return { batch: { upserts: [row], deletes: [], cursor }, unknown: false };
    }
    // A non-root entity that is already present keeps its rev.
    return {
      batch: { upserts: [{ ...existing, data: { ...op.patch } }], deletes: [], cursor },
      unknown: false,
    };
  }

  // update, archive
  if (existing === null) {
    return {
      batch: {
        upserts: [],
        deletes: [],
        cursor,
        hydrate: [{ rootKind: op.rootKind, rootId: op.rootId, scopeKey: op.scopeKey }],
      },
      unknown: false,
    };
  }
  const data: Record<string, unknown> = { ...existing.data };
  for (const [key, value] of Object.entries(op.patch)) {
    // `null` means the server cleared the field (it wrote `undefined`).
    if (value === null) delete data[key];
    else data[key] = value;
  }
  const merged: LocalRow = { ...existing, data, rev: root ? op.rootRev : existing.rev };
  return { batch: { upserts: [merged], deletes: [], cursor }, unknown: false };
}
