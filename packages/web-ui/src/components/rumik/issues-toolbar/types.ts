/** One filter field the menu offers: its options and the values currently selected. */
export type FilterMenuGroup = {
  field: string;
  label: string;
  options: readonly { value: string; label: string }[];
  /** Option values, as strings (a priority is `"1"`). */
  selected: readonly string[];
};
