import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { RumikMark } from "../rumik-mark";

const styles = stylex.create({
  page: {
    alignItems: "center",
    backgroundColor: v5.bg,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    fontSize: typeScale.ui,
    gap: "24px",
    lineHeight: 1.5,
    minHeight: "100svh",
    paddingBottom: "40px",
    paddingInline: "20px",
    paddingTop: "72px",
  },
  pageChooser: { paddingTop: "110px" },
  emblem: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    height: "44px",
    justifyContent: "center",
    width: "44px",
  },
});

export type AuthScreenFrameProps = {
  children: ReactNode;
  /** Chooser uses a deeper top padding (110px) than the other pre-session screens (72px). */
  layout?: "default" | "chooser";
};

/** Centered obsidian/paper canvas with the top Rumik emblem container. */
export function AuthScreenFrame({ children, layout = "default" }: AuthScreenFrameProps) {
  return (
    <div {...stylex.props(styles.page, layout === "chooser" && styles.pageChooser)}>
      <span {...stylex.props(styles.emblem)} aria-hidden="true">
        <RumikMark size={24} />
      </span>
      {children}
    </div>
  );
}

/**
 * Shared StyleX primitives for the pre-session cards. Cards stay presentational and read only
 * v5/radii tokens; this sheet exists so the four cards cannot drift apart.
 */
export const authStyles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.dialog,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "18px",
    maxWidth: "520px",
    padding: "28px",
    width: "100%",
  },
  heading: {
    color: v5.ink,
    fontSize: typeScale.h2,
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.25,
    margin: 0,
  },
  note: {
    color: v5.ink2,
    fontSize: typeScale.ui,
    lineHeight: 1.55,
    margin: 0,
  },
  headerStack: { display: "flex", flexDirection: "column", gap: "6px" },
  centerStack: { alignItems: "center", textAlign: "center" },
  selfCenter: { alignSelf: "center" },
  footerLines: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    textAlign: "center",
  },
  wsid: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    gap: "12px",
    padding: "12px",
  },
  wsidFound: { borderColor: v5.live },
  wsInfo: { display: "flex", flexDirection: "column", gap: "3px", flexGrow: 1, minWidth: 0 },
  wsTitleRow: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    minWidth: 0,
  },
  wsName: {
    color: v5.ink,
    fontSize: typeScale.ui,
    fontWeight: 600,
    overflowWrap: "anywhere",
  },
  pill: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    fontSize: typeScale.caption,
    fontWeight: 500,
    height: "19px",
    lineHeight: 1,
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  hostMono: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    overflowWrap: "anywhere",
  },
  wsAction: { flexShrink: 0 },
  foundTag: {
    alignItems: "center",
    color: v5.live,
    display: "inline-flex",
    fontSize: typeScale.small,
    fontWeight: 500,
    gap: "4px",
  },
  buttonFull: { width: "100%" },
  quietBtn: {
    backgroundColor: "transparent",
    borderWidth: 0,
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    padding: 0,
    textAlign: "left",
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  quietCenter: { textAlign: "center" },
  quietLine: {
    color: v5.ink2,
    fontSize: typeScale.label,
    lineHeight: 1.5,
    margin: 0,
    textAlign: "center",
  },
  // The pre-session forms sit a step taller than the shared field, level with their `lg` buttons.
  input: { height: "36px" },
  inputMono: { fontFamily: v5.fontMono, fontSize: typeScale.small },
  field: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  fieldLabelRow: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    justifyContent: "space-between",
  },
  fieldLabel: { color: v5.ink, fontSize: typeScale.label, fontWeight: 500 },
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  inputRow: { alignItems: "stretch", display: "flex", gap: "8px" },
  separator: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    gap: "10px",
  },
  separatorRule: { backgroundColor: v5.line, flexGrow: 1, height: "1px" },
  errorText: { color: v5.danger, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  shieldCard: {
    alignItems: "flex-start",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    gap: "10px",
    padding: "12px",
  },
  shieldIcon: { color: v5.ink2, flexShrink: 0, marginTop: "2px" },
  shieldContent: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  shieldTitle: { color: v5.ink, fontSize: typeScale.label, fontWeight: 600 },
  shieldBody: {
    color: v5.ink2,
    fontSize: typeScale.small,
    lineHeight: 1.5,
    margin: 0,
  },
  cardFooter: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.small,
    gap: "10px",
    justifyContent: "space-between",
    marginTop: "4px",
    paddingTop: "14px",
  },
});
