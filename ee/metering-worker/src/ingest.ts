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
  type ClaimedPending,
  type PendingRow,
} from "./pending";
import { findDeployment, hasSignatureShape } from "./signature";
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

export class TooLargeError extends Error {}

/** Collects a stream into one buffer, throwing `TooLargeError` as soon as `limit` is exceeded. */
export async function collect(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new TooLargeError("body too large");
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

/** Gunzips with a hard output cap; throws `TooLargeError` over the cap, anything else if not gzip. */
const gunzip = (bytes: Uint8Array): Promise<Uint8Array> =>
  collect(
    new Blob([bytes as BufferSource]).stream().pipeThrough(new DecompressionStream("gzip")),
    MAX_DECODED_BYTES,
  );

/** Rows to put back, keeping the expiry they had when they were claimed. */
const rowsOf = (
  kind: PendingRow["kind"],
  claimed: ReadonlyMap<string, ClaimedPending>,
): PendingRow[] =>
  [...claimed].map(([requestId, { payload, expiresAt }]) => ({
    requestId,
    kind,
    payload,
    expiresAt,
  }));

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

  // Cheap rejections first: a request that cannot carry a valid signature never has its body read.
  const signature = request.headers.get(SIGNATURE_HEADER);
  if (!hasSignatureShape(signature)) return json(401, { status: "unauthorized" });
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return json(413, { status: "too_large" });
  // `content-length` can be absent (chunked) or a lie, so the read itself is capped too.
  let raw: Uint8Array;
  try {
    raw = request.body === null ? new Uint8Array(0) : await collect(request.body, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof TooLargeError) return json(413, { status: "too_large" });
    return json(400, { status: "invalid_payload" });
  }

  // The signature covers the bytes as sent, so it is checked before anything is decoded or parsed.
  const deployment = await findDeployment(raw, signature, deps.secrets);
  if (deployment === null) return json(401, { status: "unauthorized" });

  const encoding = request.headers.get("content-encoding")?.trim().toLowerCase() ?? "";
  if (encoding !== "" && encoding !== "identity" && encoding !== "gzip") {
    return json(400, { status: "unsupported_encoding" });
  }
  let parsed: unknown;
  try {
    const decoded = encoding === "gzip" ? await gunzip(raw) : raw;
    parsed = JSON.parse(new TextDecoder().decode(decoded));
  } catch (error) {
    if (error instanceof TooLargeError) return json(413, { status: "too_large" });
    return json(400, { status: "invalid_payload" });
  }
  const rawEvents: unknown[] = Array.isArray(parsed) ? parsed : [parsed];

  const now = deps.now?.() ?? Date.now();
  const batchHash = await sha256Hex(raw);
  const { db } = deps;
  const writer = crypto.randomUUID();
  // Pending rows this request took from D1; put back if the write below fails.
  let claimedRows: PendingRow[] = [];
  const scheduleArchive = () =>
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

  try {
    const seen = await db
      .prepare("SELECT 1 AS seen FROM ingested_batches WHERE deployment = ? AND batch_hash = ?")
      .bind(deployment, batchHash)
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
    // One transaction claims both kinds, so a failure here takes nothing.
    const [tags, calls] = await claimPending(db, deployment, [
      { kind: "meter", requestIds: strayCalls.map((c) => c.requestId) },
      { kind: "function_execution", requestIds: strayTags.map((t) => t.requestId) },
    ]);
    claimedRows = [
      ...rowsOf("meter", tags as Map<string, ClaimedPending>),
      ...rowsOf("function_execution", calls as Map<string, ClaimedPending>),
    ];
    for (const fe of strayCalls) {
      const tag = parseTagPayload(tags?.get(fe.requestId)?.payload ?? "");
      if (tag !== null) joined.push({ fe, ...tag });
      else
        waiting.push({
          requestId: fe.requestId,
          kind: "function_execution",
          payload: callPayload(fe),
          expiresAt,
        });
    }
    for (const tag of strayTags) {
      const fe = parseCallPayload(
        deployment,
        tag.requestId,
        calls?.get(tag.requestId)?.payload ?? "",
      );
      if (fe !== null) joined.push({ fe, ws: tag.ws, act: tag.act, op: tag.op });
      else
        waiting.push({
          requestId: tag.requestId,
          kind: "meter",
          payload: tagPayload(tag),
          expiresAt,
        });
    }

    // One D1 transaction: the idempotency record, the stragglers and every bucket upsert commit
    // together. Rows claimed above are already gone from D1; the catch below puts them back.
    await db.batch([
      db
        .prepare(
          "INSERT INTO ingested_batches (deployment, batch_hash, writer, received_at) VALUES (?, ?, ?, ?)",
        )
        .bind(deployment, batchHash, writer, now),
      ...insertPendingStatements(db, deployment, waiting),
      ...bucketStatements(db, joined, now),
    ]);

    scheduleArchive();
    return json(200, {
      status: "ok",
      events: rawEvents.length,
      joined: joined.length,
      pending: waiting.length,
      duplicates,
    });
  } catch (error) {
    // The write may have committed even though the call failed (a lost response). Only this
    // request's own commit counts: a concurrent copy of the same batch shares the key, but not the
    // writer id, and it could not claim the rows this request took. When our write did commit, the
    // claimed rows are already counted and putting them back would count them a second time.
    const committed = await db
      .prepare(
        "SELECT 1 AS seen FROM ingested_batches WHERE deployment = ? AND batch_hash = ? AND writer = ?",
      )
      .bind(deployment, batchHash, writer)
      .first()
      .then((row) => row !== null)
      .catch(() => false);
    if (committed) {
      scheduleArchive();
      return json(200, { status: "ok", recovered: true });
    }
    // Otherwise nothing of this request was written except what it took: give the rows back so the
    // retry (or the Cron join) can still pair them. If this fails too, their usage is lost.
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
