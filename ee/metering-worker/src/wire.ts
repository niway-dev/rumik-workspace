/**
 * Wire shapes of Convex Log Streams events. This is the production twin of `normalizeEvent` and
 * `parseMeterMessage` in `scripts/bench-metering-egress.ts` (Layer M2), extended with every counter
 * a usage bucket stores. The Worker must not import `scripts/`, so the logic is copied, not shared;
 * keep the two in step when Spike S1 pins an exact wire key.
 *
 * Zero PII: only numbers, booleans, the request id and the meter tag survive normalization. The
 * function path, console text and every other field are dropped here.
 */

export type FunctionExecution = {
  kind: "function_execution";
  deployment: string;
  requestId: string;
  /** Event time in unix ms, when the event carries a valid one. */
  timestampMs?: number;
  cached: boolean;
  failed: boolean;
  dbReadBytes: number;
  dbWriteBytes: number;
  dbReadDocs: number;
  dbWriteDocs: number;
  fileReadBytes: number;
  fileWriteBytes: number;
  egressBytes: number;
  execTimeMs: number;
  actionGbSeconds: number;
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

/** The numeric counters of a function_execution, as persisted in a pending row. */
export const USAGE_KEYS = [
  "dbReadBytes",
  "dbWriteBytes",
  "dbReadDocs",
  "dbWriteDocs",
  "fileReadBytes",
  "fileWriteBytes",
  "egressBytes",
  "execTimeMs",
  "actionGbSeconds",
] as const satisfies readonly (keyof FunctionExecution)[];

const UNKNOWN_DEPLOYMENT = "unknown";
const MB_PER_GB = 1024;
/** Unix seconds below this, unix ms above (10^10 s is the year 2286; 10^10 ms is 1970-04). */
const SECONDS_CEILING = 10_000_000_000;
/** 2001-01-01 and 2100-01-01 in ms: an event time outside this window is a bad field, not a time. */
const MIN_EVENT_MS = 978_307_200_000;
const MAX_EVENT_MS = 4_102_444_800_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

/** First defined counter among `usage.<key>` and the top-level `<key>` for each alias, in order. */
function counter(
  usage: Record<string, unknown> | null,
  obj: Record<string, unknown>,
  keys: readonly string[],
): number {
  for (const key of keys) {
    const value = asCount(usage?.[key]) ?? asCount(obj[key]);
    if (value !== undefined) return value;
  }
  return 0;
}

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

const MAX_TAG_BYTES = 99;
const TAG_KEYS = new Set(["_m", "ws", "act", "op"]);
const ACTORS = new Set(["member", "agent", "system"]);
const OPS = new Set(["read", "write", "http", "rate_limit", "key_touch", "job"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

/**
 * Enforces the M1 tag contract on a parsed object: the closed key set, a UUID workspace id and the
 * closed `act` / `op` vocabularies. Anything else is not a meter tag, so a stray console line that
 * happens to start with `{"_m":1,` can never put free text, PII or a new dimension into D1.
 */
export function validateTag(
  tag: Record<string, unknown>,
): { ws: string; act: string; op: string } | null {
  if (tag._m !== 1) return null;
  for (const key of Object.keys(tag)) if (!TAG_KEYS.has(key)) return null;
  const { ws, act, op } = tag;
  if (typeof ws !== "string" || !UUID_RE.test(ws)) return null;
  if (typeof act !== "string" || !ACTORS.has(act)) return null;
  if (typeof op !== "string" || !OPS.has(op)) return null;
  return { ws, act, op };
}

/** Parses a `console` message into a meter tag; any other message yields `null`. */
export function parseMeterMessage(
  message: unknown,
): { ws: string; act: string; op: string } | null {
  if (typeof message !== "string" || !message.startsWith('{"_m":1,')) return null;
  // The M1 emitter keeps the line within 99 bytes, so a longer line is not ours.
  if (encoder.encode(message).byteLength > MAX_TAG_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return null;
  }
  const tag = asRecord(parsed);
  return tag === null ? null : validateTag(tag);
}

/** An event time in unix ms: seconds are scaled up, values outside 2001..2100 are dropped. */
function readTimestampMs(value: unknown): number | undefined {
  const raw = asCount(value);
  if (raw === undefined || raw <= 0) return undefined;
  const ms = raw < SECONDS_CEILING ? raw * 1000 : raw;
  return ms >= MIN_EVENT_MS && ms <= MAX_EVENT_MS ? ms : undefined;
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
  const timestampMs = readTimestampMs(obj.timestamp);
  const execTimeMs = counter(usage, obj, ["execution_time_ms"]);
  const memoryMb = counter(usage, obj, ["action_memory_used_mb", "memory_used_mb"]);
  const gbSeconds = (memoryMb / MB_PER_GB) * (execTimeMs / 1000);
  return {
    kind: "function_execution",
    deployment,
    requestId,
    ...(timestampMs !== undefined ? { timestampMs } : {}),
    cached: fn?.cached === true || obj.cached === true,
    failed: asString(obj.status) === "failure",
    dbReadBytes: counter(usage, obj, ["database_read_bytes", "database_io_read_bytes"]),
    dbWriteBytes: counter(usage, obj, ["database_write_bytes", "database_io_write_bytes"]),
    dbReadDocs: counter(usage, obj, ["database_read_documents", "database_io_read_documents"]),
    dbWriteDocs: counter(usage, obj, ["database_write_documents", "database_io_write_documents"]),
    fileReadBytes: counter(usage, obj, ["file_storage_read_bytes"]),
    fileWriteBytes: counter(usage, obj, ["file_storage_write_bytes"]),
    egressBytes: counter(usage, obj, [
      "network_egress_bytes",
      "egress_bytes",
      "function_egress_bytes",
    ]),
    execTimeMs,
    actionGbSeconds: Number.isFinite(gbSeconds) ? gbSeconds : 0,
  };
}
