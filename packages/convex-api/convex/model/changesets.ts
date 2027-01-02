import { isLogicalId, newLogicalId, parseScopeKey, scopeKey } from "@rumik/domain/scope";
import { collectAttachmentReferences } from "@rumik/markdown/attachments";
import { neutralizeMentionLabels } from "@rumik/markdown/mentions";
import { ConvexError, getDocumentSize, type Value } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { withoutDraftText } from "../lib/draftText";
import { appError, type AppErrorData } from "../lib/errors";
import type { Access } from "../lib/guard";
import { formatIssueKey } from "../lib/issueKey";
import { canRead, canWrite, docScopeWritable } from "../lib/policy";
import {
  applyIssueArchive,
  applyIssueCreate,
  applyIssueUpdate,
  operationMeta,
  workspaceOf,
  type IssueCreateInput,
  type IssuePatch,
} from "./issues";
import {
  MAX_BODY_BYTES,
  MAX_DRAFT_DESCRIPTION_BYTES,
  parseDescriptionJson,
  requireBodySaveQuota,
  saveBody,
} from "./children";
import { requireMemberActor } from "./access";
import { requireDocScope } from "./docFolders";
import { recordDiscardedDraft, recordDraftCheckpoint } from "./draftVersions";
import {
  applyDocCreate,
  archiveDoc,
  docKey,
  loadDoc,
  moveDoc,
  updateDoc,
  type DocPatch,
} from "./docs";
import { findReplay, requireLogicalId, stripSystem, type ReadCtx, type WriteCtx } from "./shared";
import { loadTeam } from "./teams";

type Changeset = Doc<"changesets">;
type ChangesetOp = Doc<"changesetOps">;
type Status = Changeset["status"];

const MAX_NAME = 120;
const MAX_OPS = 100;
/**
 * The largest op as the feed stores it (the new row plus `opCount`). A document update keeps its
 * body and base body (`contentJson` + `baseContentJson`) in this one row, the `operations` row that
 * carries it adds its envelope, and Convex caps a document at 1 MiB (1,048,576 bytes).
 */
export const MAX_CHANGESET_OP_BYTES = 950_000;
/** The largest sum of a changeset's op rows: publish reads them all in one 16 MiB transaction. */
export const MAX_CHANGESET_TOTAL_BYTES = 3_000_000;
/** The most a publish is let to read, estimated: under 16 MiB with room for the small rows. */
export const MAX_PUBLISH_READ_BYTES = 14_000_000;
/**
 * The most documents one publish rewrites, however small: with a full revision history each costs
 * about 125 of the 4,096 index ranges a transaction may read.
 */
export const MAX_CHANGESET_BODY_DOCS = 25;
/**
 * A body rewrite reads the body up to four times (measuring, the save, the patch's policy check and
 * the patch) and the revision it prunes four times too: eight times the larger of the two.
 */
const READS_PER_BODY_BYTE = 8;
/** A small document still reads its row and up to 50 revision rows, twice. */
const MIN_BODY_CHARGE_BYTES = 4096;
/** Where `getChangeset` refuses: above the append cap, so an older changeset stays readable. */
const MAX_CHANGESET_READ_BYTES = 8 * 1024 * 1024;
const SOURCES = ["app", "cli", "mcp", "file"] as const;
const STATUSES: readonly Status[] = ["open", "published", "discarded"];
const ATTACHMENT_SRC = /^attachment:/i;
const OP_TYPES = ["create", "update", "archive"] as const;
/** The base of a draft on a doc that had no body (`baseRev: 0`). */
const EMPTY_DOC_JSON = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });

export type ChangesetOpInput = {
  opType: string;
  targetKind: string;
  targetId: string;
  targetScopeKey: string;
  baseRev?: number;
  unknownBase?: boolean;
  patch: unknown;
};

