import type { LucideIcon } from "lucide-react";

/** One filter field the menu offers: its options and the values currently selected. */
export type FilterMenuGroup = {
  field: string;
  label: string;
  /** The field's glyph. Left out, the menu uses the icon of its field (see `field-icons.ts`). */
  icon?: LucideIcon;
  options: readonly { value: string; label: string }[];
  /** Option values, as strings (a priority is `"1"`). */
  selected: readonly string[];
};
