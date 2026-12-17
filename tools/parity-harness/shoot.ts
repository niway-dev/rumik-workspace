/**
 * Renders the three harness routes at 1400x866 and writes shots/{board,list,filters}.png.
 * Starts its own Vite server on a free port and stops it before exit, so one command does it:
 *   bun run shoot   (from tools/parity-harness)
 * Browser: the Chromium that Playwright already cached (chromium-1259) is used directly.
 */
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const chromiumBin = join(homedir(), ".cache/ms-playwright/chromium-1259/chrome-linux64/chrome");

const routes = [
  { name: "board", query: "?view=board", open: false },
  { name: "list", query: "?view=list", open: false },
  { name: "filters", query: "?view=filters", open: true },
] as const;

const server = await createServer({
  root: here,
  configFile: join(here, "vite.config.ts"),
  logLevel: "error",
  server: { port: 5199, strictPort: false, host: "127.0.0.1" },
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5199/";

const browser = await chromium.launch({ executablePath: chromiumBin, headless: true });
try {
  for (const route of routes) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 866 } });
    await page.goto(`${base}${route.query}`, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    if (route.open) {
      await page.click('button[aria-label="Filter"]');
      await page.waitForSelector('[aria-label="Filter fields"]');
    }
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(here, "shots", `${route.name}.png`) });
    console.log(`wrote shots/${route.name}.png`);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
