import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorHandle,
  type DescriptionEditorViewProps,
} from "../description-editor-view";
import type { RecordingBlockHost } from "./recording-block-context";

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };

const paragraph = (text = ""): Json =>
  text === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text }] };
const recording = (attrs: Record<string, unknown>): Json => ({
  type: "recordingBlock",
  attrs: { recordingId: "rec-1", kind: "meeting", ...attrs },
});
const line = (speaker: string, text: string, offsetMs: number) => ({ speaker, text, offsetMs });

function setup(content: Json[], props: Partial<DescriptionEditorViewProps> = {}) {
  const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
    status: "saved",
    rev: 2,
  }));
  const handle = createRef<DescriptionEditorHandle>();
  const view = render(
    <DescriptionEditorView
      presentation="page"
      heading={null}
      ariaLabel="Note body"
      body={{ rev: 1, content: { type: "doc", content } }}
      onSave={onSave}
      onReload={async () => undefined}
      onNotify={() => {}}
      editorHandleRef={handle}
      recordingBlock={{}}
      {...props}
    />,
  );
  const doc = () => (handle.current!.getContent() as { content: Json[] }).content;
  return { onSave, handle, doc, ...view };
}

const editable = async () => {
  const node = await screen.findByRole("textbox", { name: "Note body" });
  await waitFor(() => expect(node).toHaveAttribute("contenteditable", "true"));
  return node;
};
const types = (nodes: Json[]) => nodes.map((node) => node.type);
const session = (recordingId: string, startedAt: number) => ({
  recordingId,
  kind: "meeting" as const,
  title: "Weekly",
  startedAt,
});

