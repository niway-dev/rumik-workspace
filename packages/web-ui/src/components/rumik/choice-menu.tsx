import * as stylex from "@stylexjs/stylex";
import { ChevronDown } from "lucide-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: { ":disabled": "default", default: "pointer" },
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "6px",
    minHeight: "26px",
    opacity: { ":disabled": 0.6, default: 1 },
    paddingBlock: "2px",
    paddingInline: "8px",
  },
  // A form row's choice: a box as wide and tall as the fields beside it.
  field: {
    backgroundColor: { ":hover": v5.hov, default: v5.bg },
    borderColor: v5.line2,
    borderRadius: radii.control,
    fontSize: typeScale.ui,
    justifyContent: "space-between",
    minHeight: "32px",
    minWidth: "160px",
    paddingInline: "11px",
    textAlign: "start",
  },
  chevron: { color: v5.ink3, flexShrink: 0 },
});

export type ChoiceOption = { value: string; label: string };

export type ChoiceMenuProps = {
  /** The accessible name of the trigger, such as `Status`; it is read with the current label. */
  label: string;
  value: string;
  options: readonly ChoiceOption[];
  onChange(value: string): void;
  disabled?: boolean;
  /** Drawn as a form field, for a settings row; without it, the compact chip. */
  field?: boolean;
};

/**
 * A single choice from a web-ui menu, in place of a native `<select>` (the OS popup cannot take
 * the product's styling). Arrow keys, Enter and Esc come from the menu primitive.
 */
export function ChoiceMenu({
  label,
  value,
  options,
  onChange,
  disabled = false,
  field = false,
}: ChoiceMenuProps) {
  const current = options.find((option) => option.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={`${label}: ${current?.label ?? value}`}
        {...stylex.props(styles.trigger, field && styles.field)}
      >
        <span>{current?.label ?? value}</span>
        <ChevronDown size={12} aria-hidden {...stylex.props(styles.chevron)} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(String(next))}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
