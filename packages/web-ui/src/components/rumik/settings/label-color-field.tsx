/** A label's color: swatches for the common ones, and a field that takes any `#rrggbb`. */
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { LABEL_COLOR_PRESETS, type LabelColorPresetId } from "@rumik/domain/constants";
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { Field, FieldError, FieldLabel, FieldTitle } from "../../ui/field";
import { Input } from "../../ui/input";

const styles = stylex.create({
  swatches: { display: "flex", flexWrap: "wrap", gap: "8px" },
  swatch: {
    borderRadius: radii.pill,
    borderWidth: 0,
    cursor: "pointer",
    height: "22px",
    outlineColor: { ":focus-visible": v5.ink, default: v5.ink2 },
    outlineOffset: "2px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    padding: 0,
    width: "22px",
  },
  chosen: { outlineStyle: "solid" },
  fill: (color: string) => ({ backgroundColor: color }),
  hex: { fontFamily: v5.fontMono, fontSize: typeScale.label },
});

export type LabelColorCopy = {
  color: string;
  hex: string;
  invalid: string;
  presets: Record<LabelColorPresetId, string>;
};

export const DEFAULT_LABEL_COLOR_COPY: LabelColorCopy = {
  color: "Color",
  hex: "Hex code",
  invalid: "Use six hex digits, such as 1f6feb.",
  presets: {
    gray: "Gray",
    red: "Red",
    orange: "Orange",
    amber: "Amber",
    green: "Green",
    teal: "Teal",
    blue: "Blue",
    violet: "Violet",
    pink: "Pink",
  },
};

/** The `#rrggbb` the server takes, or `null`. The `#` may be left out. */
export function parseLabelColor(typed: string): string | null {
  const match = /^#?([0-9A-Fa-f]{6})$/.exec(typed.trim());
  return match === null ? null : `#${match[1]}`;
}

export function LabelColorField({
  value,
  onChange,
  copy = DEFAULT_LABEL_COLOR_COPY,
}: {
  /** As typed: it may not be a color yet. */
  value: string;
  onChange(value: string): void;
  copy?: LabelColorCopy;
}) {
  const color = parseLabelColor(value);
  const invalid = color === null && value.trim() !== "";
  return (
    <>
      <Field>
        <FieldTitle>{copy.color}</FieldTitle>
        <RadioGroup
          aria-label={copy.color}
          value={color?.toLowerCase() ?? ""}
          onValueChange={(next) => onChange(String(next))}
          {...stylex.props(styles.swatches)}
        >
          {LABEL_COLOR_PRESETS.map((preset) => (
            <Radio.Root
              key={preset.id}
              value={preset.value}
              aria-label={copy.presets[preset.id]}
              {...stylex.props(
                styles.swatch,
                styles.fill(preset.value),
                color?.toLowerCase() === preset.value && styles.chosen,
              )}
            />
          ))}
        </RadioGroup>
      </Field>
      <Field>
        <FieldLabel htmlFor="label-color-hex">{copy.hex}</FieldLabel>
        <Input
          id="label-color-hex"
          value={value}
          spellCheck={false}
          maxLength={7}
          style={styles.hex}
          aria-invalid={invalid || undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        {invalid ? <FieldError>{copy.invalid}</FieldError> : null}
      </Field>
    </>
  );
}
