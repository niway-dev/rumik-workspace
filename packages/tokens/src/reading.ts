/**
 * The two per-device reading choices. `css/reading.css` turns each value into a size or a font
 * through `data-reading-size` and `data-reading-font`; web-ui stores the choice in `localStorage`
 * and writes it to those attributes. The names live here so the settings form, the store and the
 * stylesheet cannot drift (`src/reading.test.ts` checks the stylesheet).
 */

export const READING_SIZES = ["small", "default", "large"] as const;
export type ReadingSize = (typeof READING_SIZES)[number];
export const DEFAULT_READING_SIZE: ReadingSize = "default";

export const READING_FONTS = ["sans", "serif"] as const;
export type ReadingFont = (typeof READING_FONTS)[number];
export const DEFAULT_READING_FONT: ReadingFont = "sans";

export const READING_SIZE_LABEL: Record<ReadingSize, string> = {
  small: "Small",
  default: "Default",
  large: "Large",
};

export const READING_FONT_LABEL: Record<ReadingFont, string> = {
  sans: "Sans",
  serif: "Serif",
};

export const isReadingSize = (value: unknown): value is ReadingSize =>
  typeof value === "string" && (READING_SIZES as readonly string[]).includes(value);

export const isReadingFont = (value: unknown): value is ReadingFont =>
  typeof value === "string" && (READING_FONTS as readonly string[]).includes(value);
