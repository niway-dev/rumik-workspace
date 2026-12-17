import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CachedContext, ContextStore } from "@rumik/agent-sdk";
import { cacheDir, type Credentials } from "./config";
import type { Runtime } from "./runtime";

/**
 * The SDK's short-lived name cache, kept in a file so the next `rumik` process reuses it. One file
 * per URL and key (named by a hash of both, never the key itself), so two profiles never share names.
 */
export function fileContextStore(
  rt: Runtime,
  creds: Pick<Credentials, "url" | "apiKey">,
): ContextStore {
  const digest = createHash("sha256")
    .update(`${creds.url}\n${creds.apiKey}`)
    .digest("hex")
    .slice(0, 16);
  const path = join(cacheDir(rt), `context-${digest}.json`);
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
        writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
        chmodSync(path, 0o600);
      } catch {
        // A cache that cannot be written only costs one more request.
      }
    },
    clear() {
      rmSync(path, { force: true });
    },
  };
}
