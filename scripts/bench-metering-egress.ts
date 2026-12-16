/**
 * Phase 0 metering benchmark and `<2%` egress gate (spec
 * `docs/specs/2026-12-16-convex-log-streams-metering-design.md`, Layer M2, Spike S1).
 *
 * Two jobs, both offline-testable:
 *
 *   1. A Convex Log Stream webhook collector. It verifies `x-webhook-signature: sha256=<hex>`
 *      (HMAC-SHA256 over the raw body, constant time) and records the raw and gzip byte size of
 *      every accepted batch.
 *   2. An analyzer + gate evaluator. It joins `console` meter tags (`{"_m":1,...}`) to
 *      `function_execution` events by `(deployment, request_id)` across batches, separates
 *      `function.cached` calls, and prices the Log Stream egress against the four
 *      `docs/08-pricing-and-unit-economics.md` profiles.
 *
 * Usage:
 *   # Collect from a staging Convex Pro deployment (tunnel the port; Ctrl-C writes the report).
 *   METERING_LOG_STREAM_SECRET=... bun run bench:metering-egress --serve 8788
 *
 *   # Analyze a collected (or exported) JSONL file.
 *   bun run bench:metering-egress --analyze ./.bench-metering-logstream.jsonl
 *
 *   # Evaluate the gate on the spec's modeled bytes/call (1,000 B raw, 250 B gzip), no data needed.
 *   bun run bench:metering-egress --model
 *
 * The secret is read only from the environment, never from an argument. Exit code: 0 `PASS`,
 * 1 `MARGINAL`, 2 `REOPEN`, 64 on a usage error, 66 on a runtime failure (such as an unreadable file).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";

export const SIGNATURE_HEADER = "x-webhook-signature";
export const SECRET_ENV = "METERING_LOG_STREAM_SECRET";
export const DEFAULT_COLLECTOR_OUT = ".bench-metering-logstream.jsonl";
export const UNATTRIBUTED_WORKSPACE = "__unattributed__";

/** `docs/08` states 1 TB = 1000 GB, so one GB is 10^9 bytes. */
const BYTES_PER_GB = 1_000_000_000;

/** Spec section 4.2: typical per-instrumented-call bytes (`function_execution` + `console`). */
export const MODELED_BYTES_PER_CALL = { raw: 1000, gzip: 250 } as const;

/** Historical Convex Pro rates from `docs/08` (unvalidated until Spike S1). */
export const CONVEX_PRO_RATES = {
  developerSeatUsd: 25,
  includedCallsMillions: 25,
  usdPerExtraMillionCalls: 2,
  includedIoGb: 50,
  usdPerIoGb: 0.2,
  includedDbGb: 50,
  usdPerDbGb: 0.2,
  includedFilesGb: 100,
  usdPerFilesGb: 0.03,
  includedEgressGb: 50,
  usdPerEgressGb: 0.12,
} as const;

/** Gate thresholds on Log Stream cost as a share of the profile's partial Convex spend. */
export const GATE_THRESHOLDS = { passBelowPct: 2, marginalAtOrBelowPct: 3 } as const;

export type Verdict = "PASS" | "MARGINAL" | "REOPEN";

export type WorkloadProfile = {
  name: string;
  callsPerPersonPerDay: number;
  callsMillions: number;
  ioGb: number;
  dbGb: number;
  filesGb: number;
  egressGb: number;
  /** The `Costo parcial USD` row of `docs/08`, used to check the formula. */
  documentedPartialUsd: number;
};

/** The four synthetic 1,000-active-user x 22-day scenarios of `docs/08`. */
export const DOCS_08_PROFILES: readonly WorkloadProfile[] = [
  {
    name: "Ligero",
    callsPerPersonPerDay: 100,
    callsMillions: 2.2,
    ioGb: 50,
    dbGb: 5,
    filesGb: 50,
    egressGb: 20,
    documentedPartialUsd: 25,
  },
  {
    name: "Normal",
    callsPerPersonPerDay: 500,
    callsMillions: 11,
    ioGb: 200,
    dbGb: 10,
    filesGb: 100,
    egressGb: 100,
    documentedPartialUsd: 61,
  },
  {
    name: "Intensivo",
    callsPerPersonPerDay: 2000,
    callsMillions: 44,
    ioGb: 500,
    dbGb: 25,
    filesGb: 200,
    egressGb: 300,
    documentedPartialUsd: 186,
  },
  {
    name: "Agentes intensivos",
    callsPerPersonPerDay: 5000,
    callsMillions: 110,
    ioGb: 2000,
    dbGb: 50,
    filesGb: 500,
    egressGb: 1000,
    documentedPartialUsd: 711,
  },
];

