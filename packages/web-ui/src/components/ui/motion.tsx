import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { StyleXStyles } from "@stylexjs/stylex";
import { motion } from "@rumik/tokens/motion.stylex";

/*
 * Overlay motion (v7 UX polish, decision 1): the one place that turns the `motion` tokens into
 * styles. A component reads the Base UI `transitionStatus` of its popup and passes it to
 * `overlayMotion(kind, status)`; it never holds a duration of its own.
 *
 * Why CSS transitions on `transitionStatus` and not `[data-starting-style]` selectors: StyleX
 * has no attribute selectors, and the status is already in the className callback of every Base
 * UI part. Base UI keeps the popup mounted while a transition on it runs, so the exit plays.
 *
 * How the exit runs faster: a CSS transition uses the duration of the style it moves *to*. The
 * resting style carries the enter duration and curve; `ending` adds the exit pair, so the same
 * element leaves at 75 % of its enter time on the accelerating curve.
 *
 * Under `prefers-reduced-motion: reduce` each `*From` style drops its transform and the
 * durations fall to `reducedEnter` / `reducedExit` (opacity only, at most 100 ms).
 *
 * This file is `.tsx` on purpose: the apps' PostCSS `include` scans `components/**\/*.tsx`, and a
 * `.ts` file here would never have its rules compiled.
 */

const reduced = motion.reducedMotion;