/** Every read and write of `changesets` and `changesetOps` goes through the guarded `ctx.db`. */
async function loadChangeset(ctx: ReadCtx, access: Access, changesetId: string) {
  const row = await ctx.db
    .query("changesets")
    .withIndex("by_logical_id", (q) => q.eq("id", changesetId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Changeset not found");
  }
  return row;
}

const opSize = (row: object): number => getDocumentSize(row as Record<string, Value>);

/** Whether publishing the op writes a document body. */
function rewritesBody(op: { targetKind: string; opType: string; patch: unknown }): boolean {
  return (
    op.targetKind === "doc" &&
    op.opType === "update" &&
    typeof (op.patch as { contentJson?: unknown }).contentJson === "string"
  );
}

type SizedOp = Pick<ChangesetOp, "targetKind" | "opType" | "targetId" | "seq" | "patch"> & {
  baseRev?: number;
};

/** A rewritten document at the start of a publish: its body `rev` and the op whose body it gets. */
type Rewrite = { startRev: number; writer: SizedOp };

/**
 * For one rewrite of `doc`'s body: the body's current `rev`, and the size of the largest row the
 * rewrite reads. That is the body, the payload of the oldest revision (the one a save over a full
 * history prunes, possibly far larger than the body) or, over a live session, the payload of the
 * `baseRev` it merges from. Only those revisions are read: each row costs a policy check.
 */
async function bodyRewriteSize(
  ctx: ReadCtx,
  doc: Pick<Doc<"docs">, "id" | "otSession">,
  baseRev: number | undefined,
): Promise<{ rev: number; bytes: number }> {
  const body = await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", doc.id))
    .first();
  const read = [
    await ctx.db
      .query("docRevisions")
      .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", doc.id))
      .first(),
  ];
  if (doc.otSession !== undefined && baseRev !== undefined && baseRev !== body?.rev) {
    read.push(
      await ctx.db
        .query("docRevisions")
        .withIndex("by_root_body_rev", (q) => q.eq("rootId", doc.id).eq("bodyRev", baseRev))
        .first(),
    );
  }
  let bytes = body === null ? 0 : opSize(body);
  for (const revision of read) {
    if (revision === null) continue;
    const payload = await ctx.db
      .query("docRevisionBodies")
      .withIndex("by_revision", (q) => q.eq("revisionId", revision.id))
      .first();
    if (payload !== null) bytes = Math.max(bytes, opSize(payload));
  }
  return { rev: body?.rev ?? 0, bytes };
}

/**
 * What publishing `ops` reads: the op rows, and per document whose body they rewrite a multiple of
 * the largest row involved. `null` past {@link MAX_CHANGESET_BODY_DOCS} documents, or once the bytes
 * pass {@link MAX_PUBLISH_READ_BYTES}, without reading the other documents. Otherwise each rewritten
 * document that exists, by `targetId`.
 */
async function planRewrites(
  ctx: ReadCtx,
  access: Access,
  ops: SizedOp[],
): Promise<Map<string, Rewrite> | null> {
  // A later rewrite of a document replaces an earlier one, as a second file edit does.
  const writers = new Map(ops.filter(rewritesBody).map((op) => [op.targetId, op]));
  if (writers.size > MAX_CHANGESET_BODY_DOCS) return null;
  let bytes = ops.reduce((sum, op) => sum + opSize(op), 0);
  const rewrites = new Map<string, Rewrite>();
  for (const [docId, writer] of writers) {
    if (bytes > MAX_PUBLISH_READ_BYTES) return null;
    const doc = await ctx.db
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", docId))
      .first();
    const size =
      doc === null || doc.workspaceId !== access.workspaceId
        ? null
        : await bodyRewriteSize(ctx, doc, writer.baseRev);
    bytes += READS_PER_BODY_BYTE * Math.max(size?.bytes ?? 0, MIN_BODY_CHARGE_BYTES);
    if (size !== null) rewrites.set(docId, { startRev: size.rev, writer });
  }
  return bytes > MAX_PUBLISH_READ_BYTES ? null : rewrites;
}

const tooLargeToRead = () =>
  appError("VALIDATION", "The changeset is too large: discard it", { field: "changesetId" });

/**
 * Every op of a changeset, refused once the rows pass `maxBytes`: a changeset from before the caps
 * can hold more than one transaction may read.
 */
async function opsOf(ctx: ReadCtx, changesetId: string, maxBytes: number): Promise<ChangesetOp[]> {
  const ops: ChangesetOp[] = [];
  let totalBytes = 0;
  for await (const row of ctx.db
    .query("changesetOps")
    .withIndex("by_changeset_seq", (q) => q.eq("changesetId", changesetId))) {
    totalBytes += opSize(row);
    if (totalBytes > maxBytes) throw tooLargeToRead();
    ops.push(row);
  }
  return ops;
}

/** The stored operation of an earlier call with this id on this changeset, of the expected entity. */
async function findChangesetReplay(
  ctx: ReadCtx,
  access: Access,
  operationId: string,
  changeset: Changeset,
  expected: { kind: string; entityKind: string },
) {
  const op = await findReplay(ctx, access, operationId, {
    kind: expected.kind,
    rootKind: "changeset",
    rootId: changeset.id,
    scopeKey: changeset.scopeKey,
  });
  if (op !== null && op.entityKind !== expected.entityKind) {
    throw appError("CONFLICT", "operationId was used by another operation", { operationId });
  }
  return op;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type FieldType = "string" | "number" | "strings";
type FieldSpec = { type: FieldType; nullable: boolean };

const CREATE_FIELDS: Record<string, FieldSpec> = {
  title: { type: "string", nullable: false },
  statusId: { type: "string", nullable: false },
  priority: { type: "number", nullable: false },
  labelIds: { type: "strings", nullable: false },
  assigneeMemberId: { type: "string", nullable: false },
  projectId: { type: "string", nullable: false },
  sprintId: { type: "string", nullable: false },
  parentIssueId: { type: "string", nullable: false },
  estimate: { type: "number", nullable: false },
  startDate: { type: "string", nullable: false },
  dueDate: { type: "string", nullable: false },
  sortKey: { type: "string", nullable: false },
  specDocId: { type: "string", nullable: false },
  docIds: { type: "strings", nullable: false },
};
const CREATE_PATCH_FIELDS: Record<string, FieldSpec> = {
  issueId: { type: "string", nullable: false },
  teamId: { type: "string", nullable: false },
  ...CREATE_FIELDS,
  // The description as ProseMirror JSON text, at most `MAX_DRAFT_DESCRIPTION_BYTES`; publish writes the body.
  descriptionJson: { type: "string", nullable: false },
};
const UPDATE_FIELDS: Record<string, FieldSpec> = {
  ...CREATE_FIELDS,
  assigneeMemberId: { type: "string", nullable: true },
  projectId: { type: "string", nullable: true },
  parentIssueId: { type: "string", nullable: true },
  estimate: { type: "number", nullable: true },
  startDate: { type: "string", nullable: true },
  dueDate: { type: "string", nullable: true },
  specDocId: { type: "string", nullable: true },
  // A draft moves an issue into or out of a sprint (a create patch carries it non-null: the New menu prefills the current sprint).
  sprintId: { type: "string", nullable: true },
};

// A doc op's `contentJson` is the whole ProseMirror document as JSON text (never a nested object:
// Convex nests at most 16 levels), at most `MAX_BODY_BYTES`. On an update, `baseContentJson` is the
// text `contentJson` was edited from (the body at `baseRev`): a reviewer's three-way merge needs
// the common ancestor, and the server keeps only the latest 50 revisions.
const DOC_CREATE_FIELDS: Record<string, FieldSpec> = {
  title: { type: "string", nullable: false },
  folderId: { type: "string", nullable: false },
  icon: { type: "string", nullable: false },
  tags: { type: "strings", nullable: false },
  status: { type: "string", nullable: false },
  contentJson: { type: "string", nullable: false },
};
const DOC_CREATE_PATCH_FIELDS: Record<string, FieldSpec> = {
  docId: { type: "string", nullable: false },
  ...DOC_CREATE_FIELDS,
};
const DOC_UPDATE_FIELDS: Record<string, FieldSpec> = {
  ...DOC_CREATE_FIELDS,
  baseContentJson: { type: "string", nullable: false },
  folderId: { type: "string", nullable: true },
  icon: { type: "string", nullable: true },
};

function checkDocJson(patch: Record<string, unknown>, field: string): void {
  const json = patch[field];
  if (typeof json !== "string") return;
  if (new TextEncoder().encode(json).length > MAX_BODY_BYTES) {
    throw appError("VALIDATION", `patch.${field} is larger than 512 KB`, { field: "patch" });
  }
  // The text becomes a doc body at publish: it must be a JSON object of `type: "doc"`, not garbage.
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw appError("VALIDATION", `patch.${field} must be JSON text`, { field: "patch" });
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    (parsed as { type?: unknown }).type !== "doc"
  ) {
    throw appError("VALIDATION", `patch.${field} must be a document of type "doc"`, {
      field: "patch",
    });
  }
}

function checkDocContent(patch: Record<string, unknown>): void {
  checkDocJson(patch, "contentJson");
  checkDocJson(patch, "baseContentJson");
}

function fieldMatches(value: unknown, spec: FieldSpec): boolean {
  if (value === null) return spec.nullable;
  if (spec.type === "string") return typeof value === "string";
  if (spec.type === "number") return typeof value === "number" && Number.isFinite(value);
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Shape only: the keys are known and the values have the right type. Values are checked at publish. */
function checkFields(patch: Record<string, unknown>, fields: Record<string, FieldSpec>): void {
  for (const [key, value] of Object.entries(patch)) {
    const spec = Object.keys(fields).includes(key) ? fields[key] : undefined;
    if (spec === undefined) {
      throw appError("VALIDATION", `patch has an unknown field "${key}"`, { field: "patch" });
    }
    if (!fieldMatches(value, spec)) {
      throw appError("VALIDATION", `patch.${key} has the wrong type`, { field: "patch" });
    }
  }
}

/** The op's shape and its own rules (no reads); returns the row fields. */
function checkOpShape(op: ChangesetOpInput): Pick<
  ChangesetOp,
  "opType" | "targetKind" | "targetId" | "targetScopeKey" | "patch"
> & {
  baseRev?: number;
  unknownBase?: true;
} {
  if (!(OP_TYPES as readonly string[]).includes(op.opType)) {
    throw appError("VALIDATION", "opType must be create, update or archive", { field: "opType" });
  }
  if (op.targetKind !== "issue" && op.targetKind !== "doc") {
    throw appError("VALIDATION", 'targetKind must be "issue" or "doc"', { field: "targetKind" });
  }
  const targetKind = op.targetKind;
  if (!isLogicalId(op.targetId)) {
    throw appError("VALIDATION", "targetId must be a UUIDv7", { field: "targetId" });
  }
  const opType = op.opType as (typeof OP_TYPES)[number];
  if (op.unknownBase !== undefined && op.unknownBase !== true) {
    throw appError("VALIDATION", "unknownBase must be true when present", { field: "unknownBase" });
  }
  if (op.baseRev !== undefined && (!Number.isInteger(op.baseRev) || op.baseRev < 1)) {
    throw appError("VALIDATION", "baseRev must be a positive integer", { field: "baseRev" });
  }
  const hasBase = op.baseRev !== undefined;
  const hasUnknown = op.unknownBase === true;
  if (opType === "create") {
    if (hasBase || hasUnknown) {
      throw appError("VALIDATION", "A create op has no baseRev or unknownBase", {
        field: "baseRev",
      });
    }
  } else if (hasBase === hasUnknown) {
    throw appError(
      "VALIDATION",
      "An update or archive op needs exactly one of baseRev or unknownBase",
      {
        field: "baseRev",
      },
    );
  }

  const patch = op.patch;
  if (!isPlainObject(patch))
    throw appError("VALIDATION", "patch must be an object", { field: "patch" });
  if (targetKind === "doc") {
    if (opType === "create") {
      for (const key of ["docId", "title"]) {
        if (typeof patch[key] !== "string") {
          throw appError("VALIDATION", `A create patch needs ${key}`, { field: "patch" });
        }
      }
      checkFields(patch, DOC_CREATE_PATCH_FIELDS);
      if (patch.docId !== op.targetId) {
        throw appError("VALIDATION", "patch.docId must equal targetId", { field: "patch" });
      }
    } else if (opType === "update") {
      if (Object.keys(patch).length === 0) {
        throw appError("VALIDATION", "An update patch must change at least one field", {
          field: "patch",
        });
      }
      checkFields(patch, DOC_UPDATE_FIELDS);
      if (patch.baseContentJson !== undefined && patch.contentJson === undefined) {
        throw appError("VALIDATION", "patch.baseContentJson needs patch.contentJson", {
          field: "patch",
        });
      }
    } else if (Object.keys(patch).length !== 0) {
      throw appError("VALIDATION", "An archive patch must be empty", { field: "patch" });
    }
    checkDocContent(patch);
  } else if (opType === "create") {
    for (const key of ["issueId", "teamId", "title"]) {
      if (typeof patch[key] !== "string") {
        throw appError("VALIDATION", `A create patch needs ${key}`, { field: "patch" });
      }
    }
    checkFields(patch, CREATE_PATCH_FIELDS);
    if (typeof patch.descriptionJson === "string") {
      const text = parseDescriptionJson(
        patch.descriptionJson,
        "patch.descriptionJson",
        MAX_DRAFT_DESCRIPTION_BYTES,
      );
      // An uploaded file is a pending row that expires in a day, while a draft can sit for
      // weeks: a draft holds text only. Publish still claims what a body names (defense in depth).
      if (
        collectAttachmentReferences(JSON.parse(text)).some(({ src }) => ATTACHMENT_SRC.test(src))
      ) {
        throw appError("VALIDATION", "A private draft cannot hold an uploaded image or file", {
          field: "patch.descriptionJson",
        });
      }
    }
    if (patch.issueId !== op.targetId) {
      throw appError("VALIDATION", "patch.issueId must equal targetId", { field: "patch" });
    }
    if (!isLogicalId(patch.teamId as string)) {
      throw appError("VALIDATION", "patch.teamId must be a UUIDv7", { field: "patch" });
    }
    if (op.targetScopeKey !== scopeKey.team(patch.teamId as string)) {
      throw appError("VALIDATION", "targetScopeKey must be the team scope of patch.teamId", {
        field: "targetScopeKey",
      });
    }
  } else if (opType === "update") {
    if (Object.keys(patch).length === 0) {
      throw appError("VALIDATION", "An update patch must change at least one field", {
        field: "patch",
      });
    }
    checkFields(patch, UPDATE_FIELDS);
  } else if (Object.keys(patch).length !== 0) {
    throw appError("VALIDATION", "An archive patch must be empty", { field: "patch" });
  }
  return {
    opType,
    targetKind,
    targetId: op.targetId,
    targetScopeKey: op.targetScopeKey,
    patch,
    ...(op.baseRev === undefined ? {} : { baseRev: op.baseRev }),
    ...(hasUnknown ? { unknownBase: true as const } : {}),
  };
}

/**
 * An issue op's target scope must be a team scope the caller writes; a doc op's may also be `ws`.
 * A missing team is `NOT_FOUND`.
 */
async function requireWritableTarget(
  ctx: ReadCtx,
  access: Access,
  targetScopeKey: string,
  targetKind: string,
) {
  let teamId: string | null = null;
  let isWorkspace = false;
  try {
    const parsed = parseScopeKey(targetScopeKey);
    if (parsed.kind === "team") teamId = parsed.teamId;
    isWorkspace = parsed.kind === "ws";
  } catch {
    teamId = null;
  }
  if (isWorkspace && targetKind === "doc") {
    // An agent never writes `ws`, but it may park a proposal there: the op sits in its delegator's
    // private scope and only a member can publish it (`applyDocOp`).
    if (
      access.actor.kind === "agent"
        ? !canRead(access, targetScopeKey)
        : !canWrite(access, targetScopeKey)
    ) {
      throw appError("FORBIDDEN", "No write access to the workspace");
    }
    return;
  }
  if (teamId === null) {
    throw appError(
      "VALIDATION",
      targetKind === "doc"
        ? "targetScopeKey must be the workspace or a team scope"
        : "targetScopeKey must be a team scope",
      { field: "targetScopeKey" },
    );
  }
  const team = await loadTeam(ctx, access, teamId);
  if (!canWrite(access, scopeKey.team(team.id))) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
}

/**
 * An agent proposes a change to a doc it can read: an unknown doc, one the key cannot read and one
 * in another scope than `targetScopeKey` are the same `NOT_FOUND`, so a proposal never discloses a
 * doc. A member's own queued op is not checked here: it is revalidated at publish.
 */
async function requireReadableDocTarget(
  ctx: ReadCtx,
  access: Access,
  op: ChangesetOpInput,
): Promise<void> {
  if (access.actor.kind !== "agent" || op.targetKind !== "doc" || op.opType === "create") return;
  if (!isLogicalId(op.targetId)) return;
  const doc = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", op.targetId))
    .first();
  if (
    doc === null ||
    doc.workspaceId !== access.workspaceId ||
    doc.scopeKey !== op.targetScopeKey ||
    doc.archivedAt !== undefined
  ) {
    throw appError("NOT_FOUND", "Document not found");
  }
}

export async function createChangeset(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; changesetId: string; name: string; source?: string },
): Promise<{ changesetId: string }> {
  const scope = scopeKey.user(access.member.id);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "changeset",
    rootId: input.changesetId,
    scopeKey: scope,
  });
  if (replay !== null) return { changesetId: input.changesetId };

  requireLogicalId(input.operationId, "operationId");
  requireLogicalId(input.changesetId, "changesetId");
  const name = input.name.trim();
  if (name.length < 1 || name.length > MAX_NAME) {
    throw appError("VALIDATION", `name must be 1 to ${MAX_NAME} characters`, { field: "name" });
  }
  // An agent's request decides the source; a member picks one (default "app").
  const source =
    access.source === "cli" || access.source === "mcp" ? access.source : (input.source ?? "app");
  if (!(SOURCES as readonly string[]).includes(source)) {
    throw appError("VALIDATION", "source must be app, cli, mcp or file", { field: "source" });
  }

  const existing = await ctx.db
    .query("changesets")
    .withIndex("by_logical_id", (q) => q.eq("id", input.changesetId))
    .first();
  if (existing !== null && existing.workspaceId === access.workspaceId) {
    return { changesetId: input.changesetId };
  }
  // Keep this raw lookup, or a taken id looks free: docs/features/issues.md
  if (existing !== null || (await ctx.sys.docIdUsed("changeset", input.changesetId))) {
    throw appError("CONFLICT", "changesetId is already used", { field: "changesetId" });
  }

  const now = Date.now();
  const row = {
    id: input.changesetId,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    ownerMemberId: access.member.id,
    name,
    status: "open" as const,
    source: source as (typeof SOURCES)[number],
    opCount: 0,
  };
  await ctx.db.insert("changesets", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    source: row.source,
    kind: "create",
    scopeKey: scope,
    rootKind: "changeset",
    rootId: row.id,
    rootRev: 1,
    entityKind: "changeset",
    entityId: row.id,
    patch: row,
  });
  return { changesetId: row.id };
}