// ---------------------------------------------------------------------------------------------
// Signature verification
// ---------------------------------------------------------------------------------------------

const SIGNATURE_RE = /^sha256=([0-9a-fA-F]{64})$/;

export function signBody(body: string | Uint8Array, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/** Constant-time check of `sha256=<hex>` against HMAC-SHA256(secret, rawBody). */
export function verifyWebhookSignature(
  body: string | Uint8Array,
  header: string | null | undefined,
  secret: string,
): boolean {
  if (typeof header !== "string" || secret.length === 0) return false;
  const match = SIGNATURE_RE.exec(header.trim());
  if (match === null) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const received = Buffer.from(match[1] as string, "hex");
  // Both are 32 bytes by construction; timingSafeEqual throws on a length mismatch otherwise.
  return received.length === expected.length && timingSafeEqual(received, expected);
}

// ---------------------------------------------------------------------------------------------
// Event normalization
// ---------------------------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** First defined number among `usage.<key>` and the top-level `<key>` for each alias, in order. */
function usageNumber(
  usage: Record<string, unknown> | null,
  obj: Record<string, unknown>,
  keys: readonly string[],
): number {
  for (const key of keys) {
    const value = asNumber(usage?.[key]) ?? asNumber(obj[key]);
    if (value !== undefined) return value;
  }
  return 0;
}

export type FunctionExecution = {
  kind: "function_execution";
  deployment: string;
  requestId: string;
  cached: boolean;
  functionType?: string;
  functionPath?: string;
  status: "success" | "failure";
  /** Normalized from `database_read_bytes` or `database_io_read_bytes`. */
  dbReadBytes: number;
  /** Normalized from `database_write_bytes` or `database_io_write_bytes`. */
  dbWriteBytes: number;
};

export type MeterTagEvent = {
  kind: "meter";
  deployment: string;
  requestId: string;
  ws: string;
  act: string;
  op: string;
};

export type NormalizedEvent = FunctionExecution | MeterTagEvent;

const UNKNOWN_DEPLOYMENT = "unknown";

function readDeployment(obj: Record<string, unknown>): string {
  const convex = asRecord(obj.convex);
  return (
    asString(convex?.deployment_name) ??
    asString(obj.deployment_name) ??
    asString(obj.deployment) ??
    UNKNOWN_DEPLOYMENT
  );
}

function readRequestId(obj: Record<string, unknown>): string | undefined {
  return asString(asRecord(obj.function)?.request_id) ?? asString(obj.request_id);
}

/** Parses a `console` message into a meter tag; any other message yields `null`. */
export function parseMeterMessage(
  message: unknown,
): { ws: string; act: string; op: string } | null {
  if (typeof message !== "string" || !message.startsWith('{"_m":1,')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return null;
  }
  const tag = asRecord(parsed);
  if (tag === null || tag._m !== 1) return null;
  const ws = asString(tag.ws);
  const act = asString(tag.act);
  const op = asString(tag.op);
  return ws === undefined || act === undefined || op === undefined ? null : { ws, act, op };
}

/** Normalizes one raw Log Stream event; other topics, untagged consoles and bad rows yield `null`. */
export function normalizeEvent(raw: unknown): NormalizedEvent | null {
  const obj = asRecord(raw);
  if (obj === null) return null;
  const requestId = readRequestId(obj);
  if (requestId === undefined) return null;
  const deployment = readDeployment(obj);
  const topic = asString(obj.topic);

  if (topic === "console") {
    const tag = parseMeterMessage(obj.message);
    return tag === null ? null : { kind: "meter", deployment, requestId, ...tag };
  }
  if (topic !== undefined && topic !== "function_execution") return null;
  // A topic-less row with a message is a console line, never a call.
  if (topic === undefined && obj.message !== undefined) return null;

  const fn = asRecord(obj.function);
  const usage = asRecord(obj.usage);
  const functionType = asString(fn?.type);
  const functionPath = asString(fn?.path);
  return {
    kind: "function_execution",
    deployment,
    requestId,
    cached: fn?.cached === true || obj.cached === true,
    ...(functionType === undefined ? {} : { functionType }),
    ...(functionPath === undefined ? {} : { functionPath }),
    status: asString(obj.status) === "failure" ? "failure" : "success",
    dbReadBytes: usageNumber(usage, obj, ["database_read_bytes", "database_io_read_bytes"]),
    dbWriteBytes: usageNumber(usage, obj, ["database_write_bytes", "database_io_write_bytes"]),
  };
}

// ---------------------------------------------------------------------------------------------
// Batches
// ---------------------------------------------------------------------------------------------

export type Batch = {
  /** Uncompressed JSON bytes of the batch. */
  rawBytes: number;
  /** Gzip bytes: what the wire carried when Convex gzipped the POST, else our own gzip of the body. */
  gzipBytes: number;
  events: unknown[];
  /** `wire` when the collector measured a real POST; `estimated` when re-serialized from events. */
  bytesSource: "wire" | "estimated";
};

export function measureBatchBytes(body: string | Uint8Array): {
  rawBytes: number;
  gzipBytes: number;
} {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  return { rawBytes: bytes.byteLength, gzipBytes: gzipSync(bytes).byteLength };
}

function estimatedBatch(events: unknown[]): Batch {
  return { ...measureBatchBytes(JSON.stringify(events)), events, bytesSource: "estimated" };
}

export type ParsedLogStream = {
  batches: Batch[];
  /** Non-empty lines that were not valid JSON and were skipped. */
  skippedLines: number;
  /** False when bare per-event lines had no batch boundaries and were grouped into one batch. */
  batchBoundariesKnown: boolean;
};

/**
 * Reads collector output or an exported file. Accepted shapes: a JSON array (one batch), JSONL of
 * collector envelopes `{"events":[...],"rawBytes":n,"gzipBytes":n}`, JSONL of arrays (one batch per
 * line), and JSONL of bare events (no boundaries; all grouped into one batch).
 */
export function parseLogStreamText(text: string): ParsedLogStream {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { batches: [], skippedLines: 0, batchBoundariesKnown: true };
  if (trimmed.startsWith("[")) {
    try {
      const whole: unknown = JSON.parse(trimmed);
      if (Array.isArray(whole)) {
        return { batches: [estimatedBatch(whole)], skippedLines: 0, batchBoundariesKnown: true };
      }
    } catch {
      // A JSONL file whose lines are arrays: fall through to line parsing.
    }
  }
  const batches: Batch[] = [];
  const bare: unknown[] = [];
  let skippedLines = 0;
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (clean.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(clean);
    } catch {
      skippedLines += 1;
      continue;
    }
    if (Array.isArray(parsed)) {
      batches.push(estimatedBatch(parsed));
      continue;
    }
    const record = asRecord(parsed);
    if (record !== null && Array.isArray(record.events)) {
      const events = record.events as unknown[];
      const rawBytes = asNumber(record.rawBytes);
      const gzipBytes = asNumber(record.gzipBytes);
      batches.push(
        rawBytes !== undefined && gzipBytes !== undefined
          ? { rawBytes, gzipBytes, events, bytesSource: "wire" }
          : estimatedBatch(events),
      );
    } else if (record !== null) {
      bare.push(record);
    }
  }
  if (bare.length > 0) batches.push(estimatedBatch(bare));
  return { batches, skippedLines, batchBoundariesKnown: bare.length === 0 };
}

