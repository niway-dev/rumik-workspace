import { act, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { TextSelection } from "@tiptap/pm/state";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorHandle,
  type DescriptionEditorPort,
  type DescriptionEditorViewProps,
} from "./description-editor-view";

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };
const paragraph = (text = ""): Json =>
  text === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text }] };
const block = (recordingId: string, title: string): Json => ({
  type: "recordingBlock",
  attrs: { recordingId, kind: "meeting", title },
});

function setup(content: Json[], props: Partial<DescriptionEditorViewProps> = {}) {
  const handle = createRef<DescriptionEditorHandle>();
  const ports: (DescriptionEditorPort | null)[] = [];
  render(
    <DescriptionEditorView
      presentation="page"
      heading={null}
      ariaLabel="Note body"
      body={{ rev: 1, content: { type: "doc", content } }}
      onSave={async () => ({ status: "saved", rev: 2 })}
      onReload={async () => undefined}
      onNotify={() => {}}
      editorHandleRef={handle}
      onCollabPort={(port) => ports.push(port)}
      recordingBlock={{}}
      {...props}
    />,
  );
  const port = () => ports.filter((entry) => entry !== null).at(-1) as DescriptionEditorPort;
  return { handle, port };
}

const editable = async () => {
  const node = await screen.findByRole("textbox", { name: "Note body" });
  await waitFor(() => expect(node).toHaveAttribute("contenteditable", "true"));
  return node;
};
const hints = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(".rumik-after-recording")].map((el) =>
    el.getAttribute("data-placeholder"),
  );

describe("the hint after a recording block", () => {
  it("marks the empty last paragraph, only draws it from an attribute and never stores it", async () => {
    const note = setup([paragraph("Goal"), block("rec-1", "Weekly"), paragraph("")], {
      afterRecordingPlaceholder: "Keep writing…",
    });
    const root = await editable();
    expect(hints(root)).toEqual(["Keep writing…"]);
    expect(root.textContent).not.toContain("Keep writing");
    expect(JSON.stringify(note.handle.current!.getContent())).not.toContain("Keep writing");
  });

  it("is gone once the paragraph has text", async () => {
    const note = setup([block("rec-1", "Weekly"), paragraph("")], {
      afterRecordingPlaceholder: "Keep writing…",
    });
    const root = await editable();
    expect(hints(root)).toHaveLength(1);
    const port = note.port();
    act(() =>
      port.dispatch(port.getState().tr.insertText("Next", port.getState().doc.content.size - 1)),
    );
    expect(hints(root)).toEqual([]);
  });

  it("does not show on a note without a recording", async () => {
    setup([paragraph("Goal"), paragraph("")], { afterRecordingPlaceholder: "Keep writing…" });
    const root = await editable();
    expect(hints(root)).toEqual([]);
  });

  it("does not show with no text given", async () => {
    setup([block("rec-1", "Weekly"), paragraph("")]);
    const root = await editable();
    expect(hints(root)).toEqual([]);
  });

  it("does not show when the last paragraph is not the empty one after the block", async () => {
    setup([paragraph(""), block("rec-1", "Weekly"), paragraph("After")], {
      afterRecordingPlaceholder: "Keep writing…",
    });
    const root = await editable();
    expect(hints(root)).toEqual([]);
  });
});

describe("the title of a recording block", () => {
  it("is told after load and again whenever it changes, once per change", async () => {
    const onRecordingTitleChange = vi.fn<(id: string, title: string) => void>();
    const note = setup([block("rec-1", "Weekly"), paragraph("")], { onRecordingTitleChange });
    await editable();
    await waitFor(() => expect(onRecordingTitleChange).toHaveBeenCalledWith("rec-1", "Weekly"));
    expect(onRecordingTitleChange).toHaveBeenCalledTimes(1);

    const port = note.port();
    act(() => port.dispatch(port.getState().tr.setNodeAttribute(0, "title", "Weekly sync")));
    expect(onRecordingTitleChange).toHaveBeenLastCalledWith("rec-1", "Weekly sync");
    expect(onRecordingTitleChange).toHaveBeenCalledTimes(2);

    // An edit that leaves the title alone tells nothing.
    act(() =>
      port.dispatch(port.getState().tr.insertText("x", port.getState().doc.content.size - 1)),
    );
    expect(onRecordingTitleChange).toHaveBeenCalledTimes(2);
  });

  it("does not read the note again when only the cursor moves", async () => {
    const onRecordingTitleChange = vi.fn<(id: string, title: string) => void>();
    const note = setup([block("rec-1", "Weekly"), paragraph("Goal")], { onRecordingTitleChange });
    await editable();
    await waitFor(() => expect(onRecordingTitleChange).toHaveBeenCalledTimes(1));
    const port = note.port();
    const { doc } = port.getState();
    const walk = vi.spyOn(Object.getPrototypeOf(doc) as typeof doc, "descendants");
    try {
      const walksOf = (tr: Parameters<typeof port.dispatch>[0]) => {
        walk.mockClear();
        act(() => port.dispatch(tr));
        return walk.mock.calls.length;
      };
      const moved = walksOf(
        port.getState().tr.setSelection(TextSelection.create(doc, doc.content.size - 2)),
      );
      const edited = walksOf(port.getState().tr.insertText("x", doc.content.size - 1));
      expect(edited).toBeGreaterThan(0);
      expect(moved).toBe(0);
    } finally {
      walk.mockRestore();
    }
  });
});
