/**
 * Moving one top-level block of the Docs editor, for the block controls (Layer 5).
 *
 * The planner is injected. This file names only the shape it needs (`BlockMovePlanner`), so
 * `@rumik/web-ui` never imports `@rumik/sync-react`; the host passes the planner that package
 * builds (`createSoloBlockMovePlanner`), which matches this shape structurally. The planner owns
 * every safety rule: it says whether a move may happen at all and it plans the steps. This module
 * only asks, applies the answer as ONE undoable transaction and refuses visibly otherwise.
 *
 * No planner, a planner that throws or one that says no means no move. Nothing here ever falls
 * back to a delete-and-insert encoding, which loses a concurrent edit.
 */
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import { ReplaceAroundStep, ReplaceStep, type Mapping, type Step } from "@tiptap/pm/transform";
import { Extension, type Editor } from "@tiptap/react";

export type BlockMoveGate = { enabled: true } | { enabled: false; reason: string };

export type BlockMoveResolution =
  | { ok: true; steps: readonly Step[]; from: number; to: number }
  | { ok: false; reason: string };

export type BlockMovePlanner = {
  /** Evaluated before a menu opens, at every action and again at the drop. Fail closed. */
  availability(): BlockMoveGate;
  /** Anchors a move on the document the person saw; `null` when it is not a move. */
  capture(doc: ProseMirrorNode, from: number, to: number): object | null;
  /**
   * Re-checks the gate and follows the ticket through the steps applied since it was captured
   * (`mapping` runs from the captured document to `doc`). Plans the move on `doc`.
   */
  resolve(doc: ProseMirrorNode, ticket: object, mapping?: Mapping): BlockMoveResolution;
};

/** Meta of a transaction made by `moveBlock`. */
export const BLOCK_MOVE_META = "rumik:blockMove";

export type BlockMoveOutcome =
  | { status: "moved"; from: number; to: number }
  | { status: "refused"; reason: string };

/** The position at which top-level block `index` starts. */
export function blockStartPos(doc: ProseMirrorNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
  return pos;
}

/** The selection that puts the caret in top-level block `index` (a node selection for a leaf). */
export function selectionInBlock(doc: ProseMirrorNode, index: number): Selection {
  const start = blockStartPos(doc, index);
  if (doc.child(index).isLeaf) return NodeSelection.create(doc, start);
  return Selection.near(doc.resolve(start + 1), 1);
}

export type MoveBlockOptions = {
  /** A ticket captured earlier, for a gesture that lasted (drag). Captured now when omitted. */
  ticket?: object | null;
  /** The mapping from the captured document to the current one (drag). */
  mapping?: Mapping;
};

/**
 * Moves block `from` so it sits at index `to` afterwards, as one transaction in its own history
 * group. The planner is asked at this moment, whatever was true when the menu opened.
 */
export function moveBlock(
  editor: Editor,
  planner: BlockMovePlanner | null | undefined,
  from: number,
  to: number,
  options: MoveBlockOptions = {},
): BlockMoveOutcome {
  if (!editor.isEditable) return { status: "refused", reason: "read-only" };
  if (planner === null || planner === undefined) return { status: "refused", reason: "unproven" };
  let resolution: BlockMoveResolution;
  try {
    const gate = planner.availability();
    if (!gate.enabled) return { status: "refused", reason: gate.reason };
    const { doc } = editor.state;
    const ticket = options.ticket ?? planner.capture(doc, from, to);
    if (ticket === null || ticket === undefined) {
      return { status: "refused", reason: "same-position" };
    }
    resolution = planner.resolve(doc, ticket, options.mapping);
  } catch {
    return { status: "refused", reason: "unproven" };
  }
  if (!resolution.ok) return { status: "refused", reason: resolution.reason };

  const { view } = editor;
  const tr = closeHistory(view.state.tr);
  for (const step of resolution.steps) {
    if (tr.maybeStep(step).failed) return { status: "refused", reason: "stale-intent" };
  }
  tr.setSelection(selectionInBlock(tr.doc, resolution.to));
  tr.setMeta(BLOCK_MOVE_META, { from: resolution.from, to: resolution.to });
  tr.scrollIntoView();
  view.dispatch(tr);
  // Typing right after a move must be its own undo step, not part of the move's.
  view.dispatch(closeHistory(view.state.tr));
  return { status: "moved", from: resolution.from, to: resolution.to };
}

// --- Undo of a move -------------------------------------------------------------------------

type MoveRecord = { before: ProseMirrorNode; after: ProseMirrorNode };
type GuardState = { done: MoveRecord[]; undone: MoveRecord[] };

