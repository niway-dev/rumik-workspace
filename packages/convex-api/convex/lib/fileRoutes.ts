import type { HttpRouter } from "convex/server";
import { isLogicalId } from "@rumik/domain/scope";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import {
  FILE_PATH_PREFIX,
  contentDisposition,
  readSigningSecret,
  verifyAttachmentSignature,
} from "./attachmentFiles";

export type FileRouteDef = {
  /** The router's `pathPrefix`; the test reads it back as `GET <prefix>*`. */
  pathPrefix: string;
  method: "GET";
};

/**
 * Every unauthenticated file route. The second class of route the invariant allows next to
 * `AGENT_ROUTES`: it verifies an HMAC signature before any read, reads only `attachments` and file
 * storage, and never calls `ctx.auth`. `tests/agentRoutes.test.ts` checks the table against
 * `http.getRoutes()`.
 */
export const FILE_ROUTES: readonly FileRouteDef[] = [
  { pathPrefix: FILE_PATH_PREFIX, method: "GET" },
];

/**
 * A URL is signed up to 2 hours ahead; a longer `exp` is not one this server minted. The minute of
 * slack covers a host whose clock runs behind the one that signed.
 */
const MAX_EXPIRY_AHEAD_MS = 2 * 3_600_000 + 60_000;

/** Every failure is the same empty 404, so a response never says which attachment ids exist. */
const notFound = () =>
  new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

const MiB = 1024 * 1024;
/** The most bytes one `206` carries (decision 7): a player asks again for the next slice. */
export const MAX_RANGE_BYTES = 8 * MiB;
/**
 * The largest file answered whole, as a `200`: what one Convex HTTP response may carry. Convex
 * documents the limit as "20MB"; the unit is not stated, so the smaller reading (20,000,000 bytes)
 * is used. A file past it, such as a PDF or video of 20,000,001 bytes to 20 MiB, is answered a
 * slice at a time, never as a response Convex could cut.
 */
export const MAX_WHOLE_BYTES = 20_000_000;

/** What a `Range` header asks of a file of a known size. */
export type RangeAnswer =
  | { kind: "whole" }
  | { kind: "unsatisfiable" }
  | { kind: "slice"; start: number; end: number };

/**
 * Reads a `Range` header against the file's size. Only `bytes` ranges count, and only the first of
 * several is answered. A header that cannot be read (`bytes=abc`, a last position before the first)
 * is ignored, as RFC 9110 says, and so is the whole file. A slice is at most `MAX_RANGE_BYTES`: an
 * open-ended or long range stops there, and a suffix longer than that is its last `MAX_RANGE_BYTES`
 * bytes, so a seek to the end of a long video lands on the real end.
 */
export function readRange(header: string | null, size: number): RangeAnswer {
  const unit = /^\s*bytes\s*=\s*([^,]*)/i.exec(header ?? "");
  const spec = /^\s*(\d*)\s*-\s*(\d*)\s*$/.exec(unit?.[1] ?? "");
  if (spec === null || (spec[1] === "" && spec[2] === "")) return { kind: "whole" };
  const [, first, last] = spec;
  if (first === "") {
    const length = Number(last);
    if (length === 0 || size === 0) return { kind: "unsatisfiable" };
    const end = size - 1;
    return { kind: "slice", start: Math.max(0, end - Math.min(length, MAX_RANGE_BYTES) + 1), end };
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return { kind: "whole" };
  if (start >= size) return { kind: "unsatisfiable" };
  const end = Math.min(
    last === "" ? size - 1 : Number(last),
    size - 1,
    start + MAX_RANGE_BYTES - 1,
  );
  return { kind: "slice", start, end };
}

/**
 * `GET /files/v1/<attachmentId>?exp=<ms>&sig=<signature>`: streams the stored bytes for a valid,
 * unexpired signature. The stored type (detected from the bytes at upload) is sent with `nosniff`
 * and `Content-Security-Policy: sandbox`, so a file is never rendered as a page. The cache lifetime
 * ends at `exp`, so a browser never keeps the bytes past the URL.
 *
 * It answers `Range` the way Safari and WKWebView need to play an MP4: `206` with `Content-Range`
 * (at most 8 MiB), `416` past the end, and the whole file as `200` when no `Range` came and the
 * file fits one response.
 */
export function fileRoute(http: HttpRouter, def: FileRouteDef): void {
  http.route({
    pathPrefix: def.pathPrefix,
    method: def.method,
    handler: httpAction(async (ctx, request) => {
      const url = new URL(request.url);
      // No percent-decoding: a logical id is `[0-9a-f-]` and a malformed escape must not throw.
      const attachmentId = url.pathname.slice(def.pathPrefix.length);
      const expText = url.searchParams.get("exp");
      const signature = url.searchParams.get("sig");
      if (!isLogicalId(attachmentId) || expText === null || signature === null) return notFound();
      if (!/^[1-9]\d{0,15}$/.test(expText)) return notFound(); // the one spelling `signedPath` writes
      const exp = Number(expText);
      const now = Date.now();
      if (!Number.isSafeInteger(exp) || exp <= now || exp > now + MAX_EXPIRY_AHEAD_MS) {
        return notFound();
      }
      if (!(await verifyAttachmentSignature(readSigningSecret(), attachmentId, exp, signature))) {
        return notFound();
      }
      const file = await ctx.runQuery(internal.attachments.fileForServing, { attachmentId });
      // An R2 row has no Convex file: it is read through its presigned URL, never this route.
      if (file === null || file.storageId === undefined) return notFound();
      const blob = await ctx.storage.get(file.storageId);
      if (blob === null) return notFound();
      const headers: Record<string, string> = {
        "Content-Type": file.contentType,
        "Content-Disposition": contentDisposition(file.fileName),
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Cache-Control": `private, max-age=${Math.max(0, Math.floor((exp - now) / 1000))}`,
      };
      const size = blob.size;
      let answer = readRange(request.headers.get("range"), size);
      // No usable Range, but the file is too big for one response: start at the beginning.
      if (answer.kind === "whole" && size > MAX_WHOLE_BYTES) {
        answer = { kind: "slice", start: 0, end: Math.min(size, MAX_RANGE_BYTES) - 1 };
      }
      if (answer.kind === "unsatisfiable") {
        return new Response(null, {
          status: 416,
          headers: { ...headers, "Content-Range": `bytes */${size}`, "Cache-Control": "no-store" },
        });
      }
      if (answer.kind === "whole") {
        return new Response(blob, {
          status: 200,
          headers: { ...headers, "Content-Length": String(size) },
        });
      }
      const { start, end } = answer;
      return new Response(blob.slice(start, end + 1), {
        status: 206,
        headers: {
          ...headers,
          "Content-Range": `bytes ${start}-${end}/${size}`,
          "Content-Length": String(end - start + 1),
        },
      });
    }),
  });
}