export async function appendChangesetOp(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; changesetId: string; op: ChangesetOpInput },
): Promise<{ seq: number }> {
  const changeset = await loadChangeset(ctx, access, input.changesetId);
  await requireWritableTarget(ctx, access, input.op.targetScopeKey, input.op.targetKind);
  const replay = await findChangesetReplay(ctx, access, input.operationId, changeset, {
    kind: "update",
    entityKind: "changesetOp",
  });
  if (replay === null) await requireReadableDocTarget(ctx, access, input.op);
  if (replay !== null) return { seq: (replay.patch as { seq: number }).seq };

  requireLogicalId(input.operationId, "operationId");
  const fields = checkOpShape(input.op);
  const now = Date.now();
  const newRow = {
    // Named after the operation, so a client that queued the append can give its optimistic op
    // row the same id and the feed's row replaces it instead of sitting next to it.
    id: input.operationId,
    workspaceId: access.workspaceId,
    scopeKey: changeset.scopeKey,
    changesetId: changeset.id,
    // A number's size does not depend on its value: the real `seq` is set below.
    seq: 0,
    createdAt: now,
    createdBy: changeset.createdBy,
    ...fields,
  };
  if (opSize({ ...newRow, opCount: changeset.opCount + 1 }) > MAX_CHANGESET_OP_BYTES) {
    throw appError(
      "VALIDATION",
      "The operation is too large: a document update carries its body and base body, and Convex caps a stored document at 1 MiB",
      { field: "op" },
    );
  }

  // Row by row, stopping at the total cap: a changeset from before the caps can hold more than
  // one transaction may read.
  const existing: ChangesetOp[] = [];
  let totalBytes = opSize(newRow);
  for await (const row of ctx.db
    .query("changesetOps")
    .withIndex("by_changeset_seq", (q) => q.eq("changesetId", changeset.id))) {
    existing.push(row);
    totalBytes += opSize(row);
    if (totalBytes > MAX_CHANGESET_TOTAL_BYTES) break;
  }
  // An update or archive and a create of one id never share a changeset, whichever comes first.
  if (
    existing.some(
      (other) =>
        other.targetId === fields.targetId &&
        (other.opType === "create") !== (fields.opType === "create"),
    )
  ) {
    throw appError(
      "VALIDATION",
      "An update or archive and a create of one target cannot share a changeset",
      {
        field: "targetId",
      },
    );
  }
  if (existing.length >= MAX_OPS) {
    throw appError("VALIDATION", `A changeset holds at most ${MAX_OPS} operations`, {
      field: "op",
    });
  }
  if (changeset.status !== "open") {
    throw appError("CONFLICT", "The changeset is not open", { reason: changeset.status });
  }
  if (
    fields.opType === "create" &&
    existing.some((other) => other.opType === "create" && other.targetId === fields.targetId)
  ) {
    throw appError("CONFLICT", "Another create op in this changeset has this targetId", {
      reason: "duplicateTarget",
    });
  }

  // Last: past the cap `existing` is partial, and the checks above stay the more precise answer.
  if (totalBytes > MAX_CHANGESET_TOTAL_BYTES) {
    throw appError("VALIDATION", "The changeset is too large: publish it and start another", {
      field: "op",
    });
  }

  const seq = (existing[existing.length - 1]?.seq ?? 0) + 1;
  const opRow = { ...newRow, seq };
  if ((await planRewrites(ctx, access, [...existing, opRow])) === null) {
    throw appError(
      "VALIDATION",
      "Publishing this changeset would read more than one transaction allows: publish it and start another",
      { field: "op" },
    );
  }

  await ctx.db.insert("changesetOps", opRow);
  const rev = changeset.rev + 1;
  const opCount = changeset.opCount + 1;
  await ctx.db.patch(changeset._id, { opCount, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    source: access.source ?? changeset.source,
    kind: "update",
    scopeKey: changeset.scopeKey as `user:${string}`,
    rootKind: "changeset",
    rootId: changeset.id,
    rootRev: rev,
    entityKind: "changesetOp",
    entityId: opRow.id,
    patch: { ...opRow, opCount },
  });
  return { seq };
}

