/**
 * Test kit of the block controls: a real Tiptap editor on the shared schema, a stand-in planner
 * that follows the `BlockMovePlanner` shape (the real one lives in `@rumik/sync-react`, which this
 * package does not import) and a layout for jsdom, which has none.
 */
import { editorExtensions } from "@rumik/markdown";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { ReplaceAroundStep, Transform, type Mapping } from "@tiptap/pm/transform";
import { Editor, type JSONContent } from "@tiptap/react";
import { vi } from "vitest";
import {
  BlockMoveUndoGuard,
  blockStartPos,
  type BlockMoveGate,
  type BlockMovePlanner,
  type BlockMoveUndoGuardOptions,
} from "./block-move-port";
import { paragraph } from "./editor-test-helpers";

export const BLOCK_HEIGHT = 30;
export const BLOCK_PITCH = 40;

export function createBlockEditor(
  content: JSONContent[],
  options: { editable?: boolean; guard?: boolean | BlockMoveUndoGuardOptions } = {},
): Editor {
  const element = document.createElement("div");
  document.body.append(element);
  const guard = options.guard ?? false;
  const editor = new Editor({
    element,
    editable: options.editable ?? true,
    extensions: [
      ...editorExtensions,
      ...(guard === false ? [] : [BlockMoveUndoGuard.configure(guard === true ? {} : guard)]),
    ],
    content: { type: "doc", content },
  });
  return editor;
}

export const paragraphs = (...texts: string[]): JSONContent[] =>
  texts.map((value) => paragraph(value));

export const blockTexts = (editor: Editor): string[] =>
  Array.from(
    { length: editor.state.doc.childCount },
    (_, i) => editor.state.doc.child(i).textContent,
  );

/**
 * Gives every top-level block of `editor` a box: block `i` spans `[i * 40, i * 40 + 30]`. The frame
 * and everything else keep a zero box at the origin. Returns the restore function.
 */
export function layoutBlocks(editor: Editor): () => void {
  const spy = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const parent = this.parentElement;
      if (parent === editor.view.dom) {
        const index = Array.from(parent.children).indexOf(this);
        const top = index * BLOCK_PITCH;
        return new DOMRect(0, top, 200, BLOCK_HEIGHT);
      }
      return new DOMRect(0, 0, 0, 0);
    });
  return () => spy.mockRestore();
}

/** Where block `index` is vertically: its middle, in the layout of `layoutBlocks`. */
export const middleOf = (index: number) => index * BLOCK_PITCH + BLOCK_HEIGHT / 2;

export type TestPlanner = BlockMovePlanner & {
  gate: BlockMoveGate;
  resolved: number;
};

/**
 * A planner with a switchable gate. It plans the move the way the real one does (one
 * `ReplaceAroundStep` that retains the moved block) and cancels a ticket when the document was
 * replaced since it was captured, which is the strictest form of "stale".
 */
export function createTestPlanner(initial: BlockMoveGate = { enabled: true }): TestPlanner {
  const planner: TestPlanner = {
    gate: initial,
    resolved: 0,
    availability() {
      return planner.gate;
    },
    capture(doc, from, to) {
      if (from === to || from < 0 || to < 0 || from >= doc.childCount || to >= doc.childCount) {
        return null;
      }
      return { doc, from, to };
    },
    resolve(doc: ProseMirrorNode, ticket: object, _mapping?: Mapping) {
      planner.resolved += 1;
      if (!planner.gate.enabled) return { ok: false, reason: planner.gate.reason };
      const {
        doc: captured,
        from,
        to,
      } = ticket as { doc: ProseMirrorNode; from: number; to: number };
      if (captured !== doc) return { ok: false, reason: "stale-intent" };
      return planMove(doc, from, to);
    },
  };
  return planner;
}

function planMove(doc: ProseMirrorNode, from: number, to: number) {
  const source = doc.child(from);
  const first = Math.min(from, to);
  const last = Math.max(from, to);
  const rangeFrom = blockStartPos(doc, first);
  const rangeTo = blockStartPos(doc, last + 1);
  const sourceStart = blockStartPos(doc, from);
  const crossed: ProseMirrorNode[] = [];
  for (let i = first; i <= last; i += 1) if (i !== from) crossed.push(doc.child(i));
  const shell = source.copy(Fragment.empty);
  const order = [...crossed.slice(0, to - first), shell, ...crossed.slice(to - first)];
  let insert = 0;
  for (const node of order) {
    if (node === shell) break;
    insert += node.nodeSize;
  }
  const tr = new Transform(doc);
  if (source.isLeaf) {
    tr.replaceWith(rangeFrom, rangeTo, Fragment.from(order.map((n) => (n === shell ? source : n))));
  } else {
    tr.step(
      new ReplaceAroundStep(
        rangeFrom,
        rangeTo,
        sourceStart + 1,
        sourceStart + source.nodeSize - 1,
        new Slice(Fragment.from(order), 0, 0),
        insert + 1,
        false,
      ),
    );
  }
  return { ok: true as const, steps: tr.steps, from, to };
}
