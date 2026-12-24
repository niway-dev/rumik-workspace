import type {
  DictationLevels,
  DictationNotice,
  DictationPhase,
  DictationStateChanged,
  SttTranscriptPartial,
  SttTranscriptSegment,
} from "@/bindings";
import type { RecordingLine } from "@rumik/markdown";
import { NOTE_BODY_LIMIT_BYTES } from "@rumik/sync-react";
import type { RecordingSessionTarget } from "@rumik/web-ui";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STOP_GRACE_MS,
  DictationController,
  SINK_RETRY_LIMIT,
  SINK_RETRY_MS,
  type DictationApi,
  type DictationSink,
  type DictationTimers,
} from "./dictation-controller";
import { DICTATION_HEADROOM_BYTES, appendedBytes } from "./rollover";

const FULL = NOTE_BODY_LIMIT_BYTES - DICTATION_HEADROOM_BYTES - 5;

class FakeSink implements DictationSink {
  texts: string[] = [];
  accepting = true;
  constructor(public bytes = 100) {}
  appendParagraphParts?(parts: readonly { text: string; code?: boolean }[]): boolean;
  appendParagraph(text: string): boolean {
    if (!this.accepting) return false;
    this.texts.push(text);
    this.bytes += appendedBytes(text);
    return true;
  }
  bodyBytes(): number {
    return this.bytes;
  }
}

function setup(
  options: {
    titles?: Record<string, string>;
    viewing?: boolean;
    autoSinks?: boolean;
    createFails?: number;
    retargetFails?: number;
  } = {},
) {
  const stateListeners = new Set<(state: DictationStateChanged) => void>();
  const segmentListeners = new Set<(segment: SttTranscriptSegment) => void>();
  const partialListeners = new Set<(partial: SttTranscriptPartial) => void>();
  const noticeListeners = new Set<(notice: DictationNotice) => void>();
  const levelListeners = new Set<(levels: DictationLevels) => void>();
  const api = {
    start: vi.fn(async () => {}),
    startMeeting: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    setMicMuted: vi.fn(async (_muted: boolean) => {}),
    keepRecording: vi.fn(async () => {}),
    retarget: vi.fn(async (_noteId: string) => {
      if ((options.retargetFails ?? 0) > 0) {
        options.retargetFails = (options.retargetFails ?? 0) - 1;
        throw new Error("no session");
      }
    }),
    status: vi.fn(async () => stateOf("idle")),
    onStateChanged: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onSegment: (listener) => {
      segmentListeners.add(listener);
      return () => segmentListeners.delete(listener);
    },
    onPartial: (listener) => {
      partialListeners.add(listener);
      return () => partialListeners.delete(listener);
    },
    onLevels: (listener) => {
      levelListeners.add(listener);
      return () => levelListeners.delete(listener);
    },
    onNotice: (listener) => {
      noticeListeners.add(listener);
      return () => noticeListeners.delete(listener);
    },
  } satisfies DictationApi;

  const timers: { ms: number; fn: () => void; cleared: boolean }[] = [];
  const fakeTimers: DictationTimers = {
    setTimeout: (fn, ms) => {
      const entry = { ms, fn, cleared: false };
      timers.push(entry);
      return entry;
    },
    clearTimeout: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
  };
  const fire = (ms: number) => {
    for (const entry of timers.filter((t) => t.ms === ms && !t.cleared)) {
      entry.cleared = true;
      entry.fn();
    }
  };

  const sinks = new Map<string, FakeSink>();
  const titles = options.titles ?? {};
  let created = 0;
  let clockMs = 0;
  let controller!: DictationController;
  const createContinuationNote = vi.fn(async (_title: string, _paragraphs: string[]) => {
    if ((options.createFails ?? 0) > 0) {
      options.createFails = (options.createFails ?? 0) - 1;
      throw new Error("offline");
    }
    const id = `cont-${++created}`;
    if (options.autoSinks) {
      const sink = new FakeSink();
      sinks.set(id, sink);
      queueMicrotask(() => controller.registerSink(id, sink));
    }
    return id;
  });
  const openNote = vi.fn<(noteId: string) => void>();
  controller = new DictationController({
    api,
    createContinuationNote,
    openNote,
    profileKey: () => "profile-1",
    noteTitle: (noteId) => titles[noteId] ?? "",
    isViewing: () => options.viewing ?? true,
    timers: fakeTimers,
    now: () => clockMs,
  });

  const stateOf = (
    phase: DictationPhase,
    extra: Partial<DictationStateChanged> = {},
  ): DictationStateChanged => ({
    phase,
    mode: "dictation",
    sessionId: phase === "idle" ? "" : "s1",
    noteId: phase === "idle" ? null : "n1",
    device: null,
    savingAudio: false,
    error: null,
    elapsedMs: null,
    micMuted: false,
    silence: null,
    pauseStopInMs: null,
    ...extra,
  });
  const emitState = (phase: DictationPhase, extra: Partial<DictationStateChanged> = {}) => {
    for (const listener of stateListeners) listener(stateOf(phase, extra));
  };
  let seq = 0;
  const emitSegment = (
    text: string,
    sessionId = "s1",
    noteId = "n1",
    speaker: SttTranscriptSegment["speaker"] = null,
    startMs: number | null = null,
  ) => {
    for (const listener of segmentListeners)
      listener({ sessionId, noteId, seq: seq++, text, speaker, startMs });
  };
  const emitNotice = (kind: string, message: string, sessionId = "s1") => {
    for (const listener of noticeListeners) listener({ sessionId, kind, message });
  };
  const emitLevels = (me: number | null, them: number | null = null, sessionId = "s1") => {
    for (const listener of levelListeners) listener({ sessionId, me, them });
  };
  const emitPartial = (
    text: string,
    sessionId = "s1",
    noteId = "n1",
    speaker: SttTranscriptPartial["speaker"] = null,
    startMs: number | null = null,
  ) => {
    for (const listener of partialListeners)
      listener({ sessionId, noteId, text, speaker, startMs });
  };
  const sink = (noteId: string, bytes?: number) => {
    const entry = new FakeSink(bytes);
    sinks.set(noteId, entry);
    const unregister = controller.registerSink(noteId, entry);
    return { sink: entry, unregister };
  };
  return {
    controller,
    api,
    openNote,
    createContinuationNote,
    sinks,
    timers,
    fire,
    emitState,
    emitSegment,
    emitPartial,
    emitNotice,
    emitLevels,
    sink,
    setClock: (ms: number) => {
      clockMs = ms;
    },
    stateListeners,
    segmentListeners,
    noticeListeners,
  };
}

