/**
 * Production bundle size and real-browser startup benchmark for `apps/desktop-tauri`.
 *
 * Usage:
 *   bun tools/parity-harness/bench-desktop-startup.ts
 *   bun tools/parity-harness/bench-desktop-startup.ts --runs=7
 *
 * Builds `apps/desktop-tauri` in production mode into a temp directory, reports exact raw and gzip
 * sizes for every emitted JS/CSS chunk, and measures cold-start parse/evaluate, FCP, and first app
 * paint in Playwright WebKit (substitute for macOS WKWebView) and Chromium over localhost with a
 * minimal `__TAURI_INTERNALS__` stub so the real production bundle renders through `bootstrap()`.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium, webkit, type Browser } from "playwright-core";
import { build } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const desktopDir = join(repoRoot, "apps/desktop-tauri");

type Engine = "webkit" | "chromium";

type ChunkStat = {
  fileName: string;
  kind: "entry" | "async-js" | "css";
  rawBytes: number;
  gzipBytes: number;
  rawKb: number;
  gzipKb: number;
  modules: number;
};

type StartupSample = {
  dclMs: number;
  entryTransferMs: number;
  parseEvalApproxMs: number;
  fcpMs: number | null;
  firstRootChildMs: number;
  firstAppPaintMs: number;
  jsScriptMs: number | null;
  jsHeapMb: number | null;
  errors: string[];
};

type Stat = { median: number; min: number; max: number };

function stat(values: number[]): Stat {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    median: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(2)),
    min: Number(sorted[0]!.toFixed(2)),
    max: Number(sorted[sorted.length - 1]!.toFixed(2)),
  };
}

function parseArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found === undefined ? fallback : found.slice(prefix.length);
}

const RUNS = Number(parseArg("runs", "7"));
const ENGINES = parseArg("engines", "webkit,chromium")
  .split(",")
  .map((s) => s.trim()) as Engine[];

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

async function launchBrowser(engine: Engine): Promise<Browser> {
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

/**
 * Minimal Tauri IPC mock injected before module execution so the real production bundle completes
 * `bootstrap()` (`settings_get`, `auth_session_get`, event listeners) without a Rust backend.
 */
const TAURI_STUB_SCRIPT = `
(() => {
  window.__startupMetrics = { dclMs: null, firstRootChildMs: null, firstAppPaintMs: null, fcpMs: null };
  try {
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === "first-contentful-paint" && window.__startupMetrics.fcpMs === null) {
          window.__startupMetrics.fcpMs = entry.startTime;
        }
      }
    });
    po.observe({ type: "paint", buffered: true });
  } catch {}

  const watchRoot = () => {
    if (window.__startupMetrics.dclMs === null) {
      window.__startupMetrics.dclMs = performance.now();
    }
    const root = document.getElementById("root");
    if (!root) {
      requestAnimationFrame(watchRoot);
      return;
    }
    const done = () => {
      if (window.__startupMetrics.firstRootChildMs !== null) return;
      if (root.childElementCount === 0) return;
      window.__startupMetrics.firstRootChildMs = performance.now();
      requestAnimationFrame(() => {
        window.__startupMetrics.firstAppPaintMs = performance.now();
      });
    };
    const mo = new MutationObserver(done);
    mo.observe(root, { childList: true, subtree: true });
    done();
  };
  document.addEventListener("DOMContentLoaded", watchRoot, { once: true });

  let nextCbId = 1;
  const callbacks = new Map();
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
    transformCallback(fn, once) {
      const id = nextCbId++;
      callbacks.set(id, { fn, once });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    convertFileSrc(path) {
      return path;
    },
    async invoke(cmd, args) {
      if (cmd === "settings_get") return { locale: "en", theme: "dark" };
      if (cmd === "auth_session_get") return { status: "ok", data: null };
      if (cmd === "auth_session_set" || cmd === "auth_session_clear") return { status: "ok", data: null };
      if (cmd === "open_note_peek_pending") return null;
      if (cmd === "recorder_panel_fit") return null;
      if (cmd.startsWith("plugin:event|")) return 1;
      if (cmd.startsWith("plugin:window|")) return null;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener() {},
  };
})();
`;

