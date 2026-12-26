import * as stylex from "@stylexjs/stylex";
import { Check } from "lucide-react";
import type { KeyboardEvent } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { FilterOptionGlyph } from "./filter-option-glyph";
import type { FilterMenuGroup, FilterMenuOption } from "./types";

const styles = stylex.create({
  item: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov, ":focus-visible": v5.hov },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "8px",
    height: "30px",
    outline: { default: "none", ":focus-visible": `2px solid ${v5Accent.acc}` },
    outlineOffset: "-2px",
    paddingInline: "8px",
    textAlign: "start",
    width: "100%",
  },
  itemOn: { fontWeight: 500 },
  label: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  box: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    flexShrink: 0,
    height: "14px",
    justifyContent: "center",
    width: "14px",
  },
  boxOn: { backgroundColor: v5Accent.acc, borderColor: v5Accent.acc, color: v5.ctaInk },
});

/** Moves focus to the next or previous item of a list, so the arrow keys work inside a pane. */
export function moveFocus(event: KeyboardEvent<HTMLElement>, selector: string) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(selector));
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (items.length === 0) return;
  event.preventDefault();
  const next = event.key === "ArrowDown" ? at + 1 : at - 1;
  items[(next + items.length) % items.length]?.focus();
}

/** `selected` with `value` checked or unchecked: the whole new selection of the field. */
export function toggled(selected: readonly string[], value: string): string[] {
  return selected.includes(value)
    ? selected.filter((each) => each !== value)
    : [...selected, value];
}

export type FilterOptionItemsProps = {
  group: FilterMenuGroup;
  options: readonly FilterMenuOption[];
  onChange(field: string, selected: string[]): void;
};

/**
 * Checkbox rows for some of a field's options: the box, the value's glyph and its name. Styled
 * buttons, not native inputs, so the product's look holds. The caller owns the list around them
 * (its role, its arrow keys), so the menu and a chip's picker can split the options differently.
 */
export function FilterOptionItems({ group, options, onChange }: FilterOptionItemsProps) {
  return (
    <>
      {options.map((option) => {
        const checked = group.selected.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            role="checkbox"
            aria-checked={checked}
            onClick={() => onChange(group.field, toggled(group.selected, option.value))}
            {...stylex.props(styles.item, checked && styles.itemOn)}
          >
            <span {...stylex.props(styles.box, checked && styles.boxOn)}>
              {checked ? <Check size={10} aria-hidden /> : null}
            </span>
            <FilterOptionGlyph field={group.field} option={option} />
            <span {...stylex.props(styles.label)}>{option.label}</span>
          </button>
        );
      })}
    </>
  );
}
