import { scopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { MAX_DOC_TITLE, validateDocTags } from "../lib/docNames";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { noteExcerpt } from "../lib/noteExcerpt";
import { rateLimit } from "../lib/rateLimits";
import { requireMemberActor } from "./access";
import { serializeContent } from "./children";
import { findReplay, requireLogicalId, stripSystem, type ReadCtx, type WriteCtx } from "./shared";

type Note = Doc<"notes">;
export type NoteView = Omit<Note, "_id" | "_creationTime">;
export type NoteMode = Note["mode"];

/** The body of a note as `getNoteBody` serves it (the shape of `BodyView`; a note body has no root scope of its own). */
export type NoteBodyView = {
  id: string;
  noteId: string;
  scopeKey: string;
  rev: number;
  headRev: number;
  schemaVersion: 1;
  content: unknown;
};

export type NotePatch = { title?: string; tags?: string[]; mode?: NoteMode };

/** A list is capped so a very old note book cannot make one query unbounded. */
const MAX_LISTED_NOTES = 500;

const MODES: readonly string[] = ["quick", "meeting"];

function requireMode(value: string): NoteMode {
  if (!MODES.includes(value)) {
    throw appError("VALIDATION", "mode must be quick or meeting", { field: "mode" });
  }
  return value as NoteMode;
}

/** Trimmed, 0 to 200 characters: an empty title is allowed, the UI falls back to a timestamp. */
function validateNoteTitle(value: string): string {
  const title = value.trim();
  if (title.length > MAX_DOC_TITLE) {
    throw appError("VALIDATION", `title must be at most ${MAX_DOC_TITLE} characters`, {
      field: "title",
    });
  }
  return title;
}

/** The caller's note, else `NOT_FOUND`: the policy db hides a note of another member, admin or not. */
async function loadNote(ctx: ReadCtx, access: Access, noteId: string): Promise<Note> {
  const row = await ctx.db
    .query("notes")
    .withIndex("by_logical_id", (q) => q.eq("id", noteId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Note not found");
  }
  return row;
}

export async function createNote(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    noteId: string;
    title: string;
    mode: string;
    tags?: string[];
  },
): Promise<{ noteId: string; rev: number }> {
  requireMemberActor(access);
  // The scope is the caller's own, never a client value.
  const scope = scopeKey.user(access.member.id);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "note",
    rootId: input.noteId,
    scopeKey: scope,
  });
  if (replay !== null) return { noteId: input.noteId, rev: replay.rootRev ?? 1 };
  requireLogicalId(input.operationId, "operationId");
  requireLogicalId(input.noteId, "noteId");
  const title = validateNoteTitle(input.title);
  const mode = requireMode(input.mode);
  const tags = validateDocTags(input.tags ?? []);
  // The raw db: the policy db hides another member's note, whose id would then look free.
  if (await ctx.sys.noteIdUsed(input.noteId)) {
    throw appError("CONFLICT", "noteId is already used", { field: "noteId" });
  }

  const now = Date.now();
  const row = {
    id: input.noteId,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    title,
    mode,
    tags,
  };
  await ctx.db.insert("notes", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: scope,
    rootKind: "note",
    rootId: row.id,
    rootRev: 1,
    entityKind: "note",
    entityId: row.id,
    patch: row,
  });
  return { noteId: row.id, rev: 1 };
}