describe("DictationController delivery", () => {
  it("delivers segments to the target note's sink in arrival order", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    t.emitSegment("one");
    t.emitSegment("two");
    t.emitSegment("three");
    await t.controller.settled();
    expect(sink.texts).toEqual(["one", "two", "three"]);
  });

  it("buffers while no sink is registered and flushes in order when it registers", async () => {
    const t = setup();
    t.emitState("listening");
    t.emitSegment("one");
    t.emitSegment("two");
    await t.controller.settled();
    expect(t.openNote).not.toHaveBeenCalled();
    const { sink } = t.sink("n1");
    t.emitSegment("three");
    await t.controller.settled();
    expect(sink.texts).toEqual(["one", "two", "three"]);
  });

  it("opens the note when text is still unflushed 3 s after dictation went idle", async () => {
    const t = setup();
    t.emitState("listening");
    t.emitSegment("lost?");
    t.emitState("idle");
    expect(t.timers.some((entry) => entry.ms === 3000)).toBe(true);
    expect(t.openNote).not.toHaveBeenCalled();
    t.fire(3000);
    expect(t.openNote).toHaveBeenCalledExactlyOnceWith("n1");
    // The note opens, its screen registers the sink, and the text lands.
    const { sink } = t.sink("n1");
    await t.controller.settled();
    expect(sink.texts).toEqual(["lost?"]);
  });

  it("does not open the note when the sink took everything before the grace time", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    t.emitSegment("fine");
    t.emitState("idle");
    t.fire(3000);
    await t.controller.settled();
    expect(t.openNote).not.toHaveBeenCalled();
    expect(sink.texts).toEqual(["fine"]);
  });

  it("keeps text queued when the sink refuses, then delivers it in order once it accepts", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    sink.accepting = false;
    t.emitSegment("one");
    await t.controller.settled();
    expect(sink.texts).toEqual([]);
    t.emitSegment("two");
    await t.controller.settled();
    expect(sink.texts).toEqual([]);
    sink.accepting = true;
    t.emitSegment("three");
    await t.controller.settled();
    expect(sink.texts).toEqual(["one", "two", "three"]);
  });

  it("queues a typed line until the note's editor mounts and keeps it after earlier phrases", async () => {
    const t = setup();
    t.emitState("listening");
    t.emitSegment("spoken");
    t.controller.appendUserLine("n1", [{ text: "00:52", code: true }, { text: " call back" }]);
    await t.controller.settled();
    const lines: unknown[] = [];
    const sink = new FakeSink();
    sink.appendParagraphParts = (parts) => (lines.push(parts), true);
    t.controller.registerSink("n1", sink);
    await t.controller.settled();
    expect(sink.texts).toEqual(["spoken"]);
    expect(lines).toEqual([[{ text: "00:52", code: true }, { text: " call back" }]]);
  });

  it("writes a typed line as plain text into a sink that cannot take runs", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.controller.appendUserLine("n1", [{ text: "01:26", code: true }, { text: " note" }]);
    await t.controller.settled();
    expect(sink.texts).toEqual(["01:26 note"]);
  });

  it("retries a refusing sink on its own, so text shows without another phrase", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    sink.accepting = false;
    t.emitSegment("one");
    await t.controller.settled();
    expect(sink.texts).toEqual([]);
    sink.accepting = true;
    t.fire(SINK_RETRY_MS);
    await t.controller.settled();
    expect(sink.texts).toEqual(["one"]);
  });

  it("stops retrying a sink that never accepts after the limit", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    sink.accepting = false;
    t.emitSegment("one");
    for (let i = 0; i < SINK_RETRY_LIMIT + 5; i += 1) {
      await t.controller.settled();
      t.fire(SINK_RETRY_MS);
    }
    await t.controller.settled();
    expect(t.timers.filter((entry) => entry.ms === SINK_RETRY_MS)).toHaveLength(SINK_RETRY_LIMIT);
    expect(sink.texts).toEqual([]);
  });

  it("ignores blank segments and splits an oversized one into paragraphs", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    t.emitSegment("   ");
    t.emitSegment("Sentence number one is here. ".repeat(1500));
    await t.controller.settled();
    expect(sink.texts.length).toBeGreaterThan(1);
    expect(sink.texts.every((text) => text.endsWith("."))).toBe(true);
  });

  it("ignores segments and notices of a replaced session", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening", { sessionId: "s1" });
    t.emitState("listening", { sessionId: "s2" });
    t.emitSegment("stale", "s1");
    t.emitNotice("decode", "stale notice", "s1");
    t.emitSegment("fresh", "s2");
    await t.controller.settled();
    expect(sink.texts).toEqual(["fresh"]);
    expect(t.controller.getSnapshot().notices).toEqual([]);
  });

  it("keeps a notice without a session: a tray control refused after the session ended", async () => {
    const t = await setup();
    t.emitState("listening");
    t.emitNotice("resumeFailed", "not paused", "");
    expect(t.controller.getSnapshot().notices).toMatchObject([{ kind: "resumeFailed" }]);
  });

  it("mirrors the state into the snapshot and tells subscribers", async () => {
    const t = setup();
    const listener = vi.fn();
    t.controller.subscribe(listener);
    t.emitState("listening", { savingAudio: true });
    expect(t.controller.getSnapshot()).toMatchObject({
      phase: "listening",
      noteId: "n1",
      savingAudio: true,
      targetNoteId: "n1",
      error: null,
    });
    expect(listener).toHaveBeenCalled();
    t.emitNotice("backlog", "skipped audio");
    expect(t.controller.getSnapshot().notices).toMatchObject([
      { kind: "backlog", message: "skipped audio" },
    ]);
  });

  it("warns that a note is nearly full once, without blocking", async () => {
    const t = setup();
    const { sink } = t.sink("n1", Math.floor(NOTE_BODY_LIMIT_BYTES * 0.86));
    t.emitState("listening");
    t.emitSegment("one");
    t.emitSegment("two");
    await t.controller.settled();
    expect(sink.texts).toEqual(["one", "two"]);
    const near = t.controller.getSnapshot().notices.filter((entry) => entry.kind === "nearLimit");
    expect(near).toHaveLength(1);
  });
});

