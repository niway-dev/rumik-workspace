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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright-core";
import { build } from "vite";
import {
  launchBrowser,
  parseArg,
  parseChoices,
  parseRuns,
  serveStatic,
  stat,
  type Engine,
} from "./bench-common";

const here = dirname(fileURLToPath(import.meta.url));
process.chdir(here);

const ALL_SURFACES = ["list", "list-cv", "board", "board-cv", "inbox"] as const;
type Surface = (typeof ALL_SURFACES)[number];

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
  expandDonePaintMs: number | null;
  expandDoneNodes: number | null;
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

const RUNS = parseRuns("5");
const ENGINE = parseChoices("engine", "chromium", ["chromium", "webkit"])[0]!;
const COUNTS = parseArg("counts", "500,2000,5000")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);
const SURFACES = parseChoices("surfaces", ALL_SURFACES.join(","), ALL_SURFACES);

const outDir = mkdtempSync(join(tmpdir(), "rumik-bench-lists-"));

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
      if (!srcBox || !dstBox) throw new Error(`${surface} n=${count}: no card to drag.`);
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

    const expandDone =
      surface === "inbox" ? null : await page.evaluate(() => window.__bench!.expandDone());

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
      expandDonePaintMs: expandDone?.paintMs ?? null,
      expandDoneNodes: expandDone?.domNodes ?? null,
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
    updateFullSyncMs: stat(results.map((r) => r.updateFullSyncMs)),
    updateFullPaintMs: stat(results.map((r) => r.updateFullPaintMs)),
    updateBuildBoardMs: stat(results.map((r) => r.updateBuildBoardMs)),
    updateStableSyncMs: stat(results.map((r) => r.updateStableSyncMs)),
    updateStablePaintMs: stat(results.map((r) => r.updateStablePaintMs)),
    ...(surface === "inbox"
      ? {}
      : {
          expandDoneNodes: results[0]!.expandDoneNodes,
          expandDonePaintMs: stat(results.map((r) => r.expandDonePaintMs!)),
        }),
    scrolledPx: stat(results.map((r) => r.scrolledPx)),
    scrollMedianMs: stat(results.map((r) => r.scrollMedianMs)),
    scrollP95Ms: stat(results.map((r) => r.scrollP95Ms)),
    scrollMaxMs: stat(results.map((r) => r.scrollMaxMs)),
    scrollOver20: stat(results.map((r) => r.scrollOver20)),
    scrollOver50: stat(results.map((r) => r.scrollOver50)),
    ...(surface === "board" || surface === "board-cv"
      ? {
          dragMedianFrameMs: stat(results.map((r) => r.dragMedianFrameMs!)),
          dragMaxFrameMs: stat(results.map((r) => r.dragMaxFrameMs!)),
          dragOver20: stat(results.map((r) => r.dragOver20!)),
          dragOver50: stat(results.map((r) => r.dragOver50!)),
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

  server = serveStatic(outDir, "bench-lists.html");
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
          (summary.dragMaxFrameMs && summary.dragOver50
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