describe("recording methods of the editor", () => {
  it("adds spoken lines to their recording without taking the focus or touching the text", async () => {
    const note = setup([paragraph("My own notes")]);
    const body = await editable();
    act(() => {
      expect(note.handle.current!.openRecordingSession(session("rec-1", 1000))).toBe(true);
      expect(note.handle.current!.appendRecordingLine("rec-1", line("me", "Hello", 2000))).toBe(
        true,
      );
    });
    expect(body).not.toHaveFocus();
    const nodes = note.doc();
    expect(nodes.find((node) => node.type === "paragraph")?.content?.[0]?.text).toBe(
      "My own notes",
    );
    const block = nodes.find((node) => node.type === "recordingBlock")!;
    expect(block.attrs).toMatchObject({
      title: "Weekly",
      durationMs: 2000,
      lines: [line("me", "Hello", 2000)],
    });
    await waitFor(() => expect(note.onSave).toHaveBeenCalled());
    expect(screen.getByText("Hello")).toBeInTheDocument();
  });

  it("counts a continued recording as one more segment and keeps its first start", async () => {
    const note = setup([recording({ startedAt: 1000, durationMs: 5000 })]);
    await editable();
    act(() => {
      note.handle.current!.openRecordingSession(session("rec-1", 9000));
      // The same session told twice changes nothing.
      note.handle.current!.openRecordingSession(session("rec-1", 9000));
    });
    const block = note.doc().find((node) => node.type === "recordingBlock")!;
    expect(block.attrs).toMatchObject({ startedAt: 1000, resumedAt: [9000], segments: 2 });
    // A late duration never shortens the recording.
    act(() => {
      note.handle.current!.updateRecordingBlock("rec-1", { durationMs: 10 });
    });
    expect(note.doc()[0]?.attrs?.durationMs).toBe(5000);
  });

  it("keeps the start of a session that left no lines and no length, for its audio", async () => {
    const note = setup([recording({ startedAt: 1000 })]);
    await editable();
    act(() => {
      note.handle.current!.openRecordingSession(session("rec-1", 9000));
    });
    expect(note.doc()[0]?.attrs).toMatchObject({
      startedAt: 1000,
      resumedAt: [9000],
      segments: 2,
    });
  });

  it("asks for no retry for a deleted recording, so the next one still gets its length", async () => {
    const note = setup([recording({ recordingId: "rec-2", startedAt: 1000, durationMs: 5000 })]);
    await editable();
    act(() => {
      expect(note.handle.current!.updateRecordingBlock("deleted", { durationMs: 8000 })).toBe(true);
      expect(note.handle.current!.updateRecordingBlock("rec-2", { durationMs: 9000 })).toBe(true);
    });
    expect(note.doc()[0]?.attrs?.durationMs).toBe(9000);
    act(() => {
      note.handle.current!.updateRecordingBlock("rec-2", { durationMs: undefined });
    });
    expect(note.doc()[0]?.attrs?.durationMs).toBe(9000);
  });

  it("asks for a retry while the note is read-only", async () => {
    const note = setup([recording({ startedAt: 1000 })], { readOnly: true });
    await screen.findByRole("textbox", { name: "Note body" });
    expect(note.handle.current!.updateRecordingBlock("rec-1", { durationMs: 8000 })).toBe(false);
  });

  it("recreates a block that was deleted while its session still runs", async () => {
    const note = setup([paragraph("Kept")]);
    await editable();
    act(() => {
      expect(
        note.handle.current!.appendRecordingLine(
          "gone",
          line("them", "Still heard", 0),
          session("gone", 1000),
        ),
      ).toBe(true);
    });
    expect(types(note.doc())).toContain("recordingBlock");
  });

  it("refuses every change while read-only", async () => {
    const note = setup([paragraph("Kept")], { readOnly: true });
    await screen.findByRole("textbox", { name: "Note body" });
    expect(note.handle.current!.insertRecordingBlock({ kind: "voice" })).toBe(false);
    expect(note.handle.current!.runCommand("todo-list")).toBe(false);
    expect(types(note.doc())).toEqual(["paragraph"]);
  });

  it("gives a second block with the same recording its own id", async () => {
    const note = setup([recording({})]);
    await editable();
    act(() => {
      note.handle.current!.insertRecordingBlock({ recordingId: "rec-1" });
    });
    const ids = note
      .doc()
      .filter((node) => node.type === "recordingBlock")
      .map((node) => node.attrs?.recordingId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("runs a toolbar command on the line, or on a new one when asked", async () => {
    const note = setup([paragraph("First")]);
    await editable();
    act(() => {
      expect(note.handle.current!.runCommand("heading-1")).toBe(true);
    });
    expect(types(note.doc())[0]).toBe("heading");
    act(() => {
      expect(note.handle.current!.runCommand("todo-list", { newBlock: true })).toBe(true);
    });
    expect(types(note.doc()).slice(0, 2)).toEqual(["heading", "taskList"]);
  });
});

describe("recording card", () => {
  const long = recording({
    title: "Standup",
    startedAt: 1000,
    durationMs: 65_000,
    segments: 2,
    lines: ["one", "two", "three", "four", "five", "six"].map((text, index) =>
      line(index % 2 === 0 ? "me" : "them", text, index * 1000),
    ),
  });

  it("collapses a long transcript and summarizes its own recording", async () => {
    const onSummarize = vi.fn();
    const onRecord = vi.fn();
    setup([long], { recordingBlock: { onSummarize, onRecord } });
    await editable();
    expect(screen.queryByText("five")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show 2 more lines · 2 segments" }));
    expect(screen.getByText("five")).toBeInTheDocument();
    expect(screen.getByText("Meeting · Me + Them · 01:05 · 2 segments")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(onSummarize).toHaveBeenCalledWith("rec-1");
    await userEvent.click(screen.getByRole("button", { name: "Continue recording" }));
    expect(onRecord).toHaveBeenCalledWith("meeting", "rec-1");
  });

  it("offers no action the host cannot do", async () => {
    setup([long]);
    await editable();
    for (const name of ["Summarize", "Continue recording", "Play audio", "Stop"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("has no action row under a short recording the host can do nothing with", async () => {
    const { container } = setup([
      recording({ startedAt: 1000, durationMs: 1000, lines: [line("me", "Short", 0)] }),
    ]);
    await editable();
    expect(screen.getByText("Short")).toBeInTheDocument();
    expect(container.querySelector("[data-recording-actions]")).toBeNull();
  });

  it("is dragged by what it only shows, never by its title or buttons", async () => {
    setup([long, recording({ recordingId: "rec-2" })], { recordingBlock: { onRecord: () => {} } });
    await editable();
    const setDragImage = vi.fn();
    const drag = (target: Element) =>
      fireEvent.dragStart(target, { dataTransfer: { setDragImage } });
    drag(screen.getByDisplayValue("Standup"));
    drag(screen.getByRole("button", { name: "Start recording" }));
    expect(setDragImage).not.toHaveBeenCalled();
    drag(screen.getByText("Meeting · Me + Them · 01:05 · 2 segments"));
    expect(setDragImage).toHaveBeenCalledTimes(1);
  });

  it("shows the running session with its Stop button", async () => {
    const onStop = vi.fn();
    const active: RecordingBlockHost["active"] = {
      recordingId: "rec-1",
      phase: "listening",
      kind: "meeting",
      startedAt: Date.now(),
      baseMs: 60_000,
    };
    setup([long], { recordingBlock: { active, onStop, onSummarize: () => {} } });
    await editable();
    expect(screen.getByText("Listening…")).toBeInTheDocument();
    expect(screen.getByText("six")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Summarize" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalled();
  });

  it("starts a ready block with the kind chosen on it", async () => {
    const onRecord = vi.fn();
    const note = setup([recording({})], { recordingBlock: { onRecord } });
    await editable();
    await userEvent.click(screen.getByRole("button", { name: "Voice" }));
    await userEvent.click(screen.getByRole("button", { name: "Start recording" }));
    expect(onRecord).toHaveBeenCalledWith("voice", "rec-1");
    expect(note.doc()[0]?.attrs?.kind).toBe("voice");
  });
});

describe("empty note", () => {
  it("shows the host's start in place of the hint until there is something to read", async () => {
    const note = setup([paragraph()], { emptyState: <p>Start here</p> });
    await editable();
    expect(screen.getByText("Start here")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-page-hint")).not.toBeInTheDocument();
    act(() => {
      note.handle.current!.insertRecordingBlock({ kind: "voice" });
    });
    await waitFor(() => expect(screen.queryByText("Start here")).not.toBeInTheDocument());
  });
});
