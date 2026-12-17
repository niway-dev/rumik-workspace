import * as stylex from "@stylexjs/stylex";
import { v5Accent } from "@rumik/tokens/v5.stylex";
import { useReadingPreferences } from "../../lib/reading-preferences";

const styles = stylex.create({
  // The document's own nodes (`a`) cannot read a StyleX variable, so the accent reaches them as the
  // plain custom property `css/reading.css` names. It follows the theme and the accent.
  root: { "--reading-link": v5Accent.acc },
});

/** Put this on the element that wraps a rich-text surface, next to `useReadingAttributes()`. */
export const readingRootStyle = styles.root;

/**
 * The attributes `css/reading.css` keys the reader's size and font on. A surface spreads them on
 * its wrapper, so a change in the settings screen reaches every open editor at once.
 */
export function useReadingAttributes(): {
  "data-reading-size": string;
  "data-reading-font": string;
} {
  const { size, font } = useReadingPreferences();
  return { "data-reading-size": size, "data-reading-font": font };
}
