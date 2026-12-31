import {
  NONCE_REQUEST_HEADER,
  applySecurityHeaders,
  buildSecurityHeaders,
  createCspNonce,
  type SecurityHeaderEnv,
} from "./headers";

// Header contracts: docs/features/production-deploy.md.
export function createWebWorker({
  handler,
  env,
  log = console.error,
}: {
  handler: (request: Request) => Response | Promise<Response>;
  env: SecurityHeaderEnv;
  log?: (message: string, error: unknown) => void;
}) {
  return {
    async fetch(request: Request): Promise<Response> {
      const nonce = createCspNonce();
      const headers = new Headers(request.headers);
      headers.set(NONCE_REQUEST_HEADER, nonce);
      let response: Response;
      try {
        response = await handler(new Request(request, { headers }));
      } catch (error) {
        log("Unhandled web request error", error);
        response = new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      return applySecurityHeaders(
        response,
        buildSecurityHeaders({
          url: request.url,
          host: request.headers.get("host") ?? undefined,
          nonce,
          env,
        }),
      );
    },
  };
}
