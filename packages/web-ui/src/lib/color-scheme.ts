import * as stylex from "@stylexjs/stylex";
import { paperTheme, slatePaper } from "@rumik/tokens/v5.stylex";

/**
 * The StyleX class names of the paper (light) theme and its slate accent, as separate tokens for
 * `classList`. The accent is not a setting yet: when it becomes one, this is the one place that
 * picks the classes, for the web app, the desktop window and the recorder panel alike.
 */
export const PAPER_CLASSES: readonly string[] = (
  stylex.props(paperTheme, slatePaper).className ?? ""
)
  .split(" ")
  .filter(Boolean);

/**
 * Puts a resolved color scheme on the document, in the two places that read it: the `.dark` class
 * that `@rumik/tokens` keys the shadcn variables on (`<html>`), and the StyleX paper classes that
 * re-point the v5 variables (`<body>`). The v5 default is obsidian, so the paper classes are present
 * exactly when `.dark` is not.
 */
export function applyColorScheme(dark: boolean): void {
  document.documentElement.classList.toggle("dark", dark);
  if (dark) document.body.classList.remove(...PAPER_CLASSES);
  else document.body.classList.add(...PAPER_CLASSES);
}
