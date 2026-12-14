/**
 * Layer 7.4 live Convex gate benchmark & Log Streams analyzer (Issue #77).
 *
 * Drives N real WebSocket `ConvexClient` instances through the shipped `createOtSyncController`
 * (`400 ms / 1,000 ms` batching, `2,000 ms` remote pull throttle, `5,000 ms` snapshot debounce,
 * `30 s` presence heartbeats) on a 20 KB ProseMirror document at 60 WPM, and evaluates the three
 * Layer 7.0/7.4 Go vs. Plan-B gates:
 *
 *   1. 3-editor calls/min           <= 220 calls/min
 *   2. Auth-check read I/O          <= 12,288 bytes/call (12 KB)
 *   3. 10-editor OCC failure rate   <  1%
 *
 * Usage:
 *   # Live run against a deployed Convex dev/staging instance (creates & archives a test doc):
 *   bun run bench:docs-ot-gates \
 *     --convex-url https://<deployment>.convex.cloud \
 *     --site-url https://<deployment>.convex.site \
 *     --email you@example.com --password '***' \
 *     --editors 3,10 --duration 300
 *
 *   # Live run with a pre-minted Convex JWT (no email/password needed):
 *   bun run bench:docs-ot-gates --convex-url https://<deployment>.convex.cloud --token <jwt>
 *
 *   # Live run + built-in HTTP webhook collector for a Convex Custom Log Stream (tunnel with cloudflared/ngrok):
 *   bun run bench:docs-ot-gates --convex-url ... --token ... --log-stream-port 8787
 *
 *   # Offline analysis of an exported Convex Log Streams JSONL file (Axiom / Datadog / Webhook):
 *   bun run bench:docs-ot-gates --analyze-log-stream ./convex-log-stream.jsonl \
 *     --report ./ot-gates-report.json
 */

import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { Step, Transform } from "@tiptap/pm/transform";
import { ConvexClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { collab, sendableSteps } from "prosemirror-collab";
import { DOCS_OT_REMOTE_PULL_MS, DOCS_OT_SNAPSHOT_MS } from "../src/ot/doc-collab-session";
import {
  createOtSyncController,
  type ClientId,
  type OtSyncController,
  type SubmitResult,
} from "../src/ot/ot-sync-controller";
import { DOCS_OT_BATCH } from "../src/ot/step-batcher";

export const GATE_THRESHOLDS = {
  maxThreeEditorCallsPerMin: 220,
  maxAuthCheckReadBytes: 12_288, // 12 KiB
  maxTenEditorOccFailureRate: 0.01, // 1%
} as const;

const HEARTBEAT_MS = 30_000;
const TICK_MS = 100;
const CONVERGENCE_TIMEOUT_MS = 20_000;
const DEFAULT_ORIGIN = "tauri://localhost";

const refs = {
  listMyWorkspaces: makeFunctionReference<
    "query",
    Record<string, never>,
    Array<{ workspaceId: string; name: string; slug: string; role: string }>
  >("workspaces:listMyWorkspaces"),
  listTeams: makeFunctionReference<
    "query",
    { workspaceId: string },
    Array<{ teamId: string; name: string; key: string; isMember: boolean }>
  >("teams:listTeams"),
  createDoc: makeFunctionReference<
    "mutation",
    {
      workspaceId: string;
      operationId: string;
      docId: string;
      scopeKey: string;
      title: string;
    },
    unknown
  >("docs:createDoc"),
  archiveDoc: makeFunctionReference<
    "mutation",
    { workspaceId: string; operationId: string; docId: string },
    unknown
  >("docs:archiveDoc"),
  saveBody: makeFunctionReference<
    "mutation",
    {
      workspaceId: string;
      operationId: string;
      rootKind: "doc";
      rootId: string;
      baseRev: number;
      content: unknown;
    },
    unknown
  >("bodies:saveBody"),
  getBody: makeFunctionReference<
    "query",
    { workspaceId: string; rootKind: "doc"; rootId: string },
    { rev: number; contentJson: string } | null
  >("bodies:getBody"),
  enterOt: makeFunctionReference<
    "mutation",
    { workspaceId: string; docId: string },
    { otEpoch: number; baseBodyRev: number }
  >("docsCollab:enterOt"),
  getSnapshot: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; otEpoch: number; version?: number },
    { content: string | null; version?: number }
  >("docsCollab:getSnapshot"),
  latestVersion: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; otEpoch: number },
    number | null
  >("docsCollab:latestVersion"),
  getSteps: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; otEpoch: number; version: number },
    { steps: string[]; clientIds: ClientId[]; version: number }
  >("docsCollab:getSteps"),
  submitSteps: makeFunctionReference<
    "mutation",
    {
      workspaceId: string;
      docId: string;
      otEpoch: number;
      version: number;
      clientId: ClientId;
      steps: string[];
    },
    SubmitResult
  >("docsCollab:submitSteps"),
  submitSnapshot: makeFunctionReference<
    "mutation",
    { workspaceId: string; docId: string; otEpoch: number; version: number; content: string },
    unknown
  >("docsCollab:submitSnapshot"),
  heartbeat: makeFunctionReference<
    "mutation",
    { workspaceId: string; docId: string; sessionId: string },
    { sessionToken: string }
  >("docsPresence:heartbeat"),
  leave: makeFunctionReference<"mutation", { workspaceId: string; sessionToken: string }, unknown>(
    "docsPresence:leave",
  ),
};

export type CliOptions = {
  help: boolean;
  convexUrl?: string;
  siteUrl?: string;
  origin: string;
  token?: string;
  email?: string;
  password?: string;
  workspaceId?: string;
  scopeKey?: string;
  docId?: string;
  keepDoc: boolean;
  editors: number[];
  durationSec: number;
  wpm: number;
  docSizeKb: number;
  batchQuietMs: number;
  batchMaxWaitMs: number;
  remotePullMs: number;
  snapshotDebounceMs: number;
  heartbeatMs: number;
  contendSameParagraph: boolean;
  reportOut?: string;
  logStreamPort?: number;
  logStreamOut: string;
  analyzeLogStream?: string;
  reportIn?: string;
  sinceMs?: number;
  untilMs?: number;
};

