import { join } from "node:path";

/** Three ports in a row. Set E2E_PORT_BASE to run two checkouts at the same time. */
const base = Number(process.env.E2E_PORT_BASE ?? "3310");
if (!Number.isInteger(base)) throw new Error("E2E_PORT_BASE must be a port number.");

export const PORTS = { convex: base, convexSite: base + 1, web: base + 2 } as const;

export const CONVEX_URL = `http://127.0.0.1:${PORTS.convex}`;
export const CONVEX_SITE_URL = `http://127.0.0.1:${PORTS.convexSite}`;
/** `localhost`, not an address: the browser gives it OPFS and Web Locks without https. */
export const WEB_URL = `http://localhost:${PORTS.web}`;

export const E2E_ROOT = join(import.meta.dirname, "..");
export const REPO_ROOT = join(E2E_ROOT, "..", "..");
/** Wiped at every start: the database, the generated keys and the logs of one run. */
export const STACK_DIR = join(E2E_ROOT, ".stack");
export const FUNCTION_LOG = join(STACK_DIR, "convex-functions.log");
