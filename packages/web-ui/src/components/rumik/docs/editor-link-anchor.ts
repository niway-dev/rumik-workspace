/**
 * Where an asynchronous link goes back to. A creation dialog, a doc choice or a slow server answer
 * lands seconds after the writer asked for it, and the text may have moved, been edited, deleted or
 * replaced (a remote step, a reload). The anchor follows the original range through every
 * transaction, and the commit then checks that the original text (or the original ghost node) is
 * still there. It never falls back to a nearby identical phrase: if the original is gone, the link
 * is not placed and the caller recovers.
 */
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { ATOM_CHAR } from "./editor-triggers";
import type { DocRange } from "./editor-commands";

export type TrackedRange = {
  /** The original range, mapped through every edit since. May be collapsed when it was deleted. */
  current(): DocRange;
  release(): void;
};

/** Follows `range` through the editor's transactions until released. */
export function trackRange(editor: Editor, range: DocRange): TrackedRange {
  let { from, to } = range;
  const onTransaction = ({
    transaction,
  }: {
    transaction: { docChanged: boolean; mapping: { map(pos: number, assoc?: number): number } };
  }) => {
    if (!transaction.docChanged) return;
    from = transaction.mapping.map(from, 1);
    to = Math.max(from, transaction.mapping.map(to, -1));
  };
  editor.on("transaction", onTransaction);
  return {
    current: () => ({ from, to }),
    release: () => editor.off("transaction", onTransaction),
  };
}

/** The text of a range as a menu session read it: atoms stand for one placeholder character. */
export function rangeText(editor: Editor, range: DocRange): string {
  const size = editor.state.doc.content.size;
  if (range.from < 0 || range.to > size || range.from > range.to) return "";
  return editor.state.doc.textBetween(range.from, range.to, "\n", ATOM_CHAR);
}

/**
 * The tracked range when it still holds exactly `expected` inside one textblock, else `null`.
 * An empty expectation never matches: a collapsed range is a deleted one.
 */
export function textAnchor(
  editor: Editor,
  tracked: TrackedRange,
  expected: string,
): DocRange | null {
  const range = tracked.current();
  if (expected === "" || range.from >= range.to) return null;
  const size = editor.state.doc.content.size;
  if (range.to > size) return null;
  const $from = editor.state.doc.resolve(range.from);
  const $to = editor.state.doc.resolve(range.to);
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return null;
  return rangeText(editor, range) === expected ? range : null;
}

/**
 * The tracked range when it is still exactly one node the caller accepts (the clicked ghost with
 * the clicked title), else `null`.
 */
export function nodeAnchor(
  editor: Editor,
  tracked: TrackedRange,
  accepts: (node: ProseNode) => boolean,
): DocRange | null {
  const range = tracked.current();
  const size = editor.state.doc.content.size;
  if (range.from < 0 || range.to > size) return null;
  const node = editor.state.doc.nodeAt(range.from);
  if (node === null || range.to - range.from !== node.nodeSize) return null;
  return accepts(node) ? range : null;
}
