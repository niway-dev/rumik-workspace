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
import { Plugin } from "@tiptap/pm/state";
import { Extension, type Editor } from "@tiptap/react";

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
>;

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
    const next = key === "durationMs" ? Math.max(attrs.durationMs, Number(value)) : value;
    tr.setNodeAttribute(found.pos, key, next);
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
