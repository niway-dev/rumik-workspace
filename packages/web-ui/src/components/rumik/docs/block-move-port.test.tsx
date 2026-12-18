import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/react";
import { BLOCK_MOVE_META, BLOCK_MOVE_UNDO_REFUSED_EVENT, moveBlock } from "./block-move-port";
import { deleteBlock, duplicateBlock, insertBlockBelow } from "./block-actions";
import {
  blockTexts,
  createBlockEditor,
  createTestPlanner,
  paragraphs,
} from "./block-controls-test-kit";
import { mockLayout } from "./editor-test-helpers";

beforeAll(mockLayout);

const editors: Editor[] = [];
function setup(
  texts = ["A", "B", "C", "D"],
  options: Parameters<typeof createBlockEditor>[1] = {},
) {
  const editor = createBlockEditor(paragraphs(...texts), options);
  editors.push(editor);
  return editor;
}
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

/** Another writer's change: not the member's typing, so history must not record it. */
const foreignInsert = (editor: Editor, pos: number, text: string) => {
  const tr = editor.state.tr.insertText(text, pos);
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
};
const endOf = (editor: Editor, index: number) => {
  let pos = 0;
  for (let i = 0; i <= index; i += 1) pos += editor.state.doc.child(i).nodeSize;
  return pos - 1;
};

describe("moveBlock", () => {
  it("moves one block in one transaction and puts the caret in it", () => {
    const editor = setup();
    const transactions: Array<{ steps: number; meta: unknown }> = [];
    editor.on("transaction", ({ transaction }) => {
      if (transaction.docChanged) {
        transactions.push({
          steps: transaction.steps.length,
          meta: transaction.getMeta(BLOCK_MOVE_META),
        });
      }
    });
    expect(moveBlock(editor, createTestPlanner(), 0, 2)).toEqual({
      status: "moved",
      from: 0,
      to: 2,
    });
    expect(blockTexts(editor)).toEqual(["B", "C", "A", "D"]);
    expect(transactions).toEqual([{ steps: 1, meta: { from: 0, to: 2 } }]);
    expect(editor.state.selection.$from.index(0)).toBe(2);
  });

  it("undoes and redoes as one step, and typing after it is its own step", () => {
    const editor = setup();
    moveBlock(editor, createTestPlanner(), 0, 2);
    editor.commands.insertContentAt(endOf(editor, 2), "!");
    expect(blockTexts(editor)).toEqual(["B", "C", "A!", "D"]);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B", "C", "A", "D"]);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["A", "B", "C", "D"]);
    editor.commands.redo();
    expect(blockTexts(editor)).toEqual(["B", "C", "A", "D"]);
  });

  it.each([
    ["no planner", null, "unproven"],
    ["a planner that says no", createTestPlanner({ enabled: false, reason: "offline" }), "offline"],
    [
      "live editing",
      createTestPlanner({ enabled: false, reason: "collaboration-unproven" }),
      "collaboration-unproven",
    ],
  ])("refuses with %s and leaves the document alone", (_name, planner, reason) => {
    const editor = setup();
    const before = editor.state.doc;
    expect(moveBlock(editor, planner, 0, 2)).toEqual({ status: "refused", reason });
    expect(editor.state.doc).toBe(before);
  });

  it("refuses when the planner throws, as unproven", () => {
    const editor = setup();
    const planner = createTestPlanner();
    planner.availability = () => {
      throw new Error("boom");
    };
    expect(moveBlock(editor, planner, 0, 2)).toEqual({ status: "refused", reason: "unproven" });
  });

  it("refuses in a read-only editor and for a non-move", () => {
    const readOnly = setup(["A", "B"], { editable: false });
    expect(moveBlock(readOnly, createTestPlanner(), 0, 1)).toEqual({
      status: "refused",
      reason: "read-only",
    });
    const editor = setup();
    expect(moveBlock(editor, createTestPlanner(), 1, 1)).toEqual({
      status: "refused",
      reason: "same-position",
    });
    expect(moveBlock(editor, createTestPlanner(), 0, 9)).toEqual({
      status: "refused",
      reason: "same-position",
    });
  });

  it("cancels a ticket whose document changed, and never moves a guessed block", () => {
    const editor = setup();
    const planner = createTestPlanner();
    const ticket = planner.capture(editor.state.doc, 0, 3);
    editor.commands.insertContentAt(1, "x");
    const before = editor.state.doc;
    expect(moveBlock(editor, planner, 0, 3, { ticket })).toEqual({
      status: "refused",
      reason: "stale-intent",
    });
    expect(editor.state.doc).toBe(before);
  });

  it("asks the planner again for every move: a gate that closes after the menu opened refuses", () => {
    const editor = setup();
    const planner = createTestPlanner();
    expect(moveBlock(editor, planner, 0, 1).status).toBe("moved");
    planner.gate = { enabled: false, reason: "collaboration-unproven" };
    expect(moveBlock(editor, planner, 1, 2)).toEqual({
      status: "refused",
      reason: "collaboration-unproven",
    });
    expect(blockTexts(editor)).toEqual(["B", "A", "C", "D"]);
  });
});

