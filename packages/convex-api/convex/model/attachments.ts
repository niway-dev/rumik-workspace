import { isLogicalId, newLogicalId, scopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter, StorageWriter } from "convex/server";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import {
  MAX_ATTACHMENTS_PER_ROOT,
  MAX_ATTACHMENT_BYTES,
  readSigningSecret,
  signAttachment,
  signedPath,
  siteOrigin,
  urlExpiry,
  type ImageType,
} from "../lib/attachmentFiles";
import { appError } from "../lib/errors";
import type { Access, RawLookups } from "../lib/guard";
import { canWrite } from "../lib/policy";
import { rateLimit } from "../lib/rateLimits";
import { requireMemberActor } from "./access";
import { requireLogicalId } from "./shared";

type Reader = GenericDatabaseReader<DataModel>;
type Writer = GenericDatabaseWriter<DataModel>;

/** What the checks need of a query: the guarded reader and the raw-database lookups. */
export type AttachmentReadCtx = { db: Reader; sys: RawLookups & { db: Reader } };
/** A mutation's: the guarded writer, the lookups, the rate-limit table and file storage. */
export type AttachmentWriteCtx = {
  db: Writer;
  storage: StorageWriter;
  sys: RawLookups & { db: Writer };
};

/** The issue an upload is for: the logical id minted when the composer opened, and its team. */
export type UploadTarget = { teamId: string; rootKind: "issue" | "doc"; rootId: string };

/**
 * Who may upload against a root. An existing issue needs write access to it; an absent one (the
 * composer has not created it yet) needs write access to `teamId`. Existence is read through the
 * raw database (`issueScope`): through the guarded one an unreadable issue of another team looks
 * absent, which would let any member upload against it. Agents never upload (layer 8b).
 */
export async function requireUploadAccess(
  ctx: { sys: RawLookups },
  access: Access,
  input: UploadTarget,
): Promise<void> {
  requireMemberActor(access);
  if (input.rootKind !== "issue") {
    throw appError("VALIDATION", "Only issues take attachments", { field: "rootKind" });
  }
  requireLogicalId(input.rootId, "rootId");
  requireLogicalId(input.teamId, "teamId");
  const root = await ctx.sys.issueScope(input.rootId, access.workspaceId);
  // One message for every refusal, so it does not tell an issue of another team or workspace from
  // an id nobody holds.
  const forbidden = () => appError("FORBIDDEN", "No write access to this target");
  if (root.kind === "foreign") throw forbidden();
  const scope = root.kind === "own" ? root.scopeKey : scopeKey.team(input.teamId);
  if (!canWrite(access, scope)) throw forbidden();
}

/** A one-time URL the client POSTs the bytes to; `finalize` then checks the stored file. */
export async function generateUploadUrl(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget,
): Promise<{ uploadUrl: string }> {
  await requireUploadAccess(ctx, access, input);
  // After the access check, so a refused call never spends a token. The bucket is server only.
  const limit = await rateLimit(ctx.sys, {
    name: "attachmentUploads",
    key: access.member.id,
    throws: false,
  });
  if (!limit.ok) {
    const now = Date.now();
    throw appError("RATE_LIMITED", "Too many uploads in a short time; try again later", {
      retryAfterMs: Math.max(0, (limit.retryAt ?? now) - now),
    });
  }
  return { uploadUrl: await ctx.storage.generateUploadUrl() };
}

/** The attached rows and the caller's own pending rows of a root, as the guarded reader shows them. */
async function liveCount(ctx: { db: Reader }, rootId: string): Promise<number> {
  const rows = await ctx.db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", rootId))
    .collect();
  return rows.filter((row) => row.state !== "orphaned").length;
}

export type FinalizeCheck =
  | { verdict: "ok"; size: number }
  | { verdict: "missing" | "duplicate" | "tooLarge" | "full" };

/**
 * First half of `finalize`, before any byte is read: access, the file's size from `_storage`,
 * whether another row already holds the file, and the per-root cap. Returns a verdict rather than
 * throwing, because the action deletes a refused file and a thrown query cannot.
 */