const teamIdOf = (scope: string): string | null => {
  try {
    const parsed = parseScopeKey(scope);
    return parsed.kind === "team" ? parsed.teamId : null;
  } catch {
    return null;
  }
};

export async function listMyChangesets(ctx: ReadCtx, access: Access, input: { status?: string }) {
  if (input.status !== undefined && !(STATUSES as readonly string[]).includes(input.status)) {
    throw appError("VALIDATION", "status must be open, published or discarded", {
      field: "status",
    });
  }
  const statuses = input.status === undefined ? STATUSES : [input.status as Status];
  const rows: Changeset[] = [];
  for (const status of statuses) {
    rows.push(
      ...(await ctx.db
        .query("changesets")
        .withIndex("by_ws_owner_status", (q) =>
          q
            .eq("workspaceId", access.workspaceId)
            .eq("ownerMemberId", access.member.id)
            .eq("status", status),
        )
        .collect()),
    );
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  const result = [];
  for (const row of rows) {
    const first = await ctx.db
      .query("changesetOps")
      .withIndex("by_changeset_seq", (q) => q.eq("changesetId", row.id))
      .first();
    result.push({
      changesetId: row.id,
      name: row.name,
      status: row.status,
      opCount: row.opCount,
      teamId: first === null ? null : teamIdOf(first.targetScopeKey),
      updatedAt: row.updatedAt,
    });
  }
  return result;
}

/** `null` for a missing changeset and for one the caller cannot read: the two look the same. */
export async function getChangeset(ctx: ReadCtx, access: Access, input: { changesetId: string }) {
  const row = await ctx.db
    .query("changesets")
    .withIndex("by_logical_id", (q) => q.eq("id", input.changesetId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) return null;
  const ops = await opsOf(ctx, row.id, MAX_CHANGESET_READ_BYTES);
  const { detailPrunedAt: _pruned, publishedRefs: _refs, ...changeset } = stripSystem(row);
  return { ...changeset, ops: ops.map(stripSystem) };
}

export async function discardChangeset(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    changesetId: string;
    expectedSavedAt?: number;
    /** The draft is closed because its text reached the doc, so it is not listed as discarded. */
    reason?: "published";
  },
): Promise<null> {
  const changeset = await loadChangeset(ctx, access, input.changesetId);
  const replay = await findChangesetReplay(ctx, access, input.operationId, changeset, {
    kind: "archive",
    entityKind: "changeset",
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (changeset.status !== "open") {
    throw appError("CONFLICT", "The changeset is not open", { reason: changeset.status });
  }
  const ops = await ctx.db
    .query("changesetOps")
    .withIndex("by_changeset_seq", (q) => q.eq("changesetId", changeset.id))
    .take(2);
  const only = ops.length === 1 ? ops[0] : undefined;
  // `saveDocDraft` rewrites its op in place, so the op id alone does not show newer text.
  if (input.expectedSavedAt !== undefined && (only?.savedAt ?? 0) > input.expectedSavedAt) {
    throw appError("CONFLICT", "The draft was saved somewhere else", { reason: "DRAFT_MOVED" });
  }
  const now = Date.now();
  const rev = changeset.rev + 1;
  await ctx.db.patch(changeset._id, { status: "discarded", archivedAt: now, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    source: access.source ?? changeset.source,
    kind: "archive",
    scopeKey: changeset.scopeKey as `user:${string}`,
    rootKind: "changeset",
    rootId: changeset.id,
    rootRev: rev,
    entityKind: "changeset",
    entityId: changeset.id,
    patch: { archivedAt: now, status: "discarded" },
  });
  // The editor's own draft of a doc, thrown away: its owner can find it for a while.
  if (
    input.reason !== "published" &&
    access.actor.kind === "member" &&
    changeset.source === "app" &&
    only?.opType === "update" &&
    only.targetKind === "doc"
  ) {
    // Keep this raw lookup: a doc the caller lost access to is not purged, so its discarded draft
    // must still be recorded. See docs/features/issues.md
    const doc = await ctx.sys.docRoot(only.targetId);
    if (doc.kind === "own" && doc.purging !== true) {
      await recordDiscardedDraft(ctx, changeset, only);
    }
  }
  return null;
}

function draftJson(text: string, field: string): string {
  const parsed: unknown = JSON.parse(parseDescriptionJson(text, field));
  return JSON.stringify(neutralizeMentionLabels(parsed));
}

/**
 * Takes the text out of the draft's last feed entry, which the save about to be logged replaces. The
 * feed would otherwise keep one whole copy of the document per autosave. The row, its `seq` and the
 * keys a retry reads (`savedAt`) stay, so no cursor moves. A device that had not pulled it yet gets
 * the text from the newer entry.
 */
async function dropReplacedDraftText(ctx: WriteCtx, changeset: Changeset, opId: string) {
  const entry = await ctx.sys.db
    .query("operations")
    .withIndex("by_ws_root_kind_rev", (q) =>
      q
        .eq("workspaceId", changeset.workspaceId)
        .eq("rootId", changeset.id)
        .eq("rootKind", "changeset")
        .eq("kind", "update"),
    )
    .order("desc")
    .first();
  if (entry === null || entry.entityKind !== "changesetOp" || entry.entityId !== opId) return;
  await ctx.sys.db.patch(entry._id, { patch: withoutDraftText(entry.patch) });
}

/**
 * The editor's own draft of a doc: an `app` changeset with one `update` op, created by the first
 * call and replaced in place by the next ones, which keep the first `baseRev` and base text.
 * `expectedSavedAt` is the `savedAt` (else `createdAt`) the caller last saw, so two devices never
 * overwrite each other. Any other changeset is left alone.
 */
export async function saveDocDraft(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    changesetId: string;
    docId: string;
    baseRev: number;
    contentJson: string;
    baseContentJson?: string;
    expectedSavedAt?: number;
  },
): Promise<{ changesetId: string; savedAt: number }> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  if (!(await ctx.sys.canWriteDoc(doc.id))) {
    throw appError("FORBIDDEN", "No write access to this document");
  }
  const scope = scopeKey.user(access.member.id);
  const result = (savedAt: number) => ({ changesetId: input.changesetId, savedAt });
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "changeset",
    rootId: input.changesetId,
    scopeKey: scope,
  });
  if (replay !== null) return result((replay.patch as { savedAt: number }).savedAt);

  requireLogicalId(input.operationId, "operationId");
  requireLogicalId(input.changesetId, "changesetId");
  if (doc.scopeKey.startsWith("user:")) {
    throw appError("VALIDATION", "A private document has no drafts", { field: "docId" });
  }
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");
  if (!Number.isInteger(input.baseRev) || input.baseRev < 0) {
    throw appError("VALIDATION", "baseRev must be an integer of 0 or more", { field: "baseRev" });
  }
  const contentJson = draftJson(input.contentJson, "contentJson");
  const baseContentJson =
    input.baseContentJson !== undefined
      ? draftJson(input.baseContentJson, "baseContentJson")
      : input.baseRev === 0
        ? EMPTY_DOC_JSON
        : undefined;

  // Only the caller's own row is visible here; another member's id must not be taken twice.
  const stored = await ctx.db
    .query("changesets")
    .withIndex("by_logical_id", (q) => q.eq("id", input.changesetId))
    .first();
  if (
    stored === null
      ? await ctx.sys.docIdUsed("changeset", input.changesetId)
      : stored.workspaceId !== access.workspaceId
  ) {
    throw appError("NOT_FOUND", "Changeset not found");
  }
  const moved = () =>
    appError("CONFLICT", "The draft was saved somewhere else", { reason: "DRAFT_MOVED" });
  let previous: ChangesetOp | undefined;
  if (stored === null) {
    if (input.expectedSavedAt !== undefined) throw moved();
  } else {
    if (stored.status !== "open") {
      throw appError("CONFLICT", "The changeset is not open", { reason: stored.status });
    }
    const ops = await ctx.db
      .query("changesetOps")
      .withIndex("by_changeset_seq", (q) => q.eq("changesetId", stored.id))
      .take(2);
    previous = ops[0];
    if (
      stored.source !== "app" ||
      stored.createdBy.kind !== "member" ||
      ops.length !== 1 ||
      previous === undefined ||
      previous.opType !== "update" ||
      previous.targetKind !== "doc" ||
      previous.targetId !== doc.id
    ) {
      throw appError("CONFLICT", "This changeset is not a draft of the document", {
        reason: "NOT_A_DRAFT",
      });
    }
    if (input.expectedSavedAt !== (previous.savedAt ?? previous.createdAt)) throw moved();
  }
  await requireBodySaveQuota(ctx, access);

  if (previous === undefined) {
    await createChangeset(ctx, access, {
      operationId: newLogicalId(),
      changesetId: input.changesetId,
      name: doc.title.trim().slice(0, MAX_NAME) || "Draft",
    });
  }
  const changeset = await loadChangeset(ctx, access, input.changesetId);

  const now = Date.now();
  // Always later than the one it replaces, so `expectedSavedAt` tells two saves apart.
  const savedAt =
    previous === undefined ? now : Math.max(now, (previous.savedAt ?? previous.createdAt) + 1);
  const keptBase =
    previous === undefined
      ? baseContentJson
      : (previous.patch as { baseContentJson?: string }).baseContentJson;
  const row =
    previous === undefined
      ? {
          id: input.operationId,
          workspaceId: access.workspaceId,
          scopeKey: changeset.scopeKey,
          changesetId: changeset.id,
          seq: 1,
          createdAt: now,
          createdBy: changeset.createdBy,
          opType: "update" as const,
          targetKind: "doc" as const,
          targetId: doc.id,
          targetScopeKey: doc.scopeKey,
          baseRev: input.baseRev,
          patch: {},
        }
      : previous;
  const patch: Record<string, unknown> = {
    ...(row.patch as Record<string, unknown>),
    contentJson,
    ...(keptBase === undefined ? {} : { baseContentJson: keptBase }),
  };
  const next = { ...row, targetScopeKey: doc.scopeKey, savedAt, patch };
  if (opSize({ ...next, opCount: 1 }) > MAX_CHANGESET_OP_BYTES) delete patch.baseContentJson;

  const rev = changeset.rev + 1;
  if (previous === undefined) {
    await ctx.db.insert("changesetOps", next);
    await ctx.db.patch(changeset._id, { opCount: 1, rev, updatedAt: now });
  } else {
    // Before the text is replaced, so a member who wrecks the draft can get it back.
    await recordDraftCheckpoint(ctx, changeset, {
      docId: doc.id,
      previousJson: (previous.patch as { contentJson?: unknown }).contentJson,
      nextJson: contentJson,
      savedAt: previous.savedAt ?? previous.createdAt,
    });
    // A doc that moved since the last save is published where it now is.
    await ctx.db.patch(previous._id, { patch, savedAt, targetScopeKey: doc.scopeKey });
    await ctx.db.patch(changeset._id, { rev, updatedAt: now });
    await dropReplacedDraftText(ctx, changeset, previous.id);
  }
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    source: changeset.source,
    kind: "update",
    scopeKey: scope,
    rootKind: "changeset",
    rootId: changeset.id,
    rootRev: rev,
    entityKind: "changesetOp",
    entityId: row.id,
    // A replacement sends only what changed: the replica merges keys and takes `patch` whole.
    patch:
      previous === undefined
        ? { ...next, opCount: 1 }
        : {
            patch,
            savedAt,
            ...(doc.scopeKey === previous.targetScopeKey ? {} : { targetScopeKey: doc.scopeKey }),
          },
  });
  return result(savedAt);
}

