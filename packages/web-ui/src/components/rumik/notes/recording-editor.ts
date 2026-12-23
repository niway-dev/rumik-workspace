// What is done to a recording block from outside the keyboard: a session opens it, spoken lines
// land in it, its attributes change. None of these moves the writer's caret or takes the focus,
// and none is an undo step: undo must never take back what was heard.
import { newLogicalId } from "@rumik/domain/scope";
import {
  RECORDING_BLOCK_NAME,
  recordingAttrs,
  type RecordingBlockAttrs,
  type RecordingKind,
  type RecordingLine,
} from "@rumik/markdown";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Extension, type Editor } from "@tiptap/react";
import type { EditorView } from "@tiptap/pm/view";

/** A capture session as the block it writes into knows it. */
export type RecordingSessionTarget = {
  recordingId: string;
  kind: RecordingKind;
  title: string;
  /** Epoch ms this session started. */
  startedAt: number;
};

export type RecordingPatch = Partial<
  Pick<RecordingBlockAttrs, "title" | "durationMs" | "segments">
> & {
  /** One more interruption, added after the ones the block already holds. */
  appendPause?: RecordingBlockAttrs["pauses"][number];
};

const writable = (editor: Editor | null): editor is Editor =>
  editor !== null && !editor.isDestroyed && editor.isEditable;

function findRecording(
  doc: ProseMirrorNode,
  recordingId: string,
): { node: ProseMirrorNode; pos: number } | null {
  let found: { node: ProseMirrorNode; pos: number } | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name === RECORDING_BLOCK_NAME && node.attrs.recordingId === recordingId) {
      found = { node, pos };
    }
    return true;
  });
  return found;
}

const isEmptyParagraph = (node: ProseMirrorNode) =>
  node.type.name === "paragraph" && node.content.size === 0;

/**
 * Where a new block goes: at the boundary of the block the caret is in (before it when it is an
 * empty paragraph, so the caret stays below the new block), or at the end when the writer never
 * placed a caret.
 */
function insertionPoint(editor: Editor): number {
  const { doc, selection } = editor.state;
  const placed = editor.isFocused || selection.from > 1;
  const index = placed ? selection.$from.index(0) : doc.childCount - 1;
  const at = Math.min(index, doc.childCount - 1);
  let start = 0;
  for (let i = 0; i < at; i += 1) start += doc.child(i).nodeSize;
  const block = doc.child(at);
  return isEmptyParagraph(block) ? start : start + block.nodeSize;
}

export function insertRecordingBlock(
  editor: Editor | null,
  attrs: Partial<RecordingBlockAttrs>,
): boolean {
  if (!writable(editor)) return false;
  const type = editor.state.schema.nodes[RECORDING_BLOCK_NAME];
  if (type === undefined) return false;
  const node = type.create({ ...attrs, recordingId: attrs.recordingId || newLogicalId() });
  const tr = editor.state.tr.insert(insertionPoint(editor), node).setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  return true;
}

/**
 * The block of a session, made when the note has none. A session that continues a recording
 * counts one more segment and keeps its start, which ties the session's audio to the block.
 * Calling it again for the same session changes nothing.
 */
export function openRecordingSession(
  editor: Editor | null,
  session: RecordingSessionTarget,
): boolean {
  if (!writable(editor)) return false;
  const found = findRecording(editor.state.doc, session.recordingId);
  if (found === null) {
    return insertRecordingBlock(editor, {
      recordingId: session.recordingId,
      kind: session.kind,
      title: session.title,
      startedAt: session.startedAt,
    });
  }
  const attrs = recordingAttrs(found.node.attrs);
  if (attrs.startedAt === session.startedAt || attrs.resumedAt.includes(session.startedAt)) {
    return true;
  }
  const { tr } = editor.state;
  // A start is kept even with no lines or length: that session may have saved audio.
  if (attrs.startedAt !== null) {
    tr.setNodeAttribute(found.pos, "resumedAt", [...attrs.resumedAt, session.startedAt]);
    tr.setNodeAttribute(found.pos, "segments", attrs.segments + 1);
  } else {
    tr.setNodeAttribute(found.pos, "startedAt", session.startedAt);
    tr.setNodeAttribute(found.pos, "kind", session.kind);
  }
  editor.view.dispatch(tr.setMeta("addToHistory", false));
  return true;
}

