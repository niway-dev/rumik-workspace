import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collab, getVersion } from "prosemirror-collab";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { editorSchema } from "@rumik/markdown/schema";
import {
  createOtSyncController,
  type OtTerminalFailure,
  type OtTransport,
} from "./ot-sync-controller";

const seed = editorSchema.nodeFromJSON({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
});

const MAX_STEP_BYTES = 65_536;
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const noSteps: OtTransport["getSteps"] = async (version) => ({
  steps: [],
  clientIds: [],
  version,
});

/** Text whose insert at position 6 serializes to a step of exactly `size` bytes. */
function textOfStepBytes(size: number, char: string): string {
  const state = EditorState.create({ doc: seed });
  const overhead = bytes(JSON.stringify(state.tr.insertText("a", 6).steps[0]!.toJSON())) - 1;
  const room = size - overhead;
  return char.repeat(Math.floor(room / bytes(char))) + "a".repeat(room % bytes(char));
}

function setup(transport: OtTransport) {
  let state = EditorState.create({ doc: seed, plugins: [collab({ clientID: "a" })] });
  const errors: unknown[] = [];
  const terminal: OtTerminalFailure[] = [];
  const controller = createOtSyncController({
    schema: editorSchema,
    host: {
      getState: () => state,
      dispatch: (tr: Transaction) => {
        state = state.apply(tr);
      },
    },
    transport,
    batch: { quietMs: 400, maxWaitMs: 1_000 },
    onError: (error) => errors.push(error),
    onTerminal: (failure) => terminal.push(failure),
  });
  const type = (text = "x") => {
    state = state.apply(state.tr.insertText(text, 6));
    controller.localChange();
  };
  return { controller, errors, terminal, type, version: () => getVersion(state) };
}

