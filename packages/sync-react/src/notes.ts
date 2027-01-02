// Quick Notes as hooks (Layer 1): the member's own notes from the replica, their title, excerpt and
// cached body search, a body that opens online and offline, and the writes. A note is private to its owner and
// lives in the `user:<memberId>` scope, so nothing here takes a scope from the UI.
//
// The body follows the doc rule (Layer 7.3): the replica holds the note row (a pointer with a
// title and an excerpt), the body is fetched, and what is typed offline is a draft next to the
// replica that the reconnect merge publishes (`offline-note-merge.ts`). A note never opened online
// on this device has no body offline: that is the stated cross-device limit, not a bug.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import {
  BODY_LIMIT_BYTES,
  BODY_WARN_RATIO,
  blocksOfDoc,
  bodySize,
  type BodySize,
} from "@rumik/domain/docs";
import type { LocalRow, OfflineNoteDraft } from "@rumik/domain/repositories";
import { blocksToMarkdown } from "@rumik/markdown";
import { useReplicaRows, useReplicaScopes, useReplicaSnapshot, useSyncEngine } from "./hooks";
import { OFFLINE_NOTE_DRAFTS_TABLE } from "./replica-reader";
import { cacheNoteBody } from "./note-body-cache";
import { useOfflineNoteDraft } from "./offline-note-merge";

export type NoteMode = "quick" | "meeting";

export type NoteRow = {
  id: string;
  scopeKey: string;
  title: string;
  mode: NoteMode;
  tags: string[];
  /** A plain-text preview of the body, kept by the server on each body save. */
  excerpt?: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
};

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown): number => (typeof value === "number" ? value : 0);

export function noteRowOf(row: LocalRow): NoteRow {
  const { data } = row;
  const excerpt =
    typeof data.excerpt === "string" && data.excerpt !== "" ? data.excerpt : undefined;
  return {
    id: row.id,
    scopeKey: row.scopeKey,
    title: str(data.title),
    mode: data.mode === "meeting" ? "meeting" : "quick",
    tags: Array.isArray(data.tags) ? data.tags.filter((tag) => typeof tag === "string") : [],
    ...(excerpt === undefined ? {} : { excerpt }),
    createdAt: num(data.createdAt),
    updatedAt: num(data.updatedAt),
    ...(typeof data.archivedAt === "number" ? { archivedAt: data.archivedAt } : {}),
  };
}

/** The member's live notes, newest edit first. `undefined` until the replica was read. */
export function useNotes(): NoteRow[] | undefined {
  const rows = useReplicaRows("notes");
  return useMemo(
    () =>
      rows === undefined
        ? undefined
        : rows
            .map(noteRowOf)
            .filter((note) => note.archivedAt === undefined)
            .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1)),
    [rows],
  );
}

/** Title, excerpt and cached body search over `note_search` (FTS5 on the replica; every word is a prefix). */
export function useNoteSearch(text: string): { hits: NoteRow[] | undefined; loading: boolean } {
  const query = text.trim();
  const found = useReplicaSnapshot(
    `notesearch|${query}`,
    async (store) => {
      if (query === "") return [];
      try {
        return (await store.searchNotes(query)).map(noteRowOf);
      } catch {
        return null;
      }
    },
    ["notes", "bodies"],
  );
  const [answered, setAnswered] = useState<{ query: string; hits: NoteRow[] }>();
  let next = answered;
  if (query === "" || (found === null && answered?.query !== query)) next = undefined;
  else if (found && (answered?.query !== query || answered.hits !== found)) {
    next = { query, hits: found };
  }
  if (next !== answered) setAnswered(next);
  return { hits: next?.hits, loading: query !== "" && found === undefined };
}

/** The hard cap of one note body (`MAX_BODY_BYTES` on the server), counted on its JSON text. */
export const NOTE_BODY_LIMIT_BYTES = BODY_LIMIT_BYTES;
/** From this share of the cap the UI warns and asks the member to split the note. */
export const NOTE_BODY_WARN_RATIO = BODY_WARN_RATIO;

