import { handleApi } from "./api";
import { parseApiTokens } from "./auth";
import { flushPending } from "./cron";
import { INGEST_PATH } from "./constants";
import { handleIngest } from "./ingest";
import { parseSecrets } from "./secrets";

export interface Bindings {
  METERING_DB: D1Database;
  METERING_ARCHIVE: R2Bucket;
}

export type WorkerOptions = {
  /** Returns the raw `METERING_LOG_STREAM_SECRETS` value. Read per request, never at import time. */
  readSecrets: () => string;
  /** Returns the two bearer tokens of the `/v1` API. Read per request, never at import time. */
  readApiTokens: () => { operator: string; usageRead: string };
  now?: () => number;
};

const text = (status: number, body: string, headers?: HeadersInit) =>
  new Response(body, { status, headers });

export type MeteringWorker = {
  fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response>;
  scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext): Promise<void>;
};

/** The Worker, with its only external input (the secrets) injected so tests need no Varlock. */
export function createWorker(options: WorkerOptions): MeteringWorker {
  return {
    async fetch(request, env, ctx) {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith("/v1/")) {
        let tokens;
        try {
          tokens = parseApiTokens(options.readApiTokens());
        } catch (error) {
          console.error(
            "metering: invalid configuration",
            error instanceof Error ? error.message : "",
          );
          return text(500, "misconfigured");
        }
        return handleApi(request, {
          db: env.METERING_DB,
          tokens,
          now: options.now?.() ?? Date.now(),
        });
      }
      if (pathname !== INGEST_PATH) return text(404, "not found");
      if (request.method !== "POST") return text(405, "method not allowed", { allow: "POST" });

      let secrets: Record<string, string>;
      try {
        secrets = parseSecrets(options.readSecrets());
      } catch (error) {
        // The message names the variable and never its value.
        console.error(
          "metering: invalid configuration",
          error instanceof Error ? error.message : "",
        );
        return text(500, "misconfigured");
      }
      return handleIngest(
        request,
        {
          db: env.METERING_DB,
          archive: env.METERING_ARCHIVE,
          secrets,
          ...(options.now === undefined ? {} : { now: options.now }),
        },
        ctx,
      );
    },

    async scheduled(_controller, env) {
      await flushPending(env.METERING_DB, options.now?.() ?? Date.now());
    },
  };
}
