import * as stylex from "@stylexjs/stylex";
import { ChipPicker, type ChipOption } from "../chip-picker";

const styles = stylex.create({
  field: { alignItems: "center", display: "flex", gap: "8px" },
});

export type SpecDocOption = { id: string; key: string; title: string };

export type IssueSpecDocPickerProps = {
  /** The issue's current `specDocId`, if any. */
  value: string | null;
  /** Docs the issue's team can read (workspace, its own team, active grants). */
  candidates: SpecDocOption[];
  onChange(docId: string | null): void;
  disabled?: boolean;
  /** Shown when `value` is not among the candidates (a doc the member cannot read from here). */
  unknownLabel?: string;
};

/**
 * The `Spec` field of an issue: a property button that opens a searchable list of the docs the
 * team can read, with "No spec" to unlink.
 */
export function IssueSpecDocPicker({
  value,
  candidates,
  onChange,
  disabled = false,
  unknownLabel = "A doc you cannot read here",
}: IssueSpecDocPickerProps) {
  const known = value === null || candidates.some((entry) => entry.id === value);
  const options: ChipOption[] = [
    { value: "", label: "No spec" },
    ...(known ? [] : [{ value: value ?? "", label: unknownLabel }]),
    ...candidates.map((entry) => ({
      value: entry.id,
      label: `${entry.key} · ${entry.title === "" ? "Untitled" : entry.title}`,
    })),
  ];
  return (
    <div {...stylex.props(styles.field)}>
      <ChipPicker
        variant="property"
        label="Spec doc"
        searchPlaceholder="Link a spec…"
        options={options}
        value={value ?? ""}
        disabled={disabled}
        onChange={(next) => onChange(next === "" ? null : next)}
      />
    </div>
  );
}
