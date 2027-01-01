import { scopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";

// See docs/features/docs-bank.md, "Undo publish". Every function takes the raw database.

export const PUBLISH_UNDO_MS = 24 * 60 * 60_000;

type Reader = GenericDatabaseReader<DataModel>;
type Writer = GenericDatabaseWriter<DataModel>;
type Undo = Doc<"docPublishUndos">;

export async function publishUndoOf(
  db: Reader,
  workspaceId: string,
  docId: string,
): Promise<Undo | null> {
  return await db
    .query("docPublishUndos")
    .withIndex("by_ws_doc", (q) => q.eq("workspaceId", workspaceId).eq("docId", docId))
    .first();
}

/** The member's undo of this doc's publish while it can still run, else `null`. */
export async function availablePublishUndo(
  db: Reader,
  workspaceId: string,
  memberId: string,
  docId: string,
): Promise<Undo | null> {
  const undo = await publishUndoOf(db, workspaceId, docId);
  if (undo === null || undo.scopeKey !== scopeKey.user(memberId)) return null;
  if (undo.touchedAt !== undefined || undo.expiresAt <= Date.now()) return null;
  const linked = await db
    .query("issues")
    .withIndex("by_ws_spec_doc", (q) => q.eq("workspaceId", workspaceId).eq("specDocId", docId))
    .first();
  if (linked !== null) return null;
  const othersDraft = await db
    .query("changesetOps")
    .withIndex("by_ws_target", (q) => q.eq("workspaceId", workspaceId).eq("targetId", docId))
    .filter((q) => q.neq(q.field("scopeKey"), undo.scopeKey))
    .first();
  return othersDraft === null ? undo : null;
}

/** Ends the undo once anyone but the publisher (or an agent acting for them) changes the doc. */
export async function touchPublishUndo(
  db: Writer,
  workspaceId: string,
  docId: string,
  memberId: string,
): Promise<void> {
  const undo = await publishUndoOf(db, workspaceId, docId);
  if (undo === null || undo.touchedAt !== undefined) return;
  if (undo.scopeKey !== scopeKey.user(memberId))
    await db.patch(undo._id, { touchedAt: Date.now() });
}

/** Hands the doc's revisions, comments and removed images to `toRootId`, out of every reader's way. */
async function rekeyChildren(
  db: Writer,
  workspaceId: string,
  fromRootId: string,
  toRootId: string,
): Promise<void> {
  const revisions = await db
    .query("docRevisions")
    .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", fromRootId))
    .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
    .collect();
  const payloads = await db
    .query("docRevisionBodies")
    .withIndex("by_root", (q) => q.eq("rootId", fromRootId))
    .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
    .collect();
  const comments = await db
    .query("comments")
    .withIndex("by_root_created", (q) => q.eq("rootId", fromRootId))
    .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
    .collect();
  const removedImages = await db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", fromRootId))
    .filter((q) =>
      q.and(
        q.eq(q.field("workspaceId"), workspaceId),
        q.eq(q.field("rootKind"), "doc"),
        q.eq(q.field("state"), "orphaned"),
      ),
    )
    .collect();
  for (const row of [...revisions, ...payloads, ...comments, ...removedImages]) {
    await db.patch(row._id, { rootId: toRootId });
  }
}

export async function parkDraftEra(db: Writer, undo: Pick<Undo, "workspaceId" | "docId" | "id">) {
  await rekeyChildren(db, undo.workspaceId, undo.docId, undo.id);
}

/**
 * Brings the parked rows back and closes the undo. The revisions written since the publish restarted
 * at 1, so they move past the draft's own: a doc never holds two revisions of one body `rev`.
 */
export async function unparkDraftEra(db: Writer, undo: Undo): Promise<void> {
  const published = await db
    .query("docRevisions")
    .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", undo.docId))
    .filter((q) => q.eq(q.field("workspaceId"), undo.workspaceId))
    .collect();
  for (const row of published) {
    await db.patch(row._id, {
      rev: row.rev + undo.draftBodyRev,
      bodyRev: row.bodyRev + undo.draftBodyRev,
    });
  }
  await rekeyChildren(db, undo.workspaceId, undo.id, undo.docId);
  await db.delete(undo._id);
}
