import {
  type DocSection,
  BODY_LIMIT_BYTES,
  bodyBytesOf,
  cutSections,
  SPLIT_MAX_SECTIONS,
  SPLIT_MIN_SECTIONS,
  splitSections,
  splitTitle,
} from "@rumik/domain/docs";
import { newLogicalId, scopeKey, type ScopeKey } from "@rumik/domain/scope";
import { containsAttachment } from "@rumik/markdown/attachments";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import {
  folderNameFromTitle,
  slugFromTitle,
  validateDocIcon,
  validateDocTags,
  validateDocTitle,
} from "../lib/docNames";
import { appError } from "../lib/errors";
import { appendOperationWith, type Access } from "../lib/guard";
import { canRead, docScopeWritable } from "../lib/policy";
import { PUBLISH_UNDO_MS } from "../lib/publishUndo";
import { toLogicalRow } from "../lib/rootKinds";
import { markPurging } from "../lib/trashPurge";
import { requireMemberActor } from "./access";
import { saveBody } from "./children";
import { createDocFolder, loadFolder, requireDocScope } from "./docFolders";
import { nextInlineTags, rebuildDocLinks, recordDocRevision } from "./docBodies";
import { operationMeta, type OperationMeta } from "./issues";
import {
  findReplay,
  requireLogicalId,
  type PublishUndoCtx,
  type ReadCtx,
  type WriteCtx,
} from "./shared";
import { requireTrialDocQuota } from "../lib/trialQuotas";

const EMPTY_CONTENT = { type: "doc", content: [{ type: "paragraph" }] };

type DocRow = Doc<"docs">;
/** What a document made out of another keeps of it. */
type Origin = Pick<DocRow, "ownerMemberId" | "editMode">;
export type DocStatus = DocRow["status"];
const DOC_STATUS_VALUES: readonly string[] = ["draft", "in_review", "published", "deprecated"];

/** What the caller can do with a doc: its scope's write rule, an `edit` grant, or a `view` grant. */
export type DocAccessLevel = "write" | "edit" | "view";

export type DocView = Omit<DocRow, "_id" | "_creationTime" | "otSession"> & {
  key: string;
  access: DocAccessLevel;
  otSession?: { epoch: number; baseBodyRev: number; activeUntil: number; oversized?: true };
};

export const docKey = (number: number): string => `DOC-${number}`;

/** The role the caller's teams hold on a `team:` doc through grants (read through the guarded db). */
async function grantRoleOf(
  ctx: ReadCtx,
  access: Access,
  doc: DocRow,
): Promise<"edit" | "view" | null> {
  if (!doc.scopeKey.startsWith("team:")) return null;
  let best: "edit" | "view" | null = null;
  for (const teamId of access.teamIds) {
    const grant = await ctx.db
      .query("docGrants")
      .withIndex("by_ws_doc_grantee", (q) =>
        q.eq("workspaceId", doc.workspaceId).eq("docId", doc.id).eq("granteeTeamId", teamId),
      )
      .first();
    if (grant !== null && grant.archivedAt === undefined) {
      if (grant.role === "edit") return "edit";
      best = "view";
    }
  }
  return best;
}

/** Does the scope's own write rule let the caller change the doc (an agent and a `user:` draft included)? */
function scopeWritable(access: Access, doc: DocRow): boolean {
  try {
    return docScopeWritable(access, doc);
  } catch {
    return false;
  }
}

export async function toDocView(ctx: ReadCtx, access: Access, doc: DocRow): Promise<DocView> {
  const level: DocAccessLevel = scopeWritable(access, doc)
    ? "write"
    : (await grantRoleOf(ctx, access, doc)) === "edit"
      ? "edit"
      : "view";
  return {
    ...(toLogicalRow("docs", doc) as Omit<DocView, "key" | "access">),
    key: docKey(doc.number),
    access: level,
  };
}

/** The doc the caller can read (its scope or an active grant), else `NOT_FOUND`. */
export async function loadDoc(ctx: ReadCtx, access: Access, docId: string): Promise<DocRow> {
  const row = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", docId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Document not found");
  }
  return row;
}

/**
 * The scope's own write rule, before any change to the doc itself. An `edit` grantee fails here,
 * and so does a `view` grantee: a grant opens the body and the comments only, never `scopeKey`,
 * `folderId`, `archivedAt`, `ownerMemberId`, `title`, `status` or the grants.
 */
function requireDocWrite(access: Access, doc: DocRow): void {
  docScopeWritable(access, doc);
}

function requireStatus(value: string): DocStatus {
  if (!DOC_STATUS_VALUES.includes(value)) {
    throw appError("VALIDATION", "status must be draft, in_review, published or deprecated", {
      field: "status",
    });
  }
  return value as DocStatus;
}

async function requireOwner(ctx: ReadCtx, access: Access, memberId: string): Promise<void> {
  const member = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  if (member === null || member.workspaceId !== access.workspaceId || member.status !== "active") {
    throw appError("VALIDATION", "ownerMemberId must be an active member", {
      field: "ownerMemberId",
    });
  }
}

export type DocCreateInput = {
  docId: string;
  scopeKey: string;
  folderId?: string;
  title: string;
  /** Only the interactive create sets it: the title is stored empty and the UI shows a placeholder. */
  untitled?: boolean;
  icon?: string;
  tags?: string[];
  status?: string;
};

export async function createDoc(
  ctx: WriteCtx,
  access: Access,
  input: DocCreateInput & { operationId: string },
  origin?: Origin,
): Promise<{ docId: string; number: number; key: string; rev: number }> {
  const scope = await requireDocScope(ctx, access, input.scopeKey);
  docScopeWritable(access, {
    id: input.docId,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    createdBy: access.actor,
  });
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "doc",
    rootId: input.docId,
    scopeKey: scope,
  });
  if (replay !== null) {
    const number = (replay.patch as { number: number }).number;
    return { docId: input.docId, number, key: docKey(number), rev: 1 };
  }
  requireLogicalId(input.operationId, "operationId");
  requireLogicalId(input.docId, "docId");
  const meta = operationMeta(access, input.operationId);
  return await applyDocCreate(ctx, access, input, meta, origin);
}

/**
 * The `.md` import write: the document and its first body revision in one mutation. Convex rolls a
 * mutation back whole, so a refused body (not a ProseMirror document, over the size cap) never
 * leaves an empty document behind, and a retry of the same two operation ids replays both writes.
 */
