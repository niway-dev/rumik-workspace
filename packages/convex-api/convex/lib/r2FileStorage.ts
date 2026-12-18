// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { AwsClient, AwsV4Signer } from "aws4fetch";
import { isLogicalId } from "@rumik/domain/scope";
import { cleanFileName, contentDisposition } from "./attachmentFiles";
import { appError } from "./errors";
import type {
  FileHead,
  FileStorage,
  ReadCtx,
  StoredFile,
  UploadRequest,
  UploadTicket,
  WriteCtx,
} from "./fileStorage";

const HOUR_MS = 3_600_000;
/** An upload ticket works for 5 minutes. */
export const UPLOAD_TICKET_SECONDS = 5 * 60;
/** The prefix of every attachment object; the unreferenced-object sweep only looks under it. */
export const R2_KEY_PREFIX = "files/";

/** `files/<attachmentId>`: one key per attachment, never reused. */
export const r2KeyOf = (attachmentId: string): string => `${R2_KEY_PREFIX}${attachmentId}`;

/** Whether `key` is exactly `files/<logical id>`: the only shape this deployment writes. */
export const isR2Key = (key: string): boolean =>
  key.startsWith(R2_KEY_PREFIX) && isLogicalId(key.slice(R2_KEY_PREFIX.length));

/** Credentials for R2's S3-compatible API (an R2 API token scoped to one bucket). */
export type R2Config = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
};

const R2_VARIABLES = {
  accountId: "R2_ACCOUNT_ID",
  accessKeyId: "R2_ACCESS_KEY_ID",
  secretAccessKey: "R2_SECRET_ACCESS_KEY",
  bucket: "R2_BUCKET",
} as const;

/** The R2 variables when all four are set, otherwise `null` (R2 is not configured). */
export function maybeR2Config(): R2Config | null {
  const config = {} as R2Config;
  for (const [field, name] of Object.entries(R2_VARIABLES)) {
    const value = process.env[name]?.trim();
    if (value === undefined || value === "") return null;
    config[field as keyof R2Config] = value;
  }
  return config;
}

/** The R2 variables, or a configuration error naming the ones that are missing. */
export function readR2Config(): R2Config {
  const config = maybeR2Config();
  if (config !== null) return config;
  const missing = Object.values(R2_VARIABLES).filter((name) => !process.env[name]?.trim());
  throw appError("INTERNAL", `ATTACHMENT_STORE=r2 needs ${missing.join(", ")} on this deployment`, {
    field: "R2",
  });
}

/** `YYYYMMDDTHHMMSSZ`, the SigV4 date. */
const amzDate = (ms: number): string => new Date(ms).toISOString().replace(/[:-]|\.\d{3}/g, "");

export const hourStart = (now: number): number => Math.floor(now / HOUR_MS) * HOUR_MS;

/**
 * Cloudflare R2 over its S3-compatible API, on `aws4fetch`. Ported from Kaipu's `createR2Storage`
 * (`niway-dev/kaipu-record`, `packages/infra-storage/src/r2-storage.ts`).
 *
 * Signing is pure Web Crypto with no `Request`, so `createUpload` and `readUrl` run in a mutation
 * and a query. `head`, `readPrefix`, `delete` and `listKeys` call R2 and need an action.
 */
export class CloudflareR2FileStorage implements FileStorage {
  readonly store = "r2" as const;
  readonly #config: R2Config;
  readonly #client: AwsClient;
  readonly #endpoint: string;