export function parseCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): CliOptions {
  const opts: CliOptions = {
    help: false,
    convexUrl: env.RUMIK_CONVEX_URL ?? env.VITE_CONVEX_URL,
    siteUrl: env.RUMIK_CONVEX_SITE_URL ?? env.VITE_CONVEX_SITE_URL,
    origin: env.RUMIK_AUTH_ORIGIN ?? DEFAULT_ORIGIN,
    token: env.RUMIK_CONVEX_TOKEN,
    email: env.RUMIK_EMAIL,
    password: env.RUMIK_PASSWORD,
    workspaceId: env.RUMIK_WORKSPACE_ID,
    scopeKey: env.RUMIK_SCOPE_KEY,
    docId: env.RUMIK_DOC_ID,
    keepDoc: false,
    editors: [3, 10],
    durationSec: 300,
    wpm: 60,
    docSizeKb: 20,
    batchQuietMs: DOCS_OT_BATCH.quietMs,
    batchMaxWaitMs: DOCS_OT_BATCH.maxWaitMs,
    remotePullMs: DOCS_OT_REMOTE_PULL_MS,
    snapshotDebounceMs: DOCS_OT_SNAPSHOT_MS,
    heartbeatMs: HEARTBEAT_MS,
    contendSameParagraph: false,
    logStreamOut: ".bench-docs-ot-logstream.jsonl",
  };

  const nextVal = (i: number, flag: string): string => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return value;
  };
  const nextInt = (i: number, flag: string, min = 0): number => {
    const parsed = Number.parseInt(nextVal(i, flag), 10);
    if (!Number.isFinite(parsed) || parsed < min) {
      throw new Error(`Invalid integer for ${flag}: expected >= ${min}`);
    }
    return parsed;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--convex-url":
        opts.convexUrl = nextVal(i, arg);
        i += 1;
        break;
      case "--site-url":
        opts.siteUrl = nextVal(i, arg);
        i += 1;
        break;
      case "--origin":
        opts.origin = nextVal(i, arg);
        i += 1;
        break;
      case "--token":
        opts.token = nextVal(i, arg);
        i += 1;
        break;
      case "--email":
        opts.email = nextVal(i, arg);
        i += 1;
        break;
      case "--password":
        opts.password = nextVal(i, arg);
        i += 1;
        break;
      case "--workspace-id":
        opts.workspaceId = nextVal(i, arg);
        i += 1;
        break;
      case "--scope-key":
        opts.scopeKey = nextVal(i, arg);
        i += 1;
        break;
      case "--doc-id":
        opts.docId = nextVal(i, arg);
        i += 1;
        break;
      case "--keep-doc":
        opts.keepDoc = true;
        break;
      case "--editors": {
        const list = nextVal(i, arg)
          .split(",")
          .map((s) => Number.parseInt(s.trim(), 10))
          .filter((n) => Number.isFinite(n) && n >= 1);
        if (list.length === 0) throw new Error("--editors must list positive integers (e.g. 3,10)");
        opts.editors = list;
        i += 1;
        break;
      }
      case "--duration":
        opts.durationSec = nextInt(i, arg, 5);
        i += 1;
        break;
      case "--wpm":
        opts.wpm = nextInt(i, arg, 1);
        i += 1;
        break;
      case "--doc-size-kb":
        opts.docSizeKb = nextInt(i, arg, 1);
        i += 1;
        break;
      case "--batch-quiet-ms":
        opts.batchQuietMs = nextInt(i, arg, 0);
        i += 1;
        break;
      case "--batch-max-wait-ms":
        opts.batchMaxWaitMs = nextInt(i, arg, 0);
        i += 1;
        break;
      case "--remote-pull-ms":
        opts.remotePullMs = nextInt(i, arg, 0);
        i += 1;
        break;
      case "--snapshot-debounce-ms":
        opts.snapshotDebounceMs = nextInt(i, arg, 0);
        i += 1;
        break;
      case "--heartbeat-ms":
        opts.heartbeatMs = nextInt(i, arg, 1_000);
        i += 1;
        break;
      case "--contend-same-paragraph":
        opts.contendSameParagraph = true;
        break;
      case "--report-out":
        opts.reportOut = nextVal(i, arg);
        i += 1;
        break;
      case "--log-stream-port":
        opts.logStreamPort = nextInt(i, arg, 1);
        i += 1;
        break;
      case "--log-stream-out":
        opts.logStreamOut = nextVal(i, arg);
        i += 1;
        break;
      case "--analyze-log-stream":
        opts.analyzeLogStream = nextVal(i, arg);
        i += 1;
        break;
      case "--report":
        opts.reportIn = nextVal(i, arg);
        i += 1;
        break;
      case "--since": {
        const ms = Date.parse(nextVal(i, arg));
        if (!Number.isFinite(ms)) throw new Error("--since must be an ISO timestamp");
        opts.sinceMs = ms;
        i += 1;
        break;
      }
      case "--until": {
        const ms = Date.parse(nextVal(i, arg));
        if (!Number.isFinite(ms)) throw new Error("--until must be an ISO timestamp");
        opts.untilMs = ms;
        i += 1;
        break;
      }
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

/** Builds a valid ProseMirror JSON document of ~`targetKb` KiB with `paragraphs` sections. */
export function buildSeedDocument(targetKb: number, paragraphs: number): Record<string, unknown> {
  const count = Math.max(1, paragraphs);
  const perParagraphBytes = Math.max(64, Math.floor((targetKb * 1024) / count));
  const filler = "lorem ipsum dolor sit amet consectetur adipiscing elit ";
  const content = Array.from({ length: count }, (_, i) => {
    const prefix = `Section ${i}: `;
    const needed = Math.max(16, perParagraphBytes - prefix.length);
    const repeated = filler.repeat(Math.ceil(needed / filler.length)).slice(0, needed);
    return {
      type: "paragraph",
      content: [{ type: "text", text: `${prefix}${repeated}` }],
    };
  });
  const doc = { type: "doc", content };
  // Validate against the shared schema immediately so we never send an invalid body.
  Node.fromJSON(editorSchema, doc).check();
  return doc;
}

/** Classifies a client-observed Convex error for OCC / retry reporting. */
export function classifyConvexError(error: unknown): "occ" | "ot_inactive" | "other" {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : JSON.stringify(error ?? "");
  const reason = (error as { data?: { reason?: string } } | null)?.data?.reason;
  if (reason === "OT_INACTIVE") return "ot_inactive";
  if (
    /documents? read from or written to|optimistic concurrency|\bocc\b|write conflict/i.test(
      message,
    )
  ) {
    return "occ";
  }
  return "other";
}

export type ScenarioClientReport = {
  editors: number;
  docId: string;
  otEpoch: number;
  startedAtMs: number;
  endedAtMs: number;
  durationSec: number;
  keystrokes: number;
  submitCalls: number;
  submitSynced: number;
  submitNeedsRebase: number;
  submitOccErrors: number;
  submitOtherErrors: number;
  getStepsCalls: number;
  snapshotCalls: number;
  heartbeatCalls: number;
  versionPushes: number;
  clientCallsTotal: number;
  clientCallsPerMin: number;
  converged: boolean;
  finalDocBytes: number;
  materializedBodyRev: number | null;
};

export type FunctionExecutionEvent = {
  timestampMs: number;
  functionPath: string;
  status: "success" | "failure";
  databaseReadBytes: number;
  databaseWriteBytes: number;
  executionTimeMs: number;
  isOccFailure: boolean;
  occRetried: boolean;
};

export type FunctionStats = {
  calls: number;
  failures: number;
  occFailures: number;
  occRetries: number;
  totalReadBytes: number;
  meanReadBytes: number;
  p95ReadBytes: number;
  maxReadBytes: number;
  meanExecutionMs: number;
};

export type LogStreamSummary = {
  eventCount: number;
  windowDurationSec: number;
  byFunction: Record<string, FunctionStats>;
  wrapperReadBytesMean: number | null;
  wrapperReadBytesP95: number | null;
  submitStepsCalls: number;
  submitStepsOccFailures: number;
  submitStepsOccFailureRate: number | null;
  totalCallsPerMin: number | null;
  clientInitiatedCallsPerMin: number | null;
};

export type GateStatus = "PASS" | "FAIL" | "PENDING_LOG_STREAMS" | "NOT_RUN";

export type GateVerdict = {
  threeEditorCallsPerMin: {
    status: GateStatus;
    measuredClientPerMin: number | null;
    measuredLogStreamPerMin: number | null;
    limit: number;
  };
  authCheckReadIo: {
    status: GateStatus;
    meanBytes: number | null;
    p95Bytes: number | null;
    limitBytes: number;
  };
  tenEditorOccRate: {
    status: GateStatus;
    failureRate: number | null;
    occFailures: number;
    totalSubmits: number;
    limitRate: number;
  };
  recommendation: "GO_PROSEMIRROR_SYNC" | "TRIGGER_PLAN_B" | "INCOMPLETE";
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Normalizes a Convex Log Streams event (custom webhook, Axiom, Datadog, or NDJSON export)
 * into a `FunctionExecutionEvent`. Ignores non-`function_execution` topics.
 */
export function parseLogStreamEvent(raw: unknown): FunctionExecutionEvent | null {
  const obj = asRecord(raw);
  if (obj === null) return null;

  const topic = asString(obj.topic);
  if (topic !== undefined && topic !== "function_execution") return null;

  const fnObj = asRecord(obj.function);
  const functionPath =
    asString(fnObj?.path) ?? asString(obj.udf_path) ?? asString(obj.function_path);
  if (functionPath === undefined) return null;

  const tsRaw = obj.timestamp;
  let timestampMs: number;
  if (typeof tsRaw === "number" && Number.isFinite(tsRaw)) {
    // Convex Log Streams send Unix ms (sometimes seconds in older exports).
    timestampMs = tsRaw < 10_000_000_000 ? tsRaw * 1000 : tsRaw;
  } else if (typeof tsRaw === "string") {
    const parsed = Date.parse(tsRaw);
    timestampMs = Number.isFinite(parsed) ? parsed : 0;
  } else {
    timestampMs = 0;
  }

  const usage = asRecord(obj.usage);
  const databaseReadBytes =
    asNumber(usage?.database_read_bytes) ??
    asNumber(obj.database_io_read_bytes) ??
    asNumber(obj.database_read_bytes) ??
    0;
  const databaseWriteBytes =
    asNumber(usage?.database_write_bytes) ??
    asNumber(obj.database_io_write_bytes) ??
    asNumber(obj.database_write_bytes) ??
    0;
  const executionTimeMs =
    asNumber(obj.execution_time_ms) ?? asNumber(usage?.execution_time_ms) ?? 0;

  const statusRaw = asString(obj.status) ?? "success";
  const status: "success" | "failure" = statusRaw === "failure" ? "failure" : "success";
  const errorMsg = asString(obj.error_message) ?? asString(obj.error) ?? "";
  const occInfo = asRecord(obj.occ_info);
  const occRetried =
    occInfo !== null || (asNumber(obj.occ_retry_count) ?? 0) > 0 || /occ/i.test(errorMsg);
  const isOccFailure =
    status === "failure" &&
    (occInfo !== null ||
      /optimistic concurrency|\bocc\b|write conflict|documents? read from or written to/i.test(
        errorMsg,
      ));

  return {
    timestampMs,
    functionPath,
    status,
    databaseReadBytes,
    databaseWriteBytes,
    executionTimeMs,
    isOccFailure,
    occRetried,
  };
}

/** Parses JSONL, a JSON array, or a single JSON object of Log Stream events. */
export function parseLogStreamText(text: string): FunctionExecutionEvent[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(parseLogStreamEvent).filter((e): e is FunctionExecutionEvent => e !== null);
  }
  const events: FunctionExecutionEvent[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (clean.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(clean);
    } catch {
      continue;
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const ev = parseLogStreamEvent(item);
        if (ev !== null) events.push(ev);
      }
    } else {
      const ev = parseLogStreamEvent(parsed);
      if (ev !== null) events.push(ev);
    }
  }
  return events;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? 0;
}