describe("DictationController meeting mode", () => {
  it("starts a meeting through its own command and mirrors the mode", async () => {
    const t = setup();
    await t.controller.start("n1", "meeting");
    expect(t.api.startMeeting).toHaveBeenCalledExactlyOnceWith("n1", "profile-1");
    expect(t.api.start).not.toHaveBeenCalled();
    t.emitState("listening", { mode: "meeting" });
    expect(t.controller.getSnapshot().mode).toBe("meeting");
    t.emitState("idle");
    expect(t.controller.getSnapshot().mode).toBe("dictation");
  });

  it("keeps the title outside the note in step with the block's title", async () => {
    const t = setup();
    await t.controller.start("n1", "meeting", { recordingId: "rec-1", title: "Release planning" });
    t.emitState("listening", { mode: "meeting" });
    expect(t.controller.getSnapshot().recordingTitle).toBe("Release planning");
    const seen = vi.fn();
    t.controller.subscribe(seen);
    t.controller.renameRecording("rec-1", "Release planning, platform team");
    expect(t.controller.getSnapshot().recordingTitle).toBe("Release planning, platform team");
    expect(seen).toHaveBeenCalledTimes(1);
    // Another recording's rename, and a repeat of the same title, change nothing.
    t.controller.renameRecording("rec-2", "Someone else");
    t.controller.renameRecording("rec-1", "Release planning, platform team");
    expect(t.controller.getSnapshot().recordingTitle).toBe("Release planning, platform team");
    expect(seen).toHaveBeenCalledTimes(1);
    // A cleared title is kept as empty: the segment falls back to the kind's name.
    t.controller.renameRecording("rec-1", "");
    expect(t.controller.getSnapshot().recordingTitle).toBe("");
    t.emitState("idle");
    t.controller.renameRecording("rec-1", "After the end");
    expect(t.controller.getSnapshot().recordingTitle).toBeNull();
  });

  it("starts plain dictation through the dictation command", async () => {
    const t = setup();
    await t.controller.start("n1");
    expect(t.api.start).toHaveBeenCalledExactlyOnceWith("n1", "profile-1");
    expect(t.api.startMeeting).not.toHaveBeenCalled();
  });

  it("falls back to dictation and keeps the error when the meeting cannot start", async () => {
    const t = setup();
    t.api.startMeeting.mockRejectedValueOnce(new Error("consent first"));
    await t.controller.start("n1", "meeting");
    const snapshot = t.controller.getSnapshot();
    expect(snapshot.mode).toBe("dictation");
    expect(snapshot.error).toBe("consent first");
    expect(snapshot.phase).toBe("idle");
  });

  it("writes each meeting phrase with its elapsed timestamp and speaker label, in arrival order", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.setClock(1_000);
    await t.controller.start("n1", "meeting");
    t.emitState("listening", { mode: "meeting" });
    t.emitSegment("hello there", "s1", "n1", "me");
    t.setClock(66_000);
    t.emitSegment("  hi, thanks  ", "s1", "n1", "them");
    t.emitSegment("   ", "s1", "n1", "them");
    await t.controller.settled();
    expect(sink.texts).toEqual(["[00:00] Me: hello there", "[01:05] Them: hi, thanks"]);
  });

  it("leaves a plain dictation phrase without a label", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    t.emitSegment("just me");
    await t.controller.settled();
    expect(sink.texts).toEqual(["just me"]);
  });
});

