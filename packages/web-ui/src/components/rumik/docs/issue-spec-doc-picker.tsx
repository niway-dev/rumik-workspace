import * as stylex from "@stylexjs/stylex";
import { ChipPicker, type ChipOption } from "../chip-picker";
import { useUiCopy } from "../../../lib/copy/context";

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
  /** The accessible name of the picker; the spec picker's label by default. */
  label?: string;
  /** `false` replaces `No spec` with a neutral placeholder (the temporary add-document picker). */
  includeNone?: boolean;
  searchPlaceholder?: string;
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
  unknownLabel,
  label,
  includeNone = true,
  searchPlaceholder,
}: IssueSpecDocPickerProps) {
  const copy = useUiCopy().docs.specPicker;
  const pickerLabel = label ?? copy.label;
  const known = value === null || candidates.some((entry) => entry.id === value);
  const options: ChipOption[] = [
    includeNone ? { value: "", label: copy.none } : { value: "", label: copy.choose },
    ...(known ? [] : [{ value: value ?? "", label: unknownLabel ?? copy.unknown }]),
    ...candidates.map((entry) => ({
      value: entry.id,
      label: `${entry.key} · ${entry.title === "" ? copy.untitled : entry.title}`,
    })),
  ];
  return (
    <div {...stylex.props(styles.field)}>
      <ChipPicker
        variant="plain"
        label={pickerLabel}
        searchPlaceholder={searchPlaceholder ?? copy.search}
        options={options}
        value={value ?? ""}
        disabled={disabled}
        onChange={(next) => onChange(next === "" ? null : next)}
      />
    </div>
  );
}