export type NoteBodySize = BodySize;

/** The size signal of a note body, measured like the server does. Pure: it never trims anything. */
export const noteBodySize: (content: unknown) => NoteBodySize = bodySize;

/** The live half of a note: what the app's Convex client answers (`notes:getNoteBody`, `notes:saveNoteBody`). */
export type NoteServer = {
  /** True while the socket is up: a mutation sent on a closed one would fire on reconnect, racing the outbox. */
  isConnected(): boolean;
  getNoteBody(noteId: string): Promise<{ rev: number; headRev?: number; content: unknown } | null>;
  saveNoteBody(args: {
    noteId: string;
    baseRev: number;
    content: unknown;
    operationId: string;
  }): Promise<{ rev: number }>;
};

const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

export type NoteBodyState =
  | { status: "loading" }
  /** Offline, and this device never fetched the body online: it is neither readable nor editable yet. */
  | { status: "unavailable" }
  | ({
      status: "ready";
      /** Where `content` comes from: the member's offline draft, the server, or the stored copy. */
      source: "draft" | "server" | "cache" | "new";
      content: unknown;
      /** The revision a save of `content` is measured from (the draft's, when there is one). */
      baseRev: number;
      /** The body at `baseRev`: the merge base the offline draft pins on its first save. */
      baseContent: unknown;
      hasDraft: boolean;
    } & NoteBodySize);

/**
 * The body of one note. Online it is fetched from the server and kept in the replica (`bodies`,
 * purged with the scope); offline it is the member's draft, else the stored copy, else
 * `unavailable`. A note created offline and never synced is `new` and empty.
 */
