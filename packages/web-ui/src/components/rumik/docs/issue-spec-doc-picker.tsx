import * as stylex from "@stylexjs/stylex";
import { NativeSelect } from "../native-select";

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

/** The `Spec` field of an issue: pick the doc that specifies it, or clear it. */
export function IssueSpecDocPicker({
  value,
  candidates,
  onChange,
  disabled = false,
  unknownLabel = "A doc you cannot read here",
}: IssueSpecDocPickerProps) {
  const known = value === null || candidates.some((entry) => entry.id === value);
  return (
    <div {...stylex.props(styles.field)}>
      <NativeSelect
        aria-label="Spec doc"
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
      >
        <option value="">No spec</option>
        {known ? null : <option value={value ?? ""}>{unknownLabel}</option>}
        {candidates.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.key} · {entry.title === "" ? "Untitled" : entry.title}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
