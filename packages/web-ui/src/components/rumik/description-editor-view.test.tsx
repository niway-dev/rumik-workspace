import { act, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorHandle,
  type DescriptionEditorPort,
  type DescriptionEditorViewProps,
} from "./description-editor-view";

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

describe("DescriptionEditorView handle", () => {
  const withHandle = (props: Partial<DescriptionEditorViewProps> = {}) => {
    const handle = createRef<DescriptionEditorHandle>();
    const onDirtyChange = vi.fn<(dirty: boolean) => void>();
    const view = setup({ editorHandleRef: handle, onDirtyChange, ...props });
    return { handle, onDirtyChange, ...view };
  };
  const type = async (text: string) => {
    const user = userEvent.setup();
    await user.click(await editable());
    await user.keyboard(text);
    return user;
  };

  it('is clean and flushes to "clean" until something is typed', async () => {
    const { handle, onSave, onDirtyChange } = withHandle();
    await editable();
    expect(handle.current!.isDirty()).toBe(false);
    await expect(handle.current!.flush()).resolves.toBe("clean");
    expect(onSave).not.toHaveBeenCalled();
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
  });

  it("reports dirty while typed text is unsaved, then clean once it is saved", async () => {
    const { handle, onSave, onDirtyChange } = withHandle();
    await type("typed ");
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    expect(handle.current!.isDirty()).toBe(true);

    await act(async () => {
      await expect(handle.current!.flush()).resolves.toBe("saved");
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0].baseRev).toBe(7);
    expect(handle.current!.isDirty()).toBe(false);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('returns "blocked" without saving over a conflict', async () => {
    const { handle, onSave } = withHandle();
    onSave.mockResolvedValue({ status: "conflict" });
    const user = await type("typed ");
    await user.tab();
    await screen.findByRole("alert");
    expect(onSave).toHaveBeenCalledTimes(1);

    await expect(handle.current!.flush()).resolves.toBe("blocked");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(handle.current!.isDirty()).toBe(true);
  });

  it('returns "blocked" when it is read-only with unsaved text, without calling onSave', async () => {
    const { handle, onSave, rerender, onReload, onNotify } = withHandle();
    await type("typed ");
    const editor = screen.getByRole("textbox", { name: "Description" });
    rerender(
      <DescriptionEditorView
        body={{ rev: 7, content: doc("Loaded") }}
        readOnly
        editorHandleRef={handle}
        onSave={onSave}
        onReload={onReload}
        onNotify={onNotify}
      />,
    );
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "false"));
    await expect(handle.current!.flush()).resolves.toBe("blocked");
    expect(onSave).not.toHaveBeenCalled();
  });

  it('returns "blocked" when the save fails, keeping the text dirty', async () => {
    const { handle, onSave } = withHandle();
    onSave.mockResolvedValue({ status: "failed" });
    await type("typed ");
    await expect(handle.current!.flush()).resolves.toBe("blocked");
    expect(handle.current!.isDirty()).toBe(true);
  });

  it('waits for a save in flight and for the retry a blur queued, then reports "saved"', async () => {
    const { handle, onSave } = withHandle();
    const releases: Array<(value: { status: "saved"; rev: number }) => void> = [];
    onSave.mockImplementation(() => new Promise((resolve) => releases.push(resolve)));
    const user = await type("one ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    // Text typed after the save started, and a blur that queues the retry.
    await user.click(screen.getByRole("textbox", { name: "Description" }));
    await user.keyboard("two ");
    await user.tab();
    expect(onSave).toHaveBeenCalledTimes(1);

    let result: string | undefined;
    const flushing = handle.current!.flush().then((value) => (result = value));
    releases[0]!({ status: "saved", rev: 8 });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]![0].baseRev).toBe(8);
    expect(result).toBeUndefined();
    releases[1]!({ status: "saved", rev: 9 });
    await flushing;
    expect(result).toBe("saved");
    expect(handle.current!.isDirty()).toBe(false);
  });

  it("saves text typed during a flight that no blur queued, instead of dropping it", async () => {
    const { handle, onSave } = withHandle();
    const releases: Array<(value: { status: "saved"; rev: number }) => void> = [];
    onSave.mockImplementation(() => new Promise((resolve) => releases.push(resolve)));
    const user = await type("one ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("textbox", { name: "Description" }));
    await user.keyboard("two ");

    const flushing = handle.current!.flush();
    releases[0]!({ status: "saved", rev: 8 });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    releases[1]!({ status: "saved", rev: 9 });
    await expect(flushing).resolves.toBe("saved");
  });

  it("goes again when text is typed during the save the flush itself started", async () => {
    const { handle, onSave } = withHandle();
    const releases: Array<(value: { status: "saved"; rev: number }) => void> = [];
    onSave.mockImplementation(() => new Promise((resolve) => releases.push(resolve)));
    const user = await type("one ");

    const flushing = handle.current!.flush();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await user.keyboard("two ");
    releases[0]!({ status: "saved", rev: 8 });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]![0].baseRev).toBe(8);
    releases[1]!({ status: "saved", rev: 9 });
    await expect(flushing).resolves.toBe("saved");
    expect(handle.current!.isDirty()).toBe(false);
  });

  it('returns "blocked" when the save in flight ends in a conflict', async () => {
    const { handle, onSave } = withHandle();
    let release: (value: { status: "conflict" }) => void = () => {};
    onSave.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const user = await type("one ");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const flushing = handle.current!.flush();
    release({ status: "conflict" });
    await expect(flushing).resolves.toBe("blocked");
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

describe("DescriptionEditorView collaboration", () => {
  it("offers its port once the body is loaded and takes it back on unmount", async () => {
    const onCollabPort = vi.fn();
    const { unmount } = setup({ onCollabPort });
    await editable();
    await waitFor(() => expect(onCollabPort).toHaveBeenCalledTimes(1));
    const port = onCollabPort.mock.calls[0]?.[0] as DescriptionEditorPort;
    expect(port.getLoaded()).toEqual({ rev: 7, content: doc("Loaded") });
    expect(port.isDirty()).toBe(false);
    expect(port.getState().doc.textContent).toBe("Loaded");
    unmount();
    expect(onCollabPort).toHaveBeenLastCalledWith(null);
  });

  it("does not save on blur while OT carries the body, and flushes through the collaboration", async () => {
    const flush = vi.fn(async () => "saved" as const);
    const hasUnsynced = vi.fn(() => true);
    const handle = createRef<DescriptionEditorHandle>();
    const { onSave } = setup({
      collab: { active: true, flush, hasUnsynced },
      editorHandleRef: handle,
    });
    const editor = await editable();
    const user = userEvent.setup();
    await user.click(editor);
    await user.keyboard(" more");
    await act(async () => editor.blur());
    expect(onSave).not.toHaveBeenCalled();
    expect(handle.current?.isDirty()).toBe(true);
    expect(await handle.current?.flush()).toBe("saved");
    expect(flush).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });
});