export function useNoteBody(
  noteId: string,
  server: Pick<NoteServer, "getNoteBody">,
  online: boolean,
): NoteBodyState {
  const { store, reader } = useSyncEngine();
  const draft = useOfflineNoteDraft(noteId);
  const hasDraft = draft !== null && draft !== undefined;
  // The app may pass a new object on every render; the effect must not restart for that.
  const serverRef = useRef(server);
  serverRef.current = server;
  const [loaded, setLoaded] = useState<{
    noteId: string;
    /** Whether a draft existed when this was loaded: the load is redone once the draft is gone. */
    forDraft: boolean;
    value:
      | { kind: "server"; rev: number; content: unknown }
      | { kind: "cache"; rev: number; content: unknown }
      | { kind: "new" }
      | { kind: "none" };
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let row: Awaited<ReturnType<typeof store.getRow>> = null;
      let pendingCreate = false;
      try {
        row = await store.getRow("notes", noteId);
        pendingCreate = (await store.listOutbox()).some(
          (item) => item.fn === "notes:createNote" && item.args.noteId === noteId,
        );
      } catch {
        // An unreadable replica falls through to the stored copy, then to `unavailable`.
      }
      if (cancelled) return;
      if (online && !pendingCreate) {
        try {
          const body = await serverRef.current.getNoteBody(noteId);
          if (cancelled) return;
          if (body === null) {
            setLoaded({ noteId, forDraft: hasDraft, value: { kind: "new" } });
            return;
          }
          if (row !== null) {
            // A failed cache write must not discard the body the server just confirmed.
            await cacheNoteBody(store, reader, {
              noteId,
              rev: body.rev,
              headRev: body.headRev ?? 0,
              content: body.content,
            }).catch(() => undefined);
          }
          if (!cancelled)
            setLoaded({
              noteId,
              forDraft: hasDraft,
              value: { kind: "server", rev: body.rev, content: body.content },
            });
          return;
        } catch {
          // Reached the end of the connection: fall through to the stored copy.
        }
      }
      if (pendingCreate) {
        setLoaded({ noteId, forDraft: hasDraft, value: { kind: "new" } });
        return;
      }
      const cached = await store.getRow("bodies", noteId).catch(() => null);
      if (cancelled) return;
      setLoaded({
        noteId,
        forDraft: hasDraft,
        value:
          cached === null
            ? { kind: "none" }
            : { kind: "cache", rev: cached.rev, content: cached.data.content },
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [store, reader, noteId, online, hasDraft]);

  return useMemo<NoteBodyState>(() => {
    if (draft === undefined) return { status: "loading" };
    if (draft !== null) {
      return {
        status: "ready",
        source: "draft",
        content: draft.draftContent,
        baseRev: draft.baseBodyRev,
        baseContent: draft.baseContent,
        hasDraft: true,
        ...noteBodySize(draft.draftContent),
      };
    }
    // A load made while a draft existed predates the merge that removed it: read it again.
    if (loaded === null || loaded.noteId !== noteId || loaded.forDraft !== hasDraft) {
      return { status: "loading" };
    }
    const { value } = loaded;
    if (value.kind === "none") return { status: "unavailable" };
    const content = value.kind === "new" ? EMPTY_DOC : value.content;
    return {
      status: "ready",
      source: value.kind,
      content,
      baseRev: value.kind === "new" ? 0 : value.rev,
      baseContent: content,
      hasDraft: false,
      ...noteBodySize(content),
    };
  }, [draft, loaded, noteId, hasDraft]);
}

/** A refusal with its own reason, shown to the member as is. */
export class NoteActionError extends Error {}

export type CreateNoteInput = {
  title?: string;
  mode?: NoteMode;
  tags?: string[];
  /** The first text of the note (a ProseMirror `doc`), kept as its offline draft. */
  content?: unknown;
};

export type SaveNoteBodyInput = {
  noteId: string;
  content: unknown;
  /** The revision `content` was edited from, and the body at it (from {@link NoteBodyState}). */
  baseRev: number;
  baseContent: unknown;
};

export type SaveNoteBodyResult =
  | { mode: "saved"; rev: number }
  /** Kept as the offline draft; the reconnect merge publishes it. `reason` says why it was not sent. */
  | ({ mode: "draft"; reason: "offline" | "pending" | "refused" } & NoteBodySize);

export type NoteActions = {
  /** Works offline: mints the ids, writes the row and queues `notes:createNote`. */
  createNote(input?: CreateNoteInput): Promise<{ noteId: string; operationId: string }>;
  /** Online, with no draft and no queued create: saved over `baseRev`. Otherwise (or on any refusal) kept as the draft. */
  saveNoteBody(input: SaveNoteBodyInput): Promise<SaveNoteBodyResult>;
  updateNote(
    noteId: string,
    patch: { title?: string; tags?: string[]; mode?: NoteMode },
  ): Promise<void>;
  archiveNote(noteId: string): Promise<void>;
};

export function useNoteActions(
  /** Rides on every queued mutation: each guarded Convex function takes it. */
  workspaceId: string,
  server: Pick<NoteServer, "isConnected" | "saveNoteBody">,
  now: () => number = Date.now,
): NoteActions {
  const { engine, store, reader } = useSyncEngine();
  const scopes = useReplicaScopes();
  const userScope = scopes?.warm.find((scope) => scope.startsWith("user:")) ?? null;

  const createNote = useCallback(
    async (input: CreateNoteInput = {}) => {
      if (userScope === null) throw new NoteActionError("Notes are not ready yet.");
      const noteId = newLogicalId();
      const operationId = newLogicalId();
      const at = now();
      const title = input.title ?? "";
      const mode = input.mode ?? "quick";
      const tags = input.tags ?? [];
      await engine.write({
        fn: "notes:createNote",
        args: { workspaceId, noteId, title, mode, tags },
        scopeKey: userScope,
        operationId,
        optimistic: {
          table: "notes",
          id: noteId,
          scopeKey: userScope,
          rev: 0,
          data: {
            id: noteId,
            scopeKey: userScope,
            rev: 0,
            title,
            mode,
            tags,
            createdAt: at,
            updatedAt: at,
          },
        },
      });
      if (input.content !== undefined && blocksOfDoc(input.content).length > 0) {
        await store.putOfflineNoteDraft({
          noteId,
          scopeKey: userScope,
          baseBodyRev: 0,
          baseContent: "",
          draftContent: input.content,
          updatedAt: at,
        });
        reader.touch([OFFLINE_NOTE_DRAFTS_TABLE]);
      }
      return { noteId, operationId };
    },
    [engine, store, reader, workspaceId, userScope, now],
  );

  const saveNoteBody = useCallback(
    async (input: SaveNoteBodyInput): Promise<SaveNoteBodyResult> => {
      const size = noteBodySize(input.content);
      const row = await store.getRow("notes", input.noteId);
      const scopeKey = row?.scopeKey ?? userScope;
      if (scopeKey === null) throw new NoteActionError("Notes are not ready yet.");
      const existing = await store.getOfflineNoteDraft(input.noteId);
      const pendingCreate = (await store.listOutbox()).some(
        (item) => item.fn === "notes:createNote" && item.args.noteId === input.noteId,
      );
      const keep = async (
        reason: "offline" | "pending" | "refused",
      ): Promise<SaveNoteBodyResult> => {
        // The first put of a note fixes its base; this one only replaces the text.
        await store.putOfflineNoteDraft({
          noteId: input.noteId,
          scopeKey,
          baseBodyRev: existing?.baseBodyRev ?? input.baseRev,
          baseContent: existing?.baseContent ?? input.baseContent,
          draftContent: input.content,
          updatedAt: now(),
        });
        reader.touch([OFFLINE_NOTE_DRAFTS_TABLE]);
        return { mode: "draft", reason, ...size };
      };
      // A draft or a queued create means the server has not seen the earlier text: the reconnect
      // merge, not a direct save, keeps the order.
      if (existing !== null || pendingCreate) return keep("pending");
      if (!server.isConnected()) return keep("offline");
      // Never trimmed: past the cap the server would refuse, so the whole text stays as a draft.
      if (size.overLimit) return keep("refused");
      try {
        const saved = await server.saveNoteBody({
          noteId: input.noteId,
          baseRev: input.baseRev,
          content: input.content,
          operationId: newLogicalId(),
        });
        // Offline reopen shows what was just saved, not the revision this device last fetched.
        await cacheNoteBody(store, reader, {
          noteId: input.noteId,
          rev: saved.rev,
          content: input.content,
        }).catch(() => undefined);
        return { mode: "saved", rev: saved.rev };
      } catch {
        return keep("refused");
      }
    },
    [store, reader, server, userScope, now],
  );

  const updateNote = useCallback(
    async (noteId: string, patch: { title?: string; tags?: string[]; mode?: NoteMode }) => {
      const row = await store.getRow("notes", noteId);
      if (row === null) throw new NoteActionError("Note not found.");
      await engine.write({
        fn: "notes:updateNote",
        args: { workspaceId, noteId, patch },
        scopeKey: row.scopeKey,
        optimistic: { ...row, data: { ...row.data, ...patch, updatedAt: now() } },
      });
    },
    [engine, store, workspaceId, now],
  );

  const archiveNote = useCallback(
    async (noteId: string) => {
      const row = await store.getRow("notes", noteId);
      if (row === null) throw new NoteActionError("Note not found.");
      const at = now();
      await engine.write({
        fn: "notes:archiveNote",
        args: { workspaceId, noteId },
        scopeKey: row.scopeKey,
        optimistic: { ...row, data: { ...row.data, archivedAt: at, updatedAt: at } },
      });
    },
    [engine, store, workspaceId, now],
  );

  return useMemo(
    () => ({ createNote, saveNoteBody, updateNote, archiveNote }),
    [createNote, saveNoteBody, updateNote, archiveNote],
  );
}

/** A note draft as a file, for the export-before-purge warning: Markdown of its text. */
export function noteDraftExport(draft: OfflineNoteDraft): {
  filename: string;
  mime: string;
  text: string;
} {
  return {
    filename: `${draft.noteId}.md`,
    mime: "text/markdown",
    text: blocksToMarkdown(blocksOfDoc(draft.draftContent)),
  };
}
