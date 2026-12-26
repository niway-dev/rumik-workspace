import { isLogicalId, newLogicalId, scopeKey } from "@rumik/domain/scope";
import { collectAttachmentReferences } from "@rumik/markdown/attachments";
import type { GenericDatabaseReader, GenericDatabaseWriter, StorageWriter } from "convex/server";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import {
  MAX_ATTACHMENTS_PER_ROOT,
  cleanFileName,
  maxBytesFor,
  maxUploadBytes,
  tooLargeMessage,
  urlExpiry,
  type AttachmentType,
} from "../lib/attachmentFiles";
import { appError } from "../lib/errors";
import {
  configuredStore,
  fileStorageFor,
  storeOf,
  type FileStorage,
  type StoreName,
  type UploadTicket,
} from "../lib/fileStorage";
import { maybeR2Config, r2KeyOf } from "../lib/r2FileStorage";
import { adjustStorage, releaseStorage, reserveStorage } from "../lib/storagePlans";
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

/**
 * What an upload is for: the logical id of the issue (minted when the composer opened) or of the
 * doc, and for an issue the team it will be filed in (a doc always exists, so it has none).
 */
export type UploadTarget = { teamId?: string; rootKind: "issue" | "doc"; rootId: string };

/**
 * Who may upload against a root. An existing issue needs write access to it; an absent one (the
 * composer has not created it yet) needs write access to `teamId`. A doc must exist, not be
 * archived, and be one the caller may edit (its scope's write rule or an `edit` grant). Existence
 * is read through the raw database (`issueScope`, `docRoot`): through the guarded one an
 * unreadable root of another team looks absent, which would let any member upload against it.
 * Agents never upload (layer 8b).
 */
export async function requireUploadAccess(
  ctx: { sys: RawLookups },
  access: Access,
  input: UploadTarget,
): Promise<void> {
  requireMemberActor(access);
  requireLogicalId(input.rootId, "rootId");
  // One message for every refusal, so it does not tell a root of another team or workspace from
  // an id nobody holds.
  const forbidden = () => appError("FORBIDDEN", "No write access to this target");
  if (input.rootKind === "doc") {
    const doc = await ctx.sys.docRoot(input.rootId);
    if (doc.kind !== "own" || doc.archived || !doc.writable) throw forbidden();
    return;
  }
  if (input.teamId === undefined) {
    throw appError("VALIDATION", "An issue upload needs its team", { field: "teamId" });
  }
  requireLogicalId(input.teamId, "teamId");
  const root = await ctx.sys.issueScope(input.rootId, access.workspaceId);
  if (root.kind === "foreign") throw forbidden();
  const scope = root.kind === "own" ? root.scopeKey : scopeKey.team(input.teamId);
  if (!canWrite(access, scope)) throw forbidden();
  // After the access check, so a caller who cannot write learns nothing about the issue.
  if (root.kind === "own" && root.deletedAt !== undefined) {
    throw appError("CONFLICT", "The issue is in the Trash", { reason: "deleted" });
  }
}

/** What the client declares before it uploads: the server checks it and, on R2, signs it. */
export type UploadDeclaration = {
  size: number;
  contentType: AttachmentType;
  sha256?: string | undefined;
  /** The member's file name; kept on the row `generateUploadUrl` writes (R2). */
  fileName?: string | undefined;
};

/** What the client needs to send the bytes, and the `pending` row that reserved its quota. */
export type UploadStart =
  | (Extract<UploadTicket, { store: "convex" }> & { attachmentId: string })
  | (Extract<UploadTicket, { store: "r2" }> & { attachmentId: string });

const SHA256_BASE64 = /^[A-Za-z0-9+/]{43}=$/;

/**
 * Step 1 of an upload. It checks access, the declared size against the type's limit, the per-root
 * count and (when `STORAGE_QUOTA_ENFORCED` is `"true"`) the workspace's plan quota, then, in this
 * one mutation, adds the declared bytes to the workspace's counter, writes the `pending` row and
 * asks the store for a ticket. Two requests for the last free bytes both read and write the counter
 * row, so Convex runs them one after the other and the second is refused. On Convex the ticket is a
 * one-time POST URL and the row has no file yet (`finalize` attaches it); on R2 it is a PUT signed
 * for exactly the declared size, type and SHA-256, and an object in the bucket always has a row.
 */