/**
 * Adds a spoken line to the recording. With `session`, a note that lost the block (it was deleted
 * while recording) gets a new one rather than dropping the line.
 */
export function appendRecordingLine(
  editor: Editor | null,
  recordingId: string,
  line: RecordingLine,
  session?: RecordingSessionTarget,
): boolean {
  if (!writable(editor)) return false;
  if (findRecording(editor.state.doc, recordingId) === null) {
    if (session === undefined || !openRecordingSession(editor, session)) return false;
  }
  const found = findRecording(editor.state.doc, recordingId);
  if (found === null) return false;
  const attrs = recordingAttrs(found.node.attrs);
  const tr = editor.state.tr
    .setNodeAttribute(found.pos, "lines", [...attrs.lines, line])
    .setNodeAttribute(found.pos, "durationMs", Math.max(attrs.durationMs, line.offsetMs))
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  return true;
}

/**
 * `false` only when the editor cannot take a change yet, so the caller tries again. A recording the
 * note no longer holds has nothing to patch and answers `true`. `durationMs` only grows: a late
 * patch never shortens what the lines already show. An `undefined` value leaves its attribute.
 */
export function updateRecordingBlock(
  editor: Editor | null,
  recordingId: string,
  patch: RecordingPatch,
): boolean {
  if (!writable(editor)) return false;
  const found = findRecording(editor.state.doc, recordingId);
  if (found === null) return true;
  const attrs = recordingAttrs(found.node.attrs);
  const { tr } = editor.state;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (key === "appendPause") {
      tr.setNodeAttribute(found.pos, "pauses", [
        ...attrs.pauses,
        value as RecordingBlockAttrs["pauses"][number],
      ]);
      continue;
    }
    const next = key === "durationMs" ? Math.max(attrs.durationMs, Number(value)) : value;
    tr.setNodeAttribute(found.pos, key, next);
  }
  editor.view.dispatch(tr.setMeta("addToHistory", false));
  return true;
}

/**
 * Replaces every line of a recording in one step, as regenerating a transcript does. `durationMs`
 * is written as given when it is a number; left out, the length stays. `false` only when the editor
 * cannot take a change yet; a recording the note no longer holds answers `true` with nothing done.
 */
export function replaceRecordingLines(
  editor: Editor | null,
  recordingId: string,
  lines: RecordingLine[],
  durationMs?: number,
): boolean {
  if (!writable(editor)) return false;
  const found = findRecording(editor.state.doc, recordingId);
  if (found === null) return true;
  const { tr } = editor.state;
  tr.setNodeAttribute(found.pos, "lines", lines);
  if (typeof durationMs === "number" && Number.isFinite(durationMs)) {
    tr.setNodeAttribute(found.pos, "durationMs", Math.max(0, Math.round(durationMs)));
  }
  editor.view.dispatch(tr.setMeta("addToHistory", false));
  return true;
}

/**
 * Keeps each recording id on one block: a duplicated or pasted copy gets its own, so a later
 * session cannot write into two blocks. Only for the editor of a note.
 */
export const RecordingIdGuard = Extension.create({
  name: "recordingIdGuard",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _old, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const seen = new Set<string>();
          const copies: number[] = [];
          state.doc.descendants((node, pos) => {
            if (node.type.name !== RECORDING_BLOCK_NAME) return true;
            const id = String(node.attrs.recordingId);
            if (seen.has(id)) copies.push(pos);
            seen.add(id);
            return false;
          });
          if (copies.length === 0) return null;
          const { tr } = state;
          for (const pos of copies) tr.setNodeAttribute(pos, "recordingId", newLogicalId());
          return tr.setMeta("addToHistory", false);
        },
      }),
    ];
  },
});