describe("DictationController rollover", () => {
  it("moves on to a continuation note once, in order, retargeting once", async () => {
    const t = setup({ titles: { n1: "Plan" } });
    const { sink: old } = t.sink("n1", 100);
    t.emitState("listening");
    t.emitSegment("A fits");
    await t.controller.settled();
    old.bytes = FULL;
    t.emitSegment("B rolls over");
    t.emitSegment("C follows");
    await t.controller.settled();

    expect(t.createContinuationNote).toHaveBeenCalledExactlyOnceWith("Plan (part 2)", [
      "Continued from: Plan",
    ]);
    expect(t.api.retarget).toHaveBeenCalledExactlyOnceWith("cont-1");
    expect(old.texts).toEqual(["A fits", "Continued in: Plan (part 2)"]);
    expect(t.openNote).toHaveBeenCalledExactlyOnceWith("cont-1");
    expect(t.controller.getSnapshot().targetNoteId).toBe("cont-1");

    // A later segment goes to the new note, behind the two that waited for its screen.
    t.emitSegment("D");
    const { sink: next } = t.sink("cont-1");
    await t.controller.settled();
    expect(next.texts).toEqual(["B rolls over", "C follows", "D"]);
  });

  it("does not navigate away when the member is not looking at the full note", async () => {
    const t = setup({ viewing: false });
    const { sink } = t.sink("n1", FULL);
    t.emitState("listening");
    t.emitSegment("text");
    await t.controller.settled();
    expect(sink.texts).toEqual(["Continued in: Untitled (part 2)"]);
    expect(t.openNote).not.toHaveBeenCalled();
    expect(t.createContinuationNote).toHaveBeenCalledWith("Untitled (part 2)", [
      "Continued from: Untitled",
    ]);
  });

  it("rolls over twice in a row, numbering the parts", async () => {
    const t = setup({ titles: { n1: "Plan", "cont-1": "Plan (part 2)" }, autoSinks: true });
    const { sink: first } = t.sink("n1", FULL);
    t.emitState("listening");
    t.emitSegment("one");
    await vi.waitFor(() => expect(t.sinks.get("cont-1")?.texts).toEqual(["one"]));
    t.sinks.get("cont-1")!.bytes = FULL;
    t.emitSegment("two");
    await vi.waitFor(() => expect(t.sinks.get("cont-2")?.texts).toEqual(["two"]));
    expect(t.createContinuationNote.mock.calls.map((call) => call[0])).toEqual([
      "Plan (part 2)",
      "Plan (part 3)",
    ]);
    expect(first.texts).toEqual(["Continued in: Plan (part 2)"]);
    expect(t.sinks.get("cont-1")!.texts).toEqual(["one", "Continued in: Plan (part 3)"]);
    expect(t.controller.getSnapshot().links).toEqual([
      { from: "n1", to: "cont-1" },
      { from: "cont-1", to: "cont-2" },
    ]);
    expect(t.api.retarget.mock.calls.map((call) => call[0])).toEqual(["cont-1", "cont-2"]);
  });

  it("puts a segment bigger than a whole note into continuation notes without dropping anything", async () => {
    const t = setup({ autoSinks: true });
    t.sink("n1", FULL);
    t.emitState("listening");
    const sentences = Array.from({ length: 22_000 }, (_, i) => `Sentence ${i} of a long talk.`);
    t.emitSegment(sentences.join(" "));
    await vi.waitFor(async () => {
      await t.controller.settled();
      const delivered = [...t.sinks.values()].flatMap((entry) => entry.texts);
      expect(delivered.filter((text) => !text.startsWith("Continued")).join(" ")).toBe(
        sentences.join(" "),
      );
    });
    for (const entry of t.sinks.values()) {
      expect(entry.bytes).toBeLessThanOrEqual(NOTE_BODY_LIMIT_BYTES);
      for (const text of entry.texts)
        expect(new TextEncoder().encode(text).length).toBeLessThan(16 * 1024);
    }
    expect(t.createContinuationNote.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the text, in order, when creating the note fails, and delivers it after a retry", async () => {
    const t = setup({ createFails: 1 });
    const { sink } = t.sink("n1", NOTE_BODY_LIMIT_BYTES - 50);
    t.emitState("listening");
    t.emitSegment("first text that is long enough not to fit under the hard cap".repeat(2));
    await t.controller.settled();
    expect(t.api.retarget).not.toHaveBeenCalled();
    expect(sink.texts).toEqual([]);
    expect(t.controller.getSnapshot().notices.some((entry) => entry.kind === "rollover")).toBe(
      true,
    );
    t.emitSegment("second");
    await t.controller.settled();
    expect(t.api.retarget).toHaveBeenCalledTimes(1);
    const { sink: next } = t.sink("cont-1");
    await t.controller.settled();
    expect(next.texts).toHaveLength(2);
    expect(next.texts[0]!.startsWith("first text")).toBe(true);
    expect(next.texts[1]).toBe("second");
  });

  it("appends to the old note when the switch fails and the text still fits under the cap", async () => {
    const t = setup({ createFails: 1 });
    const { sink } = t.sink("n1", FULL);
    t.emitState("listening");
    t.emitSegment("fits");
    await t.controller.settled();
    expect(sink.texts).toEqual(["fits"]);
  });

  it("reuses the continuation note when only the retarget failed", async () => {
    const t = setup({ retargetFails: 1 });
    const { sink } = t.sink("n1", NOTE_BODY_LIMIT_BYTES - 50);
    t.emitState("listening");
    t.emitSegment("x".repeat(100));
    await t.controller.settled();
    expect(t.createContinuationNote).toHaveBeenCalledTimes(1);
    expect(t.controller.getSnapshot().targetNoteId).toBe("n1");
    expect(sink.texts).toEqual([]);
    t.emitSegment("y");
    await t.controller.settled();
    expect(t.createContinuationNote).toHaveBeenCalledTimes(1);
    expect(t.api.retarget).toHaveBeenCalledTimes(2);
    expect(t.controller.getSnapshot().targetNoteId).toBe("cont-1");
    const { sink: next } = t.sink("cont-1");
    await t.controller.settled();
    expect(next.texts.map((text) => text[0])).toEqual(["x", "y"]);
  });

  it("writes the link into a closed note when it registers again", async () => {
    const t = setup({ titles: { n1: "Plan" } });
    const { sink, unregister } = t.sink("n1", FULL);
    t.emitState("listening");
    sink.accepting = false;
    t.emitSegment("overflow");
    await t.controller.settled();
    // The refused link is parked; the old note takes it when it comes back.
    unregister();
    sink.accepting = true;
    t.controller.registerSink("n1", sink);
    expect(sink.texts).toEqual(["Continued in: Plan (part 2)"]);
  });
});

describe("DictationController commands", () => {
  it("starts on the note with the profile key and reports a failure without throwing", async () => {
    const t = setup();
    await t.controller.start("n1");
    expect(t.api.start).toHaveBeenCalledWith("n1", "profile-1");
    expect(t.controller.getSnapshot().targetNoteId).toBe("n1");

    const failing = setup();
    failing.api.start.mockRejectedValueOnce(new Error("no microphone"));
    await failing.controller.start("n1");
    expect(failing.controller.getSnapshot()).toMatchObject({
      phase: "idle",
      error: "no microphone",
    });
  });

  it("toggles: idle starts, listening stops, starting and draining are ignored", async () => {
    const t = setup();
    await t.controller.toggle("n1");
    expect(t.api.start).toHaveBeenCalledTimes(1);

    t.emitState("starting");
    await t.controller.toggle("n1");
    t.emitState("draining");
    await t.controller.toggle("n1");
    expect(t.api.start).toHaveBeenCalledTimes(1);
    expect(t.api.stop).not.toHaveBeenCalled();

    t.emitState("listening");
    const stopping = t.controller.toggle("n1");
    await vi.waitFor(() => expect(t.api.stop).toHaveBeenCalledTimes(1));
    t.emitState("idle");
    await stopping;

    await t.controller.toggle();
    expect(t.api.start).toHaveBeenCalledTimes(1);
  });

  it("stop() waits for idle, delivering the draining segments first", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    let done = false;
    const stopping = t.controller.stop().then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(t.api.stop).toHaveBeenCalled());
    t.emitState("draining");
    t.emitSegment("last words");
    await Promise.resolve();
    expect(done).toBe(false);
    t.emitState("idle");
    await stopping;
    expect(sink.texts).toEqual(["last words"]);
  });

  it("stop() gives up waiting after 25 s", async () => {
    const t = setup();
    t.emitState("listening");
    let done = false;
    const stopping = t.controller.stop().then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(t.timers.some((entry) => entry.ms === 25_000)).toBe(true));
    expect(done).toBe(false);
    t.fire(25_000);
    await stopping;
    expect(done).toBe(true);
  });

  it("dispose stops listening, clears timers and is idempotent", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.emitState("listening");
    t.emitSegment("delivered");
    await t.controller.settled();
    t.controller.dispose();
    t.controller.dispose();
    expect(t.stateListeners.size + t.segmentListeners.size + t.noticeListeners.size).toBe(0);
    t.emitSegment("after");
    await t.controller.settled();
    expect(sink.texts).toEqual(["delivered"]);
  });

  it("unregistering a sink only removes that sink", async () => {
    const t = setup();
    const { unregister } = t.sink("n1");
    const replacement = new FakeSink();
    t.controller.registerSink("n1", replacement);
    unregister();
    t.emitState("listening");
    t.emitSegment("goes to the replacement");
    await t.controller.settled();
    expect(replacement.texts).toEqual(["goes to the replacement"]);
  });
});