const DOCS_WRAPPER_RE =
  /(?:^|\/)docsCollab(?:\.js)?:(?:submitSteps|getSteps|latestVersion|getSnapshot|submitSnapshot|enterOt)$/;
const DOCS_SUBMIT_RE = /(?:^|\/)docsCollab(?:\.js)?:submitSteps$/;
const DOCS_CLIENT_CALL_RE =
  /(?:^|\/)(?:docsCollab(?:\.js)?:(?:submitSteps|getSteps|submitSnapshot)|docsPresence(?:\.js)?:heartbeat)$/;
const DOCS_ANY_OT_RE = /(?:^|\/)(?:docsCollab|docsPresence)(?:\.js)?:/;

export function summarizeLogStream(
  allEvents: FunctionExecutionEvent[],
  window?: { startedAtMs?: number; endedAtMs?: number },
): LogStreamSummary {
  const events = allEvents.filter((ev) => {
    if (
      window?.startedAtMs !== undefined &&
      ev.timestampMs > 0 &&
      ev.timestampMs < window.startedAtMs
    ) {
      return false;
    }
    if (
      window?.endedAtMs !== undefined &&
      ev.timestampMs > 0 &&
      ev.timestampMs > window.endedAtMs
    ) {
      return false;
    }
    return true;
  });

  const buckets = new Map<string, FunctionExecutionEvent[]>();
  for (const ev of events) {
    const list = buckets.get(ev.functionPath) ?? [];
    list.push(ev);
    buckets.set(ev.functionPath, list);
  }

  const byFunction: Record<string, FunctionStats> = {};
  for (const [fn, list] of buckets.entries()) {
    const reads = list.map((e) => e.databaseReadBytes).sort((a, b) => a - b);
    const totalReadBytes = reads.reduce((acc, n) => acc + n, 0);
    const totalExecMs = list.reduce((acc, e) => acc + e.executionTimeMs, 0);
    byFunction[fn] = {
      calls: list.length,
      failures: list.filter((e) => e.status === "failure").length,
      occFailures: list.filter((e) => e.isOccFailure).length,
      occRetries: list.filter((e) => e.occRetried).length,
      totalReadBytes,
      meanReadBytes: Math.round(totalReadBytes / list.length),
      p95ReadBytes: percentile(reads, 0.95),
      maxReadBytes: reads[reads.length - 1] ?? 0,
      meanExecutionMs: Math.round((totalExecMs / list.length) * 10) / 10,
    };
  }

  const wrapperReads = events
    .filter((e) => DOCS_WRAPPER_RE.test(e.functionPath))
    .map((e) => e.databaseReadBytes)
    .sort((a, b) => a - b);
  const submitEvents = events.filter((e) => DOCS_SUBMIT_RE.test(e.functionPath));
  const submitOccFailures = submitEvents.filter((e) => e.isOccFailure).length;

  let windowDurationSec = 0;
  if (window?.startedAtMs !== undefined && window?.endedAtMs !== undefined) {
    windowDurationSec = Math.max(1, (window.endedAtMs - window.startedAtMs) / 1000);
  } else {
    const stamped = events.map((e) => e.timestampMs).filter((t) => t > 0);
    if (stamped.length >= 2) {
      windowDurationSec = Math.max(1, (Math.max(...stamped) - Math.min(...stamped)) / 1000);
    }
  }

  const otEvents = events.filter((e) => DOCS_ANY_OT_RE.test(e.functionPath));
  const clientEvents = events.filter((e) => DOCS_CLIENT_CALL_RE.test(e.functionPath));

  return {
    eventCount: events.length,
    windowDurationSec,
    byFunction,
    wrapperReadBytesMean:
      wrapperReads.length > 0
        ? Math.round(wrapperReads.reduce((a, b) => a + b, 0) / wrapperReads.length)
        : null,
    wrapperReadBytesP95: wrapperReads.length > 0 ? percentile(wrapperReads, 0.95) : null,
    submitStepsCalls: submitEvents.length,
    submitStepsOccFailures: submitOccFailures,
    submitStepsOccFailureRate:
      submitEvents.length > 0 ? submitOccFailures / submitEvents.length : null,
    totalCallsPerMin:
      windowDurationSec > 0 ? Math.round((otEvents.length / windowDurationSec) * 600) / 10 : null,
    clientInitiatedCallsPerMin:
      windowDurationSec > 0
        ? Math.round((clientEvents.length / windowDurationSec) * 600) / 10
        : null,
  };
}