export async function updateNote(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; noteId: string; patch: NotePatch },
): Promise<{ rev: number }> {
  requireMemberActor(access);
  const note = await loadNote(ctx, access, input.noteId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "note",
    rootId: note.id,
  });
  if (replay !== null) return { rev: replay.rootRev ?? note.rev };
  requireLogicalId(input.operationId, "operationId");
  if (note.archivedAt !== undefined) throw appError("CONFLICT", "The note is archived");
  const patch = input.patch;
  if (Object.keys(patch).length === 0) {
    throw appError("VALIDATION", "patch must change at least one field", { field: "patch" });
  }

  const set: Partial<Pick<Note, "title" | "tags" | "mode">> = {};
  if (patch.title !== undefined) {
    const title = validateNoteTitle(patch.title);
    if (title !== note.title) set.title = title;
  }
  if (patch.tags !== undefined) {
    const tags = validateDocTags(patch.tags);
    if (JSON.stringify(tags) !== JSON.stringify(note.tags)) set.tags = tags;
  }
  if (patch.mode !== undefined) {
    const mode = requireMode(patch.mode);
    if (mode !== note.mode) set.mode = mode;
  }
  if (Object.keys(set).length === 0) return { rev: note.rev };

  const rev = note.rev + 1;
  const updatedAt = Date.now();
  await ctx.db.patch(note._id, { ...set, rev, updatedAt });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: note.scopeKey as `user:${string}`,
    rootKind: "note",
    rootId: note.id,
    rootRev: rev,
    entityKind: "note",
    entityId: note.id,
    patch: { ...set, updatedAt },
  });
  return { rev };
}

export async function archiveNote(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; noteId: string },
): Promise<null> {
  requireMemberActor(access);
  const note = await loadNote(ctx, access, input.noteId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "note",
    rootId: note.id,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  if (note.archivedAt !== undefined) return null;

  const now = Date.now();
  const rev = note.rev + 1;
  await ctx.db.patch(note._id, { archivedAt: now, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "archive",
    scopeKey: note.scopeKey as `user:${string}`,
    rootKind: "note",
    rootId: note.id,
    rootRev: rev,
    entityKind: "note",
    entityId: note.id,
    patch: { archivedAt: now, updatedAt: now },
  });
  return null;
}

/** The caller's live notes, most recently changed first. */
export async function listNotes(ctx: ReadCtx, access: Access): Promise<NoteView[]> {
  requireMemberActor(access);
  const scope = scopeKey.user(access.member.id);
  const notes = () => ctx.db.query("notes");
  const newest = await notes()
    .withIndex("by_ws_scope_archived_updated", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope).eq("archivedAt", undefined),
    )
    .order("desc")
    .take(MAX_LISTED_NOTES);
  let rows = newest;
  if (newest.length === MAX_LISTED_NOTES) {
    // The index breaks an `updatedAt` tie by creation time, the list by id: at the cap, read the
    // whole tie so the same notes make the cut.
    const oldest = newest[newest.length - 1]!.updatedAt;
    const tied = await notes()
      .withIndex("by_ws_scope_archived_updated", (q) =>
        q
          .eq("workspaceId", access.workspaceId)
          .eq("scopeKey", scope)
          .eq("archivedAt", undefined)
          .eq("updatedAt", oldest),
      )
      .collect();
    rows = [...newest.filter((row) => row.updatedAt > oldest), ...tied];
  }
  return rows
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1))
    .slice(0, MAX_LISTED_NOTES)
    .map(stripSystem);
}

export async function getNote(
  ctx: ReadCtx,
  access: Access,
  input: { noteId: string },
): Promise<NoteView> {
  requireMemberActor(access);
  return stripSystem(await loadNote(ctx, access, input.noteId));
}

async function bodyOf(ctx: ReadCtx, access: Access, noteId: string) {
  return await ctx.db
    .query("noteBodies")
    .withIndex("by_note", (q) => q.eq("workspaceId", access.workspaceId).eq("noteId", noteId))
    .first();
}

/** The body, or `null` for a note with none yet or one the caller cannot read (like `getBody`). */
export async function getNoteBody(
  ctx: ReadCtx,
  access: Access,
  input: { noteId: string },
): Promise<NoteBodyView | null> {
  requireMemberActor(access);
  const note = await ctx.db
    .query("notes")
    .withIndex("by_logical_id", (q) => q.eq("id", input.noteId))
    .first();
  if (note === null || note.workspaceId !== access.workspaceId) return null;
  const body = await bodyOf(ctx, access, note.id);
  if (body === null) return null;
  return {
    id: body.id,
    noteId: body.noteId,
    scopeKey: body.scopeKey,
    rev: body.rev,
    headRev: body.headRev,
    schemaVersion: 1,
    content: JSON.parse(body.contentJson) as unknown,
  };
}

