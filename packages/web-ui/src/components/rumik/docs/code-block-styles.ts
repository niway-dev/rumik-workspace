import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

/**
 * The v5 code block card shared by the page editor, the issue composer and the read-only block
 * view. Reading the same StyleX tokens keeps Paper, Obsidian and Pitch consistent in all three.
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
    paddingInlineStart: "10px",
    userSelect: "none",
  },
  languageName: {
    alignItems: "center",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    height: "24px",
    paddingInline: "4px",
  },
  copyArea: {
    alignItems: "center",
    display: "inline-flex",
    position: "relative",
  },
  copy: {
    alignItems: "center",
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
    columnGap: "6px",
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: v5.fontUi,
    fontSize: typeScale.small,
    height: "24px",
    justifyContent: "center",
    minWidth: "24px",
    paddingInline: "5px",
    transitionDuration: "120ms",
    transitionProperty: "background-color, color",
  },
  copyDone: { color: v5.live },
  copyFailed: { color: v5.danger },
  srOnly: {
    borderWidth: 0,
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
});