export function evaluateGates(input: {
  threeEditor?: ScenarioClientReport;
  tenEditor?: ScenarioClientReport;
  threeEditorLogs?: LogStreamSummary;
  tenEditorLogs?: LogStreamSummary;
  overallLogs?: LogStreamSummary;
}): GateVerdict {
  const callsClient = input.threeEditor?.clientCallsPerMin ?? null;
  const callsLog = input.threeEditorLogs?.clientInitiatedCallsPerMin ?? null;
  const measuredCalls = callsLog ?? callsClient;
  const callsStatus: GateStatus =
    measuredCalls === null
      ? "NOT_RUN"
      : measuredCalls <= GATE_THRESHOLDS.maxThreeEditorCallsPerMin
        ? "PASS"
        : "FAIL";

  const ioSource = input.threeEditorLogs ?? input.tenEditorLogs ?? input.overallLogs;
  const meanIo = ioSource?.wrapperReadBytesMean ?? null;
  const p95Io = ioSource?.wrapperReadBytesP95 ?? null;
  const ioStatus: GateStatus =
    meanIo === null
      ? "PENDING_LOG_STREAMS"
      : meanIo <= GATE_THRESHOLDS.maxAuthCheckReadBytes
        ? "PASS"
        : "FAIL";

  const tenLogSubmits = input.tenEditorLogs?.submitStepsCalls ?? 0;
  const tenClientSubmits = input.tenEditor?.submitCalls ?? 0;
  let occStatus: GateStatus;
  let occRate: number | null = null;
  let occFailures = 0;
  let totalSubmits = 0;

  if (tenLogSubmits > 0 && input.tenEditorLogs !== undefined) {
    totalSubmits = tenLogSubmits;
    occFailures = input.tenEditorLogs.submitStepsOccFailures;
    occRate = occFailures / totalSubmits;
    occStatus = occRate < GATE_THRESHOLDS.maxTenEditorOccFailureRate ? "PASS" : "FAIL";
  } else if (tenClientSubmits > 0 && input.tenEditor !== undefined) {
    // Client-observed OCC failures give a lower bound; Log Streams remain required to confirm.
    totalSubmits = tenClientSubmits;
    occFailures = input.tenEditor.submitOccErrors;
    occRate = occFailures / totalSubmits;
    occStatus =
      occRate >= GATE_THRESHOLDS.maxTenEditorOccFailureRate ? "FAIL" : "PENDING_LOG_STREAMS";
  } else {
    occStatus = "NOT_RUN";
  }

  let recommendation: GateVerdict["recommendation"];
  if (callsStatus === "FAIL" || ioStatus === "FAIL" || occStatus === "FAIL") {
    recommendation = "TRIGGER_PLAN_B";
  } else if (callsStatus === "PASS" && ioStatus === "PASS" && occStatus === "PASS") {
    recommendation = "GO_PROSEMIRROR_SYNC";
  } else {
    recommendation = "INCOMPLETE";
  }

  return {
    threeEditorCallsPerMin: {
      status: callsStatus,
      measuredClientPerMin: callsClient,
      measuredLogStreamPerMin: callsLog,
      limit: GATE_THRESHOLDS.maxThreeEditorCallsPerMin,
    },
    authCheckReadIo: {
      status: ioStatus,
      meanBytes: meanIo,
      p95Bytes: p95Io,
      limitBytes: GATE_THRESHOLDS.maxAuthCheckReadBytes,
    },
    tenEditorOccRate: {
      status: occStatus,
      failureRate: occRate,
      occFailures,
      totalSubmits,
      limitRate: GATE_THRESHOLDS.maxTenEditorOccFailureRate,
    },
    recommendation,
  };
}

