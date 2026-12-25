/** What the two browser benchmarks share: arguments, statistics, browser launch and a static server. */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, type Browser } from "playwright-core";

export type Engine = "chromium" | "webkit";

export type Stat = { median: number; min: number; max: number };

export function stat(values: number[]): Stat {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    median: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(2)),
    min: Number(sorted[0]!.toFixed(2)),
    max: Number(sorted[sorted.length - 1]!.toFixed(2)),
  };
}

export function parseArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found === undefined ? fallback : found.slice(prefix.length);
}

export function parseRuns(fallback: string): number {
  const runs = Number(parseArg("runs", fallback));
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a whole number from 1.");
  return runs;
}

/** A comma-separated argument whose every value must be one of `allowed`. */
export function parseChoices<T extends string>(
  name: string,
  fallback: string,
  allowed: readonly T[],
): T[] {
  return parseArg(name, fallback)
    .split(",")
    .map((value) => {
      const choice = allowed.find((option) => option === value.trim());
      if (choice === undefined) {
        throw new Error(`--${name}: "${value}" is not one of ${allowed.join(", ")}.`);
      }
      return choice;
    });
}

function findCachedWebKit(): string | undefined {
  const cacheDir = join(homedir(), "Library", "Caches", "ms-playwright");
  if (!existsSync(cacheDir)) return undefined;
  const dirs = readdirSync(cacheDir)
    .filter((name) => name.startsWith("webkit-"))
    .sort()
    .reverse();
  for (const dir of dirs) {
    const candidate = join(cacheDir, dir, "pw_run.sh");
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export async function launchBrowser(engine: Engine): Promise<Browser> {
  if (engine === "webkit") {
    if (process.env.WEBKIT_BIN) {
      return webkit.launch({ headless: true, executablePath: process.env.WEBKIT_BIN });
    }
    try {
      return await webkit.launch({ headless: true });
    } catch {
      const cached = findCachedWebKit();
      if (cached) return webkit.launch({ headless: true, executablePath: cached });
      throw new Error("No WebKit binary found; set WEBKIT_BIN or install Playwright WebKit.");
    }
  }
  if (process.env.CHROMIUM_BIN) {
    return chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_BIN });
  }
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return chromium.launch({ headless: true, channel: "chrome" });
  }
}

export function serveStatic(dir: string, indexFile: string): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const file = Bun.file(join(dir, pathname === "/" ? indexFile : pathname));
      if (await file.exists()) return new Response(file);
      return new Response("Not found", { status: 404 });
    },
  });
}
