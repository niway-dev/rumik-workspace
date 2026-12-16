import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { DescriptionEditorView, type DescriptionEditorViewProps } from "./description-editor-view";

beforeAll(() => {
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

const loadedDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
    { type: "paragraph", content: [{ type: "text", text: "Loaded" }] },
  ],
};
const newerDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Fresh" }] },
    { type: "paragraph", content: [{ type: "text", text: "Newer" }] },
  ],
};

function setup(props: Partial<DescriptionEditorViewProps> = {}) {
  const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
    status: "saved",
    rev: 8,
  }));
  const onReload = vi.fn<DescriptionEditorViewProps["onReload"]>(async () => ({
    rev: 9,
    content: newerDoc,
  }));
  const onDirtyChange = vi.fn<(dirty: boolean) => void>();
  const onOutlineChange = vi.fn<NonNullable<DescriptionEditorViewProps["onOutlineChange"]>>();
  render(
    <DescriptionEditorView
      body={{ rev: 7, content: loadedDoc }}
      onSave={onSave}
      onReload={onReload}
      onNotify={vi.fn()}
      onDirtyChange={onDirtyChange}
      onOutlineChange={onOutlineChange}
      {...props}
    />,
  );
  return { onSave, onReload, onDirtyChange, onOutlineChange };
}

const editable = async () => {
  const editor = await screen.findByRole("textbox", { name: "Description" });
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  return editor;
};

const headings = (calls: { text: string }[][]) => calls.at(-1)?.map((entry) => entry.text);

describe("undo after the body loads", () => {
  it("keeps the loaded document when the first edit is undone", async () => {
    const user = userEvent.setup();
    const { onSave, onDirtyChange, onOutlineChange } = setup();
    const editor = await editable();
    expect(headings(onOutlineChange.mock.calls.map(([outline]) => outline))).toEqual(["Title"]);

    await user.click(editor);
    await user.keyboard("typed ");
    expect(editor).toHaveTextContent("typed Title");
    expect(headings(onOutlineChange.mock.calls.map(([outline]) => outline))).toEqual([
      "typed Title",
    ]);
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

    await user.keyboard("{Control>}z{/Control}");
    expect(editor).toHaveTextContent("Title");
    expect(editor).toHaveTextContent("Loaded");
    expect(editor).not.toHaveTextContent("typed");
    expect(editor.querySelector("h1")).not.toBeNull();
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(headings(onOutlineChange.mock.calls.map(([outline]) => outline))).toEqual(["Title"]);

    // Nothing is left to undo: a second undo must not reach the empty document the editor held
    // before the body arrived.
    await user.keyboard("{Control>}z{/Control}");
    expect(editor).toHaveTextContent("Loaded");
    expect(editor.querySelector("h1")).not.toBeNull();
    await user.tab();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not undo into the discarded text after a reload", async () => {
    const user = userEvent.setup();
    const { onSave, onDirtyChange, onOutlineChange } = setup();
    onSave.mockResolvedValue({ status: "conflict" });
    const editor = await editable();
    await user.click(editor);
    await user.keyboard("typed ");
    await user.tab();
    await user.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(editor).toHaveTextContent("Newer"));

    await user.click(editor);
    await user.keyboard("{Control>}z{/Control}");
    expect(editor).toHaveTextContent("Fresh");
    expect(editor).toHaveTextContent("Newer");
    expect(editor).not.toHaveTextContent("typed");
    expect(editor).not.toHaveTextContent("Loaded");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(headings(onOutlineChange.mock.calls.map(([outline]) => outline))).toEqual(["Fresh"]);
  });
});
