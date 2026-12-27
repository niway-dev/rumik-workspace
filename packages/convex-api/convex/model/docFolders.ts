import { parseScopeKey, ScopeKeyError, scopeKey, type ScopeKey } from "@rumik/domain/scope";
import { generateKeyBetween } from "fractional-indexing";
import type { Doc } from "../_generated/dataModel";
import { folderNameLower, MAX_FOLDER_DEPTH, validateFolderName } from "../lib/docNames";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canRead, canWrite, docFolderWritable } from "../lib/policy";
import { operationMeta } from "./issues";
import { findReplay, requireLogicalId, type ReadCtx, type WriteCtx } from "./shared";
import { loadTeam } from "./teams";
import { appendOperationWith } from "../lib/guard";

type Folder = Doc<"docFolders">;
export type FolderView = Omit<Folder, "_id" | "_creationTime">;

const toFolderView = ({ _id, _creationTime, ...rest }: Folder): FolderView => rest;

/**
 * A doc or folder scope the caller names: `ws`, a team that exists, or the caller's own `user:`
 * scope. Anything else is `VALIDATION` (a malformed key) or `FORBIDDEN` (someone else's drafts).
 */
export async function requireDocScope(
  ctx: ReadCtx,
  access: Access,
  value: string,
  field = "scopeKey",
): Promise<ScopeKey> {
  let parsed;
  try {
    parsed = parseScopeKey(value);
  } catch (error) {
    if (error instanceof ScopeKeyError) {
      throw appError("VALIDATION", "scopeKey is not a valid scope", { field });
    }
    throw error;
  }
  if (parsed.kind === "team") await loadTeam(ctx, access, parsed.teamId);
  if (parsed.kind === "user" && value !== scopeKey.user(access.member.id)) {
    throw appError("FORBIDDEN", "Not your drafts");
  }
  return value as ScopeKey;
}

export async function loadFolder(ctx: ReadCtx, access: Access, folderId: string): Promise<Folder> {
  const row = await ctx.db
    .query("docFolders")
    .withIndex("by_logical_id", (q) => q.eq("id", folderId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Folder not found");
  }
  return row;
}

/** The write rule for a folder's scope, before any read: `ws` is the admin's. */
function requireFolderWrite(access: Access, scope: string): void {
  if (scope === "ws") {
    if (access.actor.kind !== "member" || !access.isAdmin) {
      throw appError("FORBIDDEN", "Admin role required");
    }
    return;
  }
  if (!canWrite(access, scope)) throw appError("FORBIDDEN", "No write access to this scope");
}

/** Folders from `folderId` up to the scope root, nearest first; refuses a cycle. */
async function ancestorsOf(ctx: ReadCtx, access: Access, folder: Folder): Promise<Folder[]> {
  const chain: Folder[] = [];
  let current: Folder | null = folder;
  while (current?.parentFolderId !== undefined) {
    const parent: Folder = await loadFolder(ctx, access, current.parentFolderId);
    if (chain.some((row) => row.id === parent.id) || parent.id === folder.id) {
      throw appError("INTERNAL", "Folder cycle");
    }
    chain.push(parent);
    current = parent;
  }
  return chain;
}

/** Depth of a folder: 1 at the scope root. */
async function depthOf(ctx: ReadCtx, access: Access, folder: Folder): Promise<number> {
  return 1 + (await ancestorsOf(ctx, access, folder)).length;
}

async function siblingNamed(
  ctx: ReadCtx,
  access: Access,
  scope: string,
  parentFolderId: string | undefined,
  nameLower: string,
): Promise<Folder | null> {
  const rows = await ctx.db
    .query("docFolders")
    .withIndex("by_ws_scope_parent_name", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("scopeKey", scope)
        .eq("parentFolderId", parentFolderId)
        .eq("nameLower", nameLower),
    )
    .collect();
  return rows.find((row) => row.archivedAt === undefined) ?? null;
}

async function lastSortKey(
  ctx: ReadCtx,
  access: Access,
  scope: string,
  parentFolderId: string | undefined,
): Promise<string | null> {
  const rows = await ctx.db
    .query("docFolders")
    .withIndex("by_ws_scope_parent_name", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("scopeKey", scope)
        .eq("parentFolderId", parentFolderId),
    )
    .collect();
  const keys = rows.filter((row) => row.archivedAt === undefined).map((row) => row.sortKey);
  return keys.length === 0 ? null : keys.reduce((a, b) => (a > b ? a : b));
}

export async function createDocFolder(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    folderId: string;
    scopeKey: string;
    parentFolderId?: string;
    name: string;
  },
  /** With `otherName`, a taken name is not refused: the next one it gives is tried. */
  options: { otherName?: (attempt: number) => string } = {},
): Promise<{ folderId: string; rev: number }> {
  const scope = await requireDocScope(ctx, access, input.scopeKey);
  requireFolderWrite(access, scope);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "docFolder",
    rootId: input.folderId,
    scopeKey: scope,
  });
  if (replay !== null) return { folderId: input.folderId, rev: replay.rootRev ?? 1 };
  requireLogicalId(input.operationId, "operationId");
  requireLogicalId(input.folderId, "folderId");

  let name = validateFolderName(input.name);
  if (input.parentFolderId !== undefined) {
    const parent = await loadFolder(ctx, access, input.parentFolderId);
    if (parent.scopeKey !== scope || parent.archivedAt !== undefined) {
      throw appError("VALIDATION", "The parent folder is not in this scope", {
        field: "parentFolderId",
        reason: "folderScope",
      });
    }
    if ((await depthOf(ctx, access, parent)) >= MAX_FOLDER_DEPTH) {
      throw appError("VALIDATION", `Folders nest at most ${MAX_FOLDER_DEPTH} levels`, {
        field: "parentFolderId",
        reason: "folderDepth",
      });
    }
  }
  // The raw db: the policy db hides a folder of another scope, whose id would then look free.
  if (await ctx.sys.docIdUsed("docFolder", input.folderId)) {
    throw appError("CONFLICT", "folderId is already used", { field: "folderId" });
  }
  const taken = () => siblingNamed(ctx, access, scope, input.parentFolderId, folderNameLower(name));
  for (let attempt = 2; (await taken()) !== null; attempt += 1) {
    if (options.otherName === undefined) {
      throw appError("CONFLICT", "A folder with this name already exists here", {
        field: "name",
        reason: "folderName",
      });
    }
    name = validateFolderName(options.otherName(attempt));
  }

  const now = Date.now();
  const meta = operationMeta(access, input.operationId);
  const row = {
    id: input.folderId,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: meta.actor,
    ...(input.parentFolderId === undefined ? {} : { parentFolderId: input.parentFolderId }),
    name,
    nameLower: folderNameLower(name),
    sortKey: generateKeyBetween(await lastSortKey(ctx, access, scope, input.parentFolderId), null),
  };
  await ctx.db.insert("docFolders", row);
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "create",
    scopeKey: scope,
    rootKind: "docFolder",
    rootId: row.id,
    rootRev: 1,
    entityKind: "docFolder",
    entityId: row.id,
    patch: row,
  });
  return { folderId: row.id, rev: 1 };
}

