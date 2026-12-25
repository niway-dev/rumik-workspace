/*
 * Interface type sizes and their line heights, from section 04 (Typography) of the design system.
 * Use them as pairs: `fontSize: typeScale.ui, lineHeight: typeScale.uiLine`. The reading
 * typography (issue descriptions and docs) is a different scale and stays in `reading.stylex.ts`.
 * `mono` and `caption` are set in the mono face (`v5.fontMono`); `caption` is also uppercase.
 */

import * as stylex from "@stylexjs/stylex";

export const typeScale = stylex.defineConsts({
  caption: "10.5px",
  captionLine: "1.4",
  mono: "11.5px",
  monoLine: "1.4",
  small: "12px",
  smallLine: "1.4",
  label: "12.5px",
  labelLine: "1.4",
  /** The default interface size. */
  ui: "13px",
  uiLine: "1.4",
  body: "14px",
  bodyLine: "1.5",
  h3: "15px",
  h3Line: "1.35",
  h2: "21px",
  h2Line: "1.3",
  h1: "26px",
  h1Line: "1.2",
  display: "34px",
  displayLine: "1.15",
});

/** iOS zooms the page when a focused field has text under this size. */
export const fieldText = stylex.defineConsts({ touch: "16px" });
