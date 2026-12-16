import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { DatePicker } from "./date-picker";

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "6px" },
  field: { alignItems: "center", display: "flex", gap: "8px" },
  label: { color: v5.ink3, fontSize: "12px", width: "70px" },
  error: { color: v5.danger, fontSize: "12px", margin: 0 },
});

export type DatePatch = { startDate?: string | null; dueDate?: string | null };

export type IssueDateFieldsProps = {
  startDate: string | null;
  dueDate: string | null;
  disabled?: boolean;
  /** A valid change only; an out-of-order pair never reaches it. */
  onChange(patch: DatePatch): void;
};

type Field = "startDate" | "dueDate";

const ERROR = "Start date must be on or before the due date.";

/**
 * Start and due date fields, each a `DatePicker` (presets and Clear live in its popup). They refuse
 * a start after the due date: the rejected day stays on its trigger next to an error until the
 * member fixes it.
 */
export function IssueDateFields({
  startDate,
  dueDate,
  disabled = false,
  onChange,
}: IssueDateFieldsProps) {
  // The rejected value stays visible next to its error until the member fixes it.
  const [rejected, setRejected] = useState<{ field: Field; value: string } | null>(null);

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

  const row = (field: Field, label: string, stored: string | null) => (
    <div {...stylex.props(styles.field)}>
      <span aria-hidden="true" {...stylex.props(styles.label)}>
        {label}
      </span>
      <DatePicker
        label={label}
        value={shown(field, stored)}
        disabled={disabled}
        onChange={(next) => commit(field, next)}
      />
    </div>
  );

  return (
    <div {...stylex.props(styles.root)}>
      {row("startDate", "Start date", startDate)}
      {row("dueDate", "Due date", dueDate)}
      {rejected ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {ERROR}
        </p>
      ) : null}
    </div>
  );
}