/** Rename and/or move a folder within its scope. `parentFolderId: null` moves it to the scope root. */
export async function updateDocFolder(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    folderId: string;
    name?: string;
    parentFolderId?: string | null;
  },
): Promise<{ rev: number }> {
  const folder = await loadFolder(ctx, access, input.folderId);
  docFolderWritable(access, folder);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "docFolder",
    rootId: folder.id,
  });
  if (replay !== null) return { rev: replay.rootRev ?? folder.rev };
  requireLogicalId(input.operationId, "operationId");
  if (folder.archivedAt !== undefined) throw appError("CONFLICT", "The folder is archived");
  if (input.name === undefined && input.parentFolderId === undefined) {
    throw appError("VALIDATION", "Nothing to change", { field: "name" });
  }

  const name = input.name === undefined ? folder.name : validateFolderName(input.name);
  const parentFolderId =
    input.parentFolderId === undefined
      ? folder.parentFolderId
      : (input.parentFolderId ?? undefined);
  if (parentFolderId !== undefined && parentFolderId !== folder.parentFolderId) {
    const parent = await loadFolder(ctx, access, parentFolderId);
    if (parent.scopeKey !== folder.scopeKey || parent.archivedAt !== undefined) {
      throw appError("VALIDATION", "The parent folder is not in this scope", {
        field: "parentFolderId",
        reason: "folderScope",
      });
    }
    const chain = await ancestorsOf(ctx, access, parent);
    if (parent.id === folder.id || chain.some((row) => row.id === folder.id)) {
      throw appError("VALIDATION", "A folder cannot move into itself", {
        field: "parentFolderId",
        reason: "folderCycle",
      });
    }
    const height = await subtreeHeight(ctx, access, folder);
    if (1 + chain.length + 1 + height - 1 > MAX_FOLDER_DEPTH) {
      throw appError("VALIDATION", `Folders nest at most ${MAX_FOLDER_DEPTH} levels`, {
        field: "parentFolderId",
        reason: "folderDepth",
      });
    }
  }
  const nameLower = folderNameLower(name);
  const sameSpot = parentFolderId === folder.parentFolderId;
  if (!sameSpot || nameLower !== folder.nameLower || name !== folder.name) {
    const clash = await siblingNamed(ctx, access, folder.scopeKey, parentFolderId, nameLower);
    if (clash !== null && clash.id !== folder.id) {
      throw appError("CONFLICT", "A folder with this name already exists here", {
        field: "name",
        reason: "folderName",
      });
    }
  }

  const set: Record<string, unknown> = {};
  const opPatch: Record<string, unknown> = {};
  if (name !== folder.name) {
    set.name = name;
    set.nameLower = nameLower;
    opPatch.name = name;
    opPatch.nameLower = nameLower;
  }
  if (!sameSpot) {
    set.parentFolderId = parentFolderId;
    opPatch.parentFolderId = parentFolderId ?? null;
    const sortKey = generateKeyBetween(
      await lastSortKey(ctx, access, folder.scopeKey, parentFolderId),
      null,
    );
    set.sortKey = sortKey;
    opPatch.sortKey = sortKey;
  }
  if (Object.keys(set).length === 0) return { rev: folder.rev };

  const rev = folder.rev + 1;
  const now = Date.now();
  const meta = operationMeta(access, input.operationId);
  await ctx.db.patch(folder._id, { ...set, rev, updatedAt: now });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "update",
    scopeKey: folder.scopeKey as ScopeKey,
    rootKind: "docFolder",
    rootId: folder.id,
    rootRev: rev,
    entityKind: "docFolder",
    entityId: folder.id,
    patch: opPatch,
  });
  return { rev };
}

