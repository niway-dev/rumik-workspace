import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSeedDocument,
  classifyConvexError,
  evaluateGates,
  parseCliArgs,
  parseLogStreamText,
  startLogStreamCollector,
  summarizeLogStream,
  type ScenarioClientReport,
} from "./bench-docs-ot-gates";

describe("bench-docs-ot-gates", () => {
  test("parses CLI arguments and falls back to env defaults", () => {
    const opts = parseCliArgs(
      ["--editors", "1,3,10", "--duration", "60", "--wpm", "75", "--log-stream-port", "8787"],
      {
        RUMIK_CONVEX_URL: "https://demo.convex.cloud",
        RUMIK_CONVEX_TOKEN: "jwt-123",
      },
    );
    expect(opts.convexUrl).toBe("https://demo.convex.cloud");
    expect(opts.token).toBe("jwt-123");
    expect(opts.editors).toEqual([1, 3, 10]);
    expect(opts.durationSec).toBe(60);
    expect(opts.wpm).toBe(75);
    expect(opts.logStreamPort).toBe(8787);
  });

  test("builds a schema-valid ~20 KiB ProseMirror seed document", () => {
    const doc = buildSeedDocument(20, 10);
    const bytes = new TextEncoder().encode(JSON.stringify(doc)).byteLength;
    expect(bytes).toBeGreaterThanOrEqual(19_000);
    expect(bytes).toBeLessThanOrEqual(25_000);
  });

  test("classifies Convex OCC and OT_INACTIVE errors", () => {
    expect(
      classifyConvexError(
        new Error(
          "Documents read from or written to the docs table changed while this mutation ran",
        ),
      ),
    ).toBe("occ");
    expect(classifyConvexError({ data: { reason: "OT_INACTIVE" } })).toBe("ot_inactive");
    expect(classifyConvexError(new Error("Network timeout"))).toBe("other");
  });

  test("parses Convex Log Streams JSONL and evaluates GO vs TRIGGER_PLAN_B", () => {
    const t0 = 1_765_700_000_000;
    const lines = [
      // 3-editor window (60s): 180 client calls/min, 6,400 B read I/O -> PASS
      ...Array.from({ length: 180 }, (_, i) =>
        JSON.stringify({
          topic: "function_execution",
          timestamp: t0 + i * 300,
          function: { path: "docsCollab:submitSteps" },
          status: "success",
          execution_time_ms: 14,
          usage: { database_read_bytes: 6_400, database_write_bytes: 1_200 },
        }),
      ),
      // 10-editor window (60s): 200 submits, 1 OCC failure (0.5% < 1%) -> PASS
      ...Array.from({ length: 199 }, (_, i) =>
        JSON.stringify({
          topic: "function_execution",
          timestamp: t0 + 100_000 + i * 250,
          function: { path: "docsCollab:submitSteps" },
          status: "success",
          execution_time_ms: 18,
          usage: { database_read_bytes: 7_200, database_write_bytes: 1_400 },
        }),
      ),
      JSON.stringify({
        topic: "function_execution",
        timestamp: t0 + 150_000,
        function: { path: "docsCollab:submitSteps" },
        status: "failure",
        error_message: "Optimistic concurrency control failure on docs",
        usage: { database_read_bytes: 7_000 },
      }),
    ].join("\n");

    const events = parseLogStreamText(lines);
    expect(events).toHaveLength(380);

    const threeWindow = { startedAtMs: t0, endedAtMs: t0 + 60_000 };
    const tenWindow = { startedAtMs: t0 + 100_000, endedAtMs: t0 + 160_000 };
    const threeLogs = summarizeLogStream(events, threeWindow);
    const tenLogs = summarizeLogStream(events, tenWindow);

    const threeScenario: ScenarioClientReport = {
      editors: 3,
      docId: "doc-3",
      otEpoch: 1,
      ...threeWindow,
      durationSec: 60,
      keystrokes: 900,
      submitCalls: 180,
      submitSynced: 170,
      submitNeedsRebase: 10,
      submitOccErrors: 0,
      submitOtherErrors: 0,
      getStepsCalls: 0,
      snapshotCalls: 0,
      heartbeatCalls: 6,
      versionPushes: 180,
      clientCallsTotal: 186,
      clientCallsPerMin: 186,
      converged: true,
      finalDocBytes: 21_000,
      materializedBodyRev: 2,
    };

    const goVerdict = evaluateGates({
      threeEditor: threeScenario,
      threeEditorLogs: threeLogs,
      tenEditorLogs: tenLogs,
    });
    expect(goVerdict.recommendation).toBe("GO_PROSEMIRROR_SYNC");
    expect(goVerdict.threeEditorCallsPerMin.status).toBe("PASS");
    expect(goVerdict.authCheckReadIo.status).toBe("PASS");
    expect(goVerdict.tenEditorOccRate.status).toBe("PASS");

    // Now simulate exceeding 12 KiB auth-check I/O -> TRIGGER_PLAN_B
    const heavyLogs = summarizeLogStream(
      parseLogStreamText(
        JSON.stringify({
          topic: "function_execution",
          timestamp: t0 + 1000,
          function: { path: "docsCollab:latestVersion" },
          status: "success",
          database_io_read_bytes: 18_500,
        }),
      ),
    );
    const failVerdict = evaluateGates({
      threeEditor: threeScenario,
      threeEditorLogs: heavyLogs,
      tenEditorLogs: tenLogs,
    });
    expect(failVerdict.authCheckReadIo.status).toBe("FAIL");
    expect(failVerdict.recommendation).toBe("TRIGGER_PLAN_B");
  });

  test("webhook collector captures posted Log Stream events to disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rumik-ot-bench-"));
    const outPath = join(dir, "events.jsonl");
    const collector = startLogStreamCollector(0, outPath);
    try {
      const res = await fetch(`http://127.0.0.1:${collector.port}/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          {
            topic: "function_execution",
            timestamp: Date.now(),
            function: { path: "docsCollab:submitSteps" },
            status: "success",
            usage: { database_read_bytes: 5120 },
          },
        ]),
      });
      expect(res.status).toBe(200);
      expect(collector.received()).toBe(1);
      const parsed = parseLogStreamText(readFileSync(outPath, "utf8"));
      expect(parsed).toHaveLength(1);
      expect(parsed[0]?.databaseReadBytes).toBe(5120);
    } finally {
      collector.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
