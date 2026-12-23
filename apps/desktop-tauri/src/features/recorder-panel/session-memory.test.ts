import { describe, expect, it } from "vitest";
import { NO_RECORDING, type DictationSnapshot } from "../notes/dictation/dictation-controller";
import { SessionMemory, recordedMs } from "./session-memory";

const T0 = 1_800_000_000_000;

const state = (patch: Partial<DictationSnapshot>): DictationSnapshot =>
  ({
    ...NO_RECORDING,
    phase: "idle",
    mode: "meeting",
    noteId: "n1",
    targetNoteId: "n1",
    elapsedMs: 0,
    resumedAt: null,
    error: null,
    ...patch,
  }) as DictationSnapshot;

const listening = (patch: Partial<DictationSnapshot> = {}) =>
  state({ phase: "listening", resumedAt: T0, recordingId: "r1", ...patch });

describe("SessionMemory", () => {
  it("offers the recording that ended, with the final time, though nobody was looking", () => {
    const memory = new SessionMemory();
    memory.observe(listening(), T0, "Weekly");
    expect(memory.saved).toBeNull();
    memory.observe(
      listening({ phase: "draining", resumedAt: null, elapsedMs: 90_000 }),
      T0 + 90_000,
      "Weekly",
    );
    memory.observe(state({}), T0 + 95_000, "ignored");
    expect(memory.saved).toEqual({
      noteId: "n1",
      title: "Weekly",
      kind: "meeting",
      recordingId: "r1",
      durationMs: 90_000,
    });
    expect([...memory.recorded]).toEqual(["n1"]);
  });

  it("adds the time of a continued recording to what it already had", () => {
    const memory = new SessionMemory();
    memory.observe(
      listening({ phase: "paused", resumedAt: null, baseMs: 60_000, elapsedMs: 5_000 }),
      T0,
      "Weekly",
    );
    memory.observe(state({}), T0 + 1, "Weekly");
    expect(memory.saved?.durationMs).toBe(65_000);
  });

  it("offers a recording that failed while listening, up to the failure", () => {
    const memory = new SessionMemory();
    memory.observe(listening({ elapsedMs: 1_000 }), T0, "Weekly");
    memory.observe(state({ phase: "error" }), T0 + 30_000, "Weekly");
    expect(memory.saved?.durationMs).toBe(31_000);
  });

  it("offers nothing when the start failed", () => {
    const memory = new SessionMemory();
    memory.observe(state({ phase: "starting" }), T0, "Weekly");
    memory.observe(state({ phase: "error" }), T0 + 10, "Weekly");
    expect(memory.saved).toBeNull();
    expect(memory.recorded.size).toBe(0);
  });

  it("drops the offer when the next recording starts", () => {
    const memory = new SessionMemory();
    memory.observe(listening(), T0, "Weekly");
    memory.observe(state({}), T0 + 10, "Weekly");
    memory.observe(state({ phase: "starting", noteId: "n2", targetNoteId: "n2" }), T0 + 20, "B");
    expect(memory.saved).toBeNull();
  });
});

describe("recordedMs", () => {
  it("reads no clock while idle or after an error", () => {
    expect(recordedMs(state({}), T0)).toBeNull();
    expect(recordedMs(state({ phase: "error" }), T0)).toBeNull();
    expect(recordedMs(listening({ baseMs: 1_000, elapsedMs: 500 }), T0 + 250)).toBe(1_750);
  });
});
