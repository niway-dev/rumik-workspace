import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runLoadModel, type LoadModelResult } from "./load-model";
import { DOCS_OT_BATCH } from "./step-batcher";

// 20 KB document in 10 paragraphs, one per typist (a 10-editor run gives each its own paragraph).
const SEED = Node.fromJSON(editorSchema, {
  type: "doc",
  content: Array.from({ length: 10 }, (_, i) => ({
    type: "paragraph",
    content: [{ type: "text", text: `${i}: ${"lorem ipsum ".repeat(170)}`.slice(0, 2_000) }],
  })),
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const UNBATCHED = { quietMs: 0, maxWaitMs: 0 };
const run = (
  editors: number,
  batch: { quietMs: number; maxWaitMs: number },
  durationMs: number,
  remotePullMs?: number,
) =>
  runLoadModel({
    ...(remotePullMs === undefined ? {} : { remotePullMs }),
    schema: editorSchema,
    seed: SEED,
    editors,
    durationMs,
    charsPerSecond: 5, // 60 WPM
    batch,
    latencyMs: 40,
    heartbeatMs: 30_000,
    advance: async (ms) => {
      await vi.advanceTimersByTimeAsync(ms);
    },
  });

const row = (label: string, r: LoadModelResult) =>
  `${label.padEnd(22)} submit ${String(r.submitSteps).padStart(5)}  getSteps ${String(r.getSteps).padStart(5)}  ` +
  `snap ${String(r.snapshots).padStart(3)}  hb ${String(r.heartbeats).padStart(3)}  rebase ${String(r.needsRebase).padStart(4)}  ` +
  `=> ${String(r.perMinute.clientCalls).padStart(5)} client calls/min, ${String(r.perMinute.withReruns).padStart(5)}/min with reruns`;

describe("60 WPM x 5 min typists on a 20 KB document (modelled, not measured on Convex)", () => {
  it("1 solo editor, 3 editors and 10 editors: unbatched vs 400 ms / 1,000 ms", async () => {
    const lines: string[] = [];
    const results: Record<string, LoadModelResult> = {};
    for (const editors of [1, 3, 10]) {
      for (const [name, batch, pull] of [
        ["unbatched", UNBATCHED, undefined],
        ["batched", DOCS_OT_BATCH, undefined],
        ["batched+pull2s", DOCS_OT_BATCH, 2_000],
        ["batched+pull5s", DOCS_OT_BATCH, 5_000],
      ] as const) {
        const result = await run(editors, batch, 300_000, pull);
        results[`${editors}-${name}`] = result;
        lines.push(row(`${editors} ed. ${name}`, result));
        expect(result.converged, `${editors} ${name} converged`).toBe(true);
        // Zero lost keystrokes: every typed character is in the converged document.
        expect(result.typedCharsInDoc, `${editors} ${name} typed`).toBe(result.keystrokes);
      }
    }
    console.info(`\n${lines.join("\n")}\n`);

    // Batching caps a typist at one fresh submit per second; a rebase retry is an extra submit, so
    // the per-editor ceiling only holds while few editors collide (1 and 3), not at 10.
    for (const editors of [1, 3, 10]) {
      const batched = results[`${editors}-batched`]!;
      const unbatched = results[`${editors}-unbatched`]!;
      if (editors <= 3) expect(batched.submitSteps / editors / 300).toBeLessThanOrEqual(1);
      expect(batched.submitSteps).toBeLessThan(unbatched.submitSteps);
    }
    // About 12 s alone but 50 to 75 s in the full run: every fake timer yields to the real event loop.
    // A second suite on the same machine pushed it past 120 s.
  }, 300_000);
});
