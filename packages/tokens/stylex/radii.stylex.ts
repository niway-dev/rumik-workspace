/*
 * Shape tokens (v7 UX polish, decision 2): the radius of each kind of surface, from the v7
 * `Components` and `Forms` artboards. Where an artboard is silent the value follows the batch
 * spec. `control` is also the shadcn `--radius` in `css/theme.css`; the two are hand-kept equal
 * and `src/motion.test.ts` fails when they drift.
 */

import * as stylex from "@stylexjs/stylex";

export const radii = stylex.defineConsts({
  /** Inputs, textareas, buttons, select triggers and combobox inputs. */
  control: "8px",
  /** Chips, labels, keycaps, small buttons inside a surface. */
  chip: "6px",
  /** Issue cards, rows' frames, inline panels. */
  card: "10px",
  /** Dropdowns, selects, comboboxes, popovers, the command menu. */
  menu: "10px",
  /** Dialogs, alert dialogs and sheets. */
  dialog: "14px",
  pill: "999px",
});