export async function generateUploadUrl(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & UploadDeclaration,
): Promise<UploadStart> {
  await requireUploadAccess(ctx, access, input);
  if (!Number.isSafeInteger(input.size) || input.size < 1) {
    throw appError("VALIDATION", "The file is empty", { field: "size", reason: "empty" });
  }
  const store = configuredStore();
  // The limit is the declared type's, in the store that will hold the file (decision 8's cap).
  if (input.size > maxBytesFor(input.contentType, store)) {
    throw appError("VALIDATION", tooLargeMessage(input.contentType, store), {
      field: "size",
      reason: "tooLarge",
    });
  }
  // A missing R2 variable is a configuration error before a token is spent (AC20).
  const storage = fileStorageFor(store);
  if (store === "r2" && (input.sha256 === undefined || !SHA256_BASE64.test(input.sha256))) {
    throw appError("VALIDATION", "A SHA-256 (base64) of the file is required", { field: "sha256" });
  }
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
  if ((await liveCount(ctx, input.rootKind, input.rootId)) >= MAX_ATTACHMENTS_PER_ROOT) {
    throw appError(
      "VALIDATION",
      `${holdsAtMost(input.rootKind)} ${MAX_ATTACHMENTS_PER_ROOT} images`,
      {
        field: "rootId",
        reason: "full",
      },
    );
  }
  const attachmentId = newLogicalId();
  // The quota check and the reservation are one step on the counter row (decision 9); a refusal
  // throws before anything is written, and a later throw rolls the whole mutation back.
  await reserveStorage(ctx.sys.db, access.workspaceId, input.size);
  const sha256 = input.sha256 ?? "";
  await ctx.db.insert("attachments", {
    id: attachmentId,
    workspaceId: access.workspaceId,
    rootKind: input.rootKind,
    rootId: input.rootId,
    store,
    // R2: the key is known now. Convex: the file has no id until the client has POSTed it.
    ...(store === "r2" ? { key: r2KeyOf(attachmentId) } : {}),
    contentType: input.contentType,
    ...nameOf(input.fileName),
    size: input.size,
    // Convex records its own digest in `_storage`; `finalize` replaces this declaration with it.
    sha256,
    uploadedBy: access.actor,
    state: "pending",
    createdAt: Date.now(),
  });
  const ticket = await storage.createUpload(ctx, {
    attachmentId,
    contentType: input.contentType,
    size: input.size,
    sha256,
  });
  if (ticket.store !== store) {
    throw appError("INTERNAL", `The ${store} store returned a ticket of another kind`);
  }
  return { ...ticket, attachmentId } as UploadStart;
}

/** The `fileName` field of a row, or nothing when the name cleans to empty. */
const nameOf = (fileName: string | undefined): { fileName?: string } => {
  const name = cleanFileName(fileName);
  return name === undefined ? {} : { fileName: name };
};

/** The attached rows and the caller's own pending rows of a root, as the guarded reader shows them. */
async function liveCount(
  ctx: { db: Reader },
  rootKind: "issue" | "doc",
  rootId: string,
): Promise<number> {
  const rows = await ctx.db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", rootId))
    .collect();
  return rows.filter((row) => row.rootKind === rootKind && row.state !== "orphaned").length;
}

export type FinalizeCheck =
  | { verdict: "ok"; size: number }
  | { verdict: "missing" | "duplicate" | "tooLarge" | "full" | "unreserved" | "mismatch" };

/**
 * First half of a Convex `finalize`, before any byte is read: access, the reservation
 * `generateUploadUrl` wrote, the file's size from `_storage` (it may not exceed what was reserved),
 * whether another row already holds the file, and the per-root cap. Returns a verdict rather than
 * throwing, because the action deletes a refused file and a thrown query cannot.
 */
export async function checkUpload(
  ctx: AttachmentReadCtx,
  access: Access,
  input: UploadTarget & { storageId: Id<"_storage">; attachmentId: string },
): Promise<FinalizeCheck> {
  await requireUploadAccess(ctx, access, input);
  const reservation = await openReservation(ctx, access, input);
  if (reservation === null) return { verdict: "unreserved" };
  const file = await ctx.sys.storageFile(input.storageId);
  if (file === null) return { verdict: "missing" };
  if (await ctx.sys.storageReferenced(input.storageId)) return { verdict: "duplicate" };
  // The bytes were reserved at their declared size: a larger file was not paid for.
  if (file.size > reservation.size) return { verdict: "mismatch" };
  // The bytes have not named a type yet: only the largest limit of the store applies here.
  if (file.size > maxUploadBytes("convex")) return { verdict: "tooLarge" };
  // The reservation is itself a live row, so the root is full only when it holds more than the cap.
  if ((await liveCount(ctx, input.rootKind, input.rootId)) > MAX_ATTACHMENTS_PER_ROOT)
    return { verdict: "full" };
  return { verdict: "ok", size: file.size };
}