// ---------------------------------------------------------------------------------------------
// Correlation
// ---------------------------------------------------------------------------------------------

export type JoinCounts = {
  calls: number;
  /** Tagged in the same batch as the `function_execution`. */
  sameBatch: number;
  /** Tagged by a console event that arrived in a different batch. */
  crossBatch: number;
  /** No tag at all: these land in `__unattributed__`. */
  unmatched: number;
};

export type CorrelationReport = {
  /** All unique `function_execution` calls, then the `function.cached` split. */
  all: JoinCounts;
  cached: JoinCounts;
  nonCached: JoinCounts;
  tags: { total: number; matched: number; orphan: number };
  /** Matched tags / all tags, the Spike S1 `>= 98%` figure. `null` when there are no tags. */
  joinRate: number | null;
  /** Unmatched calls / all calls: the share that would be booked to `__unattributed__`. */
  unattributedRatio: number | null;
  /** Calls matched / calls, for non-cached calls only (cached re-reads may not emit tags). */
  nonCachedJoinRate: number | null;
  duplicates: { functionExecutions: number; tags: number };
};

const emptyJoin = (): JoinCounts => ({ calls: 0, sameBatch: 0, crossBatch: 0, unmatched: 0 });
const ratio = (num: number, den: number): number | null => (den === 0 ? null : num / den);