/** Rethrows an `appError` with the failing op's `seq`, keeping its code, message and extra fields. */
function withOpSeq(error: unknown, opSeq: number, extra: Record<string, Value> = {}): unknown {
  if (!(error instanceof ConvexError)) return error;
  const data = error.data as Partial<AppErrorData> | undefined;
  if (data === undefined || typeof data !== "object" || typeof data.code !== "string") return error;
  const { code, message, ...rest } = data;
  return appError(code, message ?? "", { ...rest, ...extra, opSeq });
}

/** Hooks of the caller's own module: `docsCollab` imports the model, so the model cannot import it. */
export type PublishHooks = {
  /** Three-way merges `content` into a doc's live editing session (`docsCollab.mergeIntoOtSession`). */
  mergeIntoOtSession?: (
    doc: Doc<"docs">,
    input: { baseBodyRev: number; content: unknown; baseContent?: unknown },
  ) => Promise<unknown>;
  afterArchiveDoc?: (doc: Doc<"docs">) => Promise<void>;
};

const DOC_META_KEYS = ["title", "icon", "status", "tags"] as const;

function appCodeOf(error: unknown): { code: string; reason?: unknown } | null {
  if (!(error instanceof ConvexError)) return null;
  const data = error.data as Partial<AppErrorData> | undefined;
  if (data === undefined || typeof data !== "object" || typeof data.code !== "string") return null;
  return { code: data.code, reason: (data as { reason?: unknown }).reason };
}