/**
 * Deletes an upload that failed a check, unless some row holds it (a replayed `storageId`), and
 * releases its reservation: the row `generateUploadUrl` wrote goes, and its bytes leave the counter.
 */
export async function rejectUpload(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & { storageId: Id<"_storage">; attachmentId: string },
): Promise<null> {
  await requireUploadAccess(ctx, access, input);
  if (
    (await ctx.sys.storageFile(input.storageId)) !== null &&
    !(await ctx.sys.storageReferenced(input.storageId))
  ) {
    await ctx.storage.delete(input.storageId);
  }
  await releaseReservation(ctx, await openReservation(ctx, access, input));
  return null;
}

export type CommitResult =
  | { status: "committed"; attachmentId: string; contentType: AttachmentType; size: number }
  | {
      status: "refused";
      reason: "missing" | "duplicate" | "tooLarge" | "full" | "unreserved" | "mismatch";
    };

/**
 * Second half of a Convex `finalize`: re-checks everything the first half saw (the action ran
 * between the two), then fills in the `pending` row `generateUploadUrl` wrote: the file, its real
 * size and digest, and the type the bytes named. The counter moves from the declared size to the
 * real one. A refusal that leaves the file unreferenced deletes it, releases the reservation and
 * is returned, not thrown, so both commit.
 */
export async function commitUpload(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & {
    storageId: Id<"_storage">;
    attachmentId: string;
    contentType: AttachmentType;
    fileName?: string | undefined;
  },
): Promise<CommitResult> {
  await requireUploadAccess(ctx, access, input);
  const reservation = await openReservation(ctx, access, input);
  if (reservation === null) {
    // Nothing was reserved (or it expired): the bytes are unpaid, so they go unless a row holds them.
    if (
      (await ctx.sys.storageFile(input.storageId)) !== null &&
      !(await ctx.sys.storageReferenced(input.storageId))
    ) {
      await ctx.storage.delete(input.storageId);
    }
    return { status: "refused", reason: "unreserved" };
  }
  const file = await ctx.sys.storageFile(input.storageId);
  if (file === null) {
    await releaseReservation(ctx, reservation);
    return { status: "refused", reason: "missing" };
  }
  // A held `storageId` is somebody's live file: refuse without deleting it.
  if (await ctx.sys.storageReferenced(input.storageId)) {
    await releaseReservation(ctx, reservation);
    return { status: "refused", reason: "duplicate" };
  }
  const refuse = async (reason: "tooLarge" | "full" | "mismatch"): Promise<CommitResult> => {
    await ctx.storage.delete(input.storageId);
    await releaseReservation(ctx, reservation);
    return { status: "refused", reason };
  };
  if (file.size > reservation.size) return await refuse("mismatch");
  if (file.size > maxBytesFor(input.contentType, "convex")) return await refuse("tooLarge");
  if ((await liveCount(ctx, input.rootKind, input.rootId)) > MAX_ATTACHMENTS_PER_ROOT)
    return await refuse("full");
  await ctx.db.patch(reservation._id, {
    storageId: input.storageId,
    contentType: input.contentType,
    ...nameOf(input.fileName),
    size: file.size,
    sha256: file.sha256,
    finalizedAt: Date.now(),
  });
  // The file may be smaller than declared: the counter keeps what the row now holds.
  await adjustStorage(ctx.sys.db, access.workspaceId, {
    bytes: file.size - reservation.size,
    files: 0,
  });
  return {
    status: "committed",
    attachmentId: reservation.id,
    contentType: input.contentType,
    size: file.size,
  };
}

/**
 * The client gave up before it had a file (its POST failed): releases the caller's open Convex
 * reservation at once instead of at the 24-hour collection. Changes nothing else.
 */
export async function abortUpload(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & { attachmentId: string },
): Promise<null> {
  await requireUploadAccess(ctx, access, input);
  await releaseReservation(ctx, await openReservation(ctx, access, input));
  return null;
}