  constructor(config: R2Config) {
    this.#config = config;
    this.#client = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      region: "auto",
      service: "s3",
      // aws4fetch retries a 5xx or 429 with backoff (default 10, about a minute). Two retries ride
      // out a blip; a longer outage is left to the daily sweep.
      retries: 2,
    });
    this.#endpoint = `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}`;
  }

  #objectUrl(key: string): string {
    return `${this.#endpoint}/${key}`;
  }

  #keyOf(file: StoredFile): string {
    if (file.key === undefined) {
      throw appError("INTERNAL", "An R2 attachment has no key", { field: "key" });
    }
    return file.key;
  }

  /** A query-string SigV4 URL; `datetime` pins the signing date so the URL is reproducible. */
  async #presign(
    key: string,
    method: "PUT" | "GET",
    expiresSeconds: number,
    datetime: string,
    headers?: Record<string, string>,
    query?: Record<string, string>,
  ): Promise<string> {
    const url = new URL(this.#objectUrl(key));
    url.searchParams.set("X-Amz-Expires", String(expiresSeconds));
    for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
    const signed = await new AwsV4Signer({
      method,
      url: url.toString(),
      ...(headers === undefined ? {} : { headers }),
      accessKeyId: this.#config.accessKeyId,
      secretAccessKey: this.#config.secretAccessKey,
      region: "auto",
      service: "s3",
      signQuery: true,
      // `content-type` is unsignable by default in aws4fetch; binding it needs `allHeaders`.
      allHeaders: headers !== undefined,
      datetime,
    }).sign();
    // The signer writes a space in a query value as `+` but signs it as `%20`; send `%20` so no
    // server has to decode a `+`. A literal plus is already `%2B`, so every `+` here is a space.
    return signed.url.toString().replace(/\+/g, "%20");
  }

  /**
   * Kaipu's upload ticket: a PUT to `files/<id>` signed for the declared length, type and SHA-256,
   * with `If-None-Match: *` so a second write to the key is refused with `412`.
   */
  async createUpload(
    _ctx: Pick<WriteCtx, "storage">,
    request: UploadRequest,
  ): Promise<UploadTicket> {
    const now = Date.now();
    const signedHeaders = {
      "content-type": request.contentType,
      "content-length": String(request.size),
      "if-none-match": "*",
      "x-amz-checksum-sha256": request.sha256,
    };
    const url = await this.#presign(
      r2KeyOf(request.attachmentId),
      "PUT",
      UPLOAD_TICKET_SECONDS,
      amzDate(now),
      signedHeaders,
    );
    // A browser sets `Content-Length` from the body and refuses to let a script set it.
    const { "content-length": _length, ...headers } = signedHeaders;
    return { store: "r2", url, headers, expiresAt: now + UPLOAD_TICKET_SECONDS * 1000 };
  }

  async head(_ctx: ReadCtx, file: StoredFile): Promise<FileHead | null> {
    const key = this.#keyOf(file);
    const res = await this.#client.fetch(this.#objectUrl(key), {
      method: "HEAD",
      headers: { "x-amz-checksum-mode": "ENABLED" },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`R2 head failed for "${key}": ${res.status}`);
    const length = Number(res.headers.get("content-length"));
    return {
      size: Number.isFinite(length) ? length : 0,
      sha256: res.headers.get("x-amz-checksum-sha256"),
      contentType: res.headers.get("content-type"),
    };
  }

  async readPrefix(_ctx: ReadCtx, file: StoredFile, length: number): Promise<Uint8Array | null> {
    const key = this.#keyOf(file);
    const res = await this.#client.fetch(this.#objectUrl(key), {
      method: "GET",
      headers: { range: `bytes=0-${length - 1}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`R2 read failed for "${key}": ${res.status}`);
    // A `200` means the store ignored `Range`; keep only the prefix we asked for.
    return new Uint8Array(await res.arrayBuffer()).slice(0, length);
  }

  /** R2 answers `404` on a second delete: that is done too. */
  async delete(_ctx: Pick<WriteCtx, "storage">, file: StoredFile): Promise<void> {
    const key = this.#keyOf(file);
    const res = await this.#client.fetch(this.#objectUrl(key), { method: "DELETE" });
    if (!res.ok && res.status !== 404)
      throw new Error(`R2 delete failed for "${key}": ${res.status}`);
  }

  /**
   * A presigned GET signed with the start of the hour as its date and valid until the end of the
   * next hour, so every call in the same hour returns the same URL (the browser and query caches
   * keep working) and a revoked reader keeps it for at most 2 hours.
   */
  async readUrl(file: StoredFile, now: number): Promise<string> {
    const start = hourStart(now);
    // The original name rides in the signed query, so a download or a new tab gets it from R2.
    const name = cleanFileName(file.fileName);
    return await this.#presign(
      this.#keyOf(file),
      "GET",
      (2 * HOUR_MS) / 1000,
      amzDate(start),
      undefined,
      name === undefined ? undefined : { "response-content-disposition": contentDisposition(name) },
    );
  }

  /** One page of the keys under `prefix` (S3 `ListObjectsV2`), for the unreferenced-object sweep. */
  async listKeys(
    prefix: string,
    cursor?: string,
  ): Promise<{ keys: string[]; nextCursor: string | null }> {
    const url = new URL(this.#endpoint);
    url.searchParams.set("list-type", "2");
    url.searchParams.set("prefix", prefix);
    url.searchParams.set("max-keys", "1000");
    if (cursor !== undefined) url.searchParams.set("continuation-token", cursor);
    const res = await this.#client.fetch(url.toString(), { method: "GET" });
    if (!res.ok) throw new Error(`R2 list failed for "${prefix}": ${res.status}`);
    const xml = await res.text();
    const keys = [...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => decodeXml(m[1] ?? ""));
    const token = xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/);
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
    return { keys, nextCursor: truncated && token !== null ? decodeXml(token[1] ?? "") : null };
  }
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