/**
 * One doc op at publish, in the publisher's own access: `create` makes the doc (and its first body),
 * `update` applies the properties and, with `contentJson`, the body over `baseRev` (the body's
 * revision; without a body `baseRev` is the doc's own `rev`), `archive` archives. A body over a
 * live editing session merges three-way into it; any other stale base is `CONFLICT` (`stale`).
 * An agent never writes the workspace scope: a member publishes that proposal.
 */
async function applyDocOp(
  ctx: WriteCtx,
  access: Access,
  changeset: Changeset,
  op: ChangesetOp,
  publishOperationId: string,
  startRevs: Map<string, number>,
  rewrites: ReadonlyMap<string, Rewrite>,
  hooks: PublishHooks,
): Promise<void> {
  if (op.targetScopeKey === "ws" && access.actor.kind === "agent") {
    throw appError(
      "FORBIDDEN",
      "An agent never writes the workspace scope directly; a member publishes this proposal",
      { reason: "agent" },
    );
  }
  if (!canWrite(access, op.targetScopeKey)) {
    throw appError("ACCESS_LOST", "You no longer have access to this item's team");
  }
  const patch = op.patch as Record<string, unknown>;
  const meta = operationMeta(access, `${publishOperationId}:${op.seq}`, changeset.source);
  const content = (field: string): unknown =>
    typeof patch[field] === "string" ? JSON.parse(patch[field] as string) : undefined;

  if (op.opType === "create") {
    const scope = await requireDocScope(ctx, access, op.targetScopeKey, "targetScopeKey");
    docScopeWritable(access, {
      id: op.targetId,
      workspaceId: access.workspaceId,
      scopeKey: scope,
      createdBy: access.actor,
    });
    try {
      await applyDocCreate(
        ctx,
        access,
        {
          docId: op.targetId,
          scopeKey: scope,
          title: patch.title as string,
          ...(typeof patch.folderId === "string" ? { folderId: patch.folderId } : {}),
          ...(typeof patch.icon === "string" ? { icon: patch.icon } : {}),
          ...(Array.isArray(patch.tags) ? { tags: patch.tags as string[] } : {}),
          ...(typeof patch.status === "string" ? { status: patch.status } : {}),
        },
        meta,
      );
    } catch (error) {
      if (appCodeOf(error)?.code === "CONFLICT")
        throw withOpSeq(error, op.seq, { reason: "exists" });
      throw error;
    }
    const first = content("contentJson");
    if (first !== undefined) {
      await saveBody(ctx, access, {
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: op.targetId,
        baseRev: 0,
        content: first,
      });
    }
    return;
  }

  const row = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", op.targetId))
    .first();
  if (
    row === null ||
    row.workspaceId !== access.workspaceId ||
    row.scopeKey !== op.targetScopeKey
  ) {
    throw appError("ACCESS_LOST", "You no longer have access to this item's team");
  }
  if (row.archivedAt !== undefined) {
    throw appError("CONFLICT", "The document is archived", { reason: "archived" });
  }
  if (op.unknownBase === true) {
    throw appError("CONFLICT", "The document's base revision is unknown", {
      reason: "unknownBase",
    });
  }
  if (op.opType === "archive") {
    const startRev = startRevs.get(`doc:${row.id}`) ?? row.rev;
    startRevs.set(`doc:${row.id}`, startRev);
    if (op.baseRev !== startRev) {
      throw appError("CONFLICT", "The document changed since the draft was made", {
        reason: "stale",
        currentRev: row.rev,
      });
    }
    await archiveDoc(
      ctx,
      access,
      { operationId: newLogicalId(), docId: row.id },
      hooks.afterArchiveDoc === undefined ? {} : { afterArchive: hooks.afterArchiveDoc },
    );
    return;
  }

  const body = content("contentJson");
  const docPatch: DocPatch = {};
  for (const key of DOC_META_KEYS) {
    if (patch[key] !== undefined) (docPatch as Record<string, unknown>)[key] = patch[key];
  }
  const hasMeta = Object.keys(docPatch).length > 0;
  const hasFolder = patch.folderId !== undefined;
  if ((hasMeta || hasFolder) && body === undefined) {
    // Without a body, `baseRev` is the doc's own revision (as for an issue).
    const startRev = startRevs.get(`doc:${row.id}`) ?? row.rev;
    startRevs.set(`doc:${row.id}`, startRev);
    if (op.baseRev !== startRev) {
      throw appError("CONFLICT", "The document changed since the draft was made", {
        reason: "stale",
        currentRev: row.rev,
      });
    }
  }
  if (hasMeta) {
    await updateDoc(ctx, access, { operationId: newLogicalId(), docId: row.id, patch: docPatch });
  }
  if (hasFolder) {
    await moveDoc(ctx, access, {
      operationId: newLogicalId(),
      docId: row.id,
      folderId: patch.folderId as string | null,
    });
  }
  if (body === undefined) return;

  // Several rewrites of one doc: every one is checked, only the last one writes.
  const { startRev, writer } = rewrites.get(row.id)!;
  const writes = writer.seq === op.seq;
  const stale = () =>
    appError("CONFLICT", "The document changed since the draft was made", {
      reason: "stale",
      currentRev: startRev,
    });
  if (row.otSession !== undefined) {
    // A live session merges from the writer's base, whatever the body is at by now: an earlier
    // rewrite is checked by naming that same base.
    if (!writes) {
      if (op.baseRev !== writer.baseRev) throw stale();
      return;
    }
    if (hooks.mergeIntoOtSession === undefined) {
      throw appError("CONFLICT", "No live OT session merge is available", {
        reason: "OT_INACTIVE",
      });
    }
    const baseContent = content("baseContentJson");
    await hooks.mergeIntoOtSession(row, {
      baseBodyRev: op.baseRev as number,
      content: body,
      ...(baseContent === undefined ? {} : { baseContent }),
    });
    return;
  }
  if (op.baseRev !== startRev) throw stale();
  if (!writes) return;
  try {
    await saveBody(
      ctx,
      access,
      {
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: row.id,
        baseRev: startRev,
        content: body,
        publish: true,
      },
      // Keep this limit, the publish read estimate counts one: docs/features/docs-bank.md
      { maxPrunedRevisions: 1 },
    );
  } catch (error) {
    if (appCodeOf(error)?.code === "CONFLICT" && appCodeOf(error)?.reason === "OT_ACTIVE") {
      throw appError("CONFLICT", "A live editing session owns this document", {
        reason: "OT_ACTIVE",
      });
    }
    throw error;
  }
}

