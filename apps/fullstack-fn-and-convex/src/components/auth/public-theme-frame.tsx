import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { paperTheme, slatePaper, v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { layers } from "@rumik/tokens/layers.stylex";

import { usePublicTheme } from "@/lib/public-theme";

const styles = stylex.create({
  page: {
    backgroundColor: v5.bg,
    color: v5.ink,
    fontFamily: v5.fontUi,
    minHeight: "100svh",
    position: "relative",
  },
  themeGroup: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    padding: "2px",
    position: "absolute",
    right: "20px",
    top: "20px",
    zIndex: layers.raised,
  },
  themeBtn: {
    backgroundColor: "transparent",
    borderStyle: "none",
    borderRadius: radii.chip,
    color: {
      ":hover": v5.ink,
      default: v5.ink3,
    },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.mono,
    fontWeight: 500,
    height: "24px",
    paddingInline: "8px",
  },
  themeBtnActive: {
    backgroundColor: v5.surf,
    boxShadow: v5.sheen,
    color: v5.ink,
  },
});

/** Applies the public Obsidian/Paper theme outside the shared pre-session cards. */
export function PublicThemeFrame({ children }: { children: ReactNode }) {
  const { isPaper, setTheme } = usePublicTheme();

  return (
    <div {...stylex.props(isPaper && paperTheme, isPaper && slatePaper, styles.page)}>
      <div
        role="group"
        aria-label="Theme"
        data-public-theme-frame=""
        {...stylex.props(styles.themeGroup)}
      >
        <button
          type="button"
          aria-pressed={!isPaper}
          onClick={() => setTheme("obsidian")}
          {...stylex.props(styles.themeBtn, !isPaper && styles.themeBtnActive)}
        >
          Obsidian
        </button>
        <button
          type="button"
          aria-pressed={isPaper}
          onClick={() => setTheme("paper")}
          {...stylex.props(styles.themeBtn, isPaper && styles.themeBtnActive)}
        >
          Paper
        </button>
      </div>
      {children}
    </div>
  );
}
