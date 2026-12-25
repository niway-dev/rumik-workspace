import { closedDraftExpiresAt } from "@rumik/domain/docs";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { requireMemberActor } from "./access";
import { sha256Hex } from "./docBodies";
import { loadDoc } from "./docs";
import { stripSystem, type ReadCtx, type WriteCtx } from "./shared";

// Safety copies of a member's own draft of a doc (docs/features/docs-bank.md): `docDraftVersions`
// (metadata) and `docDraftVersionBodies` (a checkpoint's text). Both live in the owner's `user:`
// scope and are never part of the feed or of a bootstrap.

/** An open draft keeps its latest 5 checkpoints. */
export const MAX_DRAFT_CHECKPOINTS = 5;
/** A save keeps the text it replaces when the newest checkpoint is at least this old. */
export const DRAFT_CHECKPOINT_INTERVAL_MS = 10 * 60 * 1000;
const PAGE_SIZE = 50;

type Changeset = Doc<"changesets">;

/**
 * Called by a draft save before it replaces `previousJson` with `nextJson`. The replaced text is
 * stored when the newest checkpoint is 10 minutes old (or there is none), or when the new text is
 * more than one third smaller, measured on the stored JSON. A text equal to the new one or to the
 * newest checkpoint is skipped.
 */
export async function recordDraftCheckpoint(
  ctx: Pick<WriteCtx, "db">,
  changeset: Changeset,
  input: { docId: string; previousJson: unknown; nextJson: string; savedAt: number },
): Promise<void> {
  const { previousJson } = input;
  // An op appended without a body (a title change) has no text to keep.
  if (typeof previousJson !== "string" || previousJson === input.nextJson) return;
  const kept = await ctx.db
    .query("docDraftVersions")
    .withIndex("by_changeset_kind", (q) =>
      q.eq("changesetId", changeset.id).eq("kind", "checkpoint"),
    )
    .order("desc")
    .take(MAX_DRAFT_CHECKPOINTS);
  const newest = kept[0];
  const now = Date.now();
  const largeCut = input.nextJson.length * 3 < previousJson.length * 2;
  if (!largeCut && newest !== undefined && now - newest.createdAt < DRAFT_CHECKPOINT_INTERVAL_MS) {
    return;
  }
  const contentHash = await sha256Hex(previousJson);
  if (newest?.contentHash === contentHash) return;

  const versionId = newLogicalId();
  const owned = { workspaceId: changeset.workspaceId, scopeKey: changeset.scopeKey };
  await ctx.db.insert("docDraftVersions", {
    ...owned,
    id: versionId,
    changesetId: changeset.id,
    docId: input.docId,
    kind: "checkpoint",
    contentHash,
    savedAt: input.savedAt,
    createdAt: now,
  });
  await ctx.db.insert("docDraftVersionBodies", {
    ...owned,
    versionId,
    contentJson: previousJson,
  });

  for (const old of kept.slice(MAX_DRAFT_CHECKPOINTS - 1)) {
    const body = await ctx.db
      .query("docDraftVersionBodies")
      .withIndex("by_version", (q) => q.eq("versionId", old.id))
      .first();
    if (body !== null) await ctx.db.delete(body._id);
    await ctx.db.delete(old._id);
  }
}

/** Marks a draft its owner threw away. The text stays in the op the row points to. */
export async function recordDiscardedDraft(
  ctx: Pick<WriteCtx, "db">,
  changeset: Changeset,
  op: Doc<"changesetOps">,
): Promise<void> {
  if (typeof (op.patch as { contentJson?: unknown }).contentJson !== "string") return;
  await ctx.db.insert("docDraftVersions", {
    id: newLogicalId(),
    workspaceId: changeset.workspaceId,
    scopeKey: changeset.scopeKey,
    changesetId: changeset.id,
    docId: op.targetId,
    kind: "discarded",
    opId: op.id,
    savedAt: op.savedAt ?? op.createdAt,
    createdAt: Date.now(),
  });
}

/** What a client sees of a row: the owner and the dedup hash are the server's. */
function metadata(row: Doc<"docDraftVersions">) {
  const { id, changesetId, docId, kind, savedAt, createdAt } = stripSystem(row);
  return { id, changesetId, docId, kind, savedAt, createdAt };
}

/** When the text of a changeset's versions stops being recoverable; `undefined` while it is open. */
async function expiryOf(ctx: ReadCtx, changesetId: string): Promise<number | undefined> {
  const changeset = await ctx.db
    .query("changesets")
    .withIndex("by_logical_id", (q) => q.eq("id", changesetId))
    .first();
  // A closed changeset refuses writes, so `updatedAt` is its closing time.
  return changeset === null || changeset.status === "open"
    ? undefined
    : closedDraftExpiresAt(changeset.updatedAt);
}

/**
 * The caller's versions of a doc they can read, in the order of the texts they hold, newest first.
 * Metadata only. Versions of a closed draft carry `expiresAt`; an expired one stays listed until it
 * is deleted, so the caller's pages have no holes, and `getDocDraftVersion` no longer reads it.
 */
export async function listDocDraftVersions(
  ctx: ReadCtx,
  access: Access,
  input: { docId: string; cursor?: string | null },
) {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  const result = await ctx.db
    .query("docDraftVersions")
    .withIndex("by_doc_scope", (q) =>
      q.eq("docId", doc.id).eq("scopeKey", scopeKey.user(access.member.id)),
    )
    .order("desc")
    .paginate({ numItems: PAGE_SIZE, cursor: input.cursor ?? null });
  const expiry = new Map<string, number | undefined>();
  for (const { changesetId } of result.page) {
    if (!expiry.has(changesetId)) expiry.set(changesetId, await expiryOf(ctx, changesetId));
  }
  return {
    page: result.page.map((row) => {
      const expiresAt = expiry.get(row.changesetId);
      return { ...metadata(row), ...(expiresAt === undefined ? {} : { expiresAt }) };
    }),
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}

/** One of the caller's versions with its text. A discarded draft's text is read from its op. */
export async function getDocDraftVersion(
  ctx: ReadCtx,
  access: Access,
  input: { docId: string; versionId: string },
) {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  const notFound = () => appError("NOT_FOUND", "Version not found");
  const row = await ctx.db
    .query("docDraftVersions")
    .withIndex("by_logical_id", (q) => q.eq("id", input.versionId))
    .first();
  if (row === null || row.docId !== doc.id) throw notFound();
  const expiresAt = await expiryOf(ctx, row.changesetId);
  if (expiresAt !== undefined && expiresAt <= Date.now()) throw notFound();
  let contentJson: unknown;
  if (row.kind === "checkpoint") {
    const body = await ctx.db
      .query("docDraftVersionBodies")
      .withIndex("by_version", (q) => q.eq("versionId", row.id))
      .first();
    contentJson = body?.contentJson;
  } else if (row.opId !== undefined) {
    const opId = row.opId;
    const op = await ctx.db
      .query("changesetOps")
      .withIndex("by_logical_id", (q) => q.eq("id", opId))
      .first();
    contentJson = (op?.patch as { contentJson?: unknown } | undefined)?.contentJson;
  }
  if (typeof contentJson !== "string") throw notFound();
  return { ...metadata(row), ...(expiresAt === undefined ? {} : { expiresAt }), contentJson };
}