/** Signs in via Better Auth cross-domain endpoints and returns a Convex JWT fetcher. */
export async function authenticateBetterAuth(input: {
  siteUrl: string;
  email: string;
  password: string;
  origin: string;
}): Promise<() => Promise<string>> {
  const base = input.siteUrl.replace(/\/+$/, "");
  const signInRes = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: input.origin,
    },
    body: JSON.stringify({ email: input.email, password: input.password }),
  });
  if (!signInRes.ok) {
    const body = await signInRes.text();
    throw new Error(`Better Auth sign-in failed (${signInRes.status}): ${body.slice(0, 300)}`);
  }

  const crossDomainCookie = signInRes.headers.get("set-better-auth-cookie");
  const setCookie = signInRes.headers.get("set-cookie");
  if (crossDomainCookie === null && setCookie === null) {
    throw new Error(
      "Better Auth sign-in succeeded without a session cookie header. Verify SITE_URL / trustedOrigins or pass --token directly.",
    );
  }

  const fetchToken = async (): Promise<string> => {
    const headers: Record<string, string> = { origin: input.origin };
    if (crossDomainCookie !== null) headers["better-auth-cookie"] = crossDomainCookie;
    else if (setCookie !== null) headers.cookie = setCookie;

    const tokenRes = await fetch(`${base}/api/auth/convex/token`, { headers });
    if (!tokenRes.ok) {
      const body = await tokenRes.text();
      throw new Error(`Fetching Convex JWT failed (${tokenRes.status}): ${body.slice(0, 300)}`);
    }
    const data = (await tokenRes.json()) as { token?: string };
    if (typeof data.token !== "string" || data.token.length === 0) {
      throw new Error("Convex JWT endpoint returned no token");
    }
    return data.token;
  };

  // Verify token fetch immediately before spinning up N WebSockets.
  await fetchToken();
  return fetchToken;
}

/** Starts a local HTTP webhook receiver that appends Convex Log Stream JSON events to `outPath`. */
export function startLogStreamCollector(
  port: number,
  outPath: string,
): {
  port: number;
  stop: () => void;
  received: () => number;
} {
  let count = 0;
  const server = Bun.serve({
    port,
    async fetch(req) {
      if (req.method !== "POST") return new Response("ok", { status: 200 });
      const text = await req.text();
      if (text.trim().length > 0) {
        appendFileSync(outPath, `${text.trim()}\n`, "utf8");
        count += parseLogStreamText(text).length;
      }
      return new Response("ok", { status: 200 });
    },
  });
  return {
    port: server.port ?? port,
    stop: () => {
      void server.stop(true);
    },
    received: () => count,
  };
}

function paragraphInsertPos(doc: Node, paragraphIndex: number): number {
  const clamped = Math.min(paragraphIndex, Math.max(0, doc.childCount - 1));
  let pos = 1;
  for (let i = 0; i < clamped; i += 1) {
    pos += doc.child(i).nodeSize;
  }
  const child = doc.child(clamped);
  return pos + child.content.size;
}

async function readHead(
  client: ConvexClient,
  workspaceId: string,
  docId: string,
  otEpoch: number,
): Promise<{ doc: Node; version: number }> {
  const snapshot = await client.query(refs.getSnapshot, { workspaceId, docId, otEpoch });
  if (snapshot.content === null || snapshot.version === undefined) {
    throw new Error("OT session returned an empty snapshot");
  }
  let version = snapshot.version;
  const transform = new Transform(Node.fromJSON(editorSchema, JSON.parse(snapshot.content)));
  for (;;) {
    const page = await client.query(refs.getSteps, { workspaceId, docId, otEpoch, version });
    if (page.steps.length === 0) break;
    for (const raw of page.steps) {
      transform.step(Step.fromJSON(editorSchema, JSON.parse(raw)));
    }
    version = page.version;
  }
  return { doc: transform.doc, version };
}

