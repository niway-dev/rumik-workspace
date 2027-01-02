import {
  NONCE_REQUEST_HEADER,
  applySecurityHeaders,
  buildSecurityHeaders,
  createCspNonce,
  type SecurityHeaderEnv,
} from "./headers";
import { areaOf, type ServerTelemetry } from "../telemetry/server";

// Header contracts: docs/features/production-deploy.md.
export function createWebWorker({
  handler,
  env,
  telemetry,
  log = console.error,
}: {
  handler: (request: Request) => Response | Promise<Response>;
  env: SecurityHeaderEnv;
  telemetry?: ServerTelemetry;
  log?: (message: string, error: unknown) => void;
}) {
  return {
    async fetch(
      request: Request,
      _env?: unknown,
      context?: { waitUntil: (work: Promise<unknown>) => void },
    ): Promise<Response> {
      const nonce = createCspNonce();
      const secure = (response: Response) =>
        applySecurityHeaders(
          response,
          buildSecurityHeaders({
            url: request.url,
            host: request.headers.get("host") ?? undefined,
            nonce,
            env,
          }),
        );
      const relayed = await telemetry?.relay(request);
      if (relayed) return secure(relayed);
      const startedAt = Date.now();
      const details = (status: number) => ({
        area: areaOf(new URL(request.url).pathname),
        method: request.method,
        status,
        durationMs: Date.now() - startedAt,
      });
      const headers = new Headers(request.headers);
      headers.set(NONCE_REQUEST_HEADER, nonce);
      let response: Response;
      try {
        response = await handler(new Request(request, { headers }));
        if (response.status >= 500) {
          log("Server error response", details(response.status));
          if (telemetry) context?.waitUntil(telemetry.failure(details(response.status)));
        }
      } catch (error) {
        log("Unhandled web request error", error);
        if (telemetry) context?.waitUntil(telemetry.failure(details(500), error));
        response = new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      return secure(response);
    },
  };
}