describe("the undo guard", () => {
  it("lets the member undo and redo their own move", () => {
    const editor = setup(["A", "B", "C"], { guard: true });
    moveBlock(editor, createTestPlanner(), 0, 2);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["A", "B", "C"]);
    editor.commands.redo();
    expect(blockTexts(editor)).toEqual(["B", "C", "A"]);
  });

  it("refuses to undo a move over another writer's edit in a crossed block, and tells the view", async () => {
    const onRefused = vi.fn();
    const editor = setup(["A", "B", "C"], { guard: { onRefused } });
    const heard = vi.fn();
    editor.view.dom.addEventListener(BLOCK_MOVE_UNDO_REFUSED_EVENT, heard);
    moveBlock(editor, createTestPlanner(), 0, 2);
    // B is now first; another writer types into it.
    foreignInsert(editor, 2, " (theirs)");
    expect(blockTexts(editor)).toEqual(["B (theirs)", "C", "A"]);
    editor.commands.undo();
    // Without the guard history would put the old "B" back and their text would be gone.
    expect(blockTexts(editor)).toEqual(["B (theirs)", "C", "A"]);
    await Promise.resolve();
    expect(onRefused).toHaveBeenCalledWith("undo");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("documents the loss the guard prevents", () => {
    const editor = setup(["A", "B", "C"], { guard: false });
    moveBlock(editor, createTestPlanner(), 0, 2);
    foreignInsert(editor, 2, " (theirs)");
    editor.commands.undo();
    expect(blockTexts(editor).join("|")).not.toContain("theirs");
  });

  it("still undoes ordinary typing after another writer's edit", () => {
    const editor = setup(["A", "B", "C"], { guard: true });
    moveBlock(editor, createTestPlanner(), 0, 2);
    foreignInsert(editor, 2, " (theirs)");
    editor.commands.insertContentAt(endOf(editor, 2), "!");
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B (theirs)", "C", "A"]);
  });

  it("keeps refusing the undo of that move however often it is asked", () => {
    const editor = setup(["A", "B", "C"], { guard: true });
    moveBlock(editor, createTestPlanner(), 0, 2);
    foreignInsert(editor, 2, " (theirs)");
    editor.commands.undo();
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B (theirs)", "C", "A"]);
  });

  it("protects an older move but not the newer one made after the other writer's edit", () => {
    const editor = setup(["A", "B", "C", "D"], { guard: true });
    const planner = createTestPlanner();
    moveBlock(editor, planner, 0, 1); // B A C D
    foreignInsert(editor, 2, " (theirs)"); // B (theirs) A C D
    moveBlock(editor, planner, 3, 0); // D B (theirs) A C
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B (theirs)", "A", "C", "D"]);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B (theirs)", "A", "C", "D"]);
  });

  it("refuses a redo when the document is no longer the one the move started from", () => {
    const editor = setup(["A", "B", "C"], { guard: true });
    moveBlock(editor, createTestPlanner(), 0, 2);
    editor.commands.undo();
    foreignInsert(editor, endOf(editor, 1), " (theirs)");
    editor.commands.redo();
    // Redo would reorder with the old text of B: refused, their edit stays.
    expect(blockTexts(editor)).toEqual(["A", "B (theirs)", "C"]);
  });

  it("leaves undo of a deletion or a duplicate alone", () => {
    const editor = setup(["A", "B", "C"], { guard: true });
    moveBlock(editor, createTestPlanner(), 0, 2);
    foreignInsert(editor, 2, " (theirs)");
    duplicateBlock(editor, 1);
    expect(blockTexts(editor)).toEqual(["B (theirs)", "C", "C", "A"]);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B (theirs)", "C", "A"]);
    deleteBlock(editor, 1);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B (theirs)", "C", "A"]);
  });
});

describe("block actions", () => {
  it("inserts an empty paragraph below with the trigger typed, as one undo step", () => {
    const editor = setup(["A", "B"]);
    expect(insertBlockBelow(editor, 0, { trigger: "/" })).toEqual({ ok: true, index: 1 });
    expect(blockTexts(editor)).toEqual(["A", "/", "B"]);
    expect(editor.state.selection.$from.parent.textContent).toBe("/");
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["A", "B"]);
  });

  it("reuses an empty paragraph instead of stacking another under it", () => {
    const editor = setup(["A", ""]);
    expect(insertBlockBelow(editor, 1, { trigger: "/" })).toEqual({ ok: true, index: 1 });
    expect(blockTexts(editor)).toEqual(["A", "/"]);
  });

  it("duplicates a block with its content and undoes in one step", () => {
    const editor = setup(["A", "B"]);
    expect(duplicateBlock(editor, 0)).toEqual({ ok: true, index: 1 });
    expect(blockTexts(editor)).toEqual(["A", "A", "B"]);
    expect(editor.state.doc.child(0)).not.toBe(editor.state.doc.child(1));
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["A", "B"]);
  });

  it("deletes a block, undoes, and leaves one empty paragraph when it was the last", () => {
    const editor = setup(["A", "B"]);
    deleteBlock(editor, 0);
    expect(blockTexts(editor)).toEqual(["B"]);
    deleteBlock(editor, 0);
    expect(blockTexts(editor)).toEqual([""]);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["B"]);
    editor.commands.undo();
    expect(blockTexts(editor)).toEqual(["A", "B"]);
  });

  it("does nothing in a read-only editor or for a block that is not there", () => {
    const readOnly = setup(["A"], { editable: false });
    expect(duplicateBlock(readOnly, 0)).toEqual({ ok: false, reason: "read-only" });
    expect(deleteBlock(readOnly, 0)).toEqual({ ok: false, reason: "read-only" });
    expect(insertBlockBelow(readOnly, 0)).toEqual({ ok: false, reason: "read-only" });
    const editor = setup(["A"]);
    expect(duplicateBlock(editor, 3)).toEqual({ ok: false, reason: "out-of-range" });
  });
});
