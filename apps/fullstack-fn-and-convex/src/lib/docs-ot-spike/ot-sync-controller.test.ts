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
  const type = () => {
    state = state.apply(state.tr.insertText("x", 6));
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
});