describe("DictationController host helpers", () => {
  it("names the notes that still hold unflushed text", async () => {
    const t = setup();
    expect(t.controller.bufferedNoteIds()).toEqual([]);
    t.emitState("listening");
    t.emitSegment("waiting");
    await t.controller.settled();
    expect(t.controller.bufferedNoteIds()).toEqual(["n1"]);
    t.sink("n1");
    await t.controller.settled();
    expect(t.controller.bufferedNoteIds()).toEqual([]);
  });

  it("notify adds a dismissable notice and dismissError clears a start error", async () => {
    const t = setup();
    t.controller.notify("off", "Dictation is off.");
    const [entry] = t.controller.getSnapshot().notices;
    expect(entry).toMatchObject({ kind: "off", message: "Dictation is off." });
    t.controller.dismissNotice(entry!.id);
    expect(t.controller.getSnapshot().notices).toEqual([]);

    t.api.start.mockRejectedValueOnce(new Error("model missing"));
    await t.controller.start("n1");
    expect(t.controller.getSnapshot().error).toBe("model missing");
    t.controller.dismissError();
    expect(t.controller.getSnapshot().error).toBeNull();
  });

  it("an unreadable status leaves the snapshot idle with no error", async () => {
    const t = setup();
    t.api.status.mockRejectedValueOnce(new Error("no runtime"));
    await t.controller.sync();
    expect(t.controller.getSnapshot()).toMatchObject({ phase: "idle", error: null });
  });

  it("continues from a non-zero backend elapsed offset when sync reads a listening session", async () => {
    const t = setup();
    t.setClock(10_000);
    t.api.status.mockResolvedValueOnce({
      phase: "listening",
      mode: "meeting",
      sessionId: "s1",
      noteId: "n1",
      device: "Fake microphone",
      savingAudio: false,
      error: null,
      elapsedMs: 65_000,
      micMuted: false,
      silence: null,
      pauseStopInMs: null,
    });
    const { sink } = t.sink("n1");
    await t.controller.sync();
    expect(t.controller.getSnapshot()).toMatchObject({
      phase: "listening",
      elapsedMs: 65_000,
      resumedAt: 10_000,
    });

    t.setClock(15_000);
    t.emitSegment("after reload", "s1", "n1", "them");
    await t.controller.settled();
    expect(t.controller.getSnapshot().partial).toBeNull();
    expect(t.controller.getSnapshot().notices).toEqual([]);
    expect(sink.texts).toEqual(["[01:10] Them: after reload"]);
  });
});

