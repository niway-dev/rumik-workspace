/*
 * Motion tokens (v7 UX polish, decision 1). One table keeps every overlay consistent; the
 * components read these constants and never hold a duration of their own.
 *
 * Enter and exit use different curves: a decelerating "expo out" in, an accelerating "ease in"
 * out. The exit runs at 75 % of the enter duration, so a closing overlay never blocks input.
 *
 *   surface                    enter   exit    transform (from)
 *   menu, popover, tooltip     140 ms  105 ms  scale 0.97 from the anchor (`--transform-origin`)
 *   dialog                     180 ms  135 ms  scale 0.97 + 4 px rise; the backdrop fades
 *   sheet, peek                200 ms  150 ms  24 px slide
 *   new card, new row          180 ms  (none)  4 px drop
 *
 * Under `prefers-reduced-motion: reduce` every transform is dropped and the fade lasts at most
 * `reducedEnter` (100 ms).
 */

import * as stylex from "@stylexjs/stylex";

export const motion = stylex.defineConsts({
  easeEnter: "cubic-bezier(0.16, 1, 0.3, 1)",
  easeExit: "cubic-bezier(0.4, 0, 1, 1)",

  menuEnter: "140ms",
  menuExit: "105ms",
  dialogEnter: "180ms",
  dialogExit: "135ms",
  sheetEnter: "200ms",
  sheetExit: "150ms",
  itemEnter: "180ms",

  /** Reduced motion: the fade only, never longer than this. */
  reducedEnter: "100ms",
  reducedExit: "75ms",

  scaleFrom: "0.97",
  dialogRise: "4px",
  sheetSlide: "24px",
  /** The issue peek enters from off the edge: its own full width. */
  panelSlide: "100%",
  itemDrop: "4px",

  /** The media query every component conditions its transform and duration on. */
  reducedMotion: "@media (prefers-reduced-motion: reduce)",
});