/**
 * Writes one new revision of a note's body (`rev` = stored + 1, so the first save from `baseRev` 0
 * is rev 1). Like `saveBody` it is checked, rate limited and idempotent by `operationId`, and the
 * feed gets only a `pointer` operation (no text). The note row is bumped and its excerpt
 * refreshed in the same mutation, with an `update` operation for the replica's sidebar. A note
 * body is database text and reserves no `workspaceStorage`.
 */
export async function saveNoteBody(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; noteId: string; baseRev: number; content: unknown },
): Promise<{ rev: number }> {
  requireMemberActor(access);
  const note = await loadNote(ctx, access, input.noteId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "pointer",
    rootKind: "note",
    rootId: note.id,
  });
  if (replay !== null) {
    const mine = replay.actor.kind === access.actor.kind && replay.actor.id === access.actor.id;
    if (!mine || replay.entityKind !== "body") {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    const stored = await bodyOf(ctx, access, note.id);
    if (stored === null) throw appError("NOT_FOUND", "Note not found");
    // The first call's revision is not stored, so a replay answers only while that save is still the
    // head. Once the body moved on, `stored.rev` would name another device's text: a stale client
    // would take it as its own base and overwrite that text, so the replay is a conflict instead.
    if (stored.headRev !== replay.seq) {
      throw appError("CONFLICT", "The note changed", { currentRev: stored.rev });
    }
    return { rev: stored.rev };
  }
  requireLogicalId(input.operationId, "operationId");
  if (note.archivedAt !== undefined) throw appError("CONFLICT", "The note is archived");
  const contentJson = serializeContent(input.content);
  if (!Number.isInteger(input.baseRev) || input.baseRev < 0) {
    throw appError("VALIDATION", "baseRev must be an integer of 0 or more", { field: "baseRev" });
  }
  const existing = await bodyOf(ctx, access, note.id);
  const currentRev = existing?.rev ?? 0;
  if (input.baseRev !== currentRev) {
    throw appError("CONFLICT", "The note changed", { currentRev });
  }

  const now = Date.now();
  // `rateLimits` is server only, so the bucket is written through `ctx.sys.db`.
  const limit = await rateLimit(ctx.sys, {
    name: "bodySaves",
    key: `${access.workspaceId}:${access.actor.id}`,
    throws: false,
  });
  if (!limit.ok) {
    throw appError("RATE_LIMITED", "Too many saves in a short time; try again later", {
      retryAfterMs: Math.max(0, (limit.retryAt ?? now) - now),
    });
  }

  const scope = note.scopeKey as `user:${string}`;
  const rev = currentRev + 1;
  const noteRev = note.rev + 1;
  const { seq } = await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "pointer",
    scopeKey: scope,
    rootKind: "note",
    rootId: note.id,
    rootRev: noteRev,
    entityKind: "body",
    entityId: note.id,
    patch: { child: "body" },
  });
  if (existing === null) {
    await ctx.db.insert("noteBodies", {
      id: note.id,
      workspaceId: access.workspaceId,
      scopeKey: note.scopeKey,
      noteId: note.id,
      rev,
      headRev: seq,
      contentJson,
      updatedAt: now,
    });
  } else {
    await ctx.db.patch(existing._id, { rev, headRev: seq, contentJson, updatedAt: now });
  }
  const excerpt = noteExcerpt(input.content);
  await ctx.db.patch(note._id, { rev: noteRev, updatedAt: now, excerpt });
  await ctx.sys.appendOperation({
    operationId: `${input.operationId}:note`,
    kind: "update",
    scopeKey: scope,
    rootKind: "note",
    rootId: note.id,
    rootRev: noteRev,
    entityKind: "note",
    entityId: note.id,
    patch: { excerpt, updatedAt: now },
  });
  return { rev };
}
