import * as stylex from "@stylexjs/stylex";
import { useEffect } from "react";
import { paperTheme } from "@rumik/tokens/v5.stylex";

/** The StyleX class names of the paper (light) theme, as separate tokens for `classList`. */
const PAPER_CLASSES = (stylex.props(paperTheme).className ?? "").split(" ").filter(Boolean);

/**
 * Applies the resolved color scheme in two places: the `.dark` class that `@rumik/tokens` keys the
 * shadcn variables on (`<html>`), and the StyleX `paperTheme` classes that re-point the v5 variables
 * to paper (`<body>`). The v5 default is obsidian, so the paper classes are present exactly when
 * `.dark` is not.
 *
 * There is deliberately no branch on the stored preference here: the Rust core
 * calls `set_theme` on the window from it, and the system webview makes
 * `prefers-color-scheme` follow the window's appearance. So "system", "light" and "dark"
 * all arrive through the same media query, and the OS-level change is picked up
 * for free.
 */
export function ThemeEffect() {
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");

    const apply = (): void => {
      document.documentElement.classList.toggle("dark", query.matches);
      if (query.matches) document.body.classList.remove(...PAPER_CLASSES);
      else document.body.classList.add(...PAPER_CLASSES);
    };

    apply();
    query.addEventListener("change", apply);
    return () => {
      query.removeEventListener("change", apply);
      document.body.classList.remove(...PAPER_CLASSES);
    };
  }, []);

  return null;
}