export async function createDocWithBody(
  ctx: WriteCtx,
  access: Access,
  input: DocCreateInput & { operationId: string; bodyOperationId: string; content: unknown },
  /**
   * With `origin` the document comes out of another: it keeps its owner and edit mode, and its body
   * is a publish that the caller's rate limit does not count (a split writes many at once).
   */
  options: { origin?: Origin } = {},
): Promise<{ docId: string; number: number; key: string; rev: number; bodyRev: number }> {
  const { origin } = options;
  const { bodyOperationId, content, ...fields } = input;
  if (bodyOperationId === input.operationId) {
    throw appError("VALIDATION", "bodyOperationId must differ from operationId", {
      field: "bodyOperationId",
    });
  }
  const created = await createDoc(ctx, access, fields, origin);
  const { rev: bodyRev } = await saveBody(
    ctx,
    access,
    {
      operationId: bodyOperationId,
      rootKind: "doc",
      rootId: created.docId,
      baseRev: 0,
      content,
      publish: origin !== undefined,
    },
    { skipRateLimit: origin !== undefined },
  );
  return { ...created, bodyRev };
}

export async function applyDocCreate(
  ctx: WriteCtx,
  access: Access,
  input: DocCreateInput,
  meta: OperationMeta,
  origin?: Origin,
): Promise<{ docId: string; number: number; key: string; rev: number }> {
  const scope = await requireDocScope(ctx, access, input.scopeKey);
  await requireTrialDocQuota(ctx.sys.db, access.workspaceId);
  const title = input.untitled === true ? "" : validateDocTitle(input.title);
  const icon = input.icon === undefined ? undefined : validateDocIcon(input.icon);
  const tags = validateDocTags(input.tags ?? []);
  const status = requireStatus(input.status ?? "draft");
  if (input.folderId !== undefined) {
    const folder = await loadFolder(ctx, access, input.folderId);
    if (folder.scopeKey !== scope || folder.archivedAt !== undefined) {
      throw appError("VALIDATION", "The folder is not in this scope", { field: "folderId" });
    }
  }
  // Keep both raw lookups, or a taken id looks free: docs/features/docs-bank.md
  const sameIdIssue = await ctx.sys.issueScope(input.docId, access.workspaceId);
  if (sameIdIssue.kind !== "absent" || (await ctx.sys.docIdUsed("doc", input.docId))) {
    throw appError("CONFLICT", "docId is already used", { field: "docId" });
  }

  const number = await ctx.sys.allocateDocNumber();
  const now = Date.now();
  const row = {
    id: input.docId,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: meta.actor,
    number,
    ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
    title,
    slug: slugFromTitle(title),
    ...(icon === undefined ? {} : { icon }),
    status,
    ownerMemberId: origin?.ownerMemberId ?? access.member.id,
    ...(origin?.editMode === undefined ? {} : { editMode: origin.editMode }),
    tags,
    ...(status === "published" ? { publishedAt: now } : {}),
    otEpoch: 0,
  };
  await ctx.db.insert("docs", row);
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "create",
    scopeKey: scope,
    rootKind: "doc",
    rootId: row.id,
    rootRev: 1,
    entityKind: "doc",
    entityId: row.id,
    patch: row,
  });
  return { docId: row.id, number, key: docKey(number), rev: 1 };
}

export type DocPatch = {
  title?: string;
  icon?: string | null;
  status?: string;
  tags?: string[];
  ownerMemberId?: string;
};

export async function updateDoc(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; docId: string; patch: DocPatch },
): Promise<{ rev: number }> {
  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "doc",
    rootId: doc.id,
  });
  if (replay !== null) return { rev: replay.rootRev ?? doc.rev };
  requireLogicalId(input.operationId, "operationId");
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");
  const patch = input.patch;
  if (Object.keys(patch).length === 0) {
    throw appError("VALIDATION", "patch must change at least one field", { field: "patch" });
  }

  const set: Record<string, unknown> = {};
  const opPatch: Record<string, unknown> = {};
  const changed = (key: string, next: unknown, stored: unknown, opValue = next) => {
    if (JSON.stringify(next) === JSON.stringify(stored)) return;
    set[key] = next;
    opPatch[key] = opValue;
  };
  if (patch.title !== undefined) {
    const title = validateDocTitle(patch.title);
    changed("title", title, doc.title);
    changed("slug", slugFromTitle(title), doc.slug);
  }
  if (patch.icon !== undefined) {
    const icon = patch.icon === null ? undefined : validateDocIcon(patch.icon);
    changed("icon", icon, doc.icon, patch.icon);
  }
  if (patch.status !== undefined) {
    const status = requireStatus(patch.status);
    changed("status", status, doc.status);
    if (status === "published" && doc.publishedAt === undefined) {
      const publishedAt = Date.now();
      set.publishedAt = publishedAt;
      opPatch.publishedAt = publishedAt;
    }
  }
  if (patch.tags !== undefined) changed("tags", validateDocTags(patch.tags), doc.tags);
  if (patch.ownerMemberId !== undefined) {
    await requireOwner(ctx, access, patch.ownerMemberId);
    changed("ownerMemberId", patch.ownerMemberId, doc.ownerMemberId);
  }
  if (Object.keys(set).length === 0) return { rev: doc.rev };

  const rev = doc.rev + 1;
  const meta = operationMeta(access, input.operationId);
  await ctx.db.patch(doc._id, { ...set, rev, updatedAt: Date.now() });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "update",
    scopeKey: doc.scopeKey as ScopeKey,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch: opPatch,
  });
  if ("title" in set || "icon" in set || "status" in set) {
    await ctx.sys.refreshDocGrantSnapshots(doc.id);
  }
  return { rev };
}

/**
 * Sets how edits to a shared doc are shared (`live`, the default, or `publish`), by whoever may
 * change its properties. Turning publish mode on ends a live session in the same mutation: the hook
 * flushes it into the body, and this closes it, advances `otEpoch` and stores the inline tags.
 * Turning it off changes no body and leaves open drafts as they are.
 */
