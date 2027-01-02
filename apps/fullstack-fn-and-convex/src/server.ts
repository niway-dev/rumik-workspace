import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";

import { env } from "@/env/server";
import { createWebWorker } from "@/lib/security/worker";
import { createServerTelemetry } from "@/lib/telemetry/server";

// Header contracts: docs/features/production-deploy.md.
const startHandler = createStartHandler(defaultStreamHandler);

export default createWebWorker({
  handler: startHandler,
  telemetry: env.VITE_POSTHOG_KEY
    ? createServerTelemetry({ key: env.VITE_POSTHOG_KEY, host: env.POSTHOG_HOST })
    : undefined,
  env: {
    VITE_CONVEX_URL: env.VITE_CONVEX_URL,
    VITE_CONVEX_SITE_URL: env.VITE_CONVEX_SITE_URL,
  },
});
