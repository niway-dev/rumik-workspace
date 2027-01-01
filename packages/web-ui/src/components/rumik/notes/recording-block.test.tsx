import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorHandle,
  type DescriptionEditorViewProps,
} from "../description-editor-view";
import type { NodeViewRenderer } from "@tiptap/react";
import type { RecordingBlockHost } from "./recording-block-context";

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

type NodeView = ReturnType<NodeViewRenderer>;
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

  it("appends a pause to the block without replacing the ones it holds", async () => {
    const note = setup([recording({ startedAt: 1000, durationMs: 5000 })]);
    await editable();
    act(() => {
      note.handle.current!.updateRecordingBlock("rec-1", {
        appendPause: { offsetMs: 2000, durationMs: 30_000 },
      });
      note.handle.current!.updateRecordingBlock("rec-1", {
        appendPause: { offsetMs: 4000, durationMs: 5000 },
      });
    });
    expect(note.doc()[0]?.attrs?.pauses).toEqual([
      { offsetMs: 2000, durationMs: 30_000 },
      { offsetMs: 4000, durationMs: 5000 },
    ]);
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
    await userEvent.click(screen.getByRole("button", { name: "Show 2 more lines" }));
    expect(screen.getByText("five")).toBeInTheDocument();
    expect(screen.getByText("01:05")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Summarize" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(onSummarize).toHaveBeenCalledWith("rec-1");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onRecord).toHaveBeenCalledWith("meeting", "rec-1");
  });

  it("offers no action the host cannot do", async () => {
    setup([long]);
    await editable();
    for (const name of ["Summarize", "Continue", "Play audio", "Stop and save"]) {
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
    drag(screen.getByText("01:05"));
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
    await userEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    expect(onStop).toHaveBeenCalled();
  });

  it("offers Pause and keeps the clock live while listening", async () => {
    const onPause = vi.fn();
    const active: RecordingBlockHost["active"] = {
      recordingId: "rec-1",
      phase: "listening",
      kind: "meeting",
      startedAt: Date.now() - 10_000,
      baseMs: 60_000,
      elapsedMs: 4_000,
      resumedAt: Date.now() - 2_000,
    };
    setup([long], { recordingBlock: { active, onPause } });
    await editable();
    expect(screen.getByText("01:06")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(onPause).toHaveBeenCalled();
  });

  it("shows a paused session with a frozen clock, Resume, Stop and the closing countdown", async () => {
    const onStop = vi.fn();
    const onResume = vi.fn();
    const onPause = vi.fn();
    const active: RecordingBlockHost["active"] = {
      recordingId: "rec-1",
      phase: "paused",
      kind: "meeting",
      startedAt: Date.now() - 90_000,
      baseMs: 60_000,
      elapsedMs: 5_000,
      resumedAt: null,
      pauseStopAt: Date.now() + 59 * 60_000,
    };
    const { container } = setup([long], {
      recordingBlock: { active, onStop, onResume, onPause },
    });
    await editable();
    expect(screen.getByText("Paused")).toBeInTheDocument();
    expect(screen.getByText("01:05")).toBeInTheDocument();
    expect(container.querySelector("[data-recording-paused]")).toHaveTextContent("59 min");
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(onResume).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    expect(onStop).toHaveBeenCalled();
    const card = container.querySelector("[data-recording-block] > div");
    expect(card?.getAttribute("data-state")).toBe("live");
  });

  it("previews the words being heard, and listens again once they are committed", async () => {
    const active: RecordingBlockHost["active"] = {
      recordingId: "rec-1",
      phase: "listening",
      kind: "meeting",
      startedAt: Date.now(),
      baseMs: 0,
      partial: { speaker: "them", text: "hello ther" },
    };
    const { rerender } = setup([long], { recordingBlock: { active } });
    await editable();
    expect(screen.getByText("hello ther")).toBeInTheDocument();
    expect(screen.queryByText("Listening…")).toBeNull();

    rerender(
      <DescriptionEditorView
        presentation="page"
        heading={null}
        ariaLabel="Note body"
        body={{ rev: 1, content: { type: "doc", content: [long] } }}
        onSave={async () => ({ status: "saved", rev: 2 })}
        onReload={async () => undefined}
        onNotify={() => {}}
        recordingBlock={{ active: { ...active, partial: null } }}
      />,
    );
    await waitFor(() => expect(screen.getByText("Listening…")).toBeInTheDocument());
    expect(screen.queryByText("hello ther")).toBeNull();
  });

  it("stamps the words being heard with when they started, else with the clock", async () => {
    const active: NonNullable<RecordingBlockHost["active"]> = {
      recordingId: "rec-1",
      phase: "listening",
      kind: "meeting",
      startedAt: Date.now(),
      baseMs: 0,
      elapsedMs: 86_000,
      resumedAt: Date.now(),
      partial: { speaker: "them", text: "hello ther", atMs: 82_000 },
    };
    const { container } = setup([long], { recordingBlock: { active } });
    await editable();
    const stamp = () => container.querySelector("[data-recording-partial]")?.textContent ?? "";
    expect(stamp()).toContain("01:22");
    expect(stamp()).not.toContain("01:26");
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

  it("replaces every line of a recording in one step", async () => {
    const note = setup([long]);
    await editable();
    act(() => {
      expect(
        note.handle.current!.replaceRecordingLines("rec-1", [line("them", "Again", 4000)], 9000),
      ).toBe(true);
    });
    expect(note.doc()[0]?.attrs).toMatchObject({
      lines: [line("them", "Again", 4000)],
      durationMs: 9000,
    });
    // A recording the note no longer holds has nothing to replace.
    act(() => {
      expect(note.handle.current!.replaceRecordingLines("gone", [line("me", "x", 0)])).toBe(true);
    });
  });
});

describe("recording card with saved audio", () => {
  const part = (over: Record<string, unknown> = {}) => ({
    audioId: "a1",
    url: "rumik-audio://localhost/a1",
    durationMs: 65_000,
    createdAt: 2000,
    stereo: false,
    hasPeaks: true,
    ...over,
  });
  const audioOf = (over: Partial<RecordingBlockHost["audio"]> = {}) => ({
    parts: [part()],
    loadPeaks: async () => [0, 127, 64, 10],
    deleteAll: async () => {},
    ...over,
  });
  const finished = recording({ startedAt: 1000, durationMs: 65_000, lines: [] });

  it("regenerates the transcript of a recording with no lines", async () => {
    const retranscribe = vi.fn(async () => [line("me", "Regenerated", 3000)]);
    const note = setup([finished], {
      recordingBlock: { audio: audioOf({ retranscribe }) },
    });
    await editable();
    expect(screen.getByText("No speech was transcribed.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Regenerate transcript" }));
    expect(retranscribe).toHaveBeenCalledWith(["a1"]);
    await waitFor(() => expect(screen.getByText("Regenerated")).toBeInTheDocument());
    expect(note.doc()[0]?.attrs?.lines).toEqual([line("me", "Regenerated", 3000)]);
    expect(note.doc()[0]?.attrs?.durationMs).toBe(65_000);
  });

  it("says so when a transcript cannot be regenerated", async () => {
    const retranscribe = vi.fn(async () => {
      throw new Error("no model");
    });
    setup([finished], { recordingBlock: { audio: audioOf({ retranscribe }) } });
    await editable();
    await userEvent.click(screen.getByRole("button", { name: "Regenerate transcript" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The transcript could not be regenerated.",
    );
  });

  it("offers no way to regenerate without audio or without the host's command", async () => {
    setup([finished]);
    await editable();
    expect(screen.queryByRole("button", { name: "Regenerate transcript" })).toBeNull();
    setup([finished], { recordingBlock: { audio: audioOf() } });
    await waitFor(() => expect(screen.getAllByText("No speech was transcribed.")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Regenerate transcript" })).toBeNull();
  });

  it("copies the path of its own audio from the menu", async () => {
    const copyPaths = vi.fn(async () => {});
    const other = part({ audioId: "a0", createdAt: 500 });
    setup([finished], {
      recordingBlock: { audio: audioOf({ parts: [other, part()], copyPaths }) },
    });
    await editable();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy audio path" }));
    expect(copyPaths).toHaveBeenCalledExactlyOnceWith(["a1"]);
    expect(await screen.findByRole("button", { name: "Audio path copied" })).toBeInTheDocument();
  });

  it("shows no result of a copy that ends after the menu closed", async () => {
    let finish = () => {};
    const copyPaths = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    setup([finished], { recordingBlock: { audio: audioOf({ copyPaths }) } });
    await editable();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy audio path" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Copy audio path" })).toBeNull(),
    );
    await act(async () => finish());
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(await screen.findByRole("button", { name: "Copy audio path" })).toBeInTheDocument();
  });

  it("says so when the audio path cannot be copied", async () => {
    const copyPaths = vi.fn(async () => {
      throw new Error("gone");
    });
    setup([finished], { recordingBlock: { audio: audioOf({ copyPaths }) } });
    await editable();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy audio path" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The audio path could not be copied.",
    );
  });

  it("loads the audio's metadata and offers a seek slider and clickable timestamps", async () => {
    setup(
      [recording({ startedAt: 1000, durationMs: 65_000, lines: [line("me", "Short", 13_000)] })],
      {
        recordingBlock: { audio: audioOf() },
      },
    );
    await editable();
    const audio = document.querySelector("audio");
    expect(audio?.getAttribute("preload")).toBe("metadata");
    const slider = await screen.findByRole("slider", { name: "Seek in the audio" });
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "65");
    expect(screen.getByRole("button", { name: "00:13" })).toBeInTheDocument();
  });
});