export async function setDocEditMode(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; docId: string; mode: "live" | "publish" },
  hooks: { endLiveSession?: () => Promise<void> } = {},
): Promise<{ rev: number }> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "doc",
    rootId: doc.id,
  });
  if (replay !== null) return { rev: replay.rootRev ?? doc.rev };
  requireLogicalId(input.operationId, "operationId");
  if (doc.scopeKey.startsWith("user:")) {
    throw appError("VALIDATION", "A private document has no edit mode", { field: "docId" });
  }
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");
  const editMode = input.mode === "publish" ? ("publish" as const) : undefined;
  if (editMode === doc.editMode) return { rev: doc.rev };

  const set: Partial<Doc<"docs">> = { editMode };
  const opPatch: Record<string, unknown> = { editMode: editMode ?? null };
  if (editMode === "publish" && doc.otSession !== undefined) {
    await hooks.endLiveSession?.();
    // The flush saved the body without projecting its tags (see `commitBody`).
    const stored = await ctx.db
      .query("bodies")
      .withIndex("by_root", (q) => q.eq("rootId", doc.id))
      .first();
    const inlineTags =
      stored === null
        ? null
        : nextInlineTags(doc.inlineTags, JSON.parse(stored.contentJson) as unknown);
    if (inlineTags !== null) {
      set.inlineTags = inlineTags;
      opPatch.inlineTags = inlineTags;
    }
    set.otEpoch = doc.otEpoch + 1;
    set.otSession = undefined;
    opPatch.otEpoch = set.otEpoch;
    opPatch.otSession = null;
  }

  const rev = doc.rev + 1;
  const meta = operationMeta(access, input.operationId);
  await ctx.db.patch(doc._id, { ...set, rev, updatedAt: Date.now() });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "update",
    scopeKey: doc.scopeKey as ScopeKey,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch: opPatch,
  });
  return { rev };
}

type SplitInput = {
  operationId: string;
  docId: string;
  baseRev: number;
  folderId: string;
  /** In document order. `heading` is what the caller saw at that range, `title` what they chose. */
  sections: (DocSection & { docId: string; title: string })[];
};

async function storedBody(ctx: ReadCtx, docId: string) {
  return await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", docId))
    .first();
}

/** Refuses while the caller has text for the document that waits in their own draft or proposal. */
async function requireNothingUnpublished(ctx: ReadCtx, access: Access, docId: string) {
  const open = await ctx.db
    .query("changesets")
    .withIndex("by_ws_owner_status", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("ownerMemberId", access.member.id)
        .eq("status", "open"),
    )
    .collect();
  for (const changeset of open) {
    for await (const op of ctx.db
      .query("changesetOps")
      .withIndex("by_changeset_target", (q) =>
        q.eq("changesetId", changeset.id).eq("targetId", docId),
      )) {
      if (typeof (op.patch as { contentJson?: unknown }).contentJson === "string") {
        throw appError("CONFLICT", "Publish or discard your unpublished changes first.", {
          reason: "UNPUBLISHED_DRAFT",
        });
      }
    }
  }
}

/**
 * "Split into documents": one new document per chosen section, in a new folder next to the original,
 * then the original rewritten over `baseRev` with its introduction, a list of links and the sections
 * that were not chosen. It is one mutation, so a refusal at any step leaves nothing behind. The
 * server cuts its own text; the caller only names block ranges.
 */
export async function splitDoc(
  ctx: WriteCtx,
  access: Access,
  input: SplitInput,
  /** Writes the live session's text into the body, even over the size cap, and ends the session. */
  hooks: { endLiveSession?: () => Promise<void> } = {},
): Promise<{ folderId: string; rev: number }> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  const scope = doc.scopeKey as ScopeKey;
  // The folder is created with the call's own operation id: that is how a repeated call is known.
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "docFolder",
    rootId: input.folderId,
    scopeKey: scope,
  });
  if (replay !== null) {
    return { folderId: input.folderId, rev: (await storedBody(ctx, doc.id))?.rev ?? 0 };
  }
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "This doc is archived.");
  const count = input.sections.length;
  if (count < SPLIT_MIN_SECTIONS || count > SPLIT_MAX_SECTIONS) {
    throw appError(
      "VALIDATION",
      `Choose ${SPLIT_MIN_SECTIONS} to ${SPLIT_MAX_SECTIONS} sections.`,
      { field: "sections" },
    );
  }
  if (new Set(input.sections.map((section) => section.docId)).size !== count) {
    throw appError("VALIDATION", "Each section needs its own docId", { field: "sections" });
  }
  await requireNothingUnpublished(ctx, access, doc.id);
  const moved = (currentRev: number) =>
    appError("CONFLICT", "This doc changed. Check the list and try again.", { currentRev });
  const before = (await storedBody(ctx, doc.id))?.rev ?? 0;
  if (input.baseRev !== before) throw moved(before);

  const wasLive = doc.otSession !== undefined;
  if (wasLive) await hooks.endLiveSession?.();
  // The flush wrote the body and may have written the row.
  const current = await loadDoc(ctx, access, doc.id);
  const body = await storedBody(ctx, doc.id);
  if (body === null) throw moved(0);
  const content = JSON.parse(body.contentJson) as unknown;
  const cut = cutSections(content, input.sections);
  if (cut === null) {
    throw appError("VALIDATION", "This doc changed. Check the list and try again.", {
      field: "sections",
    });
  }
  const all = splitSections(content);
  const parts = input.sections.map((section, index) => {
    const position = all.findIndex((entry) => entry.from === section.from) + 1;
    const title = splitTitle(section.title, position);
    const blocks = { type: "doc", content: cut.sections[index] };
    const name = section.heading || title;
    if (containsAttachment(blocks)) {
      throw appError(
        "VALIDATION",
        `The section “${name}” has an image or file, which cannot move to another doc yet. Uncheck it to split the rest.`,
        { field: "sections" },
      );
    }
    if (bodyBytesOf(blocks) > BODY_LIMIT_BYTES) {
      throw appError(
        "VALIDATION",
        `The section “${name}” is over the size limit of one doc. Make it smaller first.`,
        { field: "sections" },
      );
    }
    return { docId: section.docId, title, content: blocks };
  });

  // The history keeps the whole original: a live session can leave its last text without a revision.
  const latest = await ctx.db
    .query("docRevisions")
    .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", doc.id))
    .order("desc")
    .first();
  if (latest === null || latest.bodyRev !== body.rev) {
    await recordDocRevision(
      { db: ctx.db },
      { workspaceId: access.workspaceId, actor: access.actor },
      current,
      { rev: body.rev, contentJson: body.contentJson, source: "save" },
    );
  }
  if (wasLive) {
    const rev = current.rev + 1;
    const otEpoch = current.otEpoch + 1;
    const meta = operationMeta(access, newLogicalId());
    await ctx.db.patch(current._id, {
      otSession: undefined,
      otEpoch,
      rev,
      updatedAt: Date.now(),
    });
    await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
      operationId: meta.operationId,
      source: meta.source,
      onBehalfOf: meta.onBehalfOf,
      kind: "update",
      scopeKey: scope,
      rootKind: "doc",
      rootId: doc.id,
      rootRev: rev,
      entityKind: "doc",
      entityId: doc.id,
      patch: { otEpoch, otSession: null },
    });
  }

  await createDocFolder(
    ctx,
    access,
    {
      operationId: input.operationId,
      folderId: input.folderId,
      scopeKey: scope,
      ...(doc.folderId === undefined ? {} : { parentFolderId: doc.folderId }),
      name: folderNameFromTitle(doc.title),
    },
    { otherName: (attempt) => folderNameFromTitle(doc.title, attempt) },
  );
  const links: unknown[] = [];
  for (const part of parts) {
    const created = await createDocWithBody(
      ctx,
      access,
      {
        operationId: newLogicalId(),
        bodyOperationId: newLogicalId(),
        docId: part.docId,
        scopeKey: scope,
        folderId: input.folderId,
        title: part.title,
        tags: doc.tags,
        content: part.content,
      },
      { origin: doc },
    );
    const link = { type: "wikiLink", attrs: { key: created.key, label: part.title } };
    links.push({ type: "listItem", content: [{ type: "paragraph", content: [link] }] });
  }

  const rest = {
    type: "doc",
    content: [...cut.intro, { type: "bulletList", content: links }, ...cut.kept],
  };
  if (bodyBytesOf(rest) > BODY_LIMIT_BYTES) {
    throw appError(
      "VALIDATION",
      "The original would still be over the size limit. Choose more sections.",
      { field: "sections" },
    );
  }
  const { rev } = await saveBody(ctx, access, {
    operationId: newLogicalId(),
    rootKind: "doc",
    rootId: doc.id,
    baseRev: body.rev,
    content: rest,
    publish: true,
  });
  return { folderId: input.folderId, rev };
}