export async function checkUpload(
  ctx: AttachmentReadCtx,
  access: Access,
  input: UploadTarget & { storageId: Id<"_storage"> },
): Promise<FinalizeCheck> {
  await requireUploadAccess(ctx, access, input);
  const file = await ctx.sys.storageFile(input.storageId);
  if (file === null) return { verdict: "missing" };
  if (await ctx.sys.storageReferenced(input.storageId)) return { verdict: "duplicate" };
  if (file.size > MAX_ATTACHMENT_BYTES) return { verdict: "tooLarge" };
  if ((await liveCount(ctx, input.rootId)) >= MAX_ATTACHMENTS_PER_ROOT) return { verdict: "full" };
  return { verdict: "ok", size: file.size };
}

/** Deletes an upload that failed a check, unless some row holds it (a replayed `storageId`). */
export async function rejectUpload(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & { storageId: Id<"_storage"> },
): Promise<null> {
  await requireUploadAccess(ctx, access, input);
  if (
    (await ctx.sys.storageFile(input.storageId)) !== null &&
    !(await ctx.sys.storageReferenced(input.storageId))
  ) {
    await ctx.storage.delete(input.storageId);
  }
  return null;
}

export type CommitResult =
  | { status: "committed"; attachmentId: string; contentType: ImageType; size: number }
  | { status: "refused"; reason: "missing" | "duplicate" | "tooLarge" | "full" };

/**
 * Second half of `finalize`: re-checks everything the first half saw (the action ran between the
 * two), then inserts the `pending` row. A refusal that leaves the file unreferenced deletes it and
 * is returned, not thrown, so the deletion commits.
 */
export async function commitUpload(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & { storageId: Id<"_storage">; contentType: ImageType },
): Promise<CommitResult> {
  await requireUploadAccess(ctx, access, input);
  const file = await ctx.sys.storageFile(input.storageId);
  if (file === null) return { status: "refused", reason: "missing" };
  // A held `storageId` is somebody's live file: refuse without deleting it.
  if (await ctx.sys.storageReferenced(input.storageId)) {
    return { status: "refused", reason: "duplicate" };
  }
  const refuse = async (reason: "tooLarge" | "full"): Promise<CommitResult> => {
    await ctx.storage.delete(input.storageId);
    return { status: "refused", reason };
  };
  if (file.size > MAX_ATTACHMENT_BYTES) return await refuse("tooLarge");
  if ((await liveCount(ctx, input.rootId)) >= MAX_ATTACHMENTS_PER_ROOT) return await refuse("full");
  const attachmentId = newLogicalId();
  await ctx.db.insert("attachments", {
    id: attachmentId,
    workspaceId: access.workspaceId,
    rootKind: input.rootKind,
    rootId: input.rootId,
    storageId: input.storageId,
    contentType: input.contentType,
    size: file.size,
    sha256: file.sha256,
    uploadedBy: access.actor,
    state: "pending",
    createdAt: Date.now(),
  });
  return { status: "committed", attachmentId, contentType: input.contentType, size: file.size };
}

/** What a reader gets for a root: signed URLs by attachment id, and when they stop working. */
export type ResolvedUrls = { expiresAt: number; urls: Record<string, string> };

/**
 * Signed URLs for the images of a root, through the guarded reader: attached and orphaned rows only
 * for a caller who can read the root, a pending row only for its uploader. `window` is the client's
 * `floor(now / 1 h)`; it only makes a cached result refetch every hour and never reaches `exp`,
 * which comes from the server's clock. A `getUrl` link is never returned.
 */
export async function resolveUrls(
  ctx: { db: Reader },
  _access: Access,
  input: { rootKind: "issue" | "doc"; rootId: string; window: number },
): Promise<ResolvedUrls> {
  if (!Number.isSafeInteger(input.window)) {
    throw appError("VALIDATION", "window must be an integer", { field: "window" });
  }
  const expiresAt = urlExpiry(Date.now());
  const rows = await ctx.db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", input.rootId))
    .collect();
  const urls: Record<string, string> = {};
  const secret = rows.length === 0 ? "" : readSigningSecret();
  const origin = siteOrigin();
  for (const row of rows) {
    if (row.rootKind !== input.rootKind) continue;
    const signature = await signAttachment(secret, row.id, expiresAt);
    urls[row.id] = `${origin}${signedPath(row.id, expiresAt, signature)}`;
  }
  return { expiresAt, urls };
}

