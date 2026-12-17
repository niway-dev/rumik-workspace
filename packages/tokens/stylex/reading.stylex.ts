/*
 * The reading typography as StyleX constants. Each value is a `var()` of `css/reading.css`, which
 * is where the numbers live and where the reader's size and font (`data-reading-size`,
 * `data-reading-font`) change them, so a surface that reads these constants follows the
 * preference at once. A constant that scales the size (`labelSize`, `metaSize`) is a `calc()` that
 * resolves where it is used, under whatever size the reader chose.
 */

import * as stylex from "@stylexjs/stylex";

export const reading = stylex.defineConsts({
  fontFamily: "var(--reading-font-family)",
  codeFamily: "var(--reading-code-family)",
  size: "var(--reading-size)",
  lineHeight: "var(--reading-line-height)",
  weight: "var(--reading-weight)",
  letterSpacing: "var(--reading-letter-spacing)",
  measure: "var(--reading-measure)",
  link: "var(--reading-link)",
  /** The section label above a field (`Description`). */
  labelSize: "calc(var(--reading-size) * var(--reading-label-scale))",
  /** A notice or a status line that belongs to the document. */
  metaSize: "calc(var(--reading-size) * var(--reading-meta-scale))",
});
