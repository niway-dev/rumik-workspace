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

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

function setup(props: Partial<DescriptionEditorViewProps> = {}) {
  const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
    status: "saved",
    rev: 8,
  }));
  const onReload = vi.fn<DescriptionEditorViewProps["onReload"]>(async () => ({
    rev: 9,
    content: doc("Newer"),
  }));
  const onNotify = vi.fn();
  const view = render(
    <DescriptionEditorView
      body={{ rev: 7, content: doc("Loaded") }}
      onSave={onSave}
      onReload={onReload}
      onNotify={onNotify}
      {...props}
    />,
  );
  return { onSave, onReload, onNotify, ...view };
}

const editable = async () => {
  const editor = await screen.findByRole("textbox", { name: "Description" });
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  return editor;
};

describe("DescriptionEditorView", () => {
  it("stays read-only until the body arrives, then loads it once", async () => {
    const { rerender, onSave, onReload, onNotify } = setup({ body: undefined });
    const editor = await screen.findByRole("textbox", { name: "Description" });
    expect(editor).toHaveAttribute("contenteditable", "false");

    rerender(
      <DescriptionEditorView
        body={{ rev: 7, content: doc("Loaded") }}
        onSave={onSave}
        onReload={onReload}
        onNotify={onNotify}
      />,
    );
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    expect(editor).toHaveTextContent("Loaded");

    // A later answer (another member's save) never replaces what is on screen.
    rerender(
      <DescriptionEditorView
        body={{ rev: 8, content: doc("Someone else") }}
        onSave={onSave}
        onReload={onReload}
        onNotify={onNotify}
      />,
    );
    expect(editor).toHaveTextContent("Loaded");
  });

  it("saves on blur over the loaded rev, then the next save uses the new rev", async () => {
    const user = userEvent.setup();
    const { onSave } = setup();
    await user.click(await editable());
    await user.keyboard("A ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0].baseRev).toBe(7);

    await user.click(screen.getByRole("textbox", { name: "Description" }));
    await user.keyboard("B ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]![0].baseRev).toBe(8);
  });

  it("keeps the typed text on a conflict until Reload, then shows the newer body", async () => {
    const user = userEvent.setup();
    const { onSave, onReload, onNotify } = setup();
    onSave.mockResolvedValue({ status: "conflict" });
    const editor = await editable();
    await user.click(editor);
    await user.keyboard("typed ");
    await user.tab();

    expect(await screen.findByRole("alert")).toHaveTextContent("Someone changed this description.");
    expect(editor).toHaveTextContent("typed Loaded");

    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(editor).toHaveTextContent("Newer"));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onNotify).toHaveBeenCalledWith("Your edits were discarded.", "info");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the typed text when the reload fails", async () => {
    const user = userEvent.setup();
    const { onSave, onReload, onNotify } = setup();
    onSave.mockResolvedValue({ status: "conflict" });
    onReload.mockResolvedValue(undefined);
    const editor = await editable();
    await user.click(editor);
    await user.keyboard("typed ");
    await user.tab();
    await user.click(await screen.findByRole("button", { name: "Reload" }));

    await waitFor(() =>
      expect(onNotify).toHaveBeenCalledWith(
        "Could not reload the description. Try again.",
        "error",
      ),
    );
    expect(editor).toHaveTextContent("typed Loaded");
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("is read-only with its notice when `readOnly`", async () => {
    setup({ readOnly: true, readOnlyNotice: "Read-only for now." });
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveTextContent("Loaded"));
    expect(editor).toHaveAttribute("contenteditable", "false");
    expect(screen.getByText("Read-only for now.")).toBeInTheDocument();
  });

  it("refuses a save while read-only and saves the typed text once editable again", async () => {
    const user = userEvent.setup();
    const { rerender, onSave, onReload, onNotify } = setup();
    const editor = await editable();
    await user.click(editor);
    await user.keyboard("typed ");

    const again = (readOnly: boolean) =>
      rerender(
        <DescriptionEditorView
          body={{ rev: 7, content: doc("Loaded") }}
          readOnly={readOnly}
          onSave={onSave}
          onReload={onReload}
          onNotify={onNotify}
        />,
      );
    again(true);
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "false"));
    expect(onSave).not.toHaveBeenCalled();

    again(false);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0].baseRev).toBe(7);
  });

  it("clears a conflict when a later save succeeds", async () => {
    const user = userEvent.setup();
    const { onSave } = setup();
    onSave.mockResolvedValueOnce({ status: "conflict" });
    const editor = await editable();
    await user.click(editor);
    await user.keyboard("a ");
    await user.tab();
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    // Reload resets the conflict; a second edit then saves normally.
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await user.click(editor);
    await user.keyboard("b ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]![0].baseRev).toBe(9);
  });

  it("saves again when a blur arrives during a save, and survives a callback that throws", async () => {
    const user = userEvent.setup();
    const { onSave } = setup();
    let release: (value: { status: "saved"; rev: number }) => void = () => {};
    onSave.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const editor = await editable();
    await user.click(editor);
    await user.keyboard("one ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    await user.click(editor);
    await user.keyboard("two ");
    await user.tab();
    expect(onSave).toHaveBeenCalledTimes(1);
    release({ status: "saved", rev: 8 });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]![0].baseRev).toBe(8);

    onSave.mockRejectedValueOnce(new Error("boom"));
    await user.click(editor);
    await user.keyboard("three ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(3));
    // The editor still works after a throwing save.
    await user.click(editor);
    await user.keyboard("four ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(4));
  });

  it("starts an empty document at rev 0 when the issue has no body", async () => {
    const user = userEvent.setup();
    const { onSave } = setup({ body: null });
    await user.click(await editable());
    await user.keyboard("First");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0].baseRev).toBe(0);
  });
});
