/** `logs/<deployment>/YYYY/MM/DD/HH/<batchHash>.ndjson.gz` (UTC), the layout the spec fixes. */
export function archiveKey(deployment: string, receivedAt: number, batchHash: string): string {
  const d = new Date(receivedAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  // The deployment came from our own secrets map, but it still becomes part of an object key.
  const safe = deployment.replace(/[^A-Za-z0-9_.-]/g, "_") || "unknown";
  return `logs/${safe}/${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${pad(d.getUTCHours())}/${batchHash}.ndjson.gz`;
}

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/** Stores the batch's events as gzipped NDJSON, one event per line. */
export async function archiveBatch(
  bucket: R2Bucket,
  key: string,
  events: readonly unknown[],
): Promise<void> {
  const ndjson = events.map((event) => JSON.stringify(event)).join("\n");
  await bucket.put(key, await gzip(ndjson), {
    httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" },
  });
}