async function measureUrl(
  browser: Browser,
  engine: Engine,
  url: string,
  runs: number,
): Promise<{
  runs: number;
  dclMs: Stat;
  entryTransferMs: Stat;
  parseEvalApproxMs: Stat;
  fcpMs: Stat | null;
  firstRootChildMs: Stat;
  firstAppPaintMs: Stat;
  jsScriptMs: Stat | null;
  jsHeapMb: Stat | null;
  errorCount: number;
  sampleErrors: string[];
}> {
  const samples: StartupSample[] = [];
  for (let r = 0; r < runs; r += 1) {
    const context = await browser.newContext({ viewport: { width: 1000, height: 720 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const cdp = engine === "chromium" ? await context.newCDPSession(page) : null;
    if (cdp) {
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await cdp.send("Performance.enable");
    }

    await page.addInitScript(TAURI_STUB_SCRIPT);
    await page.goto(url, { waitUntil: "load" });
    await page.waitForFunction(
      () =>
        (window as unknown as { __startupMetrics?: { firstAppPaintMs: number | null } })
          .__startupMetrics?.firstAppPaintMs !== null,
      undefined,
      { timeout: 10_000 },
    );
    await page.waitForTimeout(30);

    const timings = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
      const entryJs = resources.find((entry) => /\/assets\/index-[^/]+\.js$/.test(entry.name));
      const fcpEntry = performance.getEntriesByName("first-contentful-paint")[0];
      const m = (
        window as unknown as {
          __startupMetrics: {
            dclMs: number | null;
            firstRootChildMs: number;
            firstAppPaintMs: number;
            fcpMs: number | null;
          };
        }
      ).__startupMetrics;
      const dclMs =
        nav && nav.domContentLoadedEventStart > 0 ? nav.domContentLoadedEventStart : (m.dclMs ?? 0);
      const entryTransferMs = entryJs ? Math.max(0, entryJs.responseEnd - entryJs.fetchStart) : 0;
      const parseEvalApproxMs =
        dclMs > 0 && entryJs
          ? Math.max(0, dclMs - entryJs.responseEnd)
          : nav && dclMs > 0
            ? Math.max(0, dclMs - nav.responseEnd)
            : 0;
      return {
        dclMs,
        entryTransferMs,
        parseEvalApproxMs,
        fcpMs: m.fcpMs ?? fcpEntry?.startTime ?? null,
        firstRootChildMs: m.firstRootChildMs,
        firstAppPaintMs: m.firstAppPaintMs,
      };
    });

    let jsScriptMs: number | null = null;
    let jsHeapMb: number | null = null;
    if (cdp) {
      const { metrics } = (await cdp.send("Performance.getMetrics")) as {
        metrics: { name: string; value: number }[];
      };
      const map = new Map(metrics.map((m) => [m.name, m.value]));
      jsScriptMs = Number(((map.get("ScriptDuration") ?? 0) * 1000).toFixed(2));
      jsHeapMb = Number(((map.get("JSHeapUsedSize") ?? 0) / (1024 * 1024)).toFixed(2));
    }

    samples.push({ ...timings, jsScriptMs, jsHeapMb, errors });
    await context.close();
  }

  const fcpValues = samples.map((s) => s.fcpMs).filter((v): v is number => v !== null);
  const scriptValues = samples.map((s) => s.jsScriptMs).filter((v): v is number => v !== null);
  const heapValues = samples.map((s) => s.jsHeapMb).filter((v): v is number => v !== null);
  const allErrors = samples.flatMap((s) => s.errors);

  return {
    runs,
    dclMs: stat(samples.map((s) => s.dclMs)),
    entryTransferMs: stat(samples.map((s) => s.entryTransferMs)),
    parseEvalApproxMs: stat(samples.map((s) => s.parseEvalApproxMs)),
    fcpMs: fcpValues.length > 0 ? stat(fcpValues) : null,
    firstRootChildMs: stat(samples.map((s) => s.firstRootChildMs)),
    firstAppPaintMs: stat(samples.map((s) => s.firstAppPaintMs)),
    jsScriptMs: scriptValues.length > 0 ? stat(scriptValues) : null,
    jsHeapMb: heapValues.length > 0 ? stat(heapValues) : null,
    errorCount: allErrors.length,
    sampleErrors: [...new Set(allErrors)].slice(0, 5),
  };
}

const outDir = mkdtempSync(join(tmpdir(), "rumik-bench-desktop-"));
let server: ReturnType<typeof Bun.serve> | undefined;

try {
  process.chdir(desktopDir);
  // Provide non-routable placeholder URLs so `defaultServerProfile` initializes without a `.env`.
  process.env.VITE_CONVEX_URL ||= "https://bench.invalid";
  process.env.VITE_CONVEX_SITE_URL ||= "https://bench-site.invalid";
  process.env.VITE_WEB_URL ||= "https://bench-web.invalid";
  const chunks: ChunkStat[] = [];

  await build({
    root: desktopDir,
    configFile: join(desktopDir, "vite.config.ts"),
    mode: "production",
    logLevel: "error",
    build: { outDir, emptyOutDir: true },
    plugins: [
      {
        name: "collect-chunk-sizes",
        generateBundle(_opts, bundle) {
          for (const [fileName, asset] of Object.entries(bundle)) {
            if (asset.type === "chunk") {
              const rawBytes = Buffer.byteLength(asset.code, "utf8");
              const gzipBytes = gzipSync(asset.code).byteLength;
              chunks.push({
                fileName,
                kind: asset.isEntry ? "entry" : "async-js",
                rawBytes,
                gzipBytes,
                rawKb: Number((rawBytes / 1000).toFixed(2)),
                gzipKb: Number((gzipBytes / 1000).toFixed(2)),
                modules: Object.keys(asset.modules).length,
              });
            } else if (fileName.endsWith(".css")) {
              const buf = Buffer.from(asset.source);
              const rawBytes = buf.byteLength;
              const gzipBytes = gzipSync(buf).byteLength;
              chunks.push({
                fileName,
                kind: "css",
                rawBytes,
                gzipBytes,
                rawKb: Number((rawBytes / 1000).toFixed(2)),
                gzipKb: Number((gzipBytes / 1000).toFixed(2)),
                modules: 0,
              });
            }
          }
        },
      },
    ],
  });

  chunks.sort((a, b) => b.rawBytes - a.rawBytes);
  const entryJs = chunks.filter((c) => c.kind === "entry");
  const asyncJs = chunks.filter((c) => c.kind === "async-js");
  const css = chunks.filter((c) => c.kind === "css");

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
      const file = Bun.file(join(outDir, pathname));
      if (await file.exists()) return new Response(file);
      return new Response("Not found", { status: 404 });
    },
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  const runtime: Record<string, unknown> = {};
  for (const engine of ENGINES) {
    const browser = await launchBrowser(engine);
    try {
      const version = browser.version();
      const main = await measureUrl(browser, engine, `${baseUrl}/`, RUNS);
      const recorder = await measureUrl(
        browser,
        engine,
        `${baseUrl}/?window=recorder&frame=flush`,
        RUNS,
      );
      runtime[engine] = {
        browser: `${engine === "webkit" ? "WebKit" : "Chromium"} ${version}`,
        main,
        recorder,
      };
      console.error(
        `[${engine} ${version}] main: parseEval≈${main.parseEvalApproxMs.median}ms fcp=${main.fcpMs?.median ?? "n/a"}ms appPaint=${main.firstAppPaintMs.median}ms (errs=${main.errorCount}) | recorder: parseEval≈${recorder.parseEvalApproxMs.median}ms appPaint=${recorder.firstAppPaintMs.median}ms`,
      );
    } finally {
      await browser.close();
    }
  }

  console.log(
    JSON.stringify(
      {
        runs: RUNS,
        totals: {
          entryJsRawKb: Number((entryJs.reduce((s, c) => s + c.rawBytes, 0) / 1000).toFixed(2)),
          entryJsGzipKb: Number((entryJs.reduce((s, c) => s + c.gzipBytes, 0) / 1000).toFixed(2)),
          asyncJsRawKb: Number((asyncJs.reduce((s, c) => s + c.rawBytes, 0) / 1000).toFixed(2)),
          asyncJsGzipKb: Number((asyncJs.reduce((s, c) => s + c.gzipBytes, 0) / 1000).toFixed(2)),
          cssRawKb: Number((css.reduce((s, c) => s + c.rawBytes, 0) / 1000).toFixed(2)),
          cssGzipKb: Number((css.reduce((s, c) => s + c.gzipBytes, 0) / 1000).toFixed(2)),
        },
        chunks,
        runtime,
      },
      null,
      2,
    ),
  );
} finally {
  server?.stop(true);
  rmSync(outDir, { recursive: true, force: true });
}
