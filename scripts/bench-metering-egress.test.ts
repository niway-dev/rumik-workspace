import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import {
  DOCS_08_PROFILES,
  MODELED_BYTES_PER_CALL,
  SIGNATURE_HEADER,
  accountBytes,
  analyzeLogStream,
  correlate,
  evaluateEgressGate,
  exitCodeFor,
  handleWebhook,
  measureBatchBytes,
  modelReport,
  normalizeEvent,
  parseArgs,
  parseLogStreamText,
  parseMeterMessage,
  partialConvexSpendUsd,
  renderMarkdown,
  runOffline,
  signBody,
  startCollector,
  verdictForPct,
  verifyWebhookSignature,
  worstVerdict,
  type Batch,
  type CliIo,
  run,
} from "./bench-metering-egress";

// Every value below is fake.
const SECRET = "whsec_fake_0123456789abcdef";
const DEPLOY = "happy-animal-123";

const TAG = (ws = "0190aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee", act = "member", op = "read") =>
  `{"_m":1,"ws":"${ws}","act":"${act}","op":"${op}"}`;

function execEvent(
  requestId: string,
  extra: {
    cached?: boolean;
    deployment?: string;
    usage?: Record<string, number>;
    top?: Record<string, unknown>;
  } = {},
) {
  return {
    topic: "function_execution",
    timestamp: 1_765_000_000_000,
    convex: { deployment_name: extra.deployment ?? DEPLOY, deployment_type: "prod" },
    function: {
      type: "query",
      path: "sync:syncPull",
      request_id: requestId,
      ...(extra.cached === undefined ? {} : { cached: extra.cached }),
    },
    status: "success",
    execution_time_ms: 4,
    usage: extra.usage ?? { database_read_bytes: 2048 },
    ...extra.top,
  };
}

function consoleEvent(requestId: string, message: string, deployment = DEPLOY) {
  return {
    topic: "console",
    timestamp: 1_765_000_000_001,
    convex: { deployment_name: deployment },
    function: { type: "mutation", path: "issues:update", request_id: requestId },
    log_level: "LOG",
    message,
  };
}

function batch(events: unknown[]): Batch {
  const body = JSON.stringify(events);
  return { ...measureBatchBytes(body), events, bytesSource: "wire" };
}

describe("verifyWebhookSignature", () => {
  const body = JSON.stringify([execEvent("req-1")]);

  test("accepts a correct sha256=<hex> signature over the raw bytes", () => {
    expect(verifyWebhookSignature(body, signBody(body, SECRET), SECRET)).toBe(true);
    const bytes = new TextEncoder().encode(body);
    expect(verifyWebhookSignature(bytes, signBody(bytes, SECRET), SECRET)).toBe(true);
  });

  test("rejects a missing, malformed, truncated or wrong-prefix header", () => {
    const good = signBody(body, SECRET);
    for (const header of [
      null,
      undefined,
      "",
      good.slice("sha256=".length),
      good.slice(0, -2),
      `${good}00`,
      good.replace("sha256=", "sha1="),
      `sha256=${"z".repeat(64)}`,
    ]) {
      expect(verifyWebhookSignature(body, header, SECRET)).toBe(false);
    }
  });

  test("rejects a wrong secret, a tampered body and an empty secret", () => {
    const good = signBody(body, SECRET);
    expect(verifyWebhookSignature(body, good, "other-secret")).toBe(false);
    expect(verifyWebhookSignature(`${body} `, good, SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, signBody(body, ""), "")).toBe(false);
  });

  test("a same-length forged signature does not throw and is rejected", () => {
    expect(verifyWebhookSignature(body, `sha256=${"0".repeat(64)}`, SECRET)).toBe(false);
  });
});

