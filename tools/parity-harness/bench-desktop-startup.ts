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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import type { Browser } from "playwright-core";
import { build } from "vite";
import {
  launchBrowser,
  parseChoices,
  parseRuns,
  serveStatic,
  stat,
  type Engine,
  type Stat,
} from "./bench-common";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const desktopDir = join(repoRoot, "apps/desktop-tauri");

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

const RUNS = parseRuns("7");
const ENGINES = parseChoices("engines", "webkit,chromium", ["webkit", "chromium"]);

/**
 * Minimal Tauri IPC mock injected before module execution so the real production bundle completes
 * `bootstrap()` without a Rust backend. No stored session: the main window paints the sign-in screen.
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
      if (cmd.startsWith("plugin:event|")) return 1;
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

  server = serveStatic(outDir, "index.html");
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
