import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { HomeScreenLinkSlot } from "./home-screen-types";

const styles = stylex.create({
  link: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: "0.375rem",
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.small,
    height: "1.75rem",
    paddingInline: "0.5rem",
    textDecoration: "none",
    whiteSpace: "nowrap",
  },
  focusRing: {
    outlineColor: { ":focus-visible": v5Accent.acc },
    outlineOffset: "0.0625rem",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "0.125rem",
  },
});

/** An app-owned link drawn with Home's link look; absent when the app passes no slot. */
export function HomeLink({ slot, label }: { slot: HomeScreenLinkSlot | undefined; label: string }) {
  if (slot === undefined) return null;
  const look = stylex.props(styles.link, styles.focusRing);
  return slot({ className: look.className, style: look.style, children: label });
}