async function applyChangesetOp(
  ctx: WriteCtx,
  access: Access,
  changeset: Changeset,
  op: ChangesetOp,
  publishOperationId: string,
  startRevs: Map<string, number>,
  rewrites: ReadonlyMap<string, Rewrite>,
  hooks: PublishHooks,
): Promise<void> {
  if (op.targetKind === "doc") {
    await applyDocOp(ctx, access, changeset, op, publishOperationId, startRevs, rewrites, hooks);
    return;
  }
  if (!canWrite(access, op.targetScopeKey)) {
    throw appError("ACCESS_LOST", "You no longer have access to this item's team");
  }
  const meta = operationMeta(access, `${publishOperationId}:${op.seq}`, changeset.source);
  if (op.opType === "create") {
    try {
      await applyIssueCreate(ctx, access, op.patch as IssueCreateInput, meta);
    } catch (error) {
      if (error instanceof ConvexError && (error.data as AppErrorData).code === "CONFLICT") {
        throw withOpSeq(error, op.seq, { reason: "exists" });
      }
      throw error;
    }
    return;
  }

  const issue = await ctx.db
    .query("issues")
    .withIndex("by_logical_id", (q) => q.eq("id", op.targetId))
    .first();
  if (
    issue === null ||
    issue.workspaceId !== access.workspaceId ||
    issue.scopeKey !== op.targetScopeKey
  ) {
    throw appError("ACCESS_LOST", "You no longer have access to this item's team");
  }
  if (op.unknownBase === true) {
    throw appError("CONFLICT", "The issue's base revision is unknown", { reason: "unknownBase" });
  }
  // Several ops on one issue carry the same `baseRev`: compare with the rev the publish started from.
  const startRev = startRevs.get(op.targetId) ?? issue.rev;
  startRevs.set(op.targetId, startRev);
  if (op.baseRev !== startRev) {
    throw appError("CONFLICT", "The issue changed since the draft was made", { reason: "stale" });
  }
  if (op.opType === "update") {
    await applyIssueUpdate(
      ctx,
      access,
      { issueId: op.targetId, patch: op.patch as IssuePatch },
      meta,
    );
  } else {
    await applyIssueArchive(ctx, access, { issueId: op.targetId }, meta);
  }
}