describe("DictationController recording blocks", () => {
  class BlockSink extends FakeSink {
    opened: RecordingSessionTarget[] = [];
    lines: { recordingId: string; line: RecordingLine }[] = [];
    durations: [string, number][] = [];
    openRecording(session: RecordingSessionTarget) {
      if (!this.accepting) return false;
      this.opened.push(session);
      return true;
    }
    appendRecordingLine(line: RecordingLine, session: RecordingSessionTarget) {
      if (!this.accepting) return false;
      this.lines.push({ recordingId: session.recordingId, line });
      return true;
    }
    pauses: [string, { offsetMs: number; durationMs: number }][] = [];
    updateRecording(
      recordingId: string,
      patch: { durationMs?: number; appendPause?: { offsetMs: number; durationMs: number } },
    ) {
      if (patch.durationMs !== undefined) this.durations.push([recordingId, patch.durationMs]);
      if (patch.appendPause !== undefined) this.pauses.push([recordingId, patch.appendPause]);
      return true;
    }
  }
  const blocks = (t: ReturnType<typeof setup>) => {
    const sink = new BlockSink();
    const unregister = t.controller.registerSink("n1", sink);
    return { sink, unregister };
  };

  it("stamps the finished line where the core says the phrase began, not when it landed", async () => {
    const t = setup();
    const { sink } = blocks(t);
    t.setClock(10_000);
    await t.controller.start("n1", "meeting", { recordingId: "rec-1", baseMs: 60_000 });
    t.emitState("listening", { mode: "meeting" });
    t.emitState("listening", { mode: "meeting", savingAudio: true });
    t.setClock(19_500);
    t.emitSegment("hello", "s1", "n1", "them", 2_500);
    t.emitState("idle");
    await t.controller.settled();
    expect(sink.lines[0]?.line.offsetMs).toBe(62_000);
  });

  it("opens one block once listening, times lines into it and records its length", async () => {
    const t = setup();
    const { sink } = blocks(t);
    t.setClock(10_000);
    await t.controller.start("n1", "meeting", { recordingId: "rec-1", baseMs: 60_000 });
    t.emitState("starting", { mode: "meeting" });
    await t.controller.settled();
    expect(sink.opened).toEqual([]);
    expect(t.controller.getSnapshot()).toMatchObject({ recordingId: "rec-1", baseMs: 60_000 });
    t.emitState("listening", { mode: "meeting" });
    t.emitState("listening", { mode: "meeting", savingAudio: true });
    t.setClock(12_500);
    t.emitSegment("hello", "s1", "n1", "them");
    t.setClock(20_000);
    t.emitState("idle");
    await t.controller.settled();
    expect(sink.opened).toEqual([
      { recordingId: "rec-1", kind: "meeting", title: "", startedAt: 10_000 },
    ]);
    expect(sink.lines).toEqual([
      { recordingId: "rec-1", line: { speaker: "them", text: "hello", offsetMs: 62_000 } },
    ]);
    expect(sink.durations).toEqual([["rec-1", 70_000]]);
    expect(sink.texts).toEqual([]);
    expect(t.controller.getSnapshot().recordingId).toBeNull();
  });

  it("records a pause on the block when the session resumes, on the lines' clock", async () => {
    const t = setup();
    const { sink } = blocks(t);
    t.setClock(10_000);
    await t.controller.start("n1", "meeting", { recordingId: "rec-1", baseMs: 60_000 });
    t.emitState("listening", { mode: "meeting", elapsedMs: 0 });
    t.setClock(15_000);
    t.emitState("paused", { mode: "meeting", elapsedMs: 5_400 });
    t.setClock(45_000);
    t.emitState("listening", { mode: "meeting", elapsedMs: 5_400 });
    await t.controller.settled();
    expect(sink.pauses).toEqual([["rec-1", { offsetMs: 65_000, durationMs: 30_000 }]]);
  });

  it("records nothing for a pause that ends in Stop", async () => {
    const t = setup();
    const { sink } = blocks(t);
    await t.controller.start("n1", "meeting", { recordingId: "rec-1", baseMs: 0 });
    t.emitState("listening", { mode: "meeting", elapsedMs: 0 });
    t.setClock(5_000);
    t.emitState("paused", { mode: "meeting", elapsedMs: 5_000 });
    t.setClock(9_000);
    t.emitState("idle");
    await t.controller.settled();
    expect(sink.pauses).toEqual([]);
  });

  it("records the gap since the previous end when a recording continues, and skips it when unknown", async () => {
    const known = setup();
    const { sink: knownSink } = blocks(known);
    known.setClock(100_000);
    await known.controller.start("n1", "meeting", {
      recordingId: "rec-1",
      baseMs: 30_500,
      previousEndedAt: 40_000,
    });
    known.emitState("listening", { mode: "meeting", elapsedMs: 0 });
    await known.controller.settled();
    expect(knownSink.pauses).toEqual([["rec-1", { offsetMs: 30_000, durationMs: 60_000 }]]);

    const unknown = setup();
    const { sink: unknownSink } = blocks(unknown);
    await unknown.controller.start("n1", "meeting", { recordingId: "rec-1", baseMs: 30_000 });
    unknown.emitState("listening", { mode: "meeting", elapsedMs: 0 });
    await unknown.controller.settled();
    expect(unknownSink.pauses).toEqual([]);
  });

  it("uses the backend elapsed carried by an Error end and ignores Idle's zero", async () => {
    const failed = setup();
    const { sink: failedSink } = blocks(failed);
    failed.setClock(10_000);
    await failed.controller.start("n1", "dictation", { recordingId: "rec-1", baseMs: 1_000 });
    failed.emitState("listening", { elapsedMs: 0 });
    failed.setClock(20_000);
    failed.emitState("error", { elapsedMs: 5_000, error: "device lost" });
    await failed.controller.settled();
    expect(failedSink.durations).toEqual([["rec-1", 6_000]]);

    const stopped = setup();
    const { sink: stoppedSink } = blocks(stopped);
    stopped.setClock(10_000);
    await stopped.controller.start("n1", "dictation", { recordingId: "rec-2", baseMs: 0 });
    stopped.emitState("listening", { elapsedMs: 3_000 });
    stopped.emitState("draining", { elapsedMs: 5_000 });
    stopped.setClock(80_000);
    stopped.emitState("idle", { elapsedMs: 0 });
    await stopped.controller.settled();
    expect(stoppedSink.durations).toEqual([["rec-2", 5_000]]);
  });

  it("writes a paragraph into a note that cannot hold a block", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    await t.controller.start("n1");
    t.emitState("listening");
    t.emitSegment("plain words");
    t.emitState("idle");
    await t.controller.settled();
    expect(sink.texts).toEqual(["plain words"]);
  });

  it("keeps the block and length of a note left mid-session, without opening it for no speech", async () => {
    const t = setup();
    t.setClock(0);
    await t.controller.start("n1", "dictation", { recordingId: "rec-1" });
    t.emitState("listening");
    t.setClock(4_000);
    t.emitState("idle");
    await t.controller.settled();
    t.fire(DEFAULT_STOP_GRACE_MS);
    expect(t.openNote).not.toHaveBeenCalled();
    const { sink } = blocks(t);
    await t.controller.settled();
    expect(sink.opened).toHaveLength(1);
    expect(sink.durations).toEqual([["rec-1", 4_000]]);
  });

  it("keeps one recording when the start is pressed twice", async () => {
    const t = setup();
    const first = t.controller.start("n1", "dictation", { recordingId: "rec-1" });
    await t.controller.start("n1", "dictation", { recordingId: "rec-2" });
    await first;
    expect(t.api.start).toHaveBeenCalledTimes(1);
    expect(t.controller.getSnapshot().recordingId).toBe("rec-1");
  });

  it("claims no recording when the session cannot start", async () => {
    const t = setup();
    const { sink } = blocks(t);
    t.api.start.mockRejectedValueOnce(new Error("dictation is off"));
    await t.controller.start("n1");
    await t.controller.settled();
    expect(sink.opened).toEqual([]);
    expect(t.controller.getSnapshot().recordingId).toBeNull();
  });
});