/** `prosemirror-history` marks the transactions of undo and redo with this meta. */
const HISTORY_META = "history$";
const MAX_RECORDS = 100;

/**
 * Whether the transaction reorders top-level blocks: the child count stays the same and one step
 * rewrites a range of two or more top-level blocks. The inverse of a move is such a step.
 */
function isTopLevelReorder(tr: import("@tiptap/pm/state").Transaction): boolean {
  if (tr.before.childCount !== tr.doc.childCount) return false;
  return tr.steps.some((step, index) => {
    if (!(step instanceof ReplaceStep) && !(step instanceof ReplaceAroundStep)) return false;
    const before = tr.docs[index];
    if (before === undefined) return false;
    const { from, to } = step as unknown as { from: number; to: number };
    const start = before.resolve(from);
    const end = before.resolve(to);
    return start.depth === 0 && end.depth === 0 && end.index() - start.index() >= 2;
  });
}

/** Dispatched on the editor's DOM when the guard refuses; `BlockControls` announces it. */
export const BLOCK_MOVE_UNDO_REFUSED_EVENT = "rumik:block-move-undo-refused";

export const blockMoveGuardKey = new PluginKey<GuardState>("rumikBlockMoveGuard");

export type BlockMoveUndoGuardOptions = {
  /** Called when an undo or redo of a move was refused, so the view can say why. */
  onRefused?: (kind: "undo" | "redo") => void;
};

/**
 * Keeps history from undoing a move over text it did not exist for.
 *
 * `prosemirror-history` undoes a move by applying the inverse of its steps, which carries the OLD
 * content of every block the move crossed. When something other than the writer's own typing
 * changed the document in between (a handover merge, a mirror edit, an agent write), that inverse
 * puts the old text back and the other writer's edit disappears. So undo and redo of a reorder is
 * allowed only when the document is exactly the one the move produced (undo) or started from
 * (redo), where the inverse is exact. Otherwise it is refused and the document is left alone; the
 * writer moves the block back with the menu, which plans a fresh move on the current text.
 * Everything else (typing, deleting, formatting, pasting) goes through history untouched.
 */
export const BlockMoveUndoGuard = Extension.create<BlockMoveUndoGuardOptions>({
  name: "blockMoveUndoGuard",
  addProseMirrorPlugins() {
    const { onRefused } = this.options;
    const editor = this.editor;
    return [
      new Plugin<GuardState>({
        key: blockMoveGuardKey,
        state: {
          init: () => ({ done: [], undone: [] }),
          apply(tr, value, oldState, newState) {
            if (tr.getMeta(BLOCK_MOVE_META) !== undefined) {
              const record = { before: oldState.doc, after: newState.doc };
              return { done: [...value.done, record].slice(-MAX_RECORDS), undone: [] };
            }
            const history = tr.getMeta(HISTORY_META) as { redo?: boolean } | undefined;
            if (history !== undefined) {
              if (!isTopLevelReorder(tr)) return value;
              if (history.redo === true) {
                const record = value.undone.at(-1);
                return record === undefined
                  ? value
                  : { done: [...value.done, record], undone: value.undone.slice(0, -1) };
              }
              const record = value.done.at(-1);
              return record === undefined
                ? value
                : { done: value.done.slice(0, -1), undone: [...value.undone, record] };
            }
            // A new edit of the writer's own ends the redo chain, as in `prosemirror-history`.
            if (tr.docChanged && tr.getMeta("addToHistory") !== false && value.undone.length > 0) {
              return { ...value, undone: [] };
            }
            return value;
          },
        },
        filterTransaction(tr, state) {
          const history = tr.getMeta(HISTORY_META) as { redo?: boolean } | undefined;
          if (history === undefined || !isTopLevelReorder(tr)) return true;
          const guard = blockMoveGuardKey.getState(state);
          if (guard === undefined) return true;
          const redo = history.redo === true;
          const record = (redo ? guard.undone : guard.done).at(-1);
          // No move was recorded: nothing here is a move this guard knows about.
          if (record === undefined) return true;
          const exact = state.doc.eq(redo ? record.before : record.after);
          if (!exact) {
            const kind = redo ? "redo" : "undo";
            queueMicrotask(() => {
              onRefused?.(kind);
              try {
                editor.view.dom.dispatchEvent(
                  new CustomEvent(BLOCK_MOVE_UNDO_REFUSED_EVENT, { detail: { kind } }),
                );
              } catch {
                // The view is gone: nobody is left to tell.
              }
            });
          }
          return exact;
        },
      }),
    ];
  },
});
