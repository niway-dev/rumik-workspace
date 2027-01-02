import { scopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { hasIssueDocLink } from "./issueDocLinks";

// See docs/features/docs-bank.md, "Undo publish".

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
  if (await hasIssueDocLink(db, workspaceId, docId)) return null;
  return (await hasOthersDraft(db, undo)) ? null : undo;
}

async function hasOthersDraft(db: Reader, undo: Undo): Promise<boolean> {
  const ops = db
    .query("changesetOps")
    .withIndex("by_ws_target", (q) =>
      q.eq("workspaceId", undo.workspaceId).eq("targetId", undo.docId),
    )
    .filter((q) => q.neq(q.field("scopeKey"), undo.scopeKey));
  for await (const op of ops) {
    const changeset = await db
      .query("changesets")
      .withIndex("by_logical_id", (q) => q.eq("id", op.changesetId))
      .first();
    if (changeset?.status === "open") return true;
  }
  return false;
}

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
  for (const row of [...revisions, ...comments, ...removedImages]) {
    await db.patch(row._id, { rootId: toRootId });
  }
}

export async function parkDraftEra(db: Writer, undo: Pick<Undo, "workspaceId" | "docId" | "id">) {
  await rekeyChildren(db, undo.workspaceId, undo.docId, undo.id);
}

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
  const movedPayloads = await db
    .query("docRevisionBodies")
    .withIndex("by_root", (q) => q.eq("rootId", undo.id))
    .filter((q) => q.eq(q.field("workspaceId"), undo.workspaceId))
    .collect();
  for (const row of movedPayloads) await db.patch(row._id, { rootId: undo.docId });
  await db.delete(undo._id);
}