/** Joins meter tags to executions by `(deployment, request_id)` over every batch. */
export function correlate(batches: readonly Batch[]): CorrelationReport {
  const executions = new Map<string, { batch: number; cached: boolean }>();
  const tags = new Map<string, { batch: number }>();
  const duplicates = { functionExecutions: 0, tags: 0 };

  batches.forEach((batch, index) => {
    for (const raw of batch.events) {
      const event = normalizeEvent(raw);
      if (event === null) continue;
      const key = `${event.deployment}\u0000${event.requestId}`;
      if (event.kind === "function_execution") {
        if (executions.has(key)) duplicates.functionExecutions += 1;
        else executions.set(key, { batch: index, cached: event.cached });
      } else if (tags.has(key)) {
        duplicates.tags += 1;
      } else {
        tags.set(key, { batch: index });
      }
    }
  });

  const all = emptyJoin();
  const cached = emptyJoin();
  const nonCached = emptyJoin();
  let matchedTags = 0;
  for (const [key, execution] of executions) {
    const tag = tags.get(key);
    for (const bucket of [all, execution.cached ? cached : nonCached]) {
      bucket.calls += 1;
      if (tag === undefined) bucket.unmatched += 1;
      else if (tag.batch === execution.batch) bucket.sameBatch += 1;
      else bucket.crossBatch += 1;
    }
    if (tag !== undefined) matchedTags += 1;
  }

  return {
    all,
    cached,
    nonCached,
    tags: { total: tags.size, matched: matchedTags, orphan: tags.size - matchedTags },
    joinRate: ratio(matchedTags, tags.size),
    unattributedRatio: ratio(all.unmatched, all.calls),
    nonCachedJoinRate: ratio(nonCached.calls - nonCached.unmatched, nonCached.calls),
    duplicates,
  };
}

// ---------------------------------------------------------------------------------------------
// Byte accounting
// ---------------------------------------------------------------------------------------------

export type ByteAccounting = {
  batches: number;
  /** Batches whose bytes were re-serialized from events instead of measured on the wire. */
  estimatedBatches: number;
  rawBytes: number;
  gzipBytes: number;
  /** gzip / raw. `null` with no bytes. */
  gzipRatio: number | null;
  /** Raw bytes per unique `function_execution`. `null` when there are no calls. */
  rawBytesPerCall: number | null;
  gzipBytesPerCall: number | null;
};

export function accountBytes(batches: readonly Batch[], calls: number): ByteAccounting {
  const rawBytes = batches.reduce((sum, b) => sum + b.rawBytes, 0);
  const gzipBytes = batches.reduce((sum, b) => sum + b.gzipBytes, 0);
  return {
    batches: batches.length,
    estimatedBatches: batches.filter((b) => b.bytesSource === "estimated").length,
    rawBytes,
    gzipBytes,
    gzipRatio: ratio(gzipBytes, rawBytes),
    rawBytesPerCall: ratio(rawBytes, calls),
    gzipBytesPerCall: ratio(gzipBytes, calls),
  };
}

// ---------------------------------------------------------------------------------------------
// Egress gate
// ---------------------------------------------------------------------------------------------

/** The partial Convex Pro bill (USD/month) for one profile, `docs/08` formula with `d = 1` seat. */
export function partialConvexSpendUsd(profile: WorkloadProfile): number {
  const r = CONVEX_PRO_RATES;
  return (
    r.developerSeatUsd +
    r.usdPerExtraMillionCalls * Math.max(0, profile.callsMillions - r.includedCallsMillions) +
    r.usdPerIoGb * Math.max(0, profile.ioGb - r.includedIoGb) +
    r.usdPerDbGb * Math.max(0, profile.dbGb - r.includedDbGb) +
    r.usdPerFilesGb * Math.max(0, profile.filesGb - r.includedFilesGb) +
    r.usdPerEgressGb * Math.max(0, profile.egressGb - r.includedEgressGb)
  );
}

export function verdictForPct(pct: number): Verdict {
  if (pct < GATE_THRESHOLDS.passBelowPct) return "PASS";
  return pct <= GATE_THRESHOLDS.marginalAtOrBelowPct ? "MARGINAL" : "REOPEN";
}

const VERDICT_RANK: Record<Verdict, number> = { PASS: 0, MARGINAL: 1, REOPEN: 2 };

export function worstVerdict(verdicts: readonly Verdict[]): Verdict {
  return verdicts.reduce<Verdict>(
    (worst, v) => (VERDICT_RANK[v] > VERDICT_RANK[worst] ? v : worst),
    "PASS",
  );
}

export type DeliveryMode = "raw" | "gzip";

export type DeliveryGate = {
  bytesPerCall: number;
  logStreamGb: number;
  /** Conservative: every Log Stream GB priced at the full egress rate, ignoring the free pool. */
  marginalCostUsd: number;
  /** Informational: the real bill delta when the profile's own egress already uses the free pool. */
  incrementalCostUsd: number;
  pctOfSpend: number;
  verdict: Verdict;
};