type ArchiveHooks = {
  afterArchive?: (doc: DocRow) => Promise<void>;
};

export async function archiveDoc(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; docId: string },
  hooks: ArchiveHooks = {},
): Promise<null> {
  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "doc",
    rootId: doc.id,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (doc.archivedAt !== undefined) return null;

  const now = Date.now();
  const rev = doc.rev + 1;
  const meta = operationMeta(access, input.operationId);
  await ctx.db.patch(doc._id, { archivedAt: now, rev, updatedAt: now });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "archive",
    scopeKey: doc.scopeKey as ScopeKey,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch: { archivedAt: now },
  });
  // An archived doc is unreadable to every grantee team and to any issue that pointed at it.
  await ctx.sys.revokeDocGrants(doc.id);
  await ctx.sys.clearUnreadableSpecDocLinks(doc.id, { reason: "archived" });
  if (doc.otSession !== undefined) await hooks.afterArchive?.(doc);
  return null;
}

type DeleteHooks = {
  /** Writes the live OT session's text into the body before the session ends. */
  endLiveSession?: () => Promise<void>;
};

/**
 * Moves the doc to the Trash: `archivedAt` (an earlier one is kept) and `deletedAt`, so every
 * `archivedAt` filter already hides it. A live session is flushed and ended (a new `otEpoch`, so a
 * restored doc never resumes it). Grants and unreadable spec links go, as on archive.
 */
export async function deleteDoc(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; docId: string },
  hooks: DeleteHooks = {},
): Promise<null> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "doc",
    rootId: doc.id,
  });
  if (replay !== null) {
    // An `archiveDoc` call writes the same kind of operation, without `deletedAt`.
    requireSameTrashCall((replay.patch as { deletedAt?: unknown }).deletedAt !== undefined, input);
    return null;
  }
  requireLogicalId(input.operationId, "operationId");
  if (doc.deletedAt !== undefined) return null;

  const wasLive = doc.otSession !== undefined;
  if (wasLive) await hooks.endLiveSession?.();
  const current = wasLive ? await loadDoc(ctx, access, doc.id) : doc;

  const now = Date.now();
  const rev = current.rev + 1;
  const trashed = { archivedAt: current.archivedAt ?? now, deletedAt: now };
  const set: Partial<DocRow> = { ...trashed };
  const patch: Record<string, unknown> = { ...trashed };
  if (wasLive) {
    set.otSession = undefined;
    set.otEpoch = current.otEpoch + 1;
    patch.otSession = null;
    patch.otEpoch = set.otEpoch;
    // The flush leaves the tags to the writer of the row.
    const body = await ctx.db
      .query("bodies")
      .withIndex("by_root", (q) => q.eq("rootId", doc.id))
      .first();
    const tags =
      body !== null && body.rootKind === "doc"
        ? nextInlineTags(current.inlineTags, JSON.parse(body.contentJson))
        : null;
    if (tags !== null) {
      set.inlineTags = tags;
      patch.inlineTags = tags;
    }
  }
  const meta = operationMeta(access, input.operationId);
  await ctx.db.patch(doc._id, { ...set, rev, updatedAt: now });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "archive",
    scopeKey: doc.scopeKey as ScopeKey,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch,
  });
  await ctx.sys.revokeDocGrants(doc.id);
  await ctx.sys.clearUnreadableSpecDocLinks(doc.id, { reason: "deleted" });
  return null;
}

function requireSameTrashCall(same: boolean, input: { operationId: string }): void {
  if (!same) {
    throw appError("CONFLICT", "operationId was used by another operation", {
      operationId: input.operationId,
    });
  }
}

/**
 * Brings a doc back from the Trash or the archive, at the scope root when its folder is gone.
 * Grants and spec links do not come back. No trial quota check: its counter never goes down.
 */