/** Deletes the row of a refused or abandoned reservation and gives its bytes back to the workspace. */
async function releaseReservation(
  ctx: { db: Writer; sys: { db: Writer } },
  row: Doc<"attachments"> | null,
): Promise<void> {
  if (row === null) return;
  await ctx.db.delete(row._id);
  await releaseStorage(ctx.sys.db, row.workspaceId, row.size);
}

/**
 * The caller's own `pending` row of this root that `generateUploadUrl` wrote and `finalize` has not
 * yet filled in: a Convex row with no file. A row that already holds a file is not a reservation.
 */
async function openReservation(
  ctx: { db: Reader },
  access: Access,
  input: UploadTarget & { attachmentId: string },
): Promise<Doc<"attachments"> | null> {
  const row = await ownUpload(ctx, access, input, "convex");
  return row !== null && row.storageId === undefined && row.finalizedAt === undefined ? row : null;
}

/** The caller's own R2 upload row that `finalize` may still check: pending, of this root and store. */
const ownR2Upload = (
  ctx: { db: Reader },
  access: Access,
  input: UploadTarget & { attachmentId: string },
) => ownUpload(ctx, access, input, "r2");

/** The caller's own `pending` row of this root and store that `generateUploadUrl` wrote. */
async function ownUpload(
  ctx: { db: Reader },
  access: Access,
  input: UploadTarget & { attachmentId: string },
  store: StoreName,
): Promise<Doc<"attachments"> | null> {
  if (!isLogicalId(input.attachmentId)) return null;
  const row = await ctx.db
    .query("attachments")
    .withIndex("by_logical_id", (q) => q.eq("id", input.attachmentId))
    .first();
  if (
    row === null ||
    row.workspaceId !== access.workspaceId ||
    row.rootKind !== input.rootKind ||
    row.rootId !== input.rootId ||
    storeOf(row) !== store ||
    row.state !== "pending" ||
    row.uploadedBy.kind !== access.actor.kind ||
    row.uploadedBy.id !== access.actor.id
  ) {
    return null;
  }
  return row;
}

export type R2FinalizeCheck =
  | {
      verdict: "ok";
      file: { id: string; key: string; size: number; sha256: string; contentType: string };
    }
  | { verdict: "missing" | "duplicate" };

/** First half of an R2 `finalize`: access, then the declaration `generateUploadUrl` stored. */
export async function checkR2Upload(
  ctx: AttachmentReadCtx,
  access: Access,
  input: UploadTarget & { attachmentId: string },
): Promise<R2FinalizeCheck> {
  await requireUploadAccess(ctx, access, input);
  const row = await ownR2Upload(ctx, access, input);
  if (row === null || row.key === undefined) return { verdict: "missing" };
  if (row.finalizedAt !== undefined) return { verdict: "duplicate" };
  const { id, key, size, sha256, contentType } = row;
  return { verdict: "ok", file: { id, key, size, sha256, contentType } };
}

/**
 * Deletes the row of an R2 upload that failed a check and returns its key, for the action to delete
 * the object. The row goes first: a key with no row is always safe to delete, while an object that
 * outlived its failed delete is found again by the daily sweep. A verified row is never touched.
 */
export async function rejectR2Upload(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & { attachmentId: string },
): Promise<{ key: string } | null> {
  await requireUploadAccess(ctx, access, input);
  const row = await ownR2Upload(ctx, access, input);
  if (row === null || row.key === undefined || row.finalizedAt !== undefined) return null;
  await releaseReservation(ctx, row);
  return { key: row.key };
}

export type R2CommitResult =
  | { status: "committed"; attachmentId: string; contentType: AttachmentType; size: number }
  | { status: "refused"; reason: "missing" | "duplicate" };

/** Second half of an R2 `finalize`: marks the row verified. It stays `pending` until a body names it. */
export async function commitR2Upload(
  ctx: AttachmentWriteCtx,
  access: Access,
  input: UploadTarget & { attachmentId: string },
): Promise<R2CommitResult> {
  await requireUploadAccess(ctx, access, input);
  const row = await ownR2Upload(ctx, access, input);
  if (row === null) return { status: "refused", reason: "missing" };
  if (row.finalizedAt !== undefined) return { status: "refused", reason: "duplicate" };
  await ctx.db.patch(row._id, { finalizedAt: Date.now() });
  return {
    status: "committed",
    attachmentId: row.id,
    contentType: row.contentType as AttachmentType,
    size: row.size,
  };
}

/** What a view needs to draw a file next to its URL: the stored type, the size and the name. */
export type ResolvedFile = { contentType: string; size: number; fileName?: string };

