/**
 * What jsdom cannot judge, measured in a real browser: text contrast of the drawn screens (axe's
 * `color-contrast`) and whether each control changes when the Tab key focuses it.
 *   bun run a11y   (from tools/parity-harness; `bun a11y.ts board docs` runs only those routes)
 * Not part of `verify`: CI has no Chromium. The token values are checked there instead
 * (`packages/tokens/src/contrast.test.ts`). Browser: as in `shoot.ts`.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { createServer } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const ROUTES = [
  "board",
  "list",
  "calendar",
  "filters",
  "reading-peek",
  "reading-doc",
  "docs",
  "controls",
  "gallery-home-screen",
  "gallery-home-screen-busy",
  "gallery-home-screen-empty",
  "gallery-home-screen-new",
];
const THEMES = ["dark", "paper"];
const MAX_TABS = 60;

const only = process.argv.slice(2);
const server = await createServer({
  root: here,
  configFile: join(here, "vite.config.ts"),
  logLevel: "error",
  server: { port: 5199, strictPort: false, host: "127.0.0.1" },
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5199/";

async function contrast(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: axePath });
  return page.evaluate(async () => {
    const { axe } = window as unknown as { axe: typeof import("axe-core") };
    const { violations } = await axe.run(document, { runOnly: ["color-contrast"] });
    return violations.flatMap((violation) =>
      violation.nodes.map((node) => `contrast: ${node.any[0]?.message ?? ""}\n    ${node.html}`),
    );
  });
}

/** Tabs through the screen; a control whose drawing is the same with and without focus is listed. */
async function focusRings(page: Page): Promise<{ missing: string[]; reached: number }> {
  await page.evaluate(() => {
    // Without this a border that fades in reads as unchanged.
    const still = document.createElement("style");
    still.textContent = "*, *::before, *::after { transition: none !important }";
    document.head.append(still);
    const look = (element: Element) => {
      const style = getComputedStyle(element);
      const outline =
        style.outlineStyle === "none" || style.outlineWidth === "0px"
          ? "none"
          : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
      return [outline, style.boxShadow, style.borderColor, style.backgroundColor].join("|");
    };
    // The ring may be drawn by a wrapper (`:focus-within`).
    const looks = (element: Element) =>
      [element, element.parentElement, element.parentElement?.parentElement]
        .filter((el) => el != null)
        .map(look)
        .join("\n");
    Object.assign(window, { looks, seen: new Set<Element>() });
  });
  const missing: string[] = [];
  for (let step = 0; step < MAX_TABS; step += 1) {
    await page.keyboard.press("Tab");
    const result = await page.evaluate(() => {
      const { looks, seen } = window as unknown as {
        looks(el: Element): string;
        seen: Set<Element>;
      };
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return null;
      if (seen.has(element)) return "again";
      seen.add(element);
      // A text editor or field shows its caret.
      if (element.isContentEditable) return null;
      const focused = looks(element);
      element.blur();
      const blurred = looks(element);
      element.focus({ focusVisible: true } as FocusOptions);
      return focused === blurred
        ? `no visible focus: ${element.outerHTML.slice(0, 160).replace(/\s+/g, " ")}`
        : null;
    });
    if (result === "again") break;
    if (result !== null) missing.push(result);
  }
  const reached = await page.evaluate(
    () => (window as unknown as { seen: Set<Element> }).seen.size,
  );
  return { missing, reached };
}

let browser: Browser | undefined;
let failed = false;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {}),
  });
  const routes = ROUTES.filter((name) => only.length === 0 || only.includes(name));
  const screens = routes.flatMap((route) => THEMES.map((theme) => ({ route, theme })));
  for (const { route, theme } of screens) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 866 } });
    await page.goto(`${base}?view=${route}&theme=${theme}`, { waitUntil: "networkidle" });
    if (route === "filters") {
      await page.click('button[aria-label="Filter"]');
      await page.waitForSelector('[aria-label="Filter fields"]');
      await page.waitForTimeout(300);
    }
    const low = await contrast(page);
    const { missing, reached } = await focusRings(page);
    const problems = [...low, ...missing];
    const verdict = problems.length === 0 ? "ok" : `${problems.length} problem(s)`;
    console.log(`${route} (${theme}): ${verdict}, ${reached} controls reached with Tab`);
    for (const problem of problems) console.log(`  - ${problem}`);
    failed ||= problems.length > 0;
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
