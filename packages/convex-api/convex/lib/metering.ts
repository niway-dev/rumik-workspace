// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

/**
 * Hard UTF-8 byte ceiling from `docs/09-usage-metering.md`: every correlation tag emitted to
 * Convex Log Streams stays strictly under 100 bytes (`<= 99` bytes).
 */
export const MAX_METER_TAG_BYTES = 99;

/** Actor class recorded on the correlation tag (matches `@rumik/domain/scope` `Actor["kind"]`). */
export type MeterActorType = "member" | "agent" | "system";

/**
 * Coarse operation class carried on the correlation tag. Keep values short (<= 10 ASCII chars) so
 * `{"_m":1,"ws":"<uuidv7>","act":"<actor>","op":"<op>"}` always stays strictly < 100 UTF-8 bytes.
 * Fine-grained function paths (`sync:syncPull`, `agentApi:issuesList`) already arrive on the paired
 * Convex `function_execution` event (`function.path`), joined by `function.request_id`.
 */
export type MeterOpClass = "read" | "write" | "http" | "rate_limit" | "key_touch" | "job";

export type MeterTag = {
  /** Verified logical workspace ID (UUIDv7). Never PII, memberId, agentId, key, or `scopeKey`. */
  ws: string;
  act: MeterActorType;
  op: MeterOpClass;
};

type Env = Record<string, string | undefined>;

const textEncoder = new TextEncoder();

/** UTF-8 byte length of a serialized tag line. */
export function meterTagByteLength(line: string): number {
  return textEncoder.encode(line).byteLength;
}

/**
 * Pure. Correlation tags emit ONLY when `METERING_LOG_STREAMS` is `"true"` (managed deployments
 * with Convex Log Streams enabled, or Phase 0 benchmarks). Self-hosted, BYOC without Log Streams,
 * single-tenant isolated deployments, and local dev leave it unset so the 1,000-line dashboard log
 * buffer and test output stay clean and external log sinks incur zero unrequested ingest.
 */
export function isMeteringLogEnabled(env: Env = process.env): boolean {
  return env.METERING_LOG_STREAMS === "true";
}

/**
 * Pure. Serializes a compact `<100`-byte JSON correlation tag with exact keys `_m`, `ws`, `act`,
 * `op` (zero PII, zero `scopeKey`). Returns `null` if `ws` is blank or if the serialized line would
 * exceed `MAX_METER_TAG_BYTES`.
 */
export function formatMeterTag(tag: MeterTag): string | null {
  const ws = tag.ws.trim();
  if (ws === "") return null;
  const line = JSON.stringify({ _m: 1, ws, act: tag.act, op: tag.op });
  if (meterTagByteLength(line) > MAX_METER_TAG_BYTES) return null;
  return line;
}

/**
 * Emits one `<100`-byte structured JSON correlation tag via `console.log` when metering logs are
 * enabled. Performs zero database reads or writes and never throws.
 */
export function emitMeterTag(
  tag: MeterTag,
  options: { env?: Env; write?: (line: string) => void } = {},
): string | null {
  if (!isMeteringLogEnabled(options.env)) return null;
  const line = formatMeterTag(tag);
  if (line === null) return null;
  const write = options.write ?? console.log;
  write(line);
  return line;
}