/** The meta a host sets on a transaction that may drop the live block (a reload, a rebase). */
export const ALLOW_LIVE_RECORDING_REPLACE = "allowLiveRecordingReplace";

export type LiveRecordingGuardOptions = {
  /** The recording id of the session that writes into this editor now; `null` without one. */
  activeId(): string | null;
};

const isLiveBlock = (node: ProseMirrorNode | null | undefined, activeId: string): boolean =>
  node !== null &&
  node !== undefined &&
  node.type.name === RECORDING_BLOCK_NAME &&
  String(node.attrs.recordingId) === activeId;

/** Whether the selection would take the live block with it: it is the node, or a range over it. */
function selectionTouchesLive(state: EditorState, activeId: string): boolean {
  const found = findRecording(state.doc, activeId);
  if (found === null) return false;
  const { selection } = state;
  if (selection instanceof NodeSelection) return isLiveBlock(selection.node, activeId);
  return selection.from < found.pos + found.node.nodeSize && selection.to > found.pos;
}

/**
 * A caret at the start of the paragraph right after the live block, which is made when the block
 * is the last one. `null` when the block is gone or the schema has no paragraph.
 */
function caretBelowLive(state: EditorState, activeId: string): Transaction | null {
  const found = findRecording(state.doc, activeId);
  const paragraph = state.schema.nodes.paragraph;
  if (found === null || paragraph === undefined) return null;
  const after = found.pos + found.node.nodeSize;
  const next = state.doc.nodeAt(after);
  const tr = state.tr;
  if (next !== null && next.type.name === "paragraph") {
    tr.setSelection(TextSelection.create(state.doc, after + 1));
    return tr;
  }
  tr.insert(after, paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, after + 1));
  return tr;
}

/**
 * Protects the block a session is recording into while that session runs. A live block is an atom
 * the writer can select without seeing it: Backspace, Delete, a paste or typed text used to take
 * the whole block (and every line heard so far) with them. While a recording is live this refuses
 * those, moves a paste or typed text below the block instead, and as a last resort refuses any
 * transaction that would drop the block, unless it carries {@link ALLOW_LIVE_RECORDING_REPLACE}.
 */
export const LiveRecordingGuard = Extension.create<LiveRecordingGuardOptions>({
  name: "liveRecordingGuard",
  // Ahead of the key map: Backspace on a selected block is handled there, and must not be.
  priority: 1000,
  addOptions() {
    return { activeId: () => null };
  },
  addProseMirrorPlugins() {
    const { activeId } = this.options;
    return [
      new Plugin({
        filterTransaction(tr, state) {
          const id = activeId();
          if (id === null || !tr.docChanged) return true;
          if (tr.getMeta(ALLOW_LIVE_RECORDING_REPLACE) === true) return true;
          // A block the note never held (it is still being opened) is none of this guard's business.
          if (findRecording(state.doc, id) === null) return true;
          return findRecording(tr.doc, id) !== null;
        },
        props: {
          handleKeyDown(view: EditorView, event: KeyboardEvent) {
            const id = activeId();
            if (id === null) return false;
            const { selection } = view.state;
            if (!(selection instanceof NodeSelection) || !isLiveBlock(selection.node, id)) {
              return false;
            }
            return event.key === "Backspace" || event.key === "Delete";
          },
          handleTextInput(view: EditorView, _from: number, _to: number, text: string) {
            const id = activeId();
            if (id === null || !selectionTouchesLive(view.state, id)) return false;
            const tr = caretBelowLive(view.state, id);
            if (tr === null) return false;
            view.dispatch(tr.insertText(text));
            return true;
          },
          handlePaste(view: EditorView) {
            const id = activeId();
            if (id === null || !selectionTouchesLive(view.state, id)) return false;
            const tr = caretBelowLive(view.state, id);
            if (tr === null) return false;
            // The paste itself goes on with the selection this left behind.
            view.dispatch(tr);
            return false;
          },
        },
      }),
    ];
  },
});
