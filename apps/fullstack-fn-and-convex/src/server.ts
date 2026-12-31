import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";

import { env } from "@/env/server";
import {
  NONCE_REQUEST_HEADER,
  applySecurityHeaders,
  buildSecurityHeaders,
  createCspNonce,
} from "@/lib/security/headers";

// Header contracts: docs/features/production-deploy.md.
const startHandler = createStartHandler(defaultStreamHandler);

export default {
  async fetch(request: Request): Promise<Response> {
    const nonce = createCspNonce();
    const headers = new Headers(request.headers);
    headers.set(NONCE_REQUEST_HEADER, nonce);
    const response = await startHandler(new Request(request, { headers }));
    return applySecurityHeaders(
      response,
      buildSecurityHeaders({
        url: request.url,
        host: request.headers.get("host") ?? undefined,
        nonce,
        env: {
          VITE_CONVEX_URL: env.VITE_CONVEX_URL,
          VITE_CONVEX_SITE_URL: env.VITE_CONVEX_SITE_URL,
        },
      }),
    );
  },
};
