/**
 * Before and after captures of every harness route in obsidian and paper:
 *   SHOTS_DIR=/path PREFIX=before- bun shoot-gallery.ts [route...]
 * Writes {PREFIX}{route}-{theme}.png. Page errors are printed, so a screen that fails to render
 * is not mistaken for a capture.
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const here = dirname(fileURLToPath(import.meta.url));

const ROUTES = [
  "board",
  "list",
  "calendar",
  "filters",
  "new-issue",
  "reading-peek",
  "reading-doc",
  "docs",
  "docs-desktop",
  "controls",
  "settings",
  "gallery-parts",
  "gallery-home",
  "gallery-home-screen",
  "gallery-home-screen-busy",
  "gallery-home-screen-empty",
  "gallery-home-screen-new",
  "gallery-inbox",
  "gallery-auth",
  "gallery-members",
  "gallery-docs-landing",
  "gallery-docs-empty",
  "gallery-import",
  "gallery-choice",
  "gallery-handoff",
  "gallery-discuss-note",
  "gallery-close-sprint",
  "gallery-notes",
  "gallery-onboarding",
  "gallery-onboarding&step=teams",
  "gallery-onboarding&step=invite",
  "gallery-onboarding&step=work",
  "gallery-onboarding&step=drafts",
  "gallery-onboarding&step=agents",
  "gallery-onboarding&step=docs",
  "gallery-onboarding&step=github",
  "gallery-onboarding&step=keys",
  "gallery-onboarding&step=done",
  "gallery-code-block",
];

const only = process.argv.slice(2);
const outDir = process.env.SHOTS_DIR ?? join(here, "shots");
const prefix = process.env.PREFIX ?? "";

const server = await createServer({
  root: here,
  configFile: join(here, "vite.config.ts"),
  logLevel: "error",
  server: { port: 5199, strictPort: false, host: "127.0.0.1" },
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5199/";

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {}),
});
let failed = 0;
try {
  for (const route of ROUTES.filter((r) => only.length === 0 || only.includes(r))) {
    for (const theme of ["obsidian", "paper"]) {
      const page = await browser.newPage({
        viewport: { width: 1400, height: 866 },
        reducedMotion: "reduce",
      });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      // One clock for both runs, so relative times do not differ between before and after.
      await page.clock.setFixedTime(new Date("2026-12-18T12:00:00Z"));
      await page.goto(`${base}?view=${route}${theme === "paper" ? "&theme=paper" : ""}`, {
        waitUntil: "networkidle",
      });
      await page.evaluate(() => document.fonts.ready);
      if (route === "filters") {
        await page.click('button[aria-label="Filter"]');
        await page.waitForSelector('[aria-label="Filter fields"]');
      }
      await page.waitForTimeout(300);
      const name = `${prefix}${route.replace("gallery-onboarding&step=", "gallery-onboarding-")}-${theme}.png`;
      await page.screenshot({ path: join(outDir, name), fullPage: true });
      if (errors.length > 0) {
        failed += 1;
        console.log(`ERROR ${name}: ${errors.join(" | ")}`);
      } else console.log(`wrote ${name}`);
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed > 0 ? 1 : 0);
