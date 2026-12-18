import type { LucideIcon } from "lucide-react";
import type { StatusCategory } from "../status-glyph";

/**
 * One value a filter field can take. `category` (a status) and `color` (a label) pick the glyph
 * drawn next to the name; other fields get theirs from the field (see `filter-option-glyph.tsx`).
 */
export type FilterMenuOption = {
  value: string;
  label: string;
  category?: StatusCategory;
  color?: string;
};

/** One filter field the menu offers: its options and the values currently selected. */
export type FilterMenuGroup = {
  field: string;
  label: string;
  /** The field's glyph. Left out, the menu uses the icon of its field (see `field-icons.ts`). */
  icon?: LucideIcon;
  options: readonly FilterMenuOption[];
  /** Option values, as strings (a priority is `"1"`). */
  selected: readonly string[];
};
