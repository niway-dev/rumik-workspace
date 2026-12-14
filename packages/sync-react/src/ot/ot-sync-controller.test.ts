import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collab, getVersion } from "prosemirror-collab";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { editorSchema } from "@rumik/markdown/schema";
import { createOtSyncController, type OtTransport } from "./ot-sync-controller";

const seed = editorSchema.nodeFromJSON({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
});

function setup(transport: OtTransport) {
  let state = EditorState.create({ doc: seed, plugins: [collab({ clientID: "a" })] });
  const errors: unknown[] = [];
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
  });
  const type = (text = "x") => {
    state = state.apply(state.tr.insertText(text, 6));
    controller.localChange();
  };
  return { controller, errors, type, version: () => getVersion(state) };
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

  it("does not retry a refusal that sending again cannot change", async () => {
    const submit = vi
      .fn<OtTransport["submitSteps"]>()
      .mockRejectedValue({ data: { code: "VALIDATION", message: "too large" } });
    const { controller, errors, type } = setup({
      submitSteps: submit,
      getSteps: async (v) => ({ steps: [], clientIds: [], version: v }),
    });
    type();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    controller.dispose();
  });

  it("splits a backlog by bytes so no submit passes the server's cap", async () => {
    const sizes: number[] = [];
    const submit = vi.fn<OtTransport["submitSteps"]>(async ({ steps }) => {
      sizes.push(steps.reduce((total, step) => total + step.length, 0));
      return { status: "synced" };
    });
    const { controller, type, version } = setup({
      submitSteps: submit,
      getSteps: async (v) => ({ steps: [], clientIds: [], version: v }),
    });
    // Three typed chunks of about 120 KB each: together over the 262,144 byte server cap.
    for (let i = 0; i < 3; i += 1) {
      type("y".repeat(120_000));
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(version()).toBe(3);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(262_144);
    expect(submit.mock.calls.length).toBeGreaterThan(1);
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
});
