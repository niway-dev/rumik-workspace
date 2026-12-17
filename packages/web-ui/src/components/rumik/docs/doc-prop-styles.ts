import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

/** The look shared by every chip of the doc properties row (v7 `Editor`, "Properties"). */
export const propStyles = stylex.create({
  chip: {
    alignItems: "center",
    backgroundColor: { default: v5.chip, ":hover": v5.hov },
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: { default: "pointer", ":disabled": "default" },
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "12.5px",
    gap: "6px",
    height: "24px",
    maxWidth: "100%",
    opacity: { default: 1, ":disabled": 0.65 },
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  /** A chip that only shows a value: no hover, no pointer. */
  chipStatic: {
    backgroundColor: v5.chip,
    cursor: "default",
  },
  mono: { fontFamily: v5.fontMono, fontSize: "11.5px" },
  chevron: { color: v5.ink3, flexShrink: 0 },
  dot: { borderRadius: "50%", flexShrink: 0, height: "7px", width: "7px" },
  mark: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderColor: v5.line,
    borderRadius: "5px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "8.5px",
    height: "16px",
    justifyContent: "center",
    textTransform: "uppercase",
    width: "16px",
  },
  /** The private tone: the amber of drafts. */
  privateInk: { color: v5.dink },
  muted: { color: v5.ink3 },
  menuReason: {
    color: v5.ink3,
    fontSize: "11px",
    marginInlineStart: "auto",
    paddingInlineStart: "12px",
  },
});
