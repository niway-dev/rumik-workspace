import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

/**
 * The v5 code block card shared by the page editor and the issue composer. Reading the same StyleX
 * tokens keeps Paper, Obsidian and Pitch consistent in both editors.
 */
export const codeBlockStyles = stylex.create({
  block: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    overflow: "hidden",
    position: "relative",
  },
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "8px",
    height: "34px",
    justifyContent: "space-between",
    paddingInlineEnd: "6px",
    paddingInlineStart: "14px",
    userSelect: "none",
  },
  language: {
    backgroundColor: "transparent",
    borderRadius: radii.chip,
    borderWidth: 0,
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    height: "24px",
    paddingInline: "0",
  },
  copy: {
    backgroundColor: {
      default: "transparent",
      ":focus-visible": v5.hov,
      ":hover": v5.hov,
    },
    borderRadius: radii.chip,
    borderWidth: 0,
    color: {
      default: v5.ink2,
      ":focus-visible": v5.ink,
      ":hover": v5.ink,
    },
    cursor: "pointer",
    fontFamily: v5.fontUi,
    fontSize: typeScale.small,
    height: "24px",
    paddingInline: "8px",
    transitionDuration: "120ms",
    transitionProperty: "opacity",
  },
});