export type ProfileGate = {
  profile: string;
  callsMillions: number;
  partialSpendUsd: number;
  raw: DeliveryGate;
  gzip: DeliveryGate;
};

export type EgressGate = {
  bytesPerCall: { raw: number; gzip: number };
  profiles: ProfileGate[];
  /** Worst profile verdict per delivery mode. */
  verdicts: { raw: Verdict; gzip: Verdict };
  /**
   * The governing verdict. Until Spike S1 proves Convex bills gzipped bytes, the uncompressed
   * delivery verdict is the conservative one.
   */
  overall: Verdict;
};

function deliveryGate(profile: WorkloadProfile, spend: number, bytesPerCall: number): DeliveryGate {
  const r = CONVEX_PRO_RATES;
  const logStreamGb = (profile.callsMillions * 1_000_000 * bytesPerCall) / BYTES_PER_GB;
  const marginalCostUsd = logStreamGb * r.usdPerEgressGb;
  const overage = (egressGb: number): number => Math.max(0, egressGb - r.includedEgressGb);
  const incrementalCostUsd =
    (overage(profile.egressGb + logStreamGb) - overage(profile.egressGb)) * r.usdPerEgressGb;
  const pctOfSpend = (marginalCostUsd / spend) * 100;
  return {
    bytesPerCall,
    logStreamGb,
    marginalCostUsd,
    incrementalCostUsd,
    pctOfSpend,
    verdict: verdictForPct(pctOfSpend),
  };
}

