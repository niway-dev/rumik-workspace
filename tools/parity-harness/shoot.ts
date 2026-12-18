/**
 * Renders the three harness routes at 1400x866 and writes shots/{board,list,filters}.png.
 * Starts its own Vite server on a free port and stops it before exit, so one command does it:
 *   bun run shoot   (from tools/parity-harness)
 * Browser: Playwright's own Chromium (`npx playwright install chromium`), or the binary named by
 * the optional CHROMIUM_BIN environment variable.
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright-core";
import { createServer } from "vite";

const here = dirname(fileURLToPath(import.meta.url));

const routes = [
  { name: "board", query: "?view=board", open: false },
  { name: "list", query: "?view=list", open: false },
  { name: "filters", query: "?view=filters", open: true },
  { name: "reading-peek", query: "?view=reading-peek", open: false },
  { name: "reading-doc", query: "?view=reading-doc", open: false },
  { name: "docs", query: "?view=docs", open: false },
  { name: "docs-desktop", query: "?view=docs-desktop", open: false },
] as const;

// `bun shoot.ts reading-peek` shoots only the named routes; `SHOTS_DIR` changes where they go
// (for a before and after pair).
const only = process.argv.slice(2);
const outDir = process.env.SHOTS_DIR ?? join(here, "shots");

const server = await createServer({
  root: here,
  configFile: join(here, "vite.config.ts"),
  logLevel: "error",
  server: { port: 5199, strictPort: false, host: "127.0.0.1" },
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5199/";

let browser: Browser | undefined;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {}),
  });
  for (const route of routes.filter((r) =>
    only.length === 0
      ? !r.name.startsWith("reading") && !r.name.startsWith("docs")
      : only.includes(r.name),
  )) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 866 } });
    // READING="large,serif" shoots with that reading size and font, as the settings screen stores them.
    if (process.env.READING) {
      const [size, font] = process.env.READING.split(",");
      await page.addInitScript(
        ([key, value]) => localStorage.setItem(key!, value!),
        ["rumik.reading", JSON.stringify({ size, font })],
      );
    }
    await page.goto(`${base}${route.query}`, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    if (route.name.startsWith("docs")) {
      // A caret in the second section: the inspector's Outline marks that section as current.
      await page.click("text=A write is first applied to the local SQLite replica");
      await page.waitForSelector('[aria-label="Outline"] [aria-current="location"]');
    }
    if (route.open) {
      await page.click('button[aria-label="Filter"]');
      await page.waitForSelector('[aria-label="Filter fields"]');
    }
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(outDir, `${route.name}.png`) });
    console.log(`wrote ${join(outDir, `${route.name}.png`)}`);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