/**
 * What a reader gets for a root: signed URLs by attachment id, when they stop working, and the
 * type, size and name of every file that has a URL (a `fileBlock` picks its player from the type).
 */
export type ResolvedUrls = {
  expiresAt: number;
  urls: Record<string, string>;
  files: Record<string, ResolvedFile>;
};

/**
 * Signed URLs for the images of a root, through the guarded reader: attached and orphaned rows only
 * for a caller who can read the root, a pending row only for its uploader. A Convex row gets the
 * signed route, an R2 row a presigned GET of its key (the same URL all hour); an R2 row that
 * `finalize` has not verified, or whose store is not configured, gets none. `window` is the client's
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
  const now = Date.now();
  const expiresAt = urlExpiry(now);
  const rows = await ctx.db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", input.rootId))
    .collect();
  const urls: Record<string, string> = {};
  const files: Record<string, ResolvedFile> = {};
  const sign = rowSigner();
  for (const row of rows) {
    if (row.rootKind !== input.rootKind) continue;
    const signed = await sign(row, now);
    if (signed === null) continue;
    urls[row.id] = signed.url;
    files[row.id] = signed.file;
  }
  return { expiresAt, urls, files };
}

/**
 * Signs rows one at a time for a reader who may already see them: the signed route for a Convex row,
 * a presigned GET for an R2 row. It returns `null` for a row nothing may serve: an R2 row that
 * `finalize` has not verified, a row of R2 with no key, or an R2 store this deployment no longer
 * configures. A store is built once per signer. The member's `resolveUrls` and the agent's
 * `attachments.get` share it, so both hand out the same URL for the same row and hour.
 */
export function rowSigner(): (
  row: Doc<"attachments">,
  now: number,
) => Promise<{ url: string; file: ResolvedFile } | null> {
  const stores = new Map<StoreName, FileStorage | null>();
  const storageOf = (store: StoreName): FileStorage | null => {
    if (!stores.has(store)) {
      // Reads of Convex rows never depend on R2 settings: an unset R2 variable only hides R2 rows.
      stores.set(store, store === "r2" && maybeR2Config() === null ? null : fileStorageFor(store));
    }
    return stores.get(store) ?? null;
  };
  return async (row, now) => {
    if (isUnverified(row)) return null;
    // A row of R2 with no key cannot be signed: skip it rather than fail every image of the root.
    if (storeOf(row) === "r2" && row.key === undefined) return null;
    const storage = storageOf(storeOf(row));
    if (storage === null) return null;
    return {
      url: await storage.readUrl(row, now),
      file: {
        contentType: row.contentType,
        size: row.size,
        ...(row.fileName === undefined ? {} : { fileName: row.fileName }),
      },
    };
  };
}

/** An R2 row whose bytes `finalize` has not checked: it may hold anything, so nothing serves or claims it. */
const isUnverified = (row: Doc<"attachments">): boolean =>
  storeOf(row) === "r2" ? row.finalizedAt === undefined : row.storageId === undefined;

const ATTACHMENT_SCHEME = /^attachment:/i;
const WEB_SCHEME = /^https?:\/\//i;

/** The start of the per-root cap message. */
const holdsAtMost = (rootKind: "issue" | "doc"): string =>
  `${rootKind === "doc" ? "A doc" : "An issue"} holds at most`;

const notAvailable = () =>
  appError("VALIDATION", "The body names a file that is not available", {
    field: "content",
  });

/**
 * Checks the images and file blocks of a body and claims the attachments they name for its root. An
 * image `src` must be `attachment:<id>`, `https:` or `http:`; `data:` and anything else is
 * `VALIDATION` (an issue body only). A file block's `src` must always be `attachment:<id>`. Each id must be a `pending` row the actor uploaded for this root, or an `attached` or
 * `orphaned` row of this root (an orphan is attached again); a missing row, another member's
 * pending row and a row of another root all give the same `VALIDATION`, so the answer reveals
 * nothing. Returns the ids the body references. A live-edited doc is not saved through here: see
 * `reconcileAttachments`.
 */