export async function restoreDoc(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; docId: string },
): Promise<null> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "doc",
    rootId: doc.id,
  });
  if (replay !== null) {
    requireSameTrashCall((replay.patch as { deletedAt?: unknown }).deletedAt === null, input);
    return null;
  }
  // Keep this check: a purge that started has deleted rows, so a restore would revive a partial
  // doc. See docs/features/issues.md
  if (doc.purgingAt !== undefined) {
    throw appError("CONFLICT", "The document is being deleted permanently", { reason: "purging" });
  }
  requireLogicalId(input.operationId, "operationId");
  if (doc.archivedAt === undefined && doc.deletedAt === undefined) return null;

  const set: Partial<DocRow> = { archivedAt: undefined, deletedAt: undefined };
  const patch: Record<string, unknown> = { archivedAt: null, deletedAt: null };
  const { folderId } = doc;
  if (folderId !== undefined) {
    const folder = await ctx.db
      .query("docFolders")
      .withIndex("by_logical_id", (q) => q.eq("id", folderId))
      .first();
    const usable =
      folder !== null &&
      folder.workspaceId === access.workspaceId &&
      folder.scopeKey === doc.scopeKey &&
      folder.archivedAt === undefined;
    if (!usable) {
      set.folderId = undefined;
      patch.folderId = null;
    }
  }
  const rev = doc.rev + 1;
  const meta = operationMeta(access, input.operationId);
  await ctx.db.patch(doc._id, { ...set, rev, updatedAt: Date.now() });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "update",
    scopeKey: doc.scopeKey as ScopeKey,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch,
  });
  return null;
}

/**
 * "Delete now": purges a doc from the Trash without waiting for the 30 days. The owner of a private
 * doc, or a workspace admin with write access to its scope. The `exit` is written here, so the doc
 * leaves every screen at once; `trashRetention.purgeRoot` deletes the rest. There is no undo.
 */
export async function purgeDoc(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; docId: string },
): Promise<null> {
  requireMemberActor(access);
  const replayed = async () =>
    (await findReplay(ctx, access, input.operationId, {
      kind: "exit",
      rootKind: "doc",
      rootId: input.docId,
    })) !== null;
  const row = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", input.docId))
    .first();
  if (row === null && (await replayed())) return null;

  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  if (doc.scopeKey !== scopeKey.user(access.member.id) && !access.isAdmin) {
    throw appError("FORBIDDEN", "Only a workspace admin can delete this permanently");
  }
  if (await replayed()) return null;
  requireLogicalId(input.operationId, "operationId");
  if (doc.deletedAt === undefined) {
    throw appError("CONFLICT", "Only a document in the Trash can be deleted permanently", {
      reason: "not_deleted",
    });
  }
  if (doc.purgingAt !== undefined) return null;

  await markPurging(ctx.db, ctx.sys.db, doc, "doc", operationMeta(access, input.operationId));
  await ctx.scheduler.runAfter(0, internal.trashRetention.purgeRoot, {
    target: { table: "docs", id: doc._id },
  });
  return null;
}

/**
 * Moves the doc row to `toScope` in one mutation: the `exit` and `enter` operations, and one
 * `pointer` for the body so its `headRev` belongs to the new scope's log (as `moveIssue` does).
 * `set` adds fields to the row (and `cleared` names fields it drops); `bodyRev` also resets the
 * body's `rev` (a publish restarts it at 1). Children follow the root's scope by themselves.
 */
async function moveDocScope(
  ctx: WriteCtx,
  access: Access,
  doc: DocRow,
  toScope: ScopeKey,
  options: { set: Record<string, unknown>; cleared: string[]; bodyRev?: number },
  meta: OperationMeta,
): Promise<{ rev: number }> {
  const fromScope = doc.scopeKey as ScopeKey;
  const rev = doc.rev + 1;
  const now = Date.now();
  // The one read of the body row: the pointer below reuses it. A live session was flushed right
  // before this write, and that flush saved the body without projecting its tags (see
  // `commitBody`), so only then is the body parsed; any other body was projected when it was saved.
  const stored = await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", doc.id))
    .first();
  const inlineTags =
    stored === null || doc.otSession === undefined
      ? null
      : nextInlineTags(doc.inlineTags, JSON.parse(stored.contentJson) as unknown);
  const set: Record<string, unknown> = {
    ...options.set,
    ...(inlineTags === null ? {} : { inlineTags }),
    scopeKey: toScope,
    rev,
    updatedAt: now,
  };
  for (const field of options.cleared) set[field] = undefined;
  await ctx.db.patch(doc._id, set);

  const after: Record<string, unknown> = { ...doc, ...set };
  for (const field of options.cleared) delete after[field];
  const enterPatch = {
    ...toLogicalRow("docs", after),
    ...Object.fromEntries(options.cleared.map((field) => [field, null])),
  };
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: `${meta.operationId}:exit`,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "exit",
    scopeKey: fromScope,
    fromScopeKey: fromScope,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch: {},
  });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "enter",
    scopeKey: toScope,
    fromScopeKey: fromScope,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch: enterPatch,
  });
  if (stored !== null) {
    const { seq } = await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
      source: meta.source,
      onBehalfOf: meta.onBehalfOf,
      kind: "pointer",
      scopeKey: toScope,
      rootKind: "doc",
      rootId: doc.id,
      rootRev: rev,
      entityKind: "body",
      entityId: doc.id,
      patch: { child: "body" },
    });
    await ctx.db.patch(stored._id, {
      headRev: seq,
      ...(options.bodyRev === undefined ? {} : { rev: options.bodyRev }),
    });
  }
  return { rev };
}

type MoveHooks = {
  /**
   * Runs once a scope change is certain, before it writes: `docs:moveDoc` flushes and closes a live
   * OT session here, so the session never outlives the scope its editors were checked against.
   */
  beforeScopeChange?: () => Promise<void>;
};

/**
 * Moves a doc to another folder, and (a member only) to another shared scope (`ws` or a team).
 * Leaving a team scope revokes the doc's grants and clears the `specDocId` links that can no
 * longer read it. `folderId: null` is the scope root; a scope change without a folder lands there.
 */