describe("handleWebhook and byte accounting", () => {
  test("rejects a bad signature with 401 and keeps no batch", () => {
    const raw = new TextEncoder().encode(JSON.stringify([execEvent("r")]));
    const result = handleWebhook("POST", "sha256=" + "0".repeat(64), raw, SECRET);
    expect(result.status).toBe(401);
    expect(result.batch).toBeUndefined();
  });

  test("rejects non-POST and signed invalid JSON", () => {
    const raw = new TextEncoder().encode("not json");
    expect(handleWebhook("GET", signBody(raw, SECRET), raw, SECRET).status).toBe(405);
    expect(handleWebhook("POST", signBody(raw, SECRET), raw, SECRET).status).toBe(400);
  });

  test("records raw and gzip bytes of the accepted body", () => {
    const text = JSON.stringify([execEvent("a"), consoleEvent("a", TAG())]);
    const raw = new TextEncoder().encode(text);
    const result = handleWebhook("POST", signBody(raw, SECRET), raw, SECRET);
    expect(result.status).toBe(200);
    expect(result.batch?.rawBytes).toBe(raw.byteLength);
    expect(result.batch?.gzipBytes).toBe(gzipSync(raw).byteLength);
    expect(result.batch?.events).toHaveLength(2);
  });

  test("counts multi-byte payloads in bytes, not characters", () => {
    expect(measureBatchBytes("ñ").rawBytes).toBe(2);
  });

  test("accountBytes sums batches and divides by unique calls", () => {
    const a: Batch = { rawBytes: 1000, gzipBytes: 300, events: [], bytesSource: "wire" };
    const b: Batch = { rawBytes: 3000, gzipBytes: 700, events: [], bytesSource: "estimated" };
    expect(accountBytes([a, b], 4)).toEqual({
      batches: 2,
      estimatedBatches: 1,
      rawBytes: 4000,
      gzipBytes: 1000,
      gzipRatio: 0.25,
      rawBytesPerCall: 1000,
      gzipBytesPerCall: 250,
    });
    expect(accountBytes([], 0).rawBytesPerCall).toBeNull();
  });
});

describe("collector over HTTP", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("appends only signed batches and the analyzer reads them back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "metering-"));
    dirs.push(dir);
    const outPath = join(dir, "out.jsonl");
    const collector = startCollector({ port: 0, outPath, secret: SECRET });
    try {
      const url = `http://127.0.0.1:${collector.port}/`;
      const body = JSON.stringify([execEvent("r1"), consoleEvent("r1", TAG())]);
      const ok = await fetch(url, {
        method: "POST",
        body,
        headers: { [SIGNATURE_HEADER]: signBody(body, SECRET) },
      });
      const bad = await fetch(url, {
        method: "POST",
        body,
        headers: { [SIGNATURE_HEADER]: signBody(body, "wrong") },
      });
      const unsigned = await fetch(url, { method: "POST", body });
      expect([ok.status, bad.status, unsigned.status]).toEqual([200, 401, 401]);
      expect(collector.accepted()).toBe(1);
      expect(collector.rejected()).toBe(2);

      const parsed = parseLogStreamText(readFileSync(outPath, "utf8"));
      expect(parsed.skippedLines).toBe(0);
      expect(parsed.batches).toHaveLength(1);
      expect(parsed.batches[0]?.rawBytes).toBe(Buffer.byteLength(body));
      expect(parsed.batches[0]?.gzipBytes).toBe(gzipSync(Buffer.from(body)).byteLength);
      expect(parsed.batches[0]?.bytesSource).toBe("wire");
      expect(correlate(parsed.batches).all).toEqual({
        calls: 1,
        sameBatch: 1,
        crossBatch: 0,
        unmatched: 0,
      });
    } finally {
      collector.stop();
    }
  });
});