describe("recording card live states", () => {
  const base = {
    recordingId: "rec-1",
    kind: "meeting" as const,
    startedAt: Date.now(),
    baseMs: 0,
  };
  const live = (over: Record<string, unknown>) =>
    ({ ...base, phase: "listening", ...over }) as NonNullable<RecordingBlockHost["active"]>;

  it("mutes the mic through the host and disables the button when not recording", async () => {
    const onMuteMic = vi.fn();
    const first = setup([recording({})], {
      recordingBlock: { active: live({ micMuted: false }), onMuteMic, onPause: () => {} },
    });
    await editable();
    await userEvent.click(screen.getByRole("button", { name: /^Mute in this recording/ }));
    expect(onMuteMic).toHaveBeenCalledWith(true);
    first.unmount();
    const second = setup([recording({})], {
      recordingBlock: { active: live({ phase: "paused", micMuted: true }), onMuteMic },
    });
    await editable();
    expect(second.container.querySelector('[data-recording-control="mute"]')).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("counts the silence down and keeps the recording on request", async () => {
    const onKeepRecording = vi.fn();
    const now = Date.now();
    const { container } = setup([recording({})], {
      recordingBlock: {
        active: live({ silence: { since: now - 300_000, stopAt: now + 272_000 } }),
        onKeepRecording,
      },
    });
    await editable();
    expect(container.querySelector("[data-recording-silence]")).toHaveTextContent("04:32");
    await userEvent.click(screen.getByRole("button", { name: "Keep recording" }));
    expect(onKeepRecording).toHaveBeenCalled();
  });

  it("offers no Keep button when the host will not stop the recording by itself", async () => {
    const now = Date.now();
    setup([recording({})], {
      recordingBlock: {
        active: live({ silence: { since: now - 300_000, stopAt: null } }),
        onKeepRecording: () => {},
      },
    });
    await editable();
    expect(screen.queryByRole("button", { name: "Keep recording" })).toBeNull();
  });

  it("says nothing about listening while starting or paused", async () => {
    setup([recording({})], { recordingBlock: { active: live({ phase: "starting" }) } });
    await editable();
    expect(screen.queryByText("Listening…")).toBeNull();
    expect(screen.getByText(/Speak when/)).toBeInTheDocument();
  });

  it("shows a pause divider and the day the finished recording was made", async () => {
    const { container } = setup(
      [
        recording({
          startedAt: Date.now(),
          durationMs: 90_000,
          lines: [line("me", "Before", 1000), line("them", "After", 70_000)],
          pauses: [{ offsetMs: 30_000, durationMs: 120_000 }],
        }),
      ],
      { recordingBlock: { onRecord: () => {} } },
    );
    await editable();
    expect(container.querySelector("[data-recording-pause]")).toHaveTextContent("2 min");
    expect(screen.getByText(/Today/)).toBeInTheDocument();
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

describe("copying a transcript", () => {
  const LINES = Array.from({ length: 6 }, (_, index) =>
    line(index % 2 === 0 ? "me" : "them", `Line ${index + 1}`, index * 65_000),
  );

  it("copies every line of a meeting with its time and speaker, the collapsed ones included", async () => {
    const user = userEvent.setup();
    setup([recording({ durationMs: 400_000, lines: LINES })]);
    await user.click(await screen.findByRole("button", { name: "Copy transcript" }));
    expect(await navigator.clipboard.readText()).toBe(
      [
        "[00:00] Me: Line 1",
        "[01:05] Them: Line 2",
        "[02:10] Me: Line 3",
        "[03:15] Them: Line 4",
        "[04:20] Me: Line 5",
        "[05:25] Them: Line 6",
      ].join("\n"),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Copied");
  });

  it("copies only the words of a voice note", async () => {
    const user = userEvent.setup();
    setup([
      recording({
        kind: "voice",
        durationMs: 7000,
        lines: [line("me", "First idea.", 0), line("me", "Second idea.", 4000)],
      }),
    ]);
    await user.click(await screen.findByRole("button", { name: "Copy transcript" }));
    expect(await navigator.clipboard.readText()).toBe("First idea.\nSecond idea.");
  });

  it("says so when the clipboard refuses", async () => {
    const user = userEvent.setup();
    setup([recording({ durationMs: 7000, lines: LINES })]);
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
    await user.click(await screen.findByRole("button", { name: "Copy transcript" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "The transcript could not be copied.",
    );
  });

  it("keeps saying Copied for the whole time after a second press", async () => {
    const user = userEvent.setup();
    setup([recording({ durationMs: 7000, lines: LINES })]);
    const button = await screen.findByRole("button", { name: "Copy transcript" });
    await user.click(button);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await user.click(button);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/^$/), {
      timeout: 1500,
    });
  });

  it.each(["listening", "paused"] as const)("offers no copy while %s", async (phase) => {
    setup([recording({ durationMs: 7000, lines: LINES })], {
      recordingBlock: {
        active: { recordingId: "rec-1", phase, kind: "meeting", startedAt: 0, baseMs: 0 },
      },
    });
    await screen.findByText("Line 6");
    expect(screen.queryByRole("button", { name: "Copy transcript" })).toBeNull();
  });

  it("offers no copy without a transcript", async () => {
    setup([recording({ durationMs: 7000 })]);
    await screen.findByText("No speech was transcribed.");
    expect(screen.queryByRole("button", { name: "Copy transcript" })).toBeNull();
  });
});

describe("selecting a transcript", () => {
  const card = async () => {
    setup([recording({ lines: [line("me", "Hello there", 0)] })]);
    await editable();
    const words = screen.getByText("Hello there");
    const block = words.closest<HTMLElement>(".react-renderer")!;
    const view = (block as unknown as { pmViewDesc: { spec: NodeView } }).pmViewDesc.spec;
    return { words, block, view };
  };

  it("keeps a press and a copy on the words from the editor, and leaves it the rest of the card", async () => {
    const { words, block, view } = await card();
    const stops = (type: string, target: HTMLElement) => {
      let stopped: boolean | undefined;
      target.addEventListener(type, (event) => (stopped = view.stopEvent!(event)), { once: true });
      fireEvent(target, new Event(type, { bubbles: true }));
      return stopped;
    };
    expect(["mousedown", "copy", "cut"].map((type) => stops(type, words))).toEqual([
      true,
      true,
      true,
    ]);
    expect(["mousedown", "copy"].map((type) => stops(type, block))).toEqual([false, false]);
  });

  it("keeps the editor from reading a selection of the words as its own", async () => {
    const { words, block, view } = await card();
    const selection = { type: "selection", target: block } as const;
    window.getSelection()!.selectAllChildren(words);
    expect(view.ignoreMutation!(selection)).toBe(true);
    window.getSelection()!.removeAllRanges();
    expect(view.ignoreMutation!(selection)).toBe(false);
  });

  it("is not draggable, so a drag over the words selects them", async () => {
    const { words, block } = await card();
    expect(block).not.toHaveAttribute("draggable", "true");
    expect(fireEvent.dragStart(words)).toBe(false);
  });
});