async function runLiveScenario(
  opts: CliOptions,
  fetchToken: () => Promise<string>,
  workspaceId: string,
  scopeKey: string,
  editors: number,
): Promise<ScenarioClientReport> {
  if (opts.convexUrl === undefined) throw new Error("Missing --convex-url");

  const makeClient = (): ConvexClient => {
    const c = new ConvexClient(opts.convexUrl!);
    c.setAuth(async () => await fetchToken());
    return c;
  };

  const setupClient = makeClient();
  let docId = opts.docId;
  const createdHere = docId === undefined;

  try {
    if (docId === undefined) {
      docId = newLogicalId();
      await setupClient.mutation(refs.createDoc, {
        workspaceId,
        operationId: newLogicalId(),
        docId,
        scopeKey,
        title: `OT Gate Bench (${editors} editors, ${new Date().toISOString()})`,
      });
      const seed = buildSeedDocument(opts.docSizeKb, Math.max(10, editors));
      await setupClient.mutation(refs.saveBody, {
        workspaceId,
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 0,
        content: seed,
      });
    }

    const { otEpoch } = await setupClient.mutation(refs.enterOt, { workspaceId, docId });
    const head = await readHead(setupClient, workspaceId, docId, otEpoch);

    type Peer = {
      index: number;
      client: ConvexClient;
      state: EditorState;
      controller: OtSyncController;
      sessionId: string;
      sessionToken?: string;
      unsubVersion?: () => void;
    };

    const metrics = {
      keystrokes: 0,
      submitSynced: 0,
      submitNeedsRebase: 0,
      submitOccErrors: 0,
      submitOtherErrors: 0,
      heartbeatCalls: 0,
      versionPushes: 0,
    };

    const peers: Peer[] = [];
    for (let i = 0; i < editors; i += 1) {
      const client = makeClient();
      const sessionId = `bench-${editors}-${i}-${newLogicalId().slice(-8)}`;
      const peer: Peer = {
        index: i,
        client,
        sessionId,
        state: EditorState.create({
          doc: head.doc,
          plugins: [collab({ version: head.version, clientID: `bench-ed-${i}` })],
        }),
        controller: undefined as unknown as OtSyncController,
      };

      const targetDocId = docId;
      peer.controller = createOtSyncController({
        schema: editorSchema,
        host: {
          getState: () => peer.state,
          dispatch: (tr: Transaction) => {
            peer.state = peer.state.apply(tr);
          },
        },
        transport: {
          async submitSteps(args) {
            try {
              const res = await client.mutation(refs.submitSteps, {
                workspaceId,
                docId: targetDocId,
                otEpoch,
                ...args,
              });
              if (res.status === "synced") metrics.submitSynced += 1;
              else metrics.submitNeedsRebase += 1;
              return res;
            } catch (error) {
              const kind = classifyConvexError(error);
              if (kind === "occ") metrics.submitOccErrors += 1;
              else metrics.submitOtherErrors += 1;
              throw error;
            }
          },
          getSteps: (version) =>
            client.query(refs.getSteps, { workspaceId, docId: targetDocId, otEpoch, version }),
          submitSnapshot: (args) =>
            client.mutation(refs.submitSnapshot, {
              workspaceId,
              docId: targetDocId,
              otEpoch,
              ...args,
            }),
        },
        batch: { quietMs: opts.batchQuietMs, maxWaitMs: opts.batchMaxWaitMs },
        remotePullMs: opts.remotePullMs,
        snapshotDebounceMs: opts.snapshotDebounceMs,
        onError: (error) => {
          const kind = classifyConvexError(error);
          if (kind !== "occ") {
            process.stderr.write(`[editor ${i}] OT error (${kind}): ${String(error)}\n`);
          }
        },
      });

      peer.unsubVersion = client.onUpdate(
        refs.latestVersion,
        { workspaceId, docId: targetDocId, otEpoch },
        (version) => {
          metrics.versionPushes += 1;
          peer.controller.remoteVersion(version);
        },
      );

      const hb = await client.mutation(refs.heartbeat, {
        workspaceId,
        docId: targetDocId,
        sessionId,
      });
      peer.sessionToken = hb.sessionToken;
      metrics.heartbeatCalls += 1;
      peers.push(peer);
    }

    const charsPerSec = (opts.wpm * 5) / 60;
    const keystrokeEveryMs = 1_000 / charsPerSec;
    const startedAtMs = Date.now();
    const endAtMs = startedAtMs + opts.durationSec * 1_000;
    const nextKeyAt = peers.map((_, i) => startedAtMs + (i * keystrokeEveryMs) / peers.length);
    const nextBeatAt = peers.map(
      (_, i) => startedAtMs + opts.heartbeatMs + (i * 1_000) / peers.length,
    );

    while (Date.now() < endAtMs) {
      const now = Date.now();
      for (const peer of peers) {
        const idx = peer.index;
        while ((nextKeyAt[idx] ?? endAtMs) <= now && (nextKeyAt[idx] ?? endAtMs) < endAtMs) {
          nextKeyAt[idx] = (nextKeyAt[idx] ?? now) + keystrokeEveryMs;
          const paragraphIdx = opts.contendSameParagraph ? 0 : idx;
          const pos = paragraphInsertPos(peer.state.doc, paragraphIdx);
          const ch = String.fromCharCode(97 + ((metrics.keystrokes + idx) % 26));
          peer.state = peer.state.apply(peer.state.tr.insertText(ch, pos));
          peer.controller.localChange();
          metrics.keystrokes += 1;
        }
        if ((nextBeatAt[idx] ?? endAtMs) <= now && (nextBeatAt[idx] ?? endAtMs) < endAtMs) {
          nextBeatAt[idx] = (nextBeatAt[idx] ?? now) + opts.heartbeatMs;
          metrics.heartbeatCalls += 1;
          void peer.client
            .mutation(refs.heartbeat, {
              workspaceId,
              docId,
              sessionId: peer.sessionId,
            })
            .then((hb) => {
              peer.sessionToken = hb.sessionToken;
            })
            .catch(() => {});
        }
      }
      await Bun.sleep(TICK_MS);
    }

    const endedAtMs = Date.now();

    // Flush all peers and wait for full document convergence.
    await Promise.all(peers.map((p) => p.controller.flushNow().catch(() => {})));
    const deadline = Date.now() + CONVERGENCE_TIMEOUT_MS;
    let converged = false;
    while (Date.now() < deadline) {
      const serverVer = await setupClient.query(refs.latestVersion, {
        workspaceId,
        docId,
        otEpoch,
      });
      for (const p of peers) p.controller.remoteVersion(serverVer);
      await Promise.all(peers.map((p) => p.controller.flushNow().catch(() => {})));
      const firstJson = JSON.stringify(peers[0]!.state.doc.toJSON());
      const allPendingClear = peers.every((p) => sendableSteps(p.state) === null);
      const allEqual = peers.every((p) => JSON.stringify(p.state.doc.toJSON()) === firstJson);
      if (allPendingClear && allEqual) {
        converged = true;
        break;
      }
      await Bun.sleep(250);
    }

    const finalDocBytes = new TextEncoder().encode(
      JSON.stringify(peers[0]!.state.doc.toJSON()),
    ).byteLength;

    let submitCalls = 0;
    let getStepsCalls = 0;
    let snapshotCalls = 0;
    for (const p of peers) {
      submitCalls += p.controller.stats.submitCalls;
      getStepsCalls += p.controller.stats.getStepsCalls;
      snapshotCalls += p.controller.stats.snapshotCalls;
      p.unsubVersion?.();
      p.controller.dispose();
      if (p.sessionToken !== undefined) {
        await p.client
          .mutation(refs.leave, { workspaceId, sessionToken: p.sessionToken })
          .catch(() => {});
      }
      await p.client.close();
    }

    const bodyRow = await setupClient
      .query(refs.getBody, { workspaceId, rootKind: "doc", rootId: docId })
      .catch(() => null);

    const durationSec = Math.max(1, (endedAtMs - startedAtMs) / 1_000);
    const clientCallsTotal = submitCalls + getStepsCalls + snapshotCalls + metrics.heartbeatCalls;

    return {
      editors,
      docId,
      otEpoch,
      startedAtMs,
      endedAtMs,
      durationSec: Math.round(durationSec * 10) / 10,
      keystrokes: metrics.keystrokes,
      submitCalls,
      submitSynced: metrics.submitSynced,
      submitNeedsRebase: metrics.submitNeedsRebase,
      submitOccErrors: metrics.submitOccErrors,
      submitOtherErrors: metrics.submitOtherErrors,
      getStepsCalls,
      snapshotCalls,
      heartbeatCalls: metrics.heartbeatCalls,
      versionPushes: metrics.versionPushes,
      clientCallsTotal,
      clientCallsPerMin: Math.round((clientCallsTotal / durationSec) * 600) / 10,
      converged,
      finalDocBytes,
      materializedBodyRev: bodyRow?.rev ?? null,
    };
  } finally {
    if (createdHere && !opts.keepDoc && docId !== undefined) {
      await setupClient
        .mutation(refs.archiveDoc, {
          workspaceId,
          operationId: newLogicalId(),
          docId,
        })
        .catch(() => {});
    }
    await setupClient.close();
  }
}

