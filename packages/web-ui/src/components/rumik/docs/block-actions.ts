/**
 * What the block controls do to one top-level block besides moving it: insert below (+), turn into,
 * duplicate and delete. Each is one transaction in its own history group, so one undo reverts it. They are
 * ordinary edits (an insertion, a deletion), so collaboration handles them like typing; only a
 * reorder needs the planner (`block-move-port.ts`).
 */
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection, TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { applyConversion, type BlockTarget } from "./block-convert";
import { blockStartPos, selectionInBlock } from "./block-move-port";

export type BlockActionResult = { ok: true; index: number } | { ok: false; reason: string };

const refuse = (reason: string): BlockActionResult => ({ ok: false, reason });

function checked(editor: Editor, index: number): BlockActionResult | null {
  if (!editor.isEditable) return refuse("read-only");
  if (!Number.isInteger(index) || index < 0 || index >= editor.state.doc.childCount) {
    return refuse("out-of-range");
  }
  return null;
}

/** A paragraph with no content: where `+` writes, and what a deleted last block leaves. */
const isEmptyParagraph = (node: ProseMirrorNode) =>
  node.type.name === "paragraph" && node.content.size === 0;

/**
 * Inserts an empty paragraph below block `index` and puts the caret in it. With `trigger`, the
 * trigger text (`/`) is typed into it in the same transaction, so the command menu opens at the
 * start of a block as the writer would have opened it. An empty paragraph is reused instead of
 * adding another one under it.
 */
export function insertBlockBelow(
  editor: Editor,
  index: number,
  options: { trigger?: string | null } = {},
): BlockActionResult {
  const invalid = checked(editor, index);
  if (invalid) return invalid;
  const { view } = editor;
  const { doc } = view.state;
  const block = doc.child(index);
  const tr = closeHistory(view.state.tr);
  let target = index;
  if (!isEmptyParagraph(block)) {
    const paragraph = doc.type.schema.nodes.paragraph?.createAndFill();
    if (paragraph === null || paragraph === undefined) return refuse("no-paragraph");
    tr.insert(blockStartPos(doc, index) + block.nodeSize, paragraph);
    target = index + 1;
  }
  const start = blockStartPos(tr.doc, target);
  tr.setSelection(TextSelection.create(tr.doc, start + 1));
  if (options.trigger) tr.insertText(options.trigger);
  tr.scrollIntoView();
  view.dispatch(tr);
  view.dispatch(closeHistory(view.state.tr));
  view.focus();
  return { ok: true, index: target };
}

/** Copies block `index` right below itself, with its content, marks and attributes. */
export function duplicateBlock(editor: Editor, index: number): BlockActionResult {
  const invalid = checked(editor, index);
  if (invalid) return invalid;
  const { view } = editor;
  const { doc } = view.state;
  const source = doc.child(index);
  // Through JSON, so a copy is a new node that shares nothing with the original.
  const copy = ProseMirrorNode.fromJSON(doc.type.schema, source.toJSON());
  const tr = closeHistory(view.state.tr);
  tr.insert(blockStartPos(doc, index) + source.nodeSize, Fragment.from(copy));
  tr.setSelection(selectionInBlock(tr.doc, index + 1));
  tr.scrollIntoView();
  view.dispatch(tr);
  view.dispatch(closeHistory(view.state.tr));
  return { ok: true, index: index + 1 };
}

/**
 * Deletes block `index`. The last remaining block is replaced by an empty paragraph, because a
 * document always has a block. The caret goes to the block that took its place, or the one above.
 */
export function deleteBlock(editor: Editor, index: number): BlockActionResult {
  const invalid = checked(editor, index);
  if (invalid) return invalid;
  const { view } = editor;
  const { doc } = view.state;
  const start = blockStartPos(doc, index);
  const end = start + doc.child(index).nodeSize;
  const tr = closeHistory(view.state.tr);
  let next = index;
  if (doc.childCount === 1) {
    const paragraph = doc.type.schema.nodes.paragraph?.createAndFill();
    if (paragraph === null || paragraph === undefined) return refuse("no-paragraph");
    tr.replaceWith(start, end, paragraph);
    next = 0;
  } else {
    tr.delete(start, end);
    next = Math.min(index, tr.doc.childCount - 1);
  }
  tr.setSelection(
    tr.doc.child(next).isLeaf
      ? selectionInBlock(tr.doc, next)
      : Selection.near(tr.doc.resolve(blockStartPos(tr.doc, next) + 1), -1),
  );
  tr.scrollIntoView();
  view.dispatch(tr);
  view.dispatch(closeHistory(view.state.tr));
  return { ok: true, index: next };
}

/**
 * Turns block `index`, not the caret's block, into `target`: one transaction in its own history
 * group, like the other block actions. The reason of a refusal is a `ConversionRefusal`.
 */
export function convertBlock(
  editor: Editor,
  index: number,
  target: BlockTarget,
): BlockActionResult {
  const invalid = checked(editor, index);
  if (invalid) return invalid;
  const { view } = editor;
  const tr = closeHistory(view.state.tr);
  const result = applyConversion(tr, index, target);
  if (!result.ok) return refuse(result.reason);
  tr.scrollIntoView();
  view.dispatch(tr);
  view.dispatch(closeHistory(view.state.tr));
  return result;
}