const dropIn = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(calc(-1 * ${motion.itemDrop}))` },
  to: { opacity: 1, transform: "none" },
});

const fadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const styles = stylex.create({
  // Menus, selects, comboboxes, popovers, tooltips: scale from the anchor.
  menu: {
    opacity: 1,
    transform: "none",
    transformOrigin: "var(--transform-origin)",
    transitionDuration: { default: motion.menuEnter, [reduced]: motion.reducedEnter },
    transitionProperty: "opacity, transform",
    transitionTimingFunction: motion.easeEnter,
  },
  menuFrom: {
    opacity: 0,
    transform: { default: `scale(${motion.scaleFrom})`, [reduced]: "none" },
  },
  menuExit: {
    transitionDuration: { default: motion.menuExit, [reduced]: motion.reducedExit },
    transitionTimingFunction: motion.easeExit,
  },

  // A select that aligns its popup over the trigger: Base UI measures the popup and sets its own
  // `--transform-origin`, so only opacity moves (a scale would skew its measurements).
  menuFade: {
    opacity: 1,
    transitionDuration: { default: motion.menuEnter, [reduced]: motion.reducedEnter },
    transitionProperty: "opacity",
    transitionTimingFunction: motion.easeEnter,
  },
  menuFadeFrom: { opacity: 0 },

  // Dialogs and alert dialogs: centered with a translate, so the transform keeps it.
  dialog: {
    opacity: 1,
    transform: "translate(-50%, -50%)",
    transitionDuration: { default: motion.dialogEnter, [reduced]: motion.reducedEnter },
    transitionProperty: "opacity, transform",
    transitionTimingFunction: motion.easeEnter,
  },
  dialogFrom: {
    opacity: 0,
    transform: {
      default: `translate(-50%, calc(-50% + ${motion.dialogRise})) scale(${motion.scaleFrom})`,
      [reduced]: "translate(-50%, -50%)",
    },
  },
  dialogExit: {
    transitionDuration: { default: motion.dialogExit, [reduced]: motion.reducedExit },
    transitionTimingFunction: motion.easeExit,
  },

  // The dimmed layer behind a dialog or sheet: a fade.
  backdrop: {
    opacity: 1,
    transitionDuration: { default: motion.dialogEnter, [reduced]: motion.reducedEnter },
    transitionProperty: "opacity",
    transitionTimingFunction: motion.easeEnter,
  },
  backdropFrom: { opacity: 0 },
  backdropExit: {
    transitionDuration: { default: motion.dialogExit, [reduced]: motion.reducedExit },
    transitionTimingFunction: motion.easeExit,
  },

  // A card or row that was just created: fade in with a short drop, once, when it mounts.
  itemEnter: {
    animationDuration: { default: motion.itemEnter, [reduced]: motion.reducedEnter },
    animationFillMode: "backwards",
    animationName: { default: dropIn, [reduced]: fadeIn },
    animationTimingFunction: motion.easeEnter,
  },

  // Sheets and the peek drawer: a short slide plus a fade.
  sheet: {
    opacity: 1,
    transform: "none",
    transitionDuration: { default: motion.sheetEnter, [reduced]: motion.reducedEnter },
    transitionProperty: "opacity, transform",
    transitionTimingFunction: motion.easeEnter,
  },
  sheetExit: {
    transitionDuration: { default: motion.sheetExit, [reduced]: motion.reducedExit },
    transitionTimingFunction: motion.easeExit,
  },
  // The issue peek: it slides its whole width in from the screen's edge, with no fade (Notion's
  // side peek). Under reduced motion it does not move: it is simply there.
  panel: {
    transform: "none",
    transitionDuration: { default: motion.sheetEnter, [reduced]: motion.reducedEnter },
    transitionProperty: "transform",
    transitionTimingFunction: motion.easeEnter,
  },
  panelFromRight: {
    transform: { default: `translateX(${motion.panelSlide})`, [reduced]: "none" },
  },
  sheetFromLeft: {
    opacity: 0,
    transform: { default: `translateX(calc(-1 * ${motion.sheetSlide}))`, [reduced]: "none" },
  },
  sheetFromRight: {
    opacity: 0,
    transform: { default: `translateX(${motion.sheetSlide})`, [reduced]: "none" },
  },
  sheetFromTop: {
    opacity: 0,
    transform: { default: `translateY(calc(-1 * ${motion.sheetSlide}))`, [reduced]: "none" },
  },
  sheetFromBottom: {
    opacity: 0,
    transform: { default: `translateY(${motion.sheetSlide})`, [reduced]: "none" },
  },
});

export type OverlayKind =
  | "menu"
  | "menu-fade"
  | "dialog"
  | "backdrop"
  | "sheet-left"
  | "sheet-right"
  | "sheet-top"
  | "sheet-bottom"
  | "panel-right";

/** A Base UI `transitionStatus`: `starting` right after mount, `ending` while it leaves. */
export type TransitionStatus = "starting" | "ending" | "idle" | undefined;

type Layers = { rest: StyleXStyles; from: StyleXStyles; exit: StyleXStyles };

const LAYERS: Record<OverlayKind, Layers> = {
  menu: { rest: styles.menu, from: styles.menuFrom, exit: styles.menuExit },
  "menu-fade": { rest: styles.menuFade, from: styles.menuFadeFrom, exit: styles.menuExit },
  dialog: { rest: styles.dialog, from: styles.dialogFrom, exit: styles.dialogExit },
  backdrop: { rest: styles.backdrop, from: styles.backdropFrom, exit: styles.backdropExit },
  "sheet-left": { rest: styles.sheet, from: styles.sheetFromLeft, exit: styles.sheetExit },
  "sheet-right": { rest: styles.sheet, from: styles.sheetFromRight, exit: styles.sheetExit },
  "sheet-top": { rest: styles.sheet, from: styles.sheetFromTop, exit: styles.sheetExit },
  "sheet-bottom": { rest: styles.sheet, from: styles.sheetFromBottom, exit: styles.sheetExit },
  "panel-right": { rest: styles.panel, from: styles.panelFromRight, exit: styles.sheetExit },
};

/**
 * The styles of an overlay part at one point of its life, to spread into `stylex.props`.
 * Put it before the caller's own styles so a `style` prop still wins.
 */
export function overlayMotion(kind: OverlayKind, status: TransitionStatus): StyleXStyles[] {
  const layers = LAYERS[kind];
  if (status === "starting") return [layers.rest, layers.from];
  if (status === "ending") return [layers.rest, layers.from, layers.exit];
  return [layers.rest];
}

/** The style of a newly created card or row (fade plus a 4 px drop; opacity only when reduced). */
export const itemEnterStyle: StyleXStyles = styles.itemEnter;

/** An item created less than this long before it mounts counts as new and animates in. */
export const NEW_ITEM_WINDOW_MS = 3000;

/**
 * Whether an item should play its enter animation: `true` only when it was created within
 * `NEW_ITEM_WINDOW_MS` of this component mounting. The answer is fixed at mount, so a list that
 * first renders with old issues animates none of them, and an issue that was created a moment
 * ago, here or on another device, fades in once. A missing `createdAt` never animates.
 */
export function useEnterOnMount(createdAt: number | null | undefined): boolean {
  const [enter] = useState(
    () => typeof createdAt === "number" && Date.now() - createdAt < NEW_ITEM_WINDOW_MS,
  );
  return enter;
}