function formatTable(
  verdict: GateVerdict,
  scenarios: ScenarioClientReport[],
  logs?: LogStreamSummary,
) {
  const lines: string[] = [];
  lines.push("\n=== Layer 7.4 Live OT Gate Report (Issue #77) ===");
  for (const s of scenarios) {
    lines.push(
      `Scenario [${s.editors} editors, ${s.durationSec}s, doc=${s.docId}, epoch=${s.otEpoch}]:` +
        ` clientCalls=${s.clientCallsTotal} (${s.clientCallsPerMin}/min)` +
        ` | submit=${s.submitCalls} (synced=${s.submitSynced}, rebase=${s.submitNeedsRebase}, occErr=${s.submitOccErrors}, otherErr=${s.submitOtherErrors})` +
        ` | getSteps=${s.getStepsCalls} | snap=${s.snapshotCalls} | hb=${s.heartbeatCalls}` +
        ` | pushes=${s.versionPushes} | converged=${s.converged} | bodyRev=${String(s.materializedBodyRev)}`,
    );
  }
  if (logs !== undefined) {
    lines.push(
      `\nLog Streams (${logs.eventCount} function_execution events, window=${Math.round(logs.windowDurationSec)}s):`,
    );
    for (const [fn, st] of Object.entries(logs.byFunction).sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(
        `  ${fn.padEnd(42)} calls=${String(st.calls).padStart(5)}  meanRead=${String(st.meanReadBytes).padStart(7)} B` +
          `  p95Read=${String(st.p95ReadBytes).padStart(7)} B  occFail=${st.occFailures}  occRetry=${st.occRetries}`,
      );
    }
  }
  lines.push("\n=== Gate Verdict ===");
  lines.push(
    `1. 3-editor calls/min <= ${verdict.threeEditorCallsPerMin.limit}: ${verdict.threeEditorCallsPerMin.status}` +
      ` (client=${String(verdict.threeEditorCallsPerMin.measuredClientPerMin)}, logStream=${String(verdict.threeEditorCallsPerMin.measuredLogStreamPerMin)})`,
  );
  lines.push(
    `2. Auth-check read I/O <= ${verdict.authCheckReadIo.limitBytes} B/call: ${verdict.authCheckReadIo.status}` +
      ` (mean=${String(verdict.authCheckReadIo.meanBytes)} B, p95=${String(verdict.authCheckReadIo.p95Bytes)} B)`,
  );
  lines.push(
    `3. 10-editor OCC failure rate < ${verdict.tenEditorOccRate.limitRate * 100}%: ${verdict.tenEditorOccRate.status}` +
      ` (${verdict.tenEditorOccRate.occFailures}/${verdict.tenEditorOccRate.totalSubmits} = ${verdict.tenEditorOccRate.failureRate === null ? "n/a" : `${(verdict.tenEditorOccRate.failureRate * 100).toFixed(2)}%`})`,
  );
  lines.push(`\nRECOMMENDATION: ${verdict.recommendation}\n`);
  return lines.join("\n");
}

