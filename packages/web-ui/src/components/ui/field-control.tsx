/*
 * The look every field shares: input, textarea, native select, select trigger and combobox input.
 * Apply `control` first, then `readOnly`, then `invalid`: each replaces the borders before it.
 */

import { motion } from "@rumik/tokens/motion.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import * as stylex from "@stylexjs/stylex";

const fieldStyles = stylex.create({
  control: {
    "::placeholder": {
      color: v5.ink3,
    },
    backgroundColor: {
      ":disabled": v5.col,
      default: v5.surf,
    },
    borderColor: {
      ":focus-visible": v5Accent.acc,
      ":hover:not(:disabled):not(:focus-visible)": v5.ink3,
      default: v5.line2,
    },
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: {
      ":focus-visible": `0 0 0 3px ${v5Accent.accSoft}`,
      default: "none",
    },
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    // iOS zooms the page when a focused field has text under 16px.
    fontSize: {
      "@media (pointer: coarse)": "16px",
      default: typeScale.ui,
    },
    lineHeight: "1.25rem",
    opacity: {
      ":disabled": 0.5,
      default: 1,
    },
    outline: "none",
    transitionDuration: {
      default: "120ms",
      [motion.reducedMotion]: "0s",
    },
    transitionProperty: "background-color, border-color, box-shadow",
  },
  invalid: {
    borderColor: v5.danger,
    boxShadow: {
      ":focus-visible": `0 0 0 3px color-mix(in oklab, ${v5.danger} 18%, transparent)`,
      default: "none",
    },
  },
  readOnly: {
    backgroundColor: v5.col,
    borderColor: {
      ":focus-visible": v5Accent.acc,
      default: v5.line,
    },
    color: v5.ink2,
  },
});

const isAriaInvalid = (value: boolean | string | undefined) =>
  value !== undefined && value !== false && value !== "false";

export { fieldStyles, isAriaInvalid };
