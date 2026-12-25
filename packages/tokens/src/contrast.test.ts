import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * WCAG AA contrast of the v5 colors, in every theme and accent: 4.5:1 for text, 3:1 for the focus
 * ring, icons and status wedges. jsdom cannot measure what is drawn, so this checks the values every screen uses;
 * `bun run a11y` in `tools/parity-harness` measures drawn screens in a browser.
 */

const source = readFileSync(new URL("../stylex/v5.stylex.ts", import.meta.url), "utf8");

/** The groups as written: StyleX replaces the values with variable names at run time. */
const groups = Object.fromEntries(
  [...source.matchAll(/export const (\w+) = stylex\.\w+\((?:\w+, )?\{([\s\S]*?)\n\}\)/g)].map(
    ([, name, body]) => [
      name!,
      Object.fromEntries(
        [...body!.matchAll(/(\w+): "(#[0-9A-Fa-f]{6}|rgba\([^)]*\))"/g)].map((m) => [m[1]!, m[2]!]),
      ),
    ],
  ),
);

type Color = [r: number, g: number, b: number, a: number];

function parse(value: string): Color {
  if (value.startsWith("#")) {
    const channel = (at: number) => Number.parseInt(value.slice(at, at + 2), 16);
    return [channel(1), channel(3), channel(5), 1];
  }
  return value.slice(5, -1).split(",").map(Number) as Color;
}

const over = (top: Color, below: Color): Color => {
  const mix = (i: 0 | 1 | 2) => top[i] * top[3] + below[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
};

function luminance(color: Color): number {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
}

function contrast(text: Color, background: Color): number {
  const [light, dark] = [luminance(over(text, background)), luminance(background)].sort(
    (a, b) => b - a,
  ) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const DARK_ACCENTS = ["v5Accent", "copperDark", "jadeDark", "monoDark"];
const PAPER_ACCENTS = ["slatePaper", "copperPaper", "jadePaper", "monoPaper"];
const THEMES = [
  ["obsidian", "v5", DARK_ACCENTS],
  ["pitch", "pitchTheme", DARK_ACCENTS],
  ["paper", "paperTheme", PAPER_ACCENTS],
] as const;

const SURFACES = ["side", "chrome", "bg", "col", "surf", "hov", "chip"];
const TEXT = ["ink", "ink2", "ink3", "live", "dink", "agent", "danger"];
/** Status wedges and pull request dots: graphics, never text. */
const WEDGES = ["started", "review", "spec", "prOpen"];
/** Where they are drawn: the canvas, a board column and a hovered row. */
const WEDGE_SURFACES = ["bg", "col", "hov"];
/** Text on its own fill. */
const FILLS = [
  ["ctaInk", "cta"],
  ["pubInk", "pub"],
  ["urgentInk", "urgent"],
];
/** Text on a translucent tint of its color, over any surface. */
const TINTS = [
  ["dink", "dbadge"],
  ["agent", "agentBg"],
];

describe("v5 contrast", () => {
  it.each(THEMES)("%s", (_name, group, accents) => {
    const theme = groups[group]!;
    const color = (key: string) => parse(theme[key]!);
    const failures: string[] = [];
    const check = (label: string, text: Color, background: Color, minimum: number) => {
      const ratio = contrast(text, background);
      // `!(>=)` so a color that failed to parse (NaN) fails too.
      if (!(ratio >= minimum)) failures.push(`${label}: ${ratio.toFixed(2)} < ${minimum}`);
    };
    for (const surface of SURFACES) {
      const below = color(surface);
      for (const text of TEXT) check(`${text} on ${surface}`, color(text), below, 4.5);
      // The priority icon; never text.
      check(`urgent on ${surface}`, color("urgent"), below, 3);
      for (const [text, tint] of TINTS) {
        check(`${text} on ${tint} on ${surface}`, color(text!), over(color(tint!), below), 4.5);
      }
      // The accent is link text and the focus ring.
      for (const accent of accents) {
        check(`${accent} on ${surface}`, parse(groups[accent]!.acc!), below, 4.5);
      }
    }
    for (const [text, fill] of FILLS) check(`${text} on ${fill}`, color(text!), color(fill!), 4.5);
    for (const wedge of WEDGES) {
      for (const surface of WEDGE_SURFACES) {
        check(`${wedge} on ${surface}`, color(wedge), color(surface), 3);
      }
    }
    // The selected day of the date picker: ink on an accent fill.
    for (const accent of accents) {
      check(`ctaInk on ${accent}`, color("ctaInk"), parse(groups[accent]!.acc!), 4.5);
    }
    expect(failures).toEqual([]);
  });
});
