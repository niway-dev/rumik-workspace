/**
 * A single choice among a few short options, all on screen: a radio group drawn as one bar. The
 * arrows move and choose, Tab enters on the chosen option and leaves the group.
 */
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import * as stylex from "@stylexjs/stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { ChoiceOption } from "./choice-menu";

const styles = stylex.create({
  group: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    gap: "2px",
    padding: "2px",
  },
  option: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: radii.chip,
    color: { ":hover": v5.ink, default: v5.ink2 },
    cursor: "pointer",
    display: "inline-flex",
    fontSize: typeScale.label,
    height: "26px",
    justifyContent: "center",
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    paddingInline: "12px",
    transitionDuration: { default: "120ms", [motion.reducedMotion]: "0s" },
    transitionProperty: "background-color, color",
    userSelect: "none",
    whiteSpace: "nowrap",
  },
  checked: {
    backgroundColor: v5.hov,
    boxShadow: `0 0 0 1px ${v5.line2}`,
    color: v5.ink,
    fontWeight: 500,
  },
  disabled: { cursor: "not-allowed" },
  off: { color: v5.ink3 },
});

export type SegmentedControlProps = {
  /** The accessible name of the group, such as `Theme`. */
  label: string;
  value: string;
  options: readonly ChoiceOption[];
  onChange(value: string): void;
  disabled?: boolean;
};

export function SegmentedControl({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: SegmentedControlProps) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(next) => onChange(String(next))}
      disabled={disabled}
      {...stylex.props(styles.group)}
    >
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          {...stylex.props(
            styles.option,
            option.value === value && styles.checked,
            disabled && styles.disabled,
            disabled && option.value !== value && styles.off,
          )}
        >
          {option.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