describe("DictationController live partial", () => {
  it("previews the words being heard while the session listens", () => {
    const t = setup();
    t.emitState("listening");
    t.emitPartial("hello ther");
    expect(t.controller.getSnapshot().partial).toEqual({
      speaker: "me",
      text: "hello ther",
      atMs: null,
    });
    t.emitPartial("  ", undefined, undefined, "them");
    expect(t.controller.getSnapshot().partial).toBeNull();
  });

  it("carries where the phrase began, on the recording clock after what it held before", async () => {
    const t = setup();
    await t.controller.start("n1", "meeting", { recordingId: "rec-1", baseMs: 60_000 });
    t.emitState("listening", { mode: "meeting" });
    t.emitPartial("good mor", "s1", "n1", "them", 2_500);
    expect(t.controller.getSnapshot().partial).toEqual({
      speaker: "them",
      text: "good mor",
      atMs: 62_500,
    });
  });

  it("keeps the speaker of a meeting partial", () => {
    const t = setup();
    t.emitState("listening", { mode: "meeting" });
    t.emitPartial(" good morning ", "s1", "n1", "them");
    expect(t.controller.getSnapshot().partial).toEqual({
      speaker: "them",
      text: "good morning",
      atMs: null,
    });
  });

  it("drops the preview when the words are committed as a line", async () => {
    const t = setup();
    t.sink("n1");
    t.emitState("listening");
    t.emitPartial("hello there");
    t.emitSegment("hello there");
    await t.controller.settled();
    expect(t.controller.getSnapshot().partial).toBeNull();
  });

  it("shows no preview before the session listens, for another session, or once it ended", () => {
    const t = setup();
    t.emitPartial("too early");
    expect(t.controller.getSnapshot().partial).toBeNull();
    t.emitState("listening");
    t.emitPartial("mine", "other-session");
    expect(t.controller.getSnapshot().partial).toBeNull();
    t.emitPartial("mine");
    expect(t.controller.getSnapshot().partial).not.toBeNull();
    t.emitState("idle");
    expect(t.controller.getSnapshot().partial).toBeNull();
  });

  it("starts a new session with nothing to preview", async () => {
    const t = setup();
    t.emitState("listening");
    t.emitPartial("stale words");
    t.emitState("idle");
    await t.controller.start("n1");
    expect(t.controller.getSnapshot().partial).toBeNull();
  });
});

