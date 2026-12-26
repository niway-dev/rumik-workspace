import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "@babel/core";
import { render } from "@testing-library/react";
import { layers } from "@rumik/tokens/layers.stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { describe, expect, it } from "vitest";
import { overlayMotion } from "../ui/motion";
import { Sheet, SheetContent, SheetTitle } from "../ui/sheet";

const require = createRequire(import.meta.url);
const { stylexOptions } = require("../../../stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};
const fileOf = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/** Every CSS rule StyleX compiles out of a source file, as one string each. */
function rulesOf(file: string): string[] {
  const result = transformSync(readFileSync(file, "utf8"), {
    filename: file,
    babelrc: false,
    configFile: false,
    presets: [
      ["@babel/preset-typescript", { isTSX: true, allExtensions: true }],
      ["@babel/preset-react", { runtime: "automatic" }],
    ],
    plugins: [["@stylexjs/babel-plugin", stylexOptions]],
  });
  const rules = (result?.metadata as { stylex?: [string, { ltr: string }, number][] } | undefined)
    ?.stylex;
  return (rules ?? []).map(([, css]) => css.ltr);
}

describe("overlay motion styles", () => {
  // StyleX leaves `defineConsts` as `var(--hash)` at the Babel stage (PostCSS
  // inlines them), so the reduced-motion media key shows up as a leading
  // `var(--hash){...}` wrapper and the durations as `var(--hash)` values. The
  // values themselves are pinned in `@rumik/tokens` (motion.test.ts).
  const rules = rulesOf(fileOf("../ui/motion.tsx"));
  const reduced = rules.filter((css) => /^var\(--[\w-]+\)\{/.test(css));
  const normal = rules.filter((css) => !/^var\(--[\w-]+\)\{/.test(css));

  it("compiles a reduced-motion rule for every moving part", () => {
    expect(reduced.length).toBeGreaterThanOrEqual(6);
  });

  it("limits reduced motion to opacity-only properties", () => {
    const allowed = /^(transition-duration|animation-duration|animation-name|transform):/;
    for (const css of reduced) {
      const body = css.replace(/^var\(--[\w-]+\)\{\.[\w.]+\{/, "").replace(/\}\}$/, "");
      expect(body, css).toMatch(allowed);
      if (body.startsWith("transform:")) {
        expect(body, css).toMatch(/^transform:(none|translate\(-50%,-50%\))$/);
      }
    }
  });

  it("uses only the two reduced durations, both from the tokens", () => {
    const durations = new Set(
      reduced.flatMap((css) => [...css.matchAll(/duration:(var\(--[\w-]+\))/g)].map((m) => m[1])),
    );
    expect(durations.size).toBeGreaterThan(0);
    expect(durations.size).toBeLessThanOrEqual(2);
  });

  it("swaps a new item's drop for a plain fade under reduced motion", () => {
    expect(reduced.some((css) => css.includes("animation-name:"))).toBe(true);
  });

  it("reads every duration, curve and offset from the tokens, never a literal", () => {
    const joined = normal.join("\n");
    expect(joined).toMatch(/transition-duration:var\(--/);
    expect(joined).toMatch(/transition-timing-function:var\(--/);
    expect(joined).not.toMatch(/duration:\d/);
    expect(joined).not.toMatch(/cubic-bezier/);
    expect(joined).not.toMatch(/translate[XY]\(-?\d/);
  });
});

describe("overlayMotion", () => {
  it("returns the resting style, then adds the hidden and exit layers while it enters and leaves", () => {
    expect(overlayMotion("menu", undefined)).toHaveLength(1);
    expect(overlayMotion("menu", "idle")).toHaveLength(1);
    expect(overlayMotion("menu", "starting")).toHaveLength(2);
    expect(overlayMotion("menu", "ending")).toHaveLength(3);
  });

  it("shares the resting style of a kind and differs between kinds", () => {
    expect(overlayMotion("menu", undefined)[0]).toBe(overlayMotion("menu", "ending")[0]);
    expect(overlayMotion("menu", undefined)[0]).not.toBe(overlayMotion("dialog", undefined)[0]);
  });
});

describe("sheet shape", () => {
  // Decision 2: a sheet rounds only the two corners on its inner edge, by the dialog radius.
  const rules = rulesOf(fileOf("../ui/sheet.tsx"));
  const cornerClass = new Map<string, string>();
  for (const css of rules) {
    const m = /^\.([\w-]+)\{border-(top|bottom)-(left|right)-radius:/.exec(css);
    if (m !== null) cornerClass.set(`${m[2]}-${m[3]}`, m[1]!);
  }
  const INNER = {
    right: ["top-left", "bottom-left"],
    left: ["top-right", "bottom-right"],
    top: ["bottom-left", "bottom-right"],
    bottom: ["top-left", "top-right"],
  } as const;

  it("has a rule for each of the four corners", () => {
    expect([...cornerClass.keys()].sort()).toEqual([
      "bottom-left",
      "bottom-right",
      "top-left",
      "top-right",
    ]);
  });

  it.each(Object.entries(INNER))("a %s sheet rounds its inner corners only", (side, inner) => {
    const view = render(
      <Sheet open>
        <SheetContent side={side as keyof typeof INNER}>
          <SheetTitle>Peek</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    const classes = (
      document.querySelector('[data-slot="sheet-content"]') as HTMLElement
    ).className.split(" ");
    for (const [corner, name] of cornerClass) {
      expect(classes.includes(name), `${side} sheet, ${corner}`).toBe(
        (inner as readonly string[]).includes(corner),
      );
    }
    view.unmount();
  });
});

describe("toaster motion", () => {
  const css = readFileSync(fileOf("../../styles.css"), "utf8");

  it("leaves a toast that is being swiped to follow the pointer", () => {
    expect(css).toContain('[data-sonner-toast]:not([data-swiping="true"])');
  });

  it("repeats the token curve and the reduced-motion cap in styles.css", () => {
    expect(css).toContain(motion.easeEnter);
    expect(css).toContain(`transition: opacity ${motion.reducedEnter} linear !important`);
  });

  it("repeats the toast layer and the menu radius in styles.css", () => {
    expect(css).toContain(`z-index: ${layers.toast} !important`);
    expect(css).toContain(`border-radius: ${radii.menu} !important`);
  });
});
