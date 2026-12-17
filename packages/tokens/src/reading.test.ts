import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_READING_FONT,
  DEFAULT_READING_SIZE,
  READING_FONTS,
  READING_SIZES,
} from "./reading";

const css = readFileSync(new URL("../css/reading.css", import.meta.url), "utf8");
const stylex = readFileSync(new URL("../stylex/reading.stylex.ts", import.meta.url), "utf8");

const block = (selector: string): string => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};

const root = block(":root");

describe("reading tokens", () => {
  it("defines every variable the StyleX constants read", () => {
    const used = [...stylex.matchAll(/var\((--reading-[a-z0-9-]+)\)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(5);
    for (const name of used) expect(root, name).toContain(`${name}:`);
  });

  it("keeps body text at weight 400, no tracking and a line height near 1.6", () => {
    expect(root).toContain("--reading-weight: 400;");
    expect(root).toContain("--reading-letter-spacing: 0;");
    expect(root).toMatch(/--reading-line-height: 1\.6;/);
    expect(root).toContain("--reading-measure: 70ch;");
  });

  it("has an H1 to H4 scale that descends", () => {
    const scales = [1, 2, 3, 4].map((n) =>
      Number(new RegExp(`--reading-h${n}-scale: ([0-9.]+);`).exec(root)?.[1]),
    );
    expect(scales.every(Number.isFinite)).toBe(true);
    expect([...scales].sort((a, b) => b - a)).toEqual(scales);
    expect(scales.at(-1)).toBeGreaterThan(1);
  });

  it("changes the size and the font only through the attributes the store writes", () => {
    for (const size of READING_SIZES.filter((s) => s !== DEFAULT_READING_SIZE))
      expect(block(`[data-reading-size="${size}"]`)).toContain("--reading-size:");
    for (const font of READING_FONTS.filter((f) => f !== DEFAULT_READING_FONT))
      expect(block(`[data-reading-font="${font}"]`)).toContain("--reading-font-family:");
  });

  it("orders the sizes small < default < large", () => {
    const px = (text: string) => Number(/--reading-size: (\d+)px/.exec(text)?.[1]);
    expect(px(block('[data-reading-size="small"]'))).toBeLessThan(px(root));
    expect(px(root)).toBeLessThan(px(block('[data-reading-size="large"]')));
  });
});
