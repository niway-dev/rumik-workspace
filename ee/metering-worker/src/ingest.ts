import { archiveBatch, archiveKey } from "./archive";
import { bucketStatements, type Attributed } from "./buckets";
import {
  INGEST_PATH,
  MAX_BODY_BYTES,
  MAX_DECODED_BYTES,
  PENDING_TTL_MS,
  SIGNATURE_HEADER,
} from "./constants";
import { joinBatch } from "./join";
import {
  callPayload,
  claimPending,
  insertPendingStatements,
  parseCallPayload,
  parseTagPayload,
  tagPayload,
  type PendingRow,
} from "./pending";
import { findDeployment } from "./signature";
import { normalizeEvent, type NormalizedEvent } from "./wire";

export type IngestDeps = {
  db: D1Database;
  archive: R2Bucket;
  /** Deployment name -> webhook HMAC secret. */
  secrets: Readonly<Record<string, string>>;
  now?: () => number;
};

const json = (status: number, body: Record<string, unknown>, headers?: HeadersInit): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Gunzips with a hard output cap; throws when the payload is not gzip or is too large. */
async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_DECODED_BYTES) {
      await reader.cancel();
      throw new Error("decoded body too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const rowsOf = (
  kind: PendingRow["kind"],
  claimed: ReadonlyMap<string, string>,
  expiresAt: number,
): PendingRow[] =>
  [...claimed].map(([requestId, payload]) => ({ requestId, kind, payload, expiresAt }));

const isUniqueBatchViolation = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed: ingested_batches/i.test(error.message);

/**
 * `POST /ingest/convex-logs`: authenticate, dedupe, join `console` tags to `function_execution`
 * events by `request_id`, and fold the pairs into hourly and daily D1 buckets in one transaction.
 * The raw batch is archived to R2 after the response (`ctx.waitUntil`), never before it.
 */
export async function handleIngest(
  request: Request,
  deps: IngestDeps,
  ctx: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  if (request.method !== "POST") return json(405, { status: "error" }, { allow: "POST" });

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return json(413, { status: "too_large" });
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > MAX_BODY_BYTES) return json(413, { status: "too_large" });

  // The signature covers the bytes as sent, so it is checked before anything is decoded or parsed.
  const deployment = await findDeployment(raw, request.headers.get(SIGNATURE_HEADER), deps.secrets);
  if (deployment === null) return json(401, { status: "unauthorized" });

  const encoding = request.headers.get("content-encoding")?.trim().toLowerCase() ?? "";
  if (encoding !== "" && encoding !== "identity" && encoding !== "gzip") {
    return json(400, { status: "unsupported_encoding" });
  }
  let parsed: unknown;
  try {
    const decoded = encoding === "gzip" ? await gunzip(raw) : raw;
    parsed = JSON.parse(new TextDecoder().decode(decoded));
  } catch {
    return json(400, { status: "invalid_payload" });
  }
  const rawEvents: unknown[] = Array.isArray(parsed) ? parsed : [parsed];

  const now = deps.now?.() ?? Date.now();
  const batchHash = await sha256Hex(raw);
  const { db } = deps;
  // Pending rows this request took from D1; put back if the write below fails (see restoreClaimed).
  let claimedRows: PendingRow[] = [];

  try {
    const seen = await db
      .prepare("SELECT 1 AS seen FROM ingested_batches WHERE batch_hash = ?")
      .bind(batchHash)
      .first();
    if (seen !== null) return json(200, { status: "duplicate" });

    // The authenticated deployment replaces whatever the events claim.
    const events: NormalizedEvent[] = [];
    for (const rawEvent of rawEvents) {
      const event = normalizeEvent(rawEvent);
      if (event !== null) events.push({ ...event, deployment });
    }

    const { attributed, strayCalls, strayTags, duplicates } = joinBatch(events);
    const joined: Attributed[] = [...attributed];
    const waiting: PendingRow[] = [];
    const expiresAt = now + PENDING_TTL_MS;

    // Cross-batch partners: a tag that arrived earlier completes a call, and the other way round.
    const tags = await claimPending(
      db,
      deployment,
      "meter",
      strayCalls.map((c) => c.requestId),
    );
    claimedRows = rowsOf("meter", tags, expiresAt);
    for (const fe of strayCalls) {
      const tag = parseTagPayload(tags.get(fe.requestId) ?? "");
      if (tag !== null) joined.push({ fe, ...tag });
      else
        waiting.push({
          requestId: fe.requestId,
          kind: "function_execution",
          payload: callPayload(fe),
          expiresAt,
        });
    }
    const calls = await claimPending(
      db,
      deployment,
      "function_execution",
      strayTags.map((t) => t.requestId),
    );
    claimedRows = [...claimedRows, ...rowsOf("function_execution", calls, expiresAt)];
    for (const tag of strayTags) {
      const fe = parseCallPayload(deployment, tag.requestId, calls.get(tag.requestId) ?? "");
      if (fe !== null && calls.has(tag.requestId))
        joined.push({ fe, ws: tag.ws, act: tag.act, op: tag.op });
      else
        waiting.push({
          requestId: tag.requestId,
          kind: "meter",
          payload: tagPayload(tag),
          expiresAt,
        });
    }

    // One D1 transaction: the idempotency record, the stragglers and every bucket upsert commit
    // together, so a failure leaves no trace and Convex's retry is counted exactly once.
    await db.batch([
      db
        .prepare("INSERT INTO ingested_batches (batch_hash, received_at) VALUES (?, ?)")
        .bind(batchHash, now),
      ...insertPendingStatements(db, deployment, waiting),
      ...bucketStatements(db, joined, now),
    ]);

    ctx.waitUntil(
      archiveBatch(deps.archive, archiveKey(deployment, now, batchHash), rawEvents).catch(
        (error) => {
          console.error(
            "metering: R2 archive failed",
            error instanceof Error ? error.message : "unknown",
          );
        },
      ),
    );
    return json(200, {
      status: "ok",
      events: rawEvents.length,
      joined: joined.length,
      pending: waiting.length,
      duplicates,
    });
  } catch (error) {
    // A failed write leaves nothing behind except the rows we took: give them back so the retry
    // can still join them. If this fails too the usage of those rows is lost (an estimate).
    if (claimedRows.length > 0) {
      await db.batch(insertPendingStatements(db, deployment, claimedRows)).catch(() => undefined);
    }
    if (isUniqueBatchViolation(error)) return json(200, { status: "duplicate" });
    console.error(
      `metering: ${INGEST_PATH} failed`,
      error instanceof Error ? error.message : "unknown",
    );
    return json(500, { status: "error" });
  }
}