/** Prices Log Stream egress against every profile, for raw and gzipped delivery. */
export function evaluateEgressGate(
  bytesPerCall: { raw: number; gzip: number },
  profiles: readonly WorkloadProfile[] = DOCS_08_PROFILES,
): EgressGate {
  const rows: ProfileGate[] = profiles.map((profile) => {
    const spend = partialConvexSpendUsd(profile);
    return {
      profile: profile.name,
      callsMillions: profile.callsMillions,
      partialSpendUsd: spend,
      raw: deliveryGate(profile, spend, bytesPerCall.raw),
      gzip: deliveryGate(profile, spend, bytesPerCall.gzip),
    };
  });
  const verdicts = {
    raw: worstVerdict(rows.map((p) => p.raw.verdict)),
    gzip: worstVerdict(rows.map((p) => p.gzip.verdict)),
  };
  return { bytesPerCall, profiles: rows, verdicts, overall: verdicts.raw };
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

export type MeteringReport = {
  source: "analysis" | "model";
  batchBoundariesKnown: boolean;
  /** Non-JSON lines skipped while reading the input; they lower the join rate and bytes per call. */
  skippedLines: number;
  bytes: ByteAccounting | null;
  correlation: CorrelationReport | null;
  /** `null` when no calls were seen, so there are no bytes per call to price. */
  gate: EgressGate | null;
};

export function analyzeLogStream(parsed: ParsedLogStream): MeteringReport {
  const correlation = correlate(parsed.batches);
  const bytes = accountBytes(parsed.batches, correlation.all.calls);
  const gate =
    bytes.rawBytesPerCall === null || bytes.gzipBytesPerCall === null
      ? null
      : evaluateEgressGate({ raw: bytes.rawBytesPerCall, gzip: bytes.gzipBytesPerCall });
  return {
    source: "analysis",
    batchBoundariesKnown: parsed.batchBoundariesKnown,
    skippedLines: parsed.skippedLines,
    bytes,
    correlation,
    gate,
  };
}

export function modelReport(): MeteringReport {
  return {
    source: "model",
    batchBoundariesKnown: true,
    skippedLines: 0,
    bytes: null,
    correlation: null,
    gate: evaluateEgressGate({
      raw: MODELED_BYTES_PER_CALL.raw,
      gzip: MODELED_BYTES_PER_CALL.gzip,
    }),
  };
}

export function reportVerdict(report: MeteringReport): Verdict | null {
  return report.gate?.overall ?? null;
}

const pct = (value: number | null): string =>
  value === null ? "n/a" : `${(value * 100).toFixed(2)}%`;
const num = (value: number | null, digits = 0): string =>
  value === null ? "n/a" : value.toFixed(digits);

export function renderMarkdown(report: MeteringReport): string {
  const lines: string[] = ["# Metering egress gate", ""];
  const verdict = reportVerdict(report);
  lines.push(`**Verdict: ${verdict ?? "NO DATA"}**`, "");
  if (report.source === "model") {
    lines.push("Modeled on the spec's bytes per call; no capture was analyzed.", "");
  }

  if (report.bytes !== null) {
    const b = report.bytes;
    lines.push(
      "## Bytes",
      "",
      `- Batches: ${b.batches}` +
        (b.estimatedBatches > 0
          ? ` (${b.estimatedBatches} estimated from re-serialized JSON, not measured on the wire; ` +
            "bare events gzip better as one batch than as real POSTs, so treat the gzip figure as optimistic)"
          : ""),
      ...(report.skippedLines > 0
        ? [
            `- Skipped ${report.skippedLines} non-JSON line(s); they are missing from every figure below.`,
          ]
        : []),
      `- Raw: ${b.rawBytes} B, gzip: ${b.gzipBytes} B (ratio ${num(b.gzipRatio, 3)})`,
      `- Per call: ${num(b.rawBytesPerCall, 1)} B raw, ${num(b.gzipBytesPerCall, 1)} B gzip`,
      "",
    );
  }

  if (report.correlation !== null) {
    const c = report.correlation;
    lines.push(
      "## Correlation",
      "",
      !report.batchBoundariesKnown
        ? "_Bare event lines carry no batch boundaries; they were grouped into one batch, so the same/cross split is not meaningful._\n"
        : "",
      "| Calls | Total | Same batch | Cross batch | Unattributed |",
      "| --- | ---: | ---: | ---: | ---: |",
      ...(["all", "nonCached", "cached"] as const).map((k) => {
        const j = c[k];
        const label =
          k === "all" ? "All" : k === "cached" ? "Cached (`function.cached`)" : "Non-cached";
        return `| ${label} | ${j.calls} | ${j.sameBatch} | ${j.crossBatch} | ${j.unmatched} |`;
      }),
      "",
      `- Join rate (tags matched): ${pct(c.joinRate)} (${c.tags.matched}/${c.tags.total}, ${c.tags.orphan} orphan)`,
      `- Unattributed ratio: ${pct(c.unattributedRatio)}`,
      `- Non-cached join rate: ${pct(c.nonCachedJoinRate)}`,
      `- Duplicates dropped: ${c.duplicates.functionExecutions} executions, ${c.duplicates.tags} tags`,
      "",
    );
  }

  if (report.gate !== null) {
    const g = report.gate;
    lines.push(
      "## Egress gate",
      "",
      `Bytes per call: ${num(g.bytesPerCall.raw, 1)} raw, ${num(g.bytesPerCall.gzip, 1)} gzip. ` +
        `PASS below ${GATE_THRESHOLDS.passBelowPct}% of partial Convex spend, MARGINAL up to ` +
        `${GATE_THRESHOLDS.marginalAtOrBelowPct}%, REOPEN above. Raw delivery governs until ` +
        "Spike S1 shows Convex bills gzipped bytes.",
      "",
      "| Profile | Calls/mo | Partial spend | Raw GB | Raw % | Raw | Gzip GB | Gzip % | Gzip |",
      "| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |",
      ...g.profiles.map(
        (p) =>
          `| ${p.profile} | ${p.callsMillions}M | $${p.partialSpendUsd.toFixed(2)} | ` +
          `${p.raw.logStreamGb.toFixed(2)} | ${p.raw.pctOfSpend.toFixed(2)}% | ${p.raw.verdict} | ` +
          `${p.gzip.logStreamGb.toFixed(2)} | ${p.gzip.pctOfSpend.toFixed(2)}% | ${p.gzip.verdict} |`,
      ),
      "",
      `Raw delivery: **${g.verdicts.raw}**. Gzip delivery: **${g.verdicts.gzip}**.`,
      "",
    );
  } else {
    lines.push(
      "## Egress gate",
      "",
      "No `function_execution` calls were seen, so nothing was priced.",
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// Webhook collector
// ---------------------------------------------------------------------------------------------

export type WebhookResult = { status: 200 | 400 | 401 | 405; body: string; batch?: Batch };

/**
 * Verifies and parses one webhook request body. Pure, so it is testable without a socket.
 *
 * Whether Convex gzips the POST is Spike S1's open question, so both cases are handled. The HMAC is
 * checked over the bytes as sent. With `Content-Encoding: gzip` the wire size is the gzip figure and
 * the decoded size the raw one; otherwise the body is plain JSON and we gzip it ourselves.
 */
export function handleWebhook(
  method: string,
  signature: string | null,
  rawBody: Uint8Array,
  secret: string,
  contentEncoding?: string | null,
): WebhookResult {
  if (method !== "POST") return { status: 405, body: "method not allowed" };
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    return { status: 401, body: "invalid signature" };
  }
  const encoding = contentEncoding?.trim().toLowerCase() ?? "";
  if (encoding !== "" && encoding !== "identity" && encoding !== "gzip") {
    return { status: 400, body: `unsupported content-encoding: ${encoding}` };
  }
  let parsed: unknown;
  let bytes: { rawBytes: number; gzipBytes: number };
  try {
    if (encoding === "gzip") {
      const decoded = gunzipSync(rawBody);
      parsed = JSON.parse(decoded.toString("utf8"));
      bytes = { rawBytes: decoded.byteLength, gzipBytes: rawBody.byteLength };
    } else {
      parsed = JSON.parse(Buffer.from(rawBody).toString("utf8"));
      bytes = measureBatchBytes(rawBody);
    }
  } catch {
    return { status: 400, body: "invalid json" };
  }
  const events = Array.isArray(parsed) ? parsed : [parsed];
  return { status: 200, body: "ok", batch: { ...bytes, events, bytesSource: "wire" } };
}

export type Collector = {
  port: number;
  stop: () => void;
  accepted: () => number;
  rejected: () => number;
};

/** Starts the webhook collector; each accepted batch is appended to `outPath` as one JSONL envelope. */
export function startCollector(options: {
  port: number;
  outPath: string;
  secret: string;
}): Collector {
  let accepted = 0;
  let rejected = 0;
  const server = Bun.serve({
    port: options.port,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = new Uint8Array(await req.arrayBuffer());
      const result = handleWebhook(
        req.method,
        req.headers.get(SIGNATURE_HEADER),
        body,
        options.secret,
        req.headers.get("content-encoding"),
      );
      if (result.batch === undefined) {
        if (req.method === "POST") rejected += 1;
        return new Response(result.body, { status: result.status });
      }
      const envelope = {
        receivedAtMs: Date.now(),
        contentEncoding: req.headers.get("content-encoding"),
        ...result.batch,
      };
      try {
        appendFileSync(options.outPath, `${JSON.stringify(envelope)}\n`, "utf8");
      } catch {
        // Not recorded, so not counted; the 500 makes Convex retry the batch.
        return new Response("could not record batch", { status: 500 });
      }
      accepted += 1;
      return new Response(result.body, { status: 200 });
    },
  });
  return {
    port: server.port ?? options.port,
    stop: () => {
      void server.stop(true);
    },
    accepted: () => accepted,
    rejected: () => rejected,
  };
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

export type CliArgs =
  | { mode: "help" }
  | { mode: "model"; reportJson?: string; reportMd?: string }
  | { mode: "analyze"; inputs: string[]; reportJson?: string; reportMd?: string }
  | { mode: "serve"; port: number; out: string; reportJson?: string; reportMd?: string }
  | { mode: "error"; message: string };

export function parseArgs(argv: readonly string[]): CliArgs {
  let mode: "model" | "analyze" | "serve" | undefined;
  let conflict = false;
  const setMode = (next: "model" | "analyze" | "serve"): void => {
    if (mode !== undefined && mode !== next) conflict = true;
    mode = next;
  };
  const inputs: string[] = [];
  let port: number | undefined;
  let out = DEFAULT_COLLECTOR_OUT;
  let outGiven = false;
  let reportJson: string | undefined;
  let reportMd: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    const value = (): string | undefined => {
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case "--help":
      case "-h":
        return { mode: "help" };
      case "--model":
        setMode("model");
        break;
      case "--analyze": {
        const path = value();
        if (path === undefined) return { mode: "error", message: "--analyze needs a file path" };
        setMode("analyze");
        inputs.push(path);
        break;
      }
      case "--serve": {
        const raw = value();
        const parsed = raw === undefined ? NaN : Number(raw);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
          return { mode: "error", message: "--serve needs a port between 0 and 65535" };
        }
        setMode("serve");
        port = parsed;
        break;
      }
      case "--out": {
        const path = value();
        if (path === undefined) return { mode: "error", message: "--out needs a file path" };
        out = path;
        outGiven = true;
        break;
      }
      case "--report-json": {
        reportJson = value();
        if (reportJson === undefined)
          return { mode: "error", message: "--report-json needs a path" };
        break;
      }
      case "--report-md": {
        reportMd = value();
        if (reportMd === undefined) return { mode: "error", message: "--report-md needs a path" };
        break;
      }
      default:
        return { mode: "error", message: `unknown argument: ${arg}` };
    }
  }

  const reports = {
    ...(reportJson === undefined ? {} : { reportJson }),
    ...(reportMd === undefined ? {} : { reportMd }),
  };
  if (mode === undefined) return { mode: "error", message: "pick --model, --analyze or --serve" };
  if (conflict) {
    return { mode: "error", message: "pick only one of --model, --analyze and --serve" };
  }
  if (outGiven && mode !== "serve") {
    return { mode: "error", message: "--out only applies to --serve" };
  }
  if (mode === "model") return { mode, ...reports };
  if (mode === "analyze") return { mode, inputs, ...reports };
  return { mode, port: port as number, out, ...reports };
}

export const USAGE = `usage:
  ${SECRET_ENV}=<secret> bun scripts/bench-metering-egress.ts --serve <port> [--out file.jsonl]   (empties --out at start)
  bun scripts/bench-metering-egress.ts --analyze <file.jsonl> [--analyze <more>]
  bun scripts/bench-metering-egress.ts --model
  common: [--report-json <path>] [--report-md <path>]
exit: 0 PASS, 1 MARGINAL, 2 REOPEN, 64 usage error, 66 runtime failure`;

export const EXIT_USAGE = 64;
export const EXIT_FAILURE = 66;
const EXIT_CODES: Record<Verdict, number> = { PASS: 0, MARGINAL: 1, REOPEN: 2 };

export function exitCodeFor(report: MeteringReport): number {
  const verdict = reportVerdict(report);
  return verdict === null ? 1 : EXIT_CODES[verdict];
}

export type CliIo = {
  env: Record<string, string | undefined>;
  readFile: (path: string) => string;
  writeFile: (path: string, content: string) => void;
  log: (line: string) => void;
  error: (line: string) => void;
};

function emitReport(
  report: MeteringReport,
  args: { reportJson?: string; reportMd?: string },
  io: CliIo,
): number {
  const markdown = renderMarkdown(report);
  if (args.reportJson !== undefined) {
    io.writeFile(args.reportJson, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (args.reportMd !== undefined) io.writeFile(args.reportMd, markdown);
  io.log(markdown.trimEnd());
  return exitCodeFor(report);
}

/** `--model` and `--analyze`: pure and synchronous. `--serve` lives in `serve`. */
export function runOffline(args: CliArgs, io: CliIo): number {
  if (args.mode === "help") {
    io.log(USAGE);
    return 0;
  }
  if (args.mode === "error") {
    io.error(`error: ${args.message}`);
    io.error(USAGE);
    return 64;
  }
  if (args.mode === "model") return emitReport(modelReport(), args, io);
  if (args.mode === "analyze") {
    const parsed: ParsedLogStream = { batches: [], skippedLines: 0, batchBoundariesKnown: true };
    for (const path of args.inputs) {
      const one = parseLogStreamText(io.readFile(path));
      parsed.batches.push(...one.batches);
      parsed.skippedLines += one.skippedLines;
      parsed.batchBoundariesKnown &&= one.batchBoundariesKnown;
    }
    return emitReport(analyzeLogStream(parsed), args, io);
  }
  io.error("error: serve mode is not offline");
  return 64;
}

async function serve(args: Extract<CliArgs, { mode: "serve" }>, io: CliIo): Promise<number> {
  const secret = io.env[SECRET_ENV];
  if (secret === undefined || secret.length === 0) {
    io.error(`error: set ${SECRET_ENV} in the environment (it is never read from an argument)`);
    return 64;
  }
  // Bind first: a busy port must fail before the previous capture is emptied.
  const collector = startCollector({ port: args.port, outPath: args.out, secret });
  try {
    io.writeFile(args.out, "");
  } catch (error) {
    collector.stop();
    throw error;
  }
  io.log(`Log Stream collector on http://127.0.0.1:${collector.port} -> ${args.out}`);
  io.log("Ctrl-C stops it and prints the gate report.");
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
  collector.stop();
  io.log(
    `accepted ${collector.accepted()} batches, rejected ${collector.rejected()} (bad signature or body)`,
  );
  return emitReport(analyzeLogStream(parseLogStreamText(io.readFile(args.out))), args, io);
}

export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  const args = parseArgs(argv);
  try {
    return args.mode === "serve" ? await serve(args, io) : runOffline(args, io);
  } catch (error) {
    io.error(`error: ${error instanceof Error ? error.message : "unexpected failure"}`);
    return EXIT_FAILURE;
  }
}

if (import.meta.main) {
  process.exit(
    await run(process.argv.slice(2), {
      env: process.env,
      readFile: (path) => readFileSync(path, "utf8"),
      writeFile: (path, content) => writeFileSync(path, content, "utf8"),
      log: (line) => process.stdout.write(`${line}\n`),
      error: (line) => process.stderr.write(`${line}\n`),
    }),
  );
}