describe("createOtSyncController", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("retries a failed submit without another keystroke, once per second", async () => {
    const submit = vi
      .fn<OtTransport["submitSteps"]>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue({ status: "synced" });
    const { controller, errors, type, version } = setup({
      submitSteps: submit,
      getSteps: async (v) => ({ steps: [], clientIds: [], version: v }),
    });
    type();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(version()).toBe(1);
    controller.dispose();
  });

  it("does not sync for a transaction that only applied other editors' steps", async () => {
    const submit = vi.fn<OtTransport["submitSteps"]>().mockResolvedValue({ status: "synced" });
    const { controller } = setup({
      submitSteps: submit,
      getSteps: async (v) => ({ steps: [], clientIds: [], version: v }),
    });
    controller.localChange();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(submit).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("stops after dispose: no retry, no dispatch", async () => {
    const submit = vi.fn<OtTransport["submitSteps"]>().mockRejectedValue(new Error("down"));
    const { controller, type } = setup({
      submitSteps: submit,
      getSteps: async (v) => ({ steps: [], clientIds: [], version: v }),
    });
    type();
    await vi.advanceTimersByTimeAsync(1_000);
    controller.dispose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("latches a refused submit: no retry, no resubmit on later typing, one terminal report", async () => {
    const refusal = { data: { code: "VALIDATION", message: "too large" } };
    const submit = vi.fn<OtTransport["submitSteps"]>().mockRejectedValue(refusal);
    const { controller, errors, terminal, type } = setup({
      submitSteps: submit,
      getSteps: noSteps,
    });
    type();
    await vi.advanceTimersByTimeAsync(5_000);
    type();
    type();
    await vi.advanceTimersByTimeAsync(5_000);
    await controller.flushNow();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(terminal).toEqual([{ kind: "rejected", error: refusal }]);
    expect(errors).toHaveLength(0);
    controller.dispose();
  });

  it.each([
    ["ascii", "y"],
    ["multibyte", "é"],
  ])("sends a %s step of exactly 64 KiB and refuses one byte more", async (_name, char) => {
    const sizes: number[] = [];
    const submit = vi.fn<OtTransport["submitSteps"]>(async ({ steps }) => {
      sizes.push(...steps.map(bytes));
      return { status: "synced" };
    });
    const { controller, terminal, type } = setup({ submitSteps: submit, getSteps: noSteps });
    type(textOfStepBytes(MAX_STEP_BYTES, char));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sizes).toEqual([MAX_STEP_BYTES]);
    expect(terminal).toEqual([]);
    type(`${textOfStepBytes(MAX_STEP_BYTES, char)}a`);
    await vi.advanceTimersByTimeAsync(2_000);
    await controller.flushNow();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(terminal).toEqual([{ kind: "step-too-large" }]);
    controller.dispose();
  });

  it("sends the steps before an oversized one, then latches without looping", async () => {
    const submit = vi.fn<OtTransport["submitSteps"]>().mockResolvedValue({ status: "synced" });
    const { controller, terminal, type, version } = setup({
      submitSteps: submit,
      getSteps: noSteps,
    });
    type("small");
    type("y".repeat(70_000));
    type("after");
    await vi.advanceTimersByTimeAsync(10_000);
    type("typing afterwards");
    await vi.advanceTimersByTimeAsync(10_000);
    await controller.flushNow();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[0].steps).toHaveLength(1);
    expect(version()).toBe(1);
    expect(terminal).toEqual([{ kind: "step-too-large" }]);
    controller.dispose();
  });

  it.each([
    ["ascii", "y"],
    ["multibyte", "é"],
  ])("splits a %s backlog at exactly 262,144 bytes a submit", async (_name, char) => {
    const batches: number[][] = [];
    const submit = vi.fn<OtTransport["submitSteps"]>(async ({ steps }) => {
      batches.push(steps.map(bytes));
      return { status: "synced" };
    });
    const { controller, terminal, type, version } = setup({
      submitSteps: submit,
      getSteps: noSteps,
    });
    // Four full steps are exactly the batch cap; the fifth does not fit it.
    for (let i = 0; i < 5; i += 1) type(textOfStepBytes(MAX_STEP_BYTES, char));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(batches.map((batch) => batch.length)).toEqual([4, 1]);
    expect(batches[0]!.reduce((a, b) => a + b)).toBe(262_144);
    expect(version()).toBe(5);
    expect(terminal).toEqual([]);
    controller.dispose();
  });

  it("never sends more than 1,000 steps a submit", async () => {
    const counts: number[] = [];
    const submit = vi.fn<OtTransport["submitSteps"]>(async ({ steps }) => {
      counts.push(steps.length);
      return { status: "synced" };
    });
    const { controller, type, version } = setup({ submitSteps: submit, getSteps: noSteps });
    for (let i = 0; i < 1_001; i += 1) type();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(counts).toEqual([1_000, 1]);
    expect(version()).toBe(1_001);
    controller.dispose();
  });

  it("treats a failed snapshot as non-fatal", async () => {
    const submitSnapshot = vi.fn().mockRejectedValue(new Error("race"));
    const { controller, errors, type } = setup({
      submitSteps: async () => ({ status: "synced" }),
      getSteps: async (v) => ({ steps: [], clientIds: [], version: v }),
      submitSnapshot,
    });
    type();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(submitSnapshot).toHaveBeenCalled();
    expect(errors).toHaveLength(0);
    controller.dispose();
  });

  it("keeps a read that was in flight at the refusal out of the editor", async () => {
    let answer: () => void = () => {};
    const getSteps = vi
      .fn<OtTransport["getSteps"]>()
      .mockImplementationOnce(
        (v) =>
          new Promise((resolve) => {
            const step = EditorState.create({ doc: seed }).tr.delete(1, 6).steps[0]!;
            answer = () =>
              resolve({ steps: [JSON.stringify(step.toJSON())], clientIds: ["b"], version: v + 1 });
          }),
      )
      .mockImplementation(noSteps);
    const { controller, terminal, type, version } = setup({
      submitSteps: vi.fn<OtTransport["submitSteps"]>(),
      getSteps,
    });
    controller.remoteVersion(1);
    type(textOfStepBytes(MAX_STEP_BYTES + 1, "a"));
    await controller.flushNow();
    expect(terminal).toEqual([{ kind: "step-too-large" }]);
    answer();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(version()).toBe(0);
    expect(getSteps).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
});