/**
 * Whether the item a draft op targets was purged from the Trash, or is being purged. Without this
 * check the publish would fail as if the caller had lost access. A purged row leaves its operations
 * behind, which is how it differs from an item the draft is about to create.
 */
async function isPurged(
  ctx: WriteCtx,
  access: Access,
  op: Pick<ChangesetOp, "targetKind" | "targetId">,
): Promise<boolean> {
  const { targetKind, targetId } = op;
  if (targetKind !== "issue" && targetKind !== "doc") return false;
  // The raw lookup: a row the caller cannot read is not a purged one.
  const found =
    targetKind === "issue"
      ? await ctx.sys.issueScope(targetId, access.workspaceId)
      : await ctx.sys.docRoot(targetId);
  if (found.kind === "foreign") return false;
  if (found.kind === "absent") {
    const history = await ctx.sys.db
      .query("operations")
      .withIndex("by_ws_root", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("rootId", targetId),
      )
      .filter((q) => q.eq(q.field("rootKind"), targetKind))
      .first();
    return history !== null;
  }
  return found.purging === true;
}

/** `{ seq, targetId, key }` per op; `key` is the target issue's current key, `null` when unreadable. */
async function publishedResult(
  ctx: ReadCtx,
  access: Access,
  ops: Pick<ChangesetOp, "seq" | "targetKind" | "targetId">[],
) {
  const workspace = await workspaceOf(ctx, access);
  const published = [];
  for (const op of ops) {
    if (op.targetKind === "doc") {
      const doc = await ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", op.targetId))
        .first();
      published.push({
        seq: op.seq,
        targetId: op.targetId,
        key: doc === null || doc.workspaceId !== access.workspaceId ? null : docKey(doc.number),
      });
      continue;
    }
    const issue = await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", op.targetId))
      .first();
    const key =
      issue === null || issue.workspaceId !== access.workspaceId
        ? null
        : formatIssueKey(workspace.issuePrefix, issue.number);
    published.push({ seq: op.seq, targetId: op.targetId, key });
  }
  return { published };
}

export async function publishChangeset(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; changesetId: string },
  hooks: PublishHooks = {},
) {
  const changeset = await loadChangeset(ctx, access, input.changesetId);
  const replay = await findChangesetReplay(ctx, access, input.operationId, changeset, {
    kind: "update",
    entityKind: "changeset",
  });
  // A published changeset was read whole by the publish that published it.
  if (replay !== null) {
    // The cleanup deletes ops in `seq` order, so the ones it saved come before the ones left.
    return await publishedResult(ctx, access, [
      ...(changeset.publishedRefs ?? []),
      ...(await opsOf(ctx, changeset.id, Infinity)),
    ]);
  }

  requireLogicalId(input.operationId, "operationId");
  if (changeset.status !== "open") {
    throw appError("CONFLICT", "The changeset is not open", { reason: changeset.status });
  }
  const ops = await opsOf(ctx, changeset.id, MAX_CHANGESET_TOTAL_BYTES);
  if (ops.some((op) => opSize(op) > MAX_CHANGESET_OP_BYTES)) throw tooLargeToRead();
  if (ops.length === 0)
    throw appError("CONFLICT", "The changeset has no operations", { reason: "empty" });
  for (const op of ops) {
    if (await isPurged(ctx, access, op)) {
      const item = op.targetKind === "doc" ? "document" : "issue";
      throw withOpSeq(
        appError(
          "CONFLICT",
          `This ${item} was deleted permanently, so the draft cannot be published. Discard the draft.`,
          { reason: "purged" },
        ),
        op.seq,
      );
    }
  }
  // Measured again: a document may have grown since its op was appended.
  const rewrites = await planRewrites(ctx, access, ops);
  if (rewrites === null) throw tooLargeToRead();
  // Any throw below rolls the whole mutation back, so nothing is published.
  const startRevs = new Map<string, number>();
  for (const op of ops) {
    try {
      await applyChangesetOp(
        ctx,
        access,
        changeset,
        op,
        input.operationId,
        startRevs,
        rewrites,
        hooks,
      );
    } catch (error) {
      throw withOpSeq(error, op.seq);
    }
  }

  const now = Date.now();
  const rev = changeset.rev + 1;
  await ctx.db.patch(changeset._id, { status: "published", publishedAt: now, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    source: access.source ?? changeset.source,
    kind: "update",
    scopeKey: changeset.scopeKey as `user:${string}`,
    rootKind: "changeset",
    rootId: changeset.id,
    rootRev: rev,
    entityKind: "changeset",
    entityId: changeset.id,
    patch: { status: "published", publishedAt: now },
  });
  return await publishedResult(ctx, access, ops);
}
