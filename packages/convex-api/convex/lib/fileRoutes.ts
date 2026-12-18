import type { HttpRouter } from "convex/server";
import { isLogicalId } from "@rumik/domain/scope";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import { FILE_PATH_PREFIX, readSigningSecret, verifyAttachmentSignature } from "./attachmentFiles";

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

/**
 * `GET /files/v1/<attachmentId>?exp=<ms>&sig=<signature>`: streams the stored bytes for a valid,
 * unexpired signature. The stored type (detected from the bytes at upload) is sent with `nosniff`
 * and `Content-Security-Policy: sandbox`, so a file is never rendered as a page. The cache lifetime
 * ends at `exp`, so a browser never keeps the bytes past the URL.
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
      return new Response(blob, {
        status: 200,
        headers: {
          "Content-Type": file.contentType,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
          "Cross-Origin-Resource-Policy": "cross-origin",
          "Cache-Control": `private, max-age=${Math.max(0, Math.floor((exp - now) / 1000))}`,
        },
      });
    }),
  });
}