describe("gzip-encoded POSTs", () => {
  const text = JSON.stringify([execEvent("g1"), consoleEvent("g1", TAG())]);
  const wire = new Uint8Array(gzipSync(Buffer.from(text)));

  test("the HMAC covers the wire bytes; wire size is the gzip figure and decoded size the raw one", () => {
    const result = handleWebhook("POST", signBody(wire, SECRET), wire, SECRET, "gzip");
    expect(result.status).toBe(200);
    expect(result.batch).toMatchObject({
      rawBytes: Buffer.byteLength(text),
      gzipBytes: wire.byteLength,
      bytesSource: "wire",
    });
    expect(result.batch?.events).toHaveLength(2);
  });

  test("a corrupt gzip body or an unknown encoding is a 400, an unsigned one a 401", () => {
    const junk = new TextEncoder().encode("not gzip");
    expect(handleWebhook("POST", signBody(junk, SECRET), junk, SECRET, "gzip").status).toBe(400);
    expect(handleWebhook("POST", signBody(wire, SECRET), wire, SECRET, "br").status).toBe(400);
    expect(handleWebhook("POST", null, wire, SECRET, "gzip").status).toBe(401);
  });

  test("the collector accepts a gzipped POST over HTTP and counts a bad body as rejected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "metering-"));
    try {
      const outPath = join(dir, "out.jsonl");
      const collector = startCollector({ port: 0, outPath, secret: SECRET });
      try {
        const url = `http://127.0.0.1:${collector.port}/`;
        const good = await fetch(url, {
          method: "POST",
          body: wire,
          headers: { [SIGNATURE_HEADER]: signBody(wire, SECRET), "content-encoding": "gzip" },
        });
        const junk = new TextEncoder().encode("{broken");
        const bad = await fetch(url, {
          method: "POST",
          body: junk,
          headers: { [SIGNATURE_HEADER]: signBody(junk, SECRET) },
        });
        expect([good.status, bad.status]).toEqual([200, 400]);
        expect(collector.accepted()).toBe(1);
        expect(collector.rejected()).toBe(1);
        const [recorded] = parseLogStreamText(readFileSync(outPath, "utf8")).batches;
        expect(recorded).toMatchObject({ gzipBytes: wire.byteLength, bytesSource: "wire" });
      } finally {
        collector.stop();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("collector persistence", () => {
  test("a batch that cannot be written is a 500 and is not counted as accepted", async () => {
    const outPath = join(tmpdir(), "metering-missing-dir", "out.jsonl");
    const collector = startCollector({ port: 0, outPath, secret: SECRET });
    try {
      const body = JSON.stringify([execEvent("r1")]);
      const response = await fetch(`http://127.0.0.1:${collector.port}/`, {
        method: "POST",
        body,
        headers: { [SIGNATURE_HEADER]: signBody(body, SECRET) },
      });
      expect(response.status).toBe(500);
      expect(collector.accepted()).toBe(0);
    } finally {
      collector.stop();
    }
  });
});

describe("normalizeEvent", () => {
  test("normalizes both database read aliases and both write aliases", () => {
    const a = normalizeEvent(
      execEvent("a", { usage: { database_read_bytes: 100, database_write_bytes: 7 } }),
    );
    const b = normalizeEvent(
      execEvent("b", { usage: { database_io_read_bytes: 100, database_io_write_bytes: 7 } }),
    );
    expect(a).toMatchObject({ dbReadBytes: 100, dbWriteBytes: 7 });
    expect(b).toMatchObject({ dbReadBytes: 100, dbWriteBytes: 7 });
  });

  test("reads the alias from the top level when `usage` is absent", () => {
    const raw = { ...execEvent("c"), usage: undefined, database_io_read_bytes: 55 };
    expect(normalizeEvent(raw)).toMatchObject({ dbReadBytes: 55, dbWriteBytes: 0 });
  });

  test("prefers database_read_bytes when both aliases are present", () => {
    const raw = execEvent("d", {
      usage: { database_read_bytes: 1, database_io_read_bytes: 2 },
    });
    expect(normalizeEvent(raw)).toMatchObject({ dbReadBytes: 1 });
  });

  test("reads function.cached and defaults it to false", () => {
    expect(normalizeEvent(execEvent("a", { cached: true }))).toMatchObject({ cached: true });
    expect(normalizeEvent(execEvent("b"))).toMatchObject({ cached: false });
  });

  test("falls back to flat deployment and request_id keys", () => {
    const flat = {
      topic: "function_execution",
      deployment: "flat-dep",
      request_id: "r9",
      status: "failure",
    };
    expect(normalizeEvent(flat)).toMatchObject({
      deployment: "flat-dep",
      requestId: "r9",
      status: "failure",
    });
  });

  test("keeps only meter tags from console events", () => {
    expect(normalizeEvent(consoleEvent("a", TAG()))).toMatchObject({
      kind: "meter",
      act: "member",
      op: "read",
    });
    expect(normalizeEvent(consoleEvent("a", "hello world"))).toBeNull();
    expect(normalizeEvent(consoleEvent("a", '{"_m":2,"ws":"w","act":"a","op":"o"}'))).toBeNull();
    expect(normalizeEvent(consoleEvent("a", '{"_m":1,"ws":"w"}'))).toBeNull();
    expect(parseMeterMessage('{"_m":1,"ws":')).toBeNull();
    expect(parseMeterMessage(42)).toBeNull();
  });

  test("a topic-less row with a message is a console line, not a call", () => {
    expect(normalizeEvent({ function: { request_id: "r" }, message: "hello" })).toBeNull();
  });

  test("ignores other topics and events without a request id", () => {
    expect(normalizeEvent({ topic: "audit_log", function: { request_id: "r" } })).toBeNull();
    expect(normalizeEvent({ topic: "function_execution" })).toBeNull();
    expect(normalizeEvent("nope")).toBeNull();
  });
});

describe("correlate", () => {
  test("joins a tag and its execution in the same batch", () => {
    const report = correlate([batch([execEvent("r1"), consoleEvent("r1", TAG())])]);
    expect(report.all).toEqual({ calls: 1, sameBatch: 1, crossBatch: 0, unmatched: 0 });
    expect(report.joinRate).toBe(1);
    expect(report.unattributedRatio).toBe(0);
  });

  test("joins across batches in either arrival order", () => {
    const tagFirst = correlate([batch([consoleEvent("r1", TAG())]), batch([execEvent("r1")])]);
    const execFirst = correlate([batch([execEvent("r2")]), batch([consoleEvent("r2", TAG())])]);
    for (const report of [tagFirst, execFirst]) {
      expect(report.all).toEqual({ calls: 1, sameBatch: 0, crossBatch: 1, unmatched: 0 });
      expect(report.tags).toEqual({ total: 1, matched: 1, orphan: 0 });
    }
  });

  test("keys by deployment: the same request id on another deployment does not join", () => {
    const report = correlate([
      batch([execEvent("same", { deployment: "dep-a" }), consoleEvent("same", TAG(), "dep-b")]),
    ]);
    expect(report.all.unmatched).toBe(1);
    expect(report.tags.orphan).toBe(1);
    expect(report.joinRate).toBe(0);
    expect(report.unattributedRatio).toBe(1);
  });

  test("reports unattributed executions and orphan tags", () => {
    const report = correlate([
      batch([
        execEvent("matched"),
        consoleEvent("matched", TAG()),
        execEvent("lonely"),
        consoleEvent("orphan", TAG()),
      ]),
    ]);
    expect(report.all).toEqual({ calls: 2, sameBatch: 1, crossBatch: 0, unmatched: 1 });
    expect(report.tags).toEqual({ total: 2, matched: 1, orphan: 1 });
    expect(report.joinRate).toBe(0.5);
    expect(report.unattributedRatio).toBe(0.5);
  });

  test("separates function.cached calls from the others", () => {
    const report = correlate([
      batch([
        execEvent("fresh", { cached: false }),
        consoleEvent("fresh", TAG()),
        execEvent("hit-1", { cached: true }),
        execEvent("hit-2", { cached: true }),
        consoleEvent("hit-2", TAG()),
      ]),
    ]);
    expect(report.cached).toEqual({ calls: 2, sameBatch: 1, crossBatch: 0, unmatched: 1 });
    expect(report.nonCached).toEqual({ calls: 1, sameBatch: 1, crossBatch: 0, unmatched: 0 });
    expect(report.all.calls).toBe(3);
    expect(report.nonCachedJoinRate).toBe(1);
  });

  test("drops retried duplicates instead of double counting", () => {
    const events = [execEvent("r1"), consoleEvent("r1", TAG())];
    const report = correlate([batch(events), batch(events)]);
    expect(report.all.calls).toBe(1);
    expect(report.tags.total).toBe(1);
    expect(report.duplicates).toEqual({ functionExecutions: 1, tags: 1 });
  });

  test("has null ratios on empty input", () => {
    const report = correlate([]);
    expect(report.joinRate).toBeNull();
    expect(report.unattributedRatio).toBeNull();
  });
});

describe("parseLogStreamText", () => {
  const events = [execEvent("r1"), consoleEvent("r1", TAG())];

  test("treats a JSON array as one batch", () => {
    const parsed = parseLogStreamText(JSON.stringify(events));
    expect(parsed.batches).toHaveLength(1);
    expect(parsed.batchBoundariesKnown).toBe(true);
  });

  test("treats each JSONL array line as a batch", () => {
    const text = `${JSON.stringify([events[0]])}\n${JSON.stringify([events[1]])}\n`;
    const parsed = parseLogStreamText(text);
    expect(parsed.batches).toHaveLength(2);
    expect(correlate(parsed.batches).all.crossBatch).toBe(1);
  });

  test("uses the recorded bytes of a collector envelope", () => {
    const line = JSON.stringify({ rawBytes: 1234, gzipBytes: 321, events });
    expect(parseLogStreamText(line).batches[0]).toMatchObject({
      rawBytes: 1234,
      gzipBytes: 321,
      bytesSource: "wire",
    });
  });

  test("groups bare event lines into one batch and flags the missing boundaries", () => {
    const text = events.map((e) => JSON.stringify(e)).join("\n");
    const parsed = parseLogStreamText(text);
    expect(parsed.batches).toHaveLength(1);
    expect(parsed.batchBoundariesKnown).toBe(false);
    expect(parsed.batches[0]?.bytesSource).toBe("estimated");
    expect(renderMarkdown(analyzeLogStream(parsed))).toContain("estimated from re-serialized JSON");
  });

  test("skips blank and corrupt lines and counts the corrupt ones", () => {
    const text = `\n{broken\n${JSON.stringify([events[0]])}\n`;
    expect(parseLogStreamText(text).batches).toHaveLength(1);
    expect(parseLogStreamText(text).skippedLines).toBe(1);
    const report = analyzeLogStream(parseLogStreamText(text));
    expect(renderMarkdown(report)).toContain("Skipped 1 non-JSON line(s)");
    expect(parseLogStreamText("  ").batches).toEqual([]);
  });
});

describe("egress gate", () => {
  test("the partial-spend formula reproduces the documented docs/08 costs", () => {
    for (const profile of DOCS_08_PROFILES) {
      expect(partialConvexSpendUsd(profile)).toBeCloseTo(profile.documentedPartialUsd, 6);
    }
  });

  test("covers all four docs/08 profiles", () => {
    expect(DOCS_08_PROFILES.map((p) => p.name)).toEqual([
      "Ligero",
      "Normal",
      "Intensivo",
      "Agentes intensivos",
    ]);
  });

  test("reproduces the spec's modeled table (1.0 KB raw, 0.25 KB gzip per call)", () => {
    const gate = evaluateEgressGate(MODELED_BYTES_PER_CALL);
    const byName = Object.fromEntries(gate.profiles.map((p) => [p.profile, p]));
    expect(byName.Ligero?.raw.pctOfSpend).toBeCloseTo(1.056, 3);
    expect(byName.Normal?.raw.marginalCostUsd).toBeCloseTo(1.32, 6);
    expect(byName.Normal?.raw.pctOfSpend).toBeCloseTo(2.164, 3);
    expect(byName.Intensivo?.raw.pctOfSpend).toBeCloseTo(2.839, 3);
    expect(byName["Agentes intensivos"]?.raw.pctOfSpend).toBeCloseTo(1.857, 3);
    expect(byName.Normal?.gzip.pctOfSpend).toBeCloseTo(0.541, 3);
    expect(byName.Intensivo?.gzip.pctOfSpend).toBeCloseTo(0.71, 2);
    expect(byName["Agentes intensivos"]?.gzip.pctOfSpend).toBeCloseTo(0.464, 3);
    expect(gate.verdicts).toEqual({ raw: "MARGINAL", gzip: "PASS" });
    expect(gate.overall).toBe("MARGINAL");
  });

  test("the incremental cost respects the free egress pool", () => {
    const gate = evaluateEgressGate(MODELED_BYTES_PER_CALL);
    // Ligero: 20 GB existing + 2.2 GB stays under the 50 GB pool, so it costs nothing.
    expect(gate.profiles[0]?.raw.incrementalCostUsd).toBe(0);
    // Normal: already over the pool, so every Log Stream GB is billed.
    expect(gate.profiles[1]?.raw.incrementalCostUsd).toBeCloseTo(1.32, 6);
  });

  test("verdict boundaries: below 2% PASS, 2% to 3% MARGINAL, above 3% REOPEN", () => {
    expect(verdictForPct(1.999)).toBe("PASS");
    expect(verdictForPct(2)).toBe("MARGINAL");
    expect(verdictForPct(3)).toBe("MARGINAL");
    expect(verdictForPct(3.001)).toBe("REOPEN");
  });

  test("PASS when both deliveries are far below the line", () => {
    const gate = evaluateEgressGate({ raw: 400, gzip: 100 });
    expect(gate.verdicts).toEqual({ raw: "PASS", gzip: "PASS" });
    expect(gate.overall).toBe("PASS");
  });

  test("REOPEN when the largest profile breaches 3% and raw delivery governs", () => {
    const gate = evaluateEgressGate({ raw: 3000, gzip: 750 });
    expect(gate.verdicts.raw).toBe("REOPEN");
    expect(gate.verdicts.gzip).toBe("MARGINAL");
    expect(gate.overall).toBe("REOPEN");
  });

  test("worstVerdict picks the most severe", () => {
    expect(worstVerdict([])).toBe("PASS");
    expect(worstVerdict(["PASS", "REOPEN", "MARGINAL"])).toBe("REOPEN");
    expect(worstVerdict(["PASS", "MARGINAL"])).toBe("MARGINAL");
  });

  test("is deterministic for the same input", () => {
    expect(JSON.stringify(evaluateEgressGate({ raw: 900, gzip: 200 }))).toBe(
      JSON.stringify(evaluateEgressGate({ raw: 900, gzip: 200 })),
    );
  });
});

describe("analyzeLogStream and the report", () => {
  test("prices measured bytes per call and renders JSON and Markdown", () => {
    const report = analyzeLogStream(
      parseLogStreamText(
        JSON.stringify([
          execEvent("r1"),
          consoleEvent("r1", TAG()),
          execEvent("r2", { cached: true }),
        ]),
      ),
    );
    expect(report.correlation?.all.calls).toBe(2);
    expect(report.correlation?.cached.calls).toBe(1);
    expect(report.bytes?.rawBytesPerCall).toBe((report.bytes?.rawBytes ?? 0) / 2);
    expect(report.gate).not.toBeNull();
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("# Metering egress gate");
    expect(markdown).toContain("Ligero");
    expect(markdown).toContain("Agentes intensivos");
    expect(markdown).toContain("Cached (`function.cached`)");
    expect(() => JSON.parse(JSON.stringify(report))).not.toThrow();
  });

  test("an empty capture has no verdict and exits 1", () => {
    const report = analyzeLogStream({ batches: [], skippedLines: 0, batchBoundariesKnown: true });
    expect(report.gate).toBeNull();
    expect(renderMarkdown(report)).toContain("NO DATA");
    expect(exitCodeFor(report)).toBe(1);
  });

  test("the model report matches the spec and exits 1 (MARGINAL)", () => {
    const report = modelReport();
    expect(report.gate?.overall).toBe("MARGINAL");
    expect(exitCodeFor(report)).toBe(1);
  });
});

describe("CLI", () => {
  function io(files: Record<string, string> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const written: Record<string, string> = {};
    const harness: CliIo = {
      env: {},
      readFile: (path) => {
        const content = files[path];
        if (content === undefined) throw new Error(`no such file: ${path}`);
        return content;
      },
      writeFile: (path, content) => {
        written[path] = content;
      },
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    };
    return { harness, out, err, written };
  }

  test("parseArgs picks one mode and rejects conflicts and unknown flags", () => {
    expect(parseArgs(["--model"])).toEqual({ mode: "model" });
    expect(
      parseArgs(["--analyze", "a.jsonl", "--analyze", "b.jsonl", "--report-json", "r.json"]),
    ).toEqual({ mode: "analyze", inputs: ["a.jsonl", "b.jsonl"], reportJson: "r.json" });
    expect(parseArgs(["--serve", "8788"])).toMatchObject({ mode: "serve", port: 8788 });
    for (const argv of [
      [],
      ["--serve", "99999"],
      ["--serve"],
      ["--model", "--serve", "1"],
      ["--analyze", "a", "--serve", "1"],
      ["--secret", SECRET],
    ]) {
      expect(parseArgs(argv).mode).toBe("error");
    }
  });

  test("--analyze reads files, writes both reports and returns the verdict code", () => {
    const events = JSON.stringify([execEvent("r1"), consoleEvent("r1", TAG())]);
    const { harness, out, written } = io({ "in.jsonl": events });
    const code = runOffline(
      parseArgs(["--analyze", "in.jsonl", "--report-json", "r.json", "--report-md", "r.md"]),
      harness,
    );
    // One small call is ~600 B raw: PASS or MARGINAL by the numbers, never an error.
    expect(code).toBe(exitCodeFor(JSON.parse(written["r.json"] as string)));
    expect(JSON.parse(written["r.json"] as string).gate.profiles).toHaveLength(4);
    expect(written["r.md"]).toContain("Metering egress gate");
    expect(out.join("\n")).toContain("Verdict");
  });

  test("--model needs no files and exits MARGINAL", () => {
    const { harness } = io();
    expect(runOffline(parseArgs(["--model"]), harness)).toBe(1);
  });

  test("run reports an unreadable file as a runtime failure (66) and a missing secret as usage (64)", async () => {
    const missing = io();
    expect(await run(["--analyze", "nope.jsonl"], missing.harness)).toBe(66);
    expect(missing.err.join("\n")).toContain("no such file");
    const noSecret = io();
    expect(await run(["--serve", "0"], noSecret.harness)).toBe(64);
    expect(noSecret.err.join("\n")).toContain("METERING_LOG_STREAM_SECRET");
  });

  test("--serve on a busy port exits 66 and leaves the previous capture untouched", async () => {
    const holder = startCollector({
      port: 0,
      outPath: join(tmpdir(), "unused.jsonl"),
      secret: SECRET,
    });
    try {
      const busy = io({ "keep.jsonl": "previous capture" });
      busy.harness.env = { METERING_LOG_STREAM_SECRET: SECRET };
      expect(await run(["--serve", String(holder.port), "--out", "keep.jsonl"], busy.harness)).toBe(
        66,
      );
      expect(busy.written).toEqual({});
    } finally {
      holder.stop();
    }
  });

  test("--out only applies to --serve", () => {
    expect(parseArgs(["--model", "--out", "x.jsonl"]).mode).toBe("error");
    expect(parseArgs(["--serve", "1", "--out", "x.jsonl"])).toMatchObject({ out: "x.jsonl" });
  });

  test("a usage error exits 64 and a missing file is reported", () => {
    const first = io();
    expect(runOffline(parseArgs(["--bogus"]), first.harness)).toBe(64);
    expect(first.err.join("\n")).toContain("unknown argument");
    expect(runOffline(parseArgs(["--help"]), io().harness)).toBe(0);
  });

  test("never reads the secret from an argument", () => {
    expect(parseArgs(["--serve", "1", "--secret", SECRET]).mode).toBe("error");
  });
});
