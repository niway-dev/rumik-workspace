import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { DatePicker } from "./date-picker";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "6px" },
  field: { alignItems: "center", display: "flex", gap: "8px" },
  // The peek's one-line form: "Start Dec 14" "Due Dec 22" as borderless chips.
  chips: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "2px 6px" },
  chipField: { alignItems: "center", display: "inline-flex", gap: "2px" },
  chipLabel: { color: v5.ink3, fontSize: typeScale.label },
  pulled: { marginInlineStart: "-8px" },
  label: { color: v5.ink3, fontSize: typeScale.small, width: "70px" },
  error: { color: v5.danger, fontSize: typeScale.small, margin: 0 },
  errorRow: { flexBasis: "100%", marginInlineStart: "8px" },
});

export type DatePatch = { startDate?: string | null; dueDate?: string | null };

export type IssueDateFieldsProps = {
  startDate: string | null;
  dueDate: string | null;
  disabled?: boolean;
  /**
   * `field` (default) stacks two labeled, bordered triggers; `chip` puts them on one line as
   * borderless property buttons, the peek's look.
   */
  variant?: "field" | "chip";
  /** A valid change only; an out-of-order pair never reaches it. */
  onChange(patch: DatePatch): void;
};

type Field = "startDate" | "dueDate";

/**
 * Start and due date fields, each a `DatePicker` (presets and Clear live in its popup). They refuse
 * a start after the due date: the rejected day stays on its trigger next to an error until the
 * member fixes it.
 */
export function IssueDateFields({
  startDate,
  dueDate,
  disabled = false,
  variant = "field",
  onChange,
}: IssueDateFieldsProps) {
  // The rejected value stays visible next to its error until the member fixes it.
  const [rejected, setRejected] = useState<{ field: Field; value: string } | null>(null);
  const copy = useUiCopy().issues.dates;

  const commit = (field: Field, next: string | null) => {
    const start = field === "startDate" ? next : startDate;
    const due = field === "dueDate" ? next : dueDate;
    if (next === null && (field === "startDate" ? startDate : dueDate) === null) {
      // Clearing a rejected day that was never stored: only the error goes away.
      setRejected(null);
      return;
    }
    if (next !== null && start !== null && due !== null && start > due) {
      setRejected({ field, value: next });
      return;
    }
    setRejected(null);
    onChange({ [field]: next });
  };

  const shown = (field: Field, stored: string | null) =>
    rejected?.field === field ? rejected.value : stored;

  const chip = variant === "chip";
  const row = (field: Field, label: string, short: string, stored: string | null) => (
    <div {...stylex.props(chip ? styles.chipField : styles.field)}>
      <span aria-hidden="true" {...stylex.props(chip ? styles.chipLabel : styles.label)}>
        {chip ? short : label}
      </span>
      <DatePicker
        label={label}
        variant={chip ? "chip" : "field"}
        placeholder={chip ? copy.none : undefined}
        value={shown(field, stored)}
        disabled={disabled}
        onChange={(next) => commit(field, next)}
      />
    </div>
  );

  return (
    <div {...stylex.props(chip ? styles.chips : styles.root, chip && styles.pulled)}>
      {row("startDate", copy.startDate, copy.start, startDate)}
      {row("dueDate", copy.dueDate, copy.due, dueDate)}
      {rejected ? (
        <p role="alert" {...stylex.props(styles.error, chip && styles.errorRow)}>
          {copy.order}
        </p>
      ) : null}
    </div>
  );
}
