import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { CachedContext, ContextStore } from "@rumik/agent-sdk";
import { cacheDir, type Credentials } from "./config";
import { writePrivateFile } from "./private";
import type { Runtime } from "./runtime";

/** One cache file per URL and key, named by a hash of both, never the key itself. */
export function cachePath(
  rt: Runtime,
  creds: Pick<Credentials, "url" | "apiKey">,
  prefix: "context" | "identity",
): string {
  const digest = createHash("sha256")
    .update(`${creds.url}\n${creds.apiKey}`)
    .digest("hex")
    .slice(0, 16);
  return join(cacheDir(rt), `${prefix}-${digest}.json`);
}

/** The SDK's short-lived name cache, kept in a file so the next `rumik` process reuses it. */
export function fileContextStore(
  rt: Runtime,
  creds: Pick<Credentials, "url" | "apiKey">,
): ContextStore {
  const path = cachePath(rt, creds, "context");
  return {
    get() {
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<CachedContext>;
        if (typeof parsed.fetchedAt !== "number" || typeof parsed.whoami !== "object") return null;
        return parsed as CachedContext;
      } catch {
        return null;
      }
    },
    set(value) {
      try {
        mkdirSync(cacheDir(rt), { recursive: true, mode: 0o700 });
        writePrivateFile(path, JSON.stringify(value));
      } catch {
        // A cache that cannot be written only costs one more request.
      }
    },
    clear() {
      rmSync(path, { force: true });
    },
  };
}
