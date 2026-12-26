import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorHandle,
  type DescriptionEditorPort,
  type DescriptionEditorViewProps,
} from "./description-editor-view";
import {
  resetReadingPreferencesCache,
  setReadingFont,
  setReadingSize,
} from "../../lib/reading-preferences";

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

describe("DescriptionEditorView reading typography", () => {
  afterEach(() => {
    localStorage.clear();
    resetReadingPreferencesCache();
  });

  it.each(["field", "page"] as const)(
    "follows the reader's size and font at once in the %s presentation",
    async (presentation) => {
      setup({ presentation });
      const editor = await editable();
      const wrap = editor.closest("[data-presentation]")?.parentElement as HTMLElement;
      expect(wrap).toHaveAttribute("data-reading-size", "default");
      expect(wrap).toHaveAttribute("data-reading-font", "sans");
      act(() => {
        setReadingSize("large");
        setReadingFont("serif");
      });
      expect(wrap).toHaveAttribute("data-reading-size", "large");
      expect(wrap).toHaveAttribute("data-reading-font", "serif");
    },
  );
});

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

  it("names a note a note when someone else changed it and its reload fails", async () => {
    const user = userEvent.setup();
    const { onSave, onReload, onNotify } = setup({ noun: "note" });
    onSave.mockResolvedValue({ status: "conflict" });
    onReload.mockResolvedValue(undefined);
    await user.click(await editable());
    await user.keyboard("typed ");
    await user.tab();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Someone changed this note. Reload it to see their version.",
    );
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(onNotify).toHaveBeenCalledWith("Could not reload the note. Try again.", "error"),
    );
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