/** Levels in the subtree under and including `folder` (1 for a leaf folder). */
async function subtreeHeight(ctx: ReadCtx, access: Access, folder: Folder): Promise<number> {
  const rows = (
    await ctx.db
      .query("docFolders")
      .withIndex("by_ws_scope", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("scopeKey", folder.scopeKey),
      )
      .collect()
  ).filter((row) => row.archivedAt === undefined);
  const height = (id: string, guard: number): number => {
    if (guard > MAX_FOLDER_DEPTH + 1) return guard;
    const kids = rows.filter((row) => row.parentFolderId === id);
    return 1 + kids.reduce((max, kid) => Math.max(max, height(kid.id, guard + 1)), 0);
  };
  return height(folder.id, 1);
}

/** Archives an empty folder: one with no live subfolder and no live doc. */
export async function archiveDocFolder(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; folderId: string },
): Promise<null> {
  const folder = await loadFolder(ctx, access, input.folderId);
  docFolderWritable(access, folder);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "docFolder",
    rootId: folder.id,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (folder.archivedAt !== undefined) return null;

  for await (const child of ctx.db
    .query("docFolders")
    .withIndex("by_ws_scope_parent_name", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("scopeKey", folder.scopeKey)
        .eq("parentFolderId", folder.id),
    )) {
    if (child.archivedAt === undefined) {
      throw appError("CONFLICT", "The folder is not empty", { reason: "notEmpty" });
    }
  }
  for await (const doc of ctx.db
    .query("docs")
    .withIndex("by_ws_scope_folder", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("scopeKey", folder.scopeKey)
        .eq("folderId", folder.id),
    )) {
    if (doc.archivedAt === undefined) {
      throw appError("CONFLICT", "The folder is not empty", { reason: "notEmpty" });
    }
  }

  const now = Date.now();
  const rev = folder.rev + 1;
  const meta = operationMeta(access, input.operationId);
  await ctx.db.patch(folder._id, { archivedAt: now, rev, updatedAt: now });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "archive",
    scopeKey: folder.scopeKey as ScopeKey,
    rootKind: "docFolder",
    rootId: folder.id,
    rootRev: rev,
    entityKind: "docFolder",
    entityId: folder.id,
    patch: { archivedAt: now },
  });
  return null;
}

export async function listDocFolders(
  ctx: ReadCtx,
  access: Access,
  input: { scopeKey: string },
): Promise<FolderView[]> {
  const scope = await requireDocScope(ctx, access, input.scopeKey);
  if (!canRead(access, scope)) throw appError("FORBIDDEN", "No read access to this scope");
  const rows = await ctx.db
    .query("docFolders")
    .withIndex("by_ws_scope", (q) => q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope))
    .collect();
  return rows
    .filter((row) => row.archivedAt === undefined)
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
    .map(toFolderView);
}
