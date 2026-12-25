/**
 * Real-browser production benchmark for IssueList, IssueBoard, content-visibility: auto, and InboxView.
 *
 * Usage:
 *   bun tools/parity-harness/bench-lists.ts
 *   bun tools/parity-harness/bench-lists.ts --runs=5 --counts=500,2000,5000 --engine=chromium
 *   bun tools/parity-harness/bench-lists.ts --runs=5 --counts=500,2000,5000 --engine=webkit
 *
 * Builds `bench-lists.html` with Vite in production mode into a temp directory, serves it over
 * localhost, and drives a real browser engine via Playwright (5 fresh-page runs per scenario by
 * default) to measure mount, single-issue update (both full `buildBoard` and stable-ref), Done
 * expansion, scroll frame times (fast fling of 600px/frame), DOM node counts, JS heap memory
 * (Chromium CDP), and board pointer drag.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser } from "playwright-core";
import { build } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
process.chdir(here);

type Surface = "list" | "board" | "list-cv" | "board-cv" | "inbox";
type Engine = "chromium" | "webkit";

type RunResult = {
  mountSyncMs: number;
  mountPaintMs: number;
  layoutMs: number | null;
  recalcStyleMs: number | null;
  domNodes: number;
  jsHeapMb: number | null;
  updateFullSyncMs: number;
  updateFullPaintMs: number;
  updateBuildBoardMs: number;
  updateStableSyncMs: number;
  updateStablePaintMs: number;
  expandDonePaintMs: number;
  expandDoneNodes: number;
  scrollMedianMs: number;
  scrollP95Ms: number;
  scrollMaxMs: number;
  scrollOver20: number;
  scrollOver50: number;
  scrolledPx: number;
  dragMaxFrameMs?: number;
  dragMedianFrameMs?: number;
  dragOver20?: number;
  dragOver50?: number;
  dragPointerMoves?: number;
  dragMovesCommitted?: number;
  dragLastMoveStatusId?: string | null;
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

const RUNS = Number(parseArg("runs", "5"));
const ENGINE = parseArg("engine", "chromium") as Engine;
const COUNTS = parseArg("counts", "500,2000,5000")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);
const SURFACES = parseArg("surfaces", "list,list-cv,board,board-cv,inbox")
  .split(",")
  .map((s) => s.trim()) as Surface[];

const outDir = mkdtempSync(join(tmpdir(), "rumik-bench-lists-"));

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

async function getMetricMap(cdp: { send(method: string): Promise<unknown> }) {
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  return new Map(metrics.map((m) => [m.name, m.value]));
}

async function runScenario(
  browser: Browser,
  engine: Engine,
  baseUrl: string,
  surface: Surface,
  count: number,
  runs: number,
) {
  const results: RunResult[] = [];
  for (let r = 0; r < runs; r += 1) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 866 } });
    const page = await context.newPage();
    const cdp = engine === "chromium" ? await context.newCDPSession(page) : null;
    if (cdp) {
      await cdp.send("Performance.enable");
      await cdp.send("HeapProfiler.enable");
    }

    await page.goto(`${baseUrl}/bench-lists.html?surface=${surface}&count=${count}`, {
      waitUntil: "load",
    });
    await page.waitForFunction(() => window.__benchReady === true);

    const beforeMetrics = cdp ? await getMetricMap(cdp) : null;
    const mount = await page.evaluate(() => window.__bench!.mount());
    const afterMetrics = cdp ? await getMetricMap(cdp) : null;
    let jsHeapMb: number | null = null;
    if (cdp) {
      await cdp.send("HeapProfiler.collectGarbage");
      const postGc = await getMetricMap(cdp);
      jsHeapMb = Number(((postGc.get("JSHeapUsedSize") ?? 0) / (1024 * 1024)).toFixed(2));
    }

    const layoutMs =
      beforeMetrics && afterMetrics
        ? Number(
            (
              ((afterMetrics.get("LayoutDuration") ?? 0) -
                (beforeMetrics.get("LayoutDuration") ?? 0)) *
              1000
            ).toFixed(2),
          )
        : null;
    const recalcStyleMs =
      beforeMetrics && afterMetrics
        ? Number(
            (
              ((afterMetrics.get("RecalcStyleDuration") ?? 0) -
                (beforeMetrics.get("RecalcStyleDuration") ?? 0)) *
              1000
            ).toFixed(2),
          )
        : null;

    const updFull = await page.evaluate(() => window.__bench!.updateFullBuildBoard());
    const updStable = await page.evaluate(() => window.__bench!.updateStableRef());
    const scroll = await page.evaluate(() => window.__bench!.scroll(60, 600));

    let dragResult:
      | {
          maxFrameMs: number;
          medianFrameMs: number;
          over20ms: number;
          over50ms: number;
          pointerMoves: number;
          movesCommitted: number;
          lastMoveStatusId: string | null;
        }
      | undefined;

    if (surface === "board" || surface === "board-cv") {
      await page.evaluate(() => {
        const scroller = document.getElementById("bench-scroll");
        if (scroller) scroller.scrollTop = 0;
      });
      await page.waitForTimeout(30);
      const sourceCard = page.locator('[data-board-column="s-backlog"] [data-board-card]').first();
      const targetColumn = page.locator('[data-board-column="s-todo"]');
      const srcBox = await sourceCard.boundingBox();
      const dstBox = await targetColumn.boundingBox();
      if (srcBox && dstBox) {
        const startX = srcBox.x + srcBox.width / 2;
        const startY = srcBox.y + srcBox.height / 2;
        const endX = dstBox.x + dstBox.width / 2;
        const endY = Math.min(760, Math.max(200, dstBox.y + 420));
        await page.mouse.move(startX, startY);
        await page.evaluate(() => window.__bench!.startDragProbe());
        await page.mouse.down();
        await page.mouse.move(startX + 10, startY + 10, { steps: 3 });
        await page.mouse.move(endX, endY, { steps: 30 });
        await page.mouse.up();
        await page.waitForTimeout(50);
        dragResult = await page.evaluate(() => window.__bench!.stopDragProbe());
      }
    }

    const expandDone =
      surface === "inbox"
        ? { syncMs: 0, paintMs: 0, domNodes: mount.domNodes }
        : await page.evaluate(() => window.__bench!.expandDone());

    results.push({
      mountSyncMs: mount.mountSyncMs,
      mountPaintMs: mount.mountPaintMs,
      layoutMs,
      recalcStyleMs,
      domNodes: mount.domNodes,
      jsHeapMb,
      updateFullSyncMs: updFull.syncMs,
      updateFullPaintMs: updFull.paintMs,
      updateBuildBoardMs: updFull.buildBoardMs,
      updateStableSyncMs: updStable.syncMs,
      updateStablePaintMs: updStable.paintMs,
      expandDonePaintMs: expandDone.paintMs,
      expandDoneNodes: expandDone.domNodes,
      scrollMedianMs: scroll.medianMs,
      scrollP95Ms: scroll.p95Ms,
      scrollMaxMs: scroll.maxMs,
      scrollOver20: scroll.over20ms,
      scrollOver50: scroll.over50ms,
      scrolledPx: scroll.scrolledPx,
      ...(dragResult
        ? {
            dragMaxFrameMs: dragResult.maxFrameMs,
            dragMedianFrameMs: dragResult.medianFrameMs,
            dragOver20: dragResult.over20ms,
            dragOver50: dragResult.over50ms,
            dragPointerMoves: dragResult.pointerMoves,
            dragMovesCommitted: dragResult.movesCommitted,
            dragLastMoveStatusId: dragResult.lastMoveStatusId,
          }
        : {}),
    });

    await context.close();
  }

  return {
    surface,
    count,
    runs,
    mountSyncMs: stat(results.map((r) => r.mountSyncMs)),
    mountPaintMs: stat(results.map((r) => r.mountPaintMs)),
    ...(results[0]!.layoutMs !== null
      ? {
          layoutMs: stat(results.map((r) => r.layoutMs!)),
          recalcStyleMs: stat(results.map((r) => r.recalcStyleMs!)),
          jsHeapMb: stat(results.map((r) => r.jsHeapMb!)),
        }
      : {}),
    domNodes: results[0]!.domNodes,
    expandDoneNodes: results[0]!.expandDoneNodes,
    updateFullSyncMs: stat(results.map((r) => r.updateFullSyncMs)),
    updateFullPaintMs: stat(results.map((r) => r.updateFullPaintMs)),
    updateBuildBoardMs: stat(results.map((r) => r.updateBuildBoardMs)),
    updateStableSyncMs: stat(results.map((r) => r.updateStableSyncMs)),
    updateStablePaintMs: stat(results.map((r) => r.updateStablePaintMs)),
    expandDonePaintMs: stat(results.map((r) => r.expandDonePaintMs)),
    scrollMedianMs: stat(results.map((r) => r.scrollMedianMs)),
    scrollP95Ms: stat(results.map((r) => r.scrollP95Ms)),
    scrollMaxMs: stat(results.map((r) => r.scrollMaxMs)),
    scrollOver20: stat(results.map((r) => r.scrollOver20)),
    scrollOver50: stat(results.map((r) => r.scrollOver50)),
    ...(surface === "board" || surface === "board-cv"
      ? {
          dragMedianFrameMs: stat(results.map((r) => r.dragMedianFrameMs ?? 0)),
          dragMaxFrameMs: stat(results.map((r) => r.dragMaxFrameMs ?? 0)),
          dragOver20: stat(results.map((r) => r.dragOver20 ?? 0)),
          dragOver50: stat(results.map((r) => r.dragOver50 ?? 0)),
          dragMovesCommitted: results.map((r) => r.dragMovesCommitted ?? 0),
          dragLastMoveStatusIds: results.map((r) => r.dragLastMoveStatusId ?? null),
        }
      : {}),
  };
}

let browser: Browser | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;

try {
  await build({
    root: here,
    configFile: join(here, "vite.config.ts"),
    mode: "production",
    logLevel: "error",
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: join(here, "bench-lists.html"),
      },
    },
  });

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname === "/" ? "/bench-lists.html" : url.pathname;
      const file = Bun.file(join(outDir, pathname));
      if (await file.exists()) return new Response(file);
      return new Response("Not found", { status: 404 });
    },
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  browser = await launchBrowser(ENGINE);
  const browserVersion = browser.version();
  const output: unknown[] = [];

  for (const surface of SURFACES) {
    const counts = surface === "inbox" ? COUNTS.filter((c) => c <= 2000) : COUNTS;
    for (const count of counts) {
      const summary = await runScenario(browser, ENGINE, baseUrl, surface, count, RUNS);
      output.push(summary);
      console.error(
        `[${ENGINE}] ${surface} n=${count}: mountSync=${summary.mountSyncMs.median}ms mountPaint=${summary.mountPaintMs.median}ms dom=${summary.domNodes} updFullSync=${summary.updateFullSyncMs.median}ms updStableSync=${summary.updateStableSyncMs.median}ms scrollMax=${summary.scrollMaxMs.median}ms(>20=${summary.scrollOver20.median},>50=${summary.scrollOver50.median})` +
          ("dragMaxFrameMs" in summary
            ? ` dragMax=${summary.dragMaxFrameMs.median}ms(>50=${summary.dragOver50.median}) moves=${JSON.stringify(summary.dragMovesCommitted)}`
            : ""),
      );
    }
  }

  console.log(
    JSON.stringify(
      {
        engine: ENGINE,
        browser: `${ENGINE === "webkit" ? "WebKit" : "Chromium"} ${browserVersion}`,
        viewport: "1400x866",
        runs: RUNS,
        results: output,
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  server?.stop(true);
  rmSync(outDir, { recursive: true, force: true });
}