export async function moveDoc(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    docId: string;
    folderId?: string | null;
    toScopeKey?: string;
  },
  hooks: MoveHooks = {},
): Promise<{ rev: number }> {
  const doc = await loadDoc(ctx, access, input.docId);
  requireDocWrite(access, doc);
  // A retry after a scope change finds the doc already in the destination, so the replay is the
  // stored `enter` (or `update`) operation of this doc, looked up by `operationId` alone.
  const prior = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", input.operationId))
    .first();
  if (prior !== null) {
    if (
      prior.workspaceId !== access.workspaceId ||
      prior.rootKind !== "doc" ||
      prior.rootId !== doc.id ||
      (prior.kind !== "enter" && prior.kind !== "update") ||
      (input.toScopeKey !== undefined && prior.scopeKey !== input.toScopeKey)
    ) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    return { rev: prior.rootRev ?? doc.rev };
  }
  const toScope =
    input.toScopeKey === undefined || input.toScopeKey === doc.scopeKey
      ? (doc.scopeKey as ScopeKey)
      : await requireDocScope(ctx, access, input.toScopeKey, "toScopeKey");
  const scopeChanges = toScope !== doc.scopeKey;
  requireLogicalId(input.operationId, "operationId");
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");

  if (scopeChanges) {
    requireMemberActor(access);
    if (doc.scopeKey.startsWith("user:") || toScope.startsWith("user:")) {
      throw appError("VALIDATION", "A draft is published, not moved", { field: "toScopeKey" });
    }
    docScopeWritable(access, {
      id: doc.id,
      workspaceId: doc.workspaceId,
      scopeKey: toScope,
      createdBy: access.actor,
    });
  }
  let folderId = scopeChanges ? undefined : doc.folderId;
  if (input.folderId !== undefined) {
    if (input.folderId === null) {
      folderId = undefined;
    } else {
      const folder = await loadFolder(ctx, access, input.folderId);
      if (folder.scopeKey !== toScope || folder.archivedAt !== undefined) {
        throw appError("VALIDATION", "The folder is not in the destination scope", {
          field: "folderId",
        });
      }
      folderId = folder.id;
    }
  }
  if (!scopeChanges && folderId === doc.folderId) return { rev: doc.rev };

  const meta = operationMeta(access, input.operationId);
  const sourceTeamId = doc.scopeKey.startsWith("team:")
    ? doc.scopeKey.slice("team:".length)
    : undefined;
  if (scopeChanges) {
    // A live session is flushed into the body and closed: its state is keyed by the old `otEpoch`
    // and `materializeOt` would keep writing as the old scope's last editor.
    if (doc.otSession !== undefined) await hooks.beforeScopeChange?.();
    const { rev } = await moveDocScope(
      ctx,
      access,
      doc,
      toScope,
      {
        set: {
          ...(folderId === undefined ? {} : { folderId }),
          ...(doc.otSession === undefined ? {} : { otEpoch: doc.otEpoch + 1 }),
        },
        cleared: [
          ...(folderId === undefined ? ["folderId"] : []),
          ...(doc.otSession === undefined ? [] : ["otSession"]),
        ],
      },
      meta,
    );
    await ctx.sys.revokeDocGrants(doc.id);
    await ctx.sys.clearUnreadableSpecDocLinks(doc.id, {
      reason: "moved",
      ...(sourceTeamId === undefined ? {} : { sourceTeamId }),
    });
    return { rev };
  }
  const rev = doc.rev + 1;
  await ctx.db.patch(doc._id, { folderId, rev, updatedAt: Date.now() });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "update",
    scopeKey: doc.scopeKey as ScopeKey,
    rootKind: "doc",
    rootId: doc.id,
    rootRev: rev,
    entityKind: "doc",
    entityId: doc.id,
    patch: { folderId: folderId ?? null },
  });
  return { rev };
}

/**
 * Publishes a `user:` draft to `ws` or a team (a member only). Nothing of the draft era reaches a
 * teammate: its revisions, revision bodies and comments are parked for the undo window and then
 * deleted (docs/features/docs-bank.md, "Undo publish"), `otEpoch` goes up by one
 * (so the OT component key `${docId}:${otEpoch}` is new), the body restarts at `rev: 1`, and one
 * clean `publish` revision is written. The owner's changesets stay in the `user:` scope.
 * A live OT session is flushed into the body before this runs (`docs:publishDoc`), and its component
 * state is deleted by `docsCollab:pruneOtEpoch`.
 */
export async function publishDoc(
  ctx: WriteCtx,
  access: Access,
  input: PublishInput,
  hooks: PublishHooks = {},
): Promise<{ rev: number; otEpoch: number }> {
  requireMemberActor(access);
  return await runPublish(ctx, access, input, hooks);
}

type PublishInput = { operationId: string; docId: string; toScopeKey: string; folderId?: string };
type PublishHooks = {
  /** Runs once the publish is certain (not a replay, every check passed), before it writes. */
  beforeWrite?: () => Promise<void>;
};

/**
 * `docs.publish` (Layer 7.5): an agent publishes a `user:` draft it created to a team scope its key
 * writes, never to `ws` (Decision 12). The same parking, epoch bump and clean revision as a member's
 * publish; the route needs the `publish` scope. `docs:publishDoc` stays a member's act.
 */
export async function publishAgentDoc(
  ctx: WriteCtx,
  access: Access,
  input: PublishInput,
  hooks: PublishHooks = {},
): Promise<{ rev: number; otEpoch: number }> {
  if (input.toScopeKey === "ws") {
    throw appError(
      "FORBIDDEN",
      "An agent never writes the workspace scope directly; ask a member to publish the draft",
      { reason: "agent" },
    );
  }
  return await runPublish(ctx, access, input, hooks);
}