function printHelp(): void {
  process.stdout.write(`Rumik Layer 7.4 Live OT Gate Benchmark & Log Streams Analyzer (Issue #77)

Live benchmark:
  bun run bench:docs-ot-gates \\
    --convex-url <https://...convex.cloud> \\
    [--site-url <https://...convex.site> --email <email> --password <pass> | --token <jwt>] \\
    [--workspace-id <id>] [--scope-key <team:...>] [--doc-id <id>] [--keep-doc] \\
    [--editors 3,10] [--duration 300] [--wpm 60] [--doc-size-kb 20] \\
    [--batch-quiet-ms 400] [--batch-max-wait-ms 1000] [--remote-pull-ms 2000] \\
    [--contend-same-paragraph] [--log-stream-port 8787] [--report-out report.json]

Offline Log Streams analysis:
  bun run bench:docs-ot-gates \\
    --analyze-log-stream <events.jsonl> [--report <report.json>] \\
    [--since <ISO>] [--until <ISO>]
`);
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  // Offline Log Streams analysis mode
  if (opts.analyzeLogStream !== undefined) {
    const rawText = readFileSync(opts.analyzeLogStream, "utf8");
    const events = parseLogStreamText(rawText);
    let scenarios: ScenarioClientReport[] = [];
    if (opts.reportIn !== undefined) {
      const saved = JSON.parse(readFileSync(opts.reportIn, "utf8")) as {
        scenarios?: ScenarioClientReport[];
      };
      scenarios = saved.scenarios ?? [];
    }
    const three = scenarios.find((s) => s.editors === 3);
    const ten = scenarios.find((s) => s.editors === 10);
    const threeLogs = three
      ? summarizeLogStream(events, { startedAtMs: three.startedAtMs, endedAtMs: three.endedAtMs })
      : undefined;
    const tenLogs = ten
      ? summarizeLogStream(events, { startedAtMs: ten.startedAtMs, endedAtMs: ten.endedAtMs })
      : undefined;
    const overallLogs = summarizeLogStream(events, {
      startedAtMs: opts.sinceMs,
      endedAtMs: opts.untilMs,
    });
    const verdict = evaluateGates({
      threeEditor: three,
      tenEditor: ten,
      threeEditorLogs: threeLogs,
      tenEditorLogs: tenLogs,
      overallLogs,
    });
    process.stdout.write(formatTable(verdict, scenarios, overallLogs));
    if (verdict.recommendation === "TRIGGER_PLAN_B") process.exit(2);
    return;
  }

  if (opts.convexUrl === undefined) {
    printHelp();
    throw new Error("Missing --convex-url (or RUMIK_CONVEX_URL / VITE_CONVEX_URL)");
  }

  let fetchToken: () => Promise<string>;
  if (opts.token !== undefined) {
    const fixed = opts.token;
    fetchToken = async () => fixed;
  } else if (
    opts.siteUrl !== undefined &&
    opts.email !== undefined &&
    opts.password !== undefined
  ) {
    fetchToken = await authenticateBetterAuth({
      siteUrl: opts.siteUrl,
      email: opts.email,
      password: opts.password,
      origin: opts.origin,
    });
  } else {
    throw new Error("Provide either --token <jwt> or (--site-url + --email + --password)");
  }

  // Auto-discover workspace and writable team scope when omitted.
  const discovery = new ConvexClient(opts.convexUrl);
  discovery.setAuth(async () => await fetchToken());
  let workspaceId = opts.workspaceId;
  let scopeKey = opts.scopeKey;
  try {
    if (workspaceId === undefined) {
      const workspaces = await discovery.query(refs.listMyWorkspaces, {});
      const first = workspaces[0];
      if (first === undefined) {
        throw new Error(
          "Authenticated user has no workspace. Pass --workspace-id or onboard first.",
        );
      }
      workspaceId = first.workspaceId;
      process.stdout.write(`Discovered workspace: ${first.name} (${workspaceId})\n`);
    }
    if (scopeKey === undefined && opts.docId === undefined) {
      const teams = await discovery.query(refs.listTeams, { workspaceId });
      const memberTeam = teams.find((t) => t.isMember);
      if (memberTeam === undefined) {
        throw new Error(
          "No member team found for disposable test doc. Pass --scope-key or --doc-id.",
        );
      }
      scopeKey = `team:${memberTeam.teamId}`;
      process.stdout.write(`Discovered team scope: ${memberTeam.name} (${scopeKey})\n`);
    }
  } finally {
    await discovery.close();
  }

  const collector =
    opts.logStreamPort !== undefined
      ? startLogStreamCollector(opts.logStreamPort, opts.logStreamOut)
      : undefined;
  if (collector !== undefined) {
    process.stdout.write(
      `Log Stream webhook collector listening on http://127.0.0.1:${collector.port} -> ${opts.logStreamOut}\n`,
    );
  }

  const scenarios: ScenarioClientReport[] = [];
  try {
    for (const count of opts.editors) {
      process.stdout.write(
        `\nRunning live scenario: ${count} editors, ${opts.durationSec}s, ${opts.wpm} WPM, ${opts.docSizeKb} KiB doc...\n`,
      );
      const report = await runLiveScenario(opts, fetchToken, workspaceId, scopeKey ?? "", count);
      scenarios.push(report);
    }
  } finally {
    collector?.stop();
  }

  let threeLogs: LogStreamSummary | undefined;
  let tenLogs: LogStreamSummary | undefined;
  let overallLogs: LogStreamSummary | undefined;
  if (collector !== undefined && collector.received() > 0) {
    const events = parseLogStreamText(readFileSync(opts.logStreamOut, "utf8"));
    const three = scenarios.find((s) => s.editors === 3);
    const ten = scenarios.find((s) => s.editors === 10);
    threeLogs = three
      ? summarizeLogStream(events, { startedAtMs: three.startedAtMs, endedAtMs: three.endedAtMs })
      : undefined;
    tenLogs = ten
      ? summarizeLogStream(events, { startedAtMs: ten.startedAtMs, endedAtMs: ten.endedAtMs })
      : undefined;
    overallLogs = summarizeLogStream(events);
  }

  const verdict = evaluateGates({
    threeEditor: scenarios.find((s) => s.editors === 3),
    tenEditor: scenarios.find((s) => s.editors === 10),
    threeEditorLogs: threeLogs,
    tenEditorLogs: tenLogs,
    overallLogs,
  });

  const payload = {
    generatedAt: new Date().toISOString(),
    config: {
      convexUrl: opts.convexUrl,
      workspaceId,
      editors: opts.editors,
      durationSec: opts.durationSec,
      wpm: opts.wpm,
      docSizeKb: opts.docSizeKb,
      batchQuietMs: opts.batchQuietMs,
      batchMaxWaitMs: opts.batchMaxWaitMs,
      remotePullMs: opts.remotePullMs,
      snapshotDebounceMs: opts.snapshotDebounceMs,
    },
    scenarios,
    logStreams: overallLogs ?? null,
    verdict,
  };

  if (opts.reportOut !== undefined) {
    writeFileSync(opts.reportOut, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    process.stdout.write(`Wrote report to ${opts.reportOut}\n`);
  }

  process.stdout.write(formatTable(verdict, scenarios, overallLogs));
  if (verdict.recommendation === "TRIGGER_PLAN_B") process.exit(2);
}

if (import.meta.main) {
  await main().catch((error) => {
    process.stderr.write(
      `bench-docs-ot-gates error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}