describe("DescriptionEditorView append", () => {
  const withHandle = (props: Partial<DescriptionEditorViewProps> = {}) => {
    const handle = createRef<DescriptionEditorHandle>();
    const onDirtyChange = vi.fn<(dirty: boolean) => void>();
    const view = setup({ editorHandleRef: handle, onDirtyChange, ...props });
    return { handle, onDirtyChange, ...view };
  };
  const paragraphs = (content: unknown) =>
    (content as { content: { type: string; content?: { text: string }[] }[] }).content.map((node) =>
      (node.content ?? []).map((part) => part.text).join(""),
    );

  it("appends one paragraph at the end, dirty, and saves without a blur", async () => {
    const { handle, onSave } = withHandle();
    await editable();
    act(() => {
      expect(handle.current!.appendParagraph("Dictated line")).toBe(true);
    });
    expect(paragraphs(handle.current!.getContent())).toEqual(["Loaded", "Dictated line"]);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(paragraphs(onSave.mock.calls[0]![0].content)).toEqual(["Loaded", "Dictated line"]);
    expect(onSave.mock.calls[0]![0].baseRev).toBe(7);
  });

  it("appends a paragraph of runs with a time chip as inline code", async () => {
    const { handle } = withHandle();
    await editable();
    act(() => {
      expect(
        handle.current!.appendParagraphParts([
          { text: "00:52", code: true },
          { text: " call back" },
        ]),
      ).toBe(true);
    });
    const content = handle.current!.getContent() as { content: { content: object[] }[] };
    expect(paragraphs(content)).toEqual(["Loaded", "00:52 call back"]);
    expect(content.content[1]!.content).toEqual([
      { type: "text", text: "00:52", marks: [{ type: "code" }] },
      { type: "text", text: " call back" },
    ]);
  });

  it("keeps the order of several appends and stores plain text without marks", async () => {
    const { handle } = withHandle();
    await editable();
    act(() => {
      handle.current!.appendParagraph("one *two*");
      handle.current!.appendParagraph("three\nfour");
    });
    const content = handle.current!.getContent() as { content: { content: object[] }[] };
    expect(paragraphs(content)).toEqual(["Loaded", "one *two*", "three four"]);
    expect(content.content[1]!.content).toEqual([{ type: "text", text: "one *two*" }]);
  });

  it("reuses a trailing empty paragraph instead of leaving a blank line", async () => {
    const { handle } = withHandle({
      body: {
        rev: 7,
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Loaded" }] },
            { type: "paragraph" },
          ],
        },
      },
    });
    await editable();
    act(() => {
      handle.current!.appendParagraph("Filled");
    });
    expect(paragraphs(handle.current!.getContent())).toEqual(["Loaded", "Filled"]);
  });

  it("does not take the focus", async () => {
    const { handle } = withHandle();
    const editor = await editable();
    act(() => {
      handle.current!.appendParagraph("Quiet");
    });
    expect(editor).not.toHaveFocus();
  });

  it("returns false and changes nothing while read-only", async () => {
    const { handle, onSave } = withHandle({ readOnly: true });
    await screen.findByRole("textbox", { name: "Description" });
    expect(handle.current!.appendParagraph("No")).toBe(false);
    expect(paragraphs(handle.current!.getContent())).toEqual(["Loaded"]);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("replaces the whole document as one dirty step and saves without a blur", async () => {
    const { handle, onSave } = withHandle();
    await editable();
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "First" }] },
        { type: "paragraph", content: [{ type: "text", text: "Second" }] },
      ],
    };
    act(() => {
      expect(handle.current!.replaceContent(doc)).toBe(true);
    });
    expect(paragraphs(handle.current!.getContent())).toEqual(["First", "Second"]);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(paragraphs(onSave.mock.calls[0]![0].content)).toEqual(["First", "Second"]);
  });

  it("undoes a replacement on its own, without the edit made just before it", async () => {
    const { handle } = withHandle();
    await editable();
    act(() => {
      handle.current!.appendParagraph("Typed");
      expect(handle.current!.replaceContent(doc("Older"))).toBe(true);
      handle.current!.appendParagraph("After");
    });
    const textbox = screen.getByRole("textbox", { name: "Description" });
    const undo = () => act(() => void fireEvent.keyDown(textbox, { key: "z", ctrlKey: true }));
    undo();
    expect(paragraphs(handle.current!.getContent())).toEqual(["Older"]);
    undo();
    expect(paragraphs(handle.current!.getContent())).toEqual(["Loaded", "Typed"]);
  });

  it("refuses a replacement that does not fit the schema and keeps the text", async () => {
    const { handle, onSave } = withHandle();
    await editable();
    expect(handle.current!.replaceContent({ type: "doc", content: [{ type: "nope" }] })).toBe(
      false,
    );
    expect(handle.current!.replaceContent("not a doc")).toBe(false);
    expect(handle.current!.replaceContent({ type: "paragraph" })).toBe(false);
    expect(paragraphs(handle.current!.getContent())).toEqual(["Loaded"]);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not replace the document while read-only", async () => {
    const { handle } = withHandle({ readOnly: true });
    await screen.findByRole("textbox", { name: "Description" });
    const doc = { type: "doc", content: [{ type: "paragraph" }] };
    expect(handle.current!.replaceContent(doc)).toBe(false);
  });

  it("treats blank text as a no-op that succeeds", async () => {
    const { handle } = withHandle();
    await editable();
    expect(handle.current!.appendParagraph("   ")).toBe(true);
    expect(paragraphs(handle.current!.getContent())).toEqual(["Loaded"]);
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

describe("DescriptionEditorView after a collaboration ends", () => {
  const props = (over: Partial<DescriptionEditorViewProps>): DescriptionEditorViewProps => ({
    body: { rev: 7, content: doc("Loaded") },
    onSave: vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({ status: "saved", rev: 12 })),
    onReload: vi.fn(async () => undefined),
    onNotify: vi.fn(),
    ...over,
  });

  it("starts the next save from the newest stored revision, not the one loaded before OT", async () => {
    const onCollabPort = vi.fn();
    const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
      status: "saved",
      rev: 12,
    }));
    const { rerender } = render(<DescriptionEditorView {...props({ onCollabPort, onSave })} />);
    const editor = await editable();
    await waitFor(() => expect(onCollabPort).toHaveBeenCalledTimes(1));
    const port = onCollabPort.mock.calls[0]?.[0] as DescriptionEditorPort;
    // While OT ran, the stored body moved on to revision 11 and the session held that text.
    rerender(
      <DescriptionEditorView
        {...props({ onCollabPort, onSave, body: { rev: 11, content: doc("Over OT") } })}
      />,
    );
    act(() => {
      port.getState();
      port.dispatch(
        port.getState().tr.insertText("Over OT", 1, port.getState().doc.content.size - 1),
      );
      port.rebase(doc("Over OT"));
    });
    expect(port.isDirty()).toBe(false);
    expect(port.getLoaded()?.rev).toBe(11);

    const user = userEvent.setup();
    await user.click(editor);
    await user.keyboard("!");
    await act(async () => editor.blur());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[0].baseRev).toBe(11);
  });

  it("saves the text typed during the collaboration that never reached the server once it detaches", async () => {
    const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
      status: "saved",
      rev: 8,
    }));
    const collab = (active: boolean) => ({
      active,
      flush: async () => "blocked" as const,
      hasUnsynced: () => true,
    });
    const { rerender } = render(
      <DescriptionEditorView {...props({ onSave, collab: collab(true) })} />,
    );
    const editor = await editable();
    const user = userEvent.setup();
    await user.click(editor);
    await user.keyboard(" offline");
    expect(onSave).not.toHaveBeenCalled();
    rerender(<DescriptionEditorView {...props({ onSave, collab: collab(false) })} />);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0].baseRev).toBe(7);
  });
});