async function runPublish(
  ctx: WriteCtx,
  access: Access,
  input: PublishInput,
  hooks: PublishHooks,
): Promise<{ rev: number; otEpoch: number }> {
  const doc = await loadDoc(ctx, access, input.docId);
  // An agent publishes only a draft it created (a member's own draft passes: `allowDraftWrite`).
  if (access.actor.kind === "agent") {
    if (doc.scopeKey === "ws") {
      throw appError("FORBIDDEN", "An agent never writes the workspace scope directly", {
        reason: "agent",
      });
    }
    docScopeWritable(access, doc);
  }
  const toScope = await requireDocScope(ctx, access, input.toScopeKey, "toScopeKey");
  if (toScope.startsWith("user:")) {
    throw appError("VALIDATION", "toScopeKey must be the workspace or a team scope", {
      field: "toScopeKey",
    });
  }
  docScopeWritable(access, {
    id: doc.id,
    workspaceId: doc.workspaceId,
    scopeKey: toScope,
    createdBy: access.actor,
  });
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "enter",
    rootKind: "doc",
    rootId: doc.id,
    scopeKey: toScope,
  });
  if (replay !== null) {
    const stored = (replay.patch as { otEpoch?: number } | undefined)?.otEpoch;
    return { rev: replay.rootRev ?? doc.rev, otEpoch: stored ?? doc.otEpoch };
  }
  if (doc.scopeKey !== scopeKey.user(access.member.id)) {
    throw appError("VALIDATION", "Only your own draft can be published", { field: "docId" });
  }
  requireLogicalId(input.operationId, "operationId");
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");
  if (input.folderId !== undefined) {
    const folder = await loadFolder(ctx, access, input.folderId);
    if (folder.scopeKey !== toScope || folder.archivedAt !== undefined) {
      throw appError("VALIDATION", "The folder is not in the destination scope", {
        field: "folderId",
      });
    }
  }

  await hooks.beforeWrite?.();

  // 1. The draft era leaves the doc: its revisions, comments and removed images wait under the undo.
  const draftBody = await storedBody(ctx, doc.id);
  const undo = {
    id: newLogicalId(),
    workspaceId: access.workspaceId,
    scopeKey: doc.scopeKey,
    docId: doc.id,
    draftBodyRev: draftBody?.rev ?? 0,
    ...(doc.folderId === undefined ? {} : { draftFolderId: doc.folderId }),
    ...(doc.publishedAt === undefined ? {} : { draftPublishedAt: doc.publishedAt }),
    expiresAt: Date.now() + PUBLISH_UNDO_MS,
  };
  await ctx.sys.parkDraftEra(undo);
  await ctx.sys.db.insert("docPublishUndos", undo);
  await ctx.scheduler.runAt(undo.expiresAt, internal.trashRetention.dropPublishUndo, {
    workspaceId: undo.workspaceId,
    undoId: undo.id,
  });

  // 2. A new epoch, the new scope, `bodies.rev = 1`.
  const otEpoch = doc.otEpoch + 1;
  const now = Date.now();
  const meta = operationMeta(access, input.operationId);
  const { rev } = await moveDocScope(
    ctx,
    access,
    doc,
    toScope,
    {
      set: {
        otEpoch,
        publishedAt: doc.publishedAt ?? now,
        ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
      },
      cleared: [
        ...(input.folderId === undefined && doc.folderId !== undefined ? ["folderId"] : []),
        ...(doc.otSession === undefined ? [] : ["otSession"]),
      ],
      bodyRev: 1,
    },
    meta,
  );

  // 3. One clean revision of the body as it stands, and links rebuilt for its new readers: the
  // draft era's `docLinks` may name the author's other private drafts.
  const body = await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", doc.id))
    .first();
  await rebuildDocLinks(
    ctx,
    access,
    doc,
    body === null ? EMPTY_CONTENT : (JSON.parse(body.contentJson) as unknown),
    { hidePrivateTargets: true },
  );
  if (body !== null) {
    await recordDocRevision(
      ctx,
      access,
      { id: doc.id, otEpoch },
      {
        rev: 1,
        contentJson: body.contentJson,
        source: "publish",
      },
    );
  }
  return { rev, otEpoch };
}

// See docs/features/docs-bank.md, "Undo publish".
export async function getPublishUndo(
  ctx: PublishUndoCtx,
  access: Access,
  input: { docId: string },
): Promise<{ until: number } | null> {
  requireMemberActor(access);
  const doc = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", input.docId))
    .first();
  if (doc === null || doc.workspaceId !== access.workspaceId) return null;
  if (doc.archivedAt !== undefined || !scopeWritable(access, doc)) return null;
  const undo = await ctx.sys.publishUndo(doc.id);
  return undo === null ? null : { until: undo.expiresAt };
}

// See docs/features/docs-bank.md, "Undo publish".
export async function undoPublish(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; docId: string },
  hooks: { endLiveSession?: () => Promise<void> } = {},
): Promise<{ rev: number; otEpoch: number }> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  const toScope = scopeKey.user(access.member.id);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "enter",
    rootKind: "doc",
    rootId: doc.id,
    scopeKey: toScope,
  });
  if (replay !== null) {
    const stored = (replay.patch as { otEpoch?: number } | undefined)?.otEpoch;
    return { rev: replay.rootRev ?? doc.rev, otEpoch: stored ?? doc.otEpoch };
  }
  requireLogicalId(input.operationId, "operationId");
  requireDocWrite(access, doc);
  const undo = doc.archivedAt === undefined ? await ctx.sys.publishUndo(doc.id) : null;
  if (undo === null) {
    throw appError("CONFLICT", "This publish can no longer be undone.", {
      reason: "UNDO_UNAVAILABLE",
    });
  }
  await requireNothingUnpublished(ctx, access, doc.id);

  if (doc.otSession !== undefined) await hooks.endLiveSession?.();
  const body = await storedBody(ctx, doc.id);
  await ctx.sys.unparkDraftEra(undo);

  const folder =
    undo.draftFolderId === undefined
      ? null
      : await ctx.db
          .query("docFolders")
          .withIndex("by_logical_id", (q) => q.eq("id", undo.draftFolderId!))
          .first();
  const folderId =
    folder !== null && folder.scopeKey === toScope && folder.archivedAt === undefined
      ? folder.id
      : undefined;
  const otEpoch = doc.otEpoch + 1;
  const sourceTeamId = doc.scopeKey.startsWith("team:")
    ? doc.scopeKey.slice("team:".length)
    : undefined;
  const { rev } = await moveDocScope(
    ctx,
    access,
    doc,
    toScope,
    {
      set: {
        otEpoch,
        ...(folderId === undefined ? {} : { folderId }),
        ...(undo.draftPublishedAt === undefined ? {} : { publishedAt: undo.draftPublishedAt }),
      },
      cleared: [
        ...(folderId === undefined && doc.folderId !== undefined ? ["folderId"] : []),
        ...(undo.draftPublishedAt === undefined ? ["publishedAt"] : []),
        ...(doc.editMode === undefined ? [] : ["editMode"]),
        ...(doc.otSession === undefined ? [] : ["otSession"]),
      ],
      ...(body === null ? {} : { bodyRev: body.rev + undo.draftBodyRev }),
    },
    operationMeta(access, input.operationId),
  );
  await rebuildDocLinks(
    ctx,
    access,
    doc,
    body === null ? EMPTY_CONTENT : (JSON.parse(body.contentJson) as unknown),
  );
  await ctx.sys.revokeDocGrants(doc.id);
  await ctx.sys.clearUnreadableSpecDocLinks(doc.id, {
    reason: "moved",
    ...(sourceTeamId === undefined ? {} : { sourceTeamId }),
  });
  return { rev, otEpoch };
}