export async function claimAttachments(
  ctx: { db: Writer },
  access: Access,
  ref: { rootKind: "issue" | "doc"; rootId: string },
  content: unknown,
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const { kind, src } of collectAttachmentReferences(content)) {
    if (ATTACHMENT_SCHEME.test(src)) {
      const id = src.replace(ATTACHMENT_SCHEME, "");
      if (!isLogicalId(id)) throw notAvailable();
      ids.add(id);
    } else if (kind === "fileBlock") {
      throw appError("VALIDATION", "A file must be an attachment", { field: "content" });
    } else if (ref.rootKind === "issue" && !WEB_SCHEME.test(src)) {
      throw appError("VALIDATION", "An image must be an attachment or an http(s) link", {
        field: "content",
      });
    }
  }
  if (ids.size === 0) return ids;
  // The body is the whole truth: once the caller drops the images it no longer names, exactly these
  // stay attached, so the cap is on the body, not on the rows that happen to be attached right now.
  if (ids.size > MAX_ATTACHMENTS_PER_ROOT) {
    throw appError(
      "VALIDATION",
      `${holdsAtMost(ref.rootKind)} ${MAX_ATTACHMENTS_PER_ROOT} images`,
      {
        field: "content",
      },
    );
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
      if (isUnverified(row)) throw notAvailable();
    }
    if (row.state !== "attached") {
      await ctx.db.patch(row._id, { state: "attached", attachedAt: now, orphanedAt: undefined });
    }
  }
  return ids;
}

/**
 * After a body save: rows attached to the root that the new body no longer names become `orphaned`.
 * A logical id is only unique within its table, so the root is `(workspaceId, rootKind, rootId)`:
 * a row of another workspace or kind that happens to share the id is never touched.
 */
export async function orphanUnreferenced(
  ctx: { db: Writer },
  ref: { workspaceId: string; rootKind: "issue" | "doc"; rootId: string },
  referenced: ReadonlySet<string>,
): Promise<number> {
  const rows = await ctx.db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", ref.rootId))
    .collect();
  const now = Date.now();
  let orphaned = 0;
  for (const row of rows) {
    if (row.workspaceId !== ref.workspaceId || row.rootKind !== ref.rootKind) continue;
    if (row.state !== "attached" || referenced.has(row.id)) continue;
    await ctx.db.patch(row._id, { state: "orphaned", orphanedAt: now });
    orphaned += 1;
  }
  return orphaned;
}

/**
 * The attachment ids a body names, silently skipping a `src` that is not an `attachment:<logical id>`.
 */
function namedAttachmentIds(content: unknown): Set<string> {
  const ids = new Set<string>();
  for (const { src } of collectAttachmentReferences(content)) {
    if (!ATTACHMENT_SCHEME.test(src)) continue;
    const id = src.replace(ATTACHMENT_SCHEME, "");
    if (isLogicalId(id)) ids.add(id);
  }
  return ids;
}

/**
 * The lenient twin of `claimAttachments` for a doc body written by live editing (`docsCollab`'s
 * `materializeOt` and `flushOtSession`), where the writer is the session's last editor and not
 * necessarily the member who uploaded the image, and a refusal must never lose the edits. It runs
 * on the raw database: it attaches the `pending` or `orphaned` rows of THIS doc that the body names
 * (any uploader, because uploading needed write access to the doc and the id is unguessable), up to
 * the per-doc cap (rows already attached count first, so the extras stay unattached instead of
 * pushing the doc over the limit), ignores a name that is not such a row, and orphans the doc's
 * attached rows the body no longer names. Idempotent.
 */
export async function reconcileAttachments(
  ctx: { db: Writer },
  ref: { workspaceId: string; rootId: string },
  content: unknown,
): Promise<void> {
  const rows = await ctx.db
    .query("attachments")
    .withIndex("by_root", (q) => q.eq("rootId", ref.rootId))
    .collect();
  // Nothing was ever uploaded for this id: the common case costs one indexed read.
  if (rows.length === 0) return;
  const named = namedAttachmentIds(content);
  const now = Date.now();
  const referenced = new Set<string>();
  const candidates = rows.filter(
    (row) =>
      row.workspaceId === ref.workspaceId &&
      row.rootKind === "doc" &&
      named.has(row.id) &&
      !isUnverified(row),
  );
  // Attached rows first, so the cap never drops an image that is already part of the doc.
  candidates.sort((a, b) => Number(b.state === "attached") - Number(a.state === "attached"));
  for (const row of candidates) {
    if (referenced.size >= MAX_ATTACHMENTS_PER_ROOT) break;
    referenced.add(row.id);
    if (row.state !== "attached") {
      await ctx.db.patch(row._id, { state: "attached", attachedAt: now, orphanedAt: undefined });
    }
  }
  await orphanUnreferenced(ctx, { ...ref, rootKind: "doc" }, referenced);
}
