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
      if (new URL(request.url).pathname !== INGEST_PATH) return text(404, "not found");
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