export async function getDoc(
  ctx: ReadCtx,
  access: Access,
  input: { docId: string },
): Promise<DocView | null> {
  const row = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", input.docId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) return null;
  return await toDocView(ctx, access, row);
}

const MAX_LISTED_DOCS = 1000;

/** Docs of one scope the caller can read, newest number last; `folderId: null` lists the scope root. */
export async function listDocs(
  ctx: ReadCtx,
  access: Access,
  input: { scopeKey: string; folderId?: string | null; includeArchived?: boolean },
): Promise<DocView[]> {
  const scope = await requireDocScope(ctx, access, input.scopeKey);
  if (!canRead(access, scope)) throw appError("FORBIDDEN", "No read access to this scope");
  const docs = () => ctx.db.query("docs");
  const folderId = input.folderId ?? undefined;
  // Without `includeArchived` the index leaves archived rows out, so they take none of the cap.
  const query =
    input.includeArchived === true
      ? input.folderId === undefined
        ? docs().withIndex("by_ws_scope", (q) =>
            q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope),
          )
        : docs().withIndex("by_ws_scope_folder", (q) =>
            q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope).eq("folderId", folderId),
          )
      : input.folderId === undefined
        ? docs().withIndex("by_ws_scope_archived_number", (q) =>
            q
              .eq("workspaceId", access.workspaceId)
              .eq("scopeKey", scope)
              .eq("archivedAt", undefined),
          )
        : docs().withIndex("by_ws_scope_folder_archived_number", (q) =>
            q
              .eq("workspaceId", access.workspaceId)
              .eq("scopeKey", scope)
              .eq("folderId", folderId)
              .eq("archivedAt", undefined),
          );
  const rows = await query.take(MAX_LISTED_DOCS);
  return await Promise.all(
    rows.sort((a, b) => a.number - b.number).map((row) => toDocView(ctx, access, row)),
  );
}

const PAGE_SIZE = 50;

export type PageResult<T> = { page: T[]; isDone: boolean; continueCursor: string };

/** The docs whose body links to `targetId` (a doc or an issue), 50 per page; unreadable docs are hidden. */
export async function listBacklinks(
  ctx: ReadCtx,
  access: Access,
  input: { targetId: string; cursor?: string | null },
): Promise<
  PageResult<{ docId: string; docKey: string; title: string; targetKey: string; label?: string }>
> {
  // The target must be readable: a link row's `targetId` outlives the reader's right to see it.
  const targetDoc = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", input.targetId))
    .first();
  const target =
    targetDoc ??
    (await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", input.targetId))
      .first());
  if (target === null || target.workspaceId !== access.workspaceId) {
    return { page: [], isDone: true, continueCursor: "" };
  }
  const result = await ctx.db
    .query("docLinks")
    .withIndex("by_ws_target", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("targetId", input.targetId),
    )
    .paginate({ numItems: PAGE_SIZE, cursor: input.cursor ?? null });
  const page: Array<{
    docId: string;
    docKey: string;
    title: string;
    targetKey: string;
    label?: string;
  }> = [];
  for (const link of result.page) {
    const source = await ctx.db
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", link.rootId))
      .first();
    if (source === null || source.archivedAt !== undefined) continue;
    page.push({
      docId: source.id,
      docKey: docKey(source.number),
      title: source.title,
      targetKey: link.targetKey,
      ...(link.label === undefined ? {} : { label: link.label }),
    });
  }
  return { page, isDone: result.isDone, continueCursor: result.continueCursor };
}

export type RevisionView = Omit<Doc<"docRevisions">, "_id" | "_creationTime">;

/** Revision metadata of a doc, newest first, 50 per page: no payloads. */
export async function listDocRevisions(
  ctx: ReadCtx,
  access: Access,
  input: { docId: string; cursor?: string | null },
): Promise<PageResult<RevisionView>> {
  const doc = await loadDoc(ctx, access, input.docId);
  const result = await ctx.db
    .query("docRevisions")
    .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", doc.id))
    .order("desc")
    .paginate({ numItems: PAGE_SIZE, cursor: input.cursor ?? null });
  return {
    page: result.page.map(({ _id, _creationTime, ...rest }) => rest),
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}

export async function getDocRevision(
  ctx: ReadCtx,
  access: Access,
  input: { docId: string; revisionId: string },
): Promise<{ revision: RevisionView; content: unknown }> {
  const doc = await loadDoc(ctx, access, input.docId);
  const revision = await ctx.db
    .query("docRevisions")
    .withIndex("by_logical_id", (q) => q.eq("id", input.revisionId))
    .first();
  if (revision === null || revision.rootId !== doc.id) {
    throw appError("NOT_FOUND", "Revision not found");
  }
  const payload = await ctx.db
    .query("docRevisionBodies")
    .withIndex("by_revision", (q) => q.eq("revisionId", revision.id))
    .first();
  if (payload === null) throw appError("NOT_FOUND", "Revision not found");
  const { _id, _creationTime, ...meta } = revision;
  return { revision: meta, content: JSON.parse(payload.contentJson) as unknown };
}

const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

export async function getDocBodyAt(
  ctx: ReadCtx,
  access: Access,
  input: { docId: string; bodyRev: number },
): Promise<{ rev: number; content: unknown } | null> {
  if (!Number.isInteger(input.bodyRev) || input.bodyRev < 0) return null;
  const doc = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", input.docId))
    .first();
  if (doc === null || doc.workspaceId !== access.workspaceId) return null;
  const body = await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", doc.id))
    .first();
  if (body !== null && body.rev === input.bodyRev) {
    return { rev: body.rev, content: JSON.parse(body.contentJson) as unknown };
  }
  // Revision 0 is the empty doc only while no body has been written yet; once a body exists we
  // never guess whether an unknown-base draft started before the first save.
  if (input.bodyRev === 0) {
    return body === null ? { rev: 0, content: EMPTY_DOC } : null;
  }
  const revision = await ctx.db
    .query("docRevisions")
    .withIndex("by_root_body_rev", (q) => q.eq("rootId", doc.id).eq("bodyRev", input.bodyRev))
    .first();
  if (revision === null) return null;
  const payload = await ctx.db
    .query("docRevisionBodies")
    .withIndex("by_revision", (q) => q.eq("revisionId", revision.id))
    .first();
  if (payload === null) return null;
  return { rev: input.bodyRev, content: JSON.parse(payload.contentJson) as unknown };
}
