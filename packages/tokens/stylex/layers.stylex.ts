/*
 * Z-layers, one per role (section 05 of the design system). A layer names what a thing is, not how
 * high it happens to need to be, so a toast cannot end up under a dialog.
 *
 * A popover, menu or select opened inside a dialog must still draw above the dialog, although
 * `popover` is lower than `dialog`. Do not raise `popover` to fix it. Keep the popup inside the
 * dialog's stacking context, or give popups opened from a dialog a nested layer, for example by
 * portal order (the popup portals after the dialog at the same or a higher layer).
 */

import * as stylex from "@stylexjs/stylex";

export const layers = stylex.defineConsts({
  /** A dragged card, an avatar stack. */
  raised: 2,
  /** Column headers, table heads. */
  sticky: 10,
  /** The sidebar rail, the composer. */
  chrome: 20,
  /** Desktop window tabs. */
  tabBar: 30,
  /** Menus, pickers, the command menu. */
  popover: 50,
  /** Dialogs, sheets and the peek overlay. */
  dialog: 60,
  /** Undo, sync errors. */
  toast: 70,
  /** Always on top. */
  tooltip: 80,
});