describe("DescriptionEditorView ghost links", () => {
  const ghostDoc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          { type: "wikiLink", attrs: { key: "Ghost Title", kind: "ghost", label: null } },
        ],
      },
    ],
  };
  const ghost = () => document.querySelector('[data-wiki-link="Ghost Title"]') as HTMLElement;

  it("lets a writer turn a ghost into a link to the doc made for it, and saves the text", async () => {
    const onResolveGhostLink = vi.fn(async () => "DOC-9");
    const { onSave } = setup({
      body: { rev: 3, content: ghostDoc },
      ariaLabel: "Doc body",
      onResolveGhostLink,
    });
    await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(ghost()).not.toBeNull());
    expect(ghost()).toHaveAttribute("data-kind", "ghost");

    await userEvent.setup().click(ghost());

    expect(onResolveGhostLink).toHaveBeenCalledWith("Ghost Title");
    await waitFor(() => expect(document.querySelector('[data-wiki-link="DOC-9"]')).not.toBeNull());
    expect(ghost()).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ baseRev: 3 });
    expect(JSON.stringify(onSave.mock.calls[0]?.[0].content)).toContain('"key":"DOC-9"');
    expect(JSON.stringify(onSave.mock.calls[0]?.[0].content)).not.toContain("ghost");
  });

  it("keeps a ghost as it is when no doc could be made", async () => {
    const onResolveGhostLink = vi.fn(async () => null);
    const { onSave } = setup({ body: { rev: 3, content: ghostDoc }, onResolveGhostLink });
    await waitFor(() => expect(ghost()).not.toBeNull());
    await userEvent.setup().click(ghost());
    await waitFor(() => expect(onResolveGhostLink).toHaveBeenCalledTimes(1));
    expect(ghost()).not.toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does nothing for a reader: read-only, or no way to resolve", async () => {
    const onResolveGhostLink = vi.fn(async () => "DOC-9");
    const readOnly = setup({
      body: { rev: 3, content: ghostDoc },
      readOnly: true,
      onResolveGhostLink,
    });
    await waitFor(() => expect(ghost()).not.toBeNull());
    await userEvent.setup().click(ghost());
    expect(onResolveGhostLink).not.toHaveBeenCalled();
    expect(ghost()).not.toBeNull();
    readOnly.unmount();

    const { onSave } = setup({ body: { rev: 3, content: ghostDoc } });
    await waitFor(() => expect(ghost()).not.toBeNull());
    await userEvent.setup().click(ghost());
    expect(ghost()).not.toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("DescriptionEditorView, peek look", () => {
  const tasks = {
    type: "doc",
    content: [
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [{ type: "paragraph", content: [{ type: "text", text: "Ship it" }] }],
          },
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph", content: [{ type: "text", text: "Test it" }] }],
          },
        ],
      },
    ],
  };

  it("renders a task list with a checkbox in front of each item's text, under the Markdown styles", async () => {
    setup({ body: { rev: 1, content: tasks } });
    const editor = await editable();
    expect(editor).toHaveClass("rumik-md");
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toBeChecked();
    expect(boxes[1]).not.toBeChecked();
    // The box and its text share one list item: no bullet column of its own.
    const item = boxes[0]!.closest("li")!;
    expect(item).toHaveTextContent("Ship it");
  });
});
