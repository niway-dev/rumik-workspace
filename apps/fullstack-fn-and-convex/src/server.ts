import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";

import { env } from "@/env/server";
import { createWebWorker } from "@/lib/security/worker";

// Header contracts: docs/features/production-deploy.md.
const startHandler = createStartHandler(defaultStreamHandler);

export default createWebWorker({
  handler: startHandler,
  env: {
    VITE_CONVEX_URL: env.VITE_CONVEX_URL,
    VITE_CONVEX_SITE_URL: env.VITE_CONVEX_SITE_URL,
  },
});