const ATTACHMENT_SCHEME = /^attachment:/i;
const WEB_SCHEME = /^https?:\/\//i;

/** The `src` of every image node of a ProseMirror document (an image with none reads as `""`). */
export function collectImageSources(content: unknown): string[] {
  const found: string[] = [];
  const stack: unknown[] = [content];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node !== "object" || node === null) continue;
    const {
      type,
      attrs,
      content: children,
    } = node as {
      type?: unknown;
      attrs?: { src?: unknown };
      content?: unknown;
    };
    if (type === "image") found.push(typeof attrs?.src === "string" ? attrs.src.trim() : "");
    if (Array.isArray(children)) for (const child of children) stack.push(child);
  }
  return found;
}

const notAvailable = () =>
  appError("VALIDATION", "The description names an image that is not available", {
    field: "content",
  });

/**
 * Checks the images of a body and claims the attachments it names for its root. An image `src` must
 * be `attachment:<id>`, `https:` or `http:`; `data:` and anything else is `VALIDATION` (an issue body only). Each id must
 * be a `pending` row the actor uploaded for this root, or an `attached` or `orphaned` row of this
 * root (an orphan is attached again); a missing row, another member's pending row and a row of
 * another root all give the same `VALIDATION`, so the answer reveals nothing. A doc body may not
 * name an attachment until docs get them. Returns the ids the body references.
 */
export async function claimAttachments(
  ctx: { db: Writer },
  access: Access,
  ref: { rootKind: "issue" | "doc"; rootId: string },
  content: unknown,
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const src of collectImageSources(content)) {
    if (ATTACHMENT_SCHEME.test(src)) {
      const id = src.replace(ATTACHMENT_SCHEME, "");
      if (!isLogicalId(id)) throw notAvailable();
      ids.add(id);
    } else if (ref.rootKind === "issue" && !WEB_SCHEME.test(src)) {
      throw appError("VALIDATION", "An image must be an attachment or an http(s) link", {
        field: "content",
      });
    }
  }
  if (ids.size === 0) return ids;
  if (ref.rootKind !== "issue") {
    throw appError("VALIDATION", "Documents do not take attachments yet", { field: "content" });
  }
  // The body is the whole truth: once the caller drops the images it no longer names, exactly these
  // stay attached, so the cap is on the body, not on the rows that happen to be attached right now.
  if (ids.size > MAX_ATTACHMENTS_PER_ROOT) {
    throw appError("VALIDATION", `An issue holds at most ${MAX_ATTACHMENTS_PER_ROOT} images`, {
      field: "content",
    });
  }
  const now = Date.now();
  for (const id of ids) {
    const row: Doc<"attachments"> | null = await ctx.db
      .query("attachments")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first();
    if (
      row === null ||
      row.workspaceId !== access.workspaceId ||
      row.rootKind !== ref.rootKind ||
      row.rootId !== ref.rootId
    ) {
      throw notAvailable();
    }
    if (row.state === "pending") {
      if (row.uploadedBy.kind !== access.actor.kind || row.uploadedBy.id !== access.actor.id) {
        throw notAvailable();
      }
    }
    if (row.state !== "attached") {
      await ctx.db.patch(row._id, { state: "attached", attachedAt: now, orphanedAt: undefined });
    }
  }
  return ids;
}

/** After a body save: rows attached to the root that the new body no longer names become `orphaned`. */
export async function orphanUnreferenced(
  ctx: { db: Writer },
  rootId: string,
  referenced: ReadonlySet<string>,
): Promise<number> {
  const rows = await ctx.db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", rootId))
    .collect();
  const now = Date.now();
  let orphaned = 0;
  for (const row of rows) {
    if (row.state !== "attached" || referenced.has(row.id)) continue;
    await ctx.db.patch(row._id, { state: "orphaned", orphanedAt: now });
    orphaned += 1;
  }
  return orphaned;
}