describe("DictationController pause, resume and silence guard", () => {
  it("surfaces refused pause and resume as dismissible notices, while a session Error stays an error", async () => {
    const t = setup();
    await t.controller.pause();
    expect(t.api.pause).toHaveBeenCalledTimes(1);
    await t.controller.resume();
    expect(t.api.resume).toHaveBeenCalledTimes(1);

    t.api.pause.mockRejectedValueOnce(new Error("not listening"));
    await t.controller.pause();
    let snapshot = t.controller.getSnapshot();
    expect(snapshot.error).toBeNull();
    expect(snapshot.notices).toMatchObject([{ kind: "pauseFailed", message: "not listening" }]);
    t.controller.dismissNotice(snapshot.notices[0]!.id);
    expect(t.controller.getSnapshot().notices).toEqual([]);

    t.api.resume.mockRejectedValueOnce(new Error("not paused"));
    await t.controller.resume();
    snapshot = t.controller.getSnapshot();
    expect(snapshot.error).toBeNull();
    expect(snapshot.notices).toMatchObject([{ kind: "resumeFailed", message: "not paused" }]);

    // A resume that dies instead of being refused publishes a real Error from the backend.
    t.emitState("paused", { elapsedMs: 1_000 });
    t.api.resume.mockResolvedValueOnce(undefined);
    await t.controller.resume();
    t.emitState("error", { elapsedMs: 1_000, error: "No microphone was found" });
    snapshot = t.controller.getSnapshot();
    expect(snapshot.phase).toBe("error");
    expect(snapshot.error).toBe("No microphone was found");
  });

  it("tracks the accumulated elapsed offset and freezes it while paused", async () => {
    const t = setup();
    t.setClock(1_000);
    await t.controller.start("n1");
    t.emitState("starting", { elapsedMs: 0 });
    t.emitState("listening", { elapsedMs: 0 });
    expect(t.controller.getSnapshot()).toMatchObject({ elapsedMs: 0, resumedAt: 1_000 });

    t.setClock(4_000);
    t.emitState("paused", { elapsedMs: 3_000 });
    expect(t.controller.getSnapshot()).toMatchObject({ elapsedMs: 3_000, resumedAt: null });
    t.setClock(60_000);
    expect(t.controller.getSnapshot()).toMatchObject({ elapsedMs: 3_000, resumedAt: null });

    t.emitState("listening", { elapsedMs: 3_000 });
    expect(t.controller.getSnapshot()).toMatchObject({ elapsedMs: 3_000, resumedAt: 60_000 });
    t.emitState("draining", { elapsedMs: 3_500 });
    expect(t.controller.getSnapshot()).toMatchObject({ elapsedMs: 3_500, resumedAt: null });
    t.emitState("idle");
    expect(t.controller.getSnapshot()).toMatchObject({ elapsedMs: 0, resumedAt: null });
  });

  it("times meeting phrases by active time only, excluding the paused interval", async () => {
    const t = setup();
    const { sink } = t.sink("n1");
    t.setClock(1_000);
    await t.controller.start("n1", "meeting");
    t.emitState("listening", { mode: "meeting", elapsedMs: 0 });
    t.setClock(5_000);
    t.emitSegment("first", "s1", "n1", "me");
    t.emitState("paused", { mode: "meeting", elapsedMs: 4_000 });
    t.setClock(65_000);
    t.emitState("listening", { mode: "meeting", elapsedMs: 4_000 });
    t.setClock(67_000);
    t.emitSegment("second", "s1", "n1", "them");
    await t.controller.settled();
    expect(sink.texts).toEqual(["[00:04] Me: first", "[00:06] Them: second"]);
  });

  it("clears the live partial preview as soon as the session is paused", () => {
    const t = setup();
    t.emitState("listening");
    t.emitPartial("words still open");
    expect(t.controller.getSnapshot().partial).not.toBeNull();
    t.emitState("paused", { elapsedMs: 1_000 });
    expect(t.controller.getSnapshot().partial).toBeNull();
    t.emitPartial("late word");
    expect(t.controller.getSnapshot().partial).toBeNull();
  });

  it("anchors the silence band and the pause countdown to the arrival time", () => {
    const t = setup();
    t.setClock(10_000);
    t.emitState("listening", { elapsedMs: 2_000, silence: { silentMs: 4_000, stopInMs: 30_000 } });
    expect(t.controller.getSnapshot().silence).toEqual({ since: 6_000, stopAt: 40_000 });
    t.setClock(12_000);
    t.emitState("listening", { elapsedMs: 4_000, silence: { silentMs: 6_000, stopInMs: null } });
    expect(t.controller.getSnapshot().silence).toEqual({ since: 6_000, stopAt: null });
    t.emitState("listening", { elapsedMs: 4_000, silence: null });
    expect(t.controller.getSnapshot().silence).toBeNull();

    t.emitState("paused", { elapsedMs: 4_000, pauseStopInMs: 60_000 });
    expect(t.controller.getSnapshot()).toMatchObject({ silence: null, pauseStopAt: 72_000 });
    t.emitState("listening", { elapsedMs: 4_000 });
    expect(t.controller.getSnapshot().pauseStopAt).toBeNull();
  });

  it("never turns the removed silence notices into toasts", () => {
    const t = setup();
    t.emitState("listening");
    t.emitNotice("silenceWarning", "silent too long");
    expect(t.controller.getSnapshot().notices).toEqual([]);
    t.emitNotice("autoStopped", "stopped and saved");
    expect(t.controller.getSnapshot().notices.map((entry) => entry.kind)).toEqual(["autoStopped"]);
  });

  it("carries the microphone state and device into the snapshot", () => {
    const t = setup();
    t.emitState("listening", { mode: "meeting", micMuted: true, device: "USB mic" });
    expect(t.controller.getSnapshot()).toMatchObject({ micMuted: true, device: "USB mic" });
  });

  it("forwards mute only for a meeting and reports a failure as a notice", async () => {
    const t = setup();
    t.emitState("listening", { mode: "dictation" });
    await t.controller.setMicMuted(true);
    expect(t.api.setMicMuted).not.toHaveBeenCalled();

    t.emitState("listening", { mode: "meeting" });
    await t.controller.setMicMuted(true);
    expect(t.api.setMicMuted).toHaveBeenCalledWith(true);

    t.api.setMicMuted.mockRejectedValueOnce(new Error("no device"));
    await t.controller.setMicMuted(false);
    expect(t.controller.getSnapshot().notices.map((entry) => entry.kind)).toContain("muteFailed");
  });

  it("keeps the recording going and reports a failure as a notice", async () => {
    const t = setup();
    t.emitState("listening");
    await t.controller.keepRecording();
    expect(t.api.keepRecording).toHaveBeenCalledTimes(1);
    t.api.keepRecording.mockRejectedValueOnce(new Error("gone"));
    await t.controller.keepRecording();
    expect(t.controller.getSnapshot().notices.map((entry) => entry.kind)).toContain("keepFailed");
  });

  it("feeds levels to the store without touching the snapshot, and resets them on pause", () => {
    const t = setup();
    t.emitState("listening", { mode: "meeting" });
    const snapshot = t.controller.getSnapshot();
    let snapshotNotified = 0;
    let levelNotified = 0;
    t.controller.subscribe(() => (snapshotNotified += 1));
    t.controller.levels.subscribe(() => (levelNotified += 1));
    t.emitLevels(0.4, 0.2);
    expect(t.controller.levels.getSnapshot()).toEqual({ me: 0.4, them: 0.2 });
    expect(levelNotified).toBe(1);
    expect(snapshotNotified).toBe(0);
    expect(t.controller.getSnapshot()).toBe(snapshot);

    t.emitLevels(0.9, null, "stale");
    expect(t.controller.levels.getSnapshot()).toEqual({ me: 0.4, them: 0.2 });

    t.emitState("paused", { mode: "meeting", elapsedMs: 1_000 });
    expect(t.controller.levels.getSnapshot()).toEqual({ me: null, them: null });
  });

  it("resumes the paused session on toggle and never starts a new one", async () => {
    const t = setup();
    await t.controller.start("n1");
    t.emitState("listening", { elapsedMs: 0 });
    t.emitState("paused", { elapsedMs: 1_000 });
    t.api.start.mockClear();
    await t.controller.toggle("other-note");
    expect(t.api.resume).toHaveBeenCalledTimes(1);
    expect(t.api.start).not.toHaveBeenCalled();
    expect(t.api.startMeeting).not.toHaveBeenCalled();
  });
});
