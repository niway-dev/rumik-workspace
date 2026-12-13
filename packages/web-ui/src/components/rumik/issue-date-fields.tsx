import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "6px" },
  field: { alignItems: "center", display: "flex", gap: "8px" },
  label: { color: v5.ink3, fontSize: "12px", width: "70px" },
  input: {
    backgroundColor: "var(--background)",
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "13px",
    height: "28px",
    paddingInline: "6px",
  },
  clear: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink3,
    cursor: "pointer",
    fontSize: "12px",
  },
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

/** Start and due date inputs with clear buttons; they refuse a start after the due date. */
export function IssueDateFields({
  startDate,
  dueDate,
  disabled = false,
  onChange,
}: IssueDateFieldsProps) {
  const base = useId();
  // The rejected value stays visible next to its error until the member fixes it.
  const [rejected, setRejected] = useState<{ field: Field; value: string } | null>(null);

  const commit = (field: Field, value: string) => {
    const next = value;
    const start = field === "startDate" ? next : startDate;
    const due = field === "dueDate" ? next : dueDate;
    if (start !== null && due !== null && start > due) {
      setRejected({ field, value });
      return;
    }
    setRejected(null);
    onChange({ [field]: next });
  };

  const shown = (field: Field, stored: string | null) =>
    rejected?.field === field ? rejected.value : (stored ?? "");

  const row = (field: Field, label: string, clearLabel: string, stored: string | null) => (
    <div {...stylex.props(styles.field)}>
      <label htmlFor={`${base}-${field}`} {...stylex.props(styles.label)}>
        {label}
      </label>
      <input
        id={`${base}-${field}`}
        type="date"
        disabled={disabled}
        value={shown(field, stored)}
        onChange={(event) => {
          // A browser reports "" while a half-typed date is incomplete; only the Clear button clears.
          if (event.target.value !== "") commit(field, event.target.value);
        }}
        {...stylex.props(styles.input)}
      />
      {stored !== null || rejected?.field === field ? (
        <button
          type="button"
          disabled={disabled}
          aria-label={clearLabel}
          onClick={() => {
            setRejected(null);
            if (stored !== null) onChange({ [field]: null });
          }}
          {...stylex.props(styles.clear)}
        >
          Clear
        </button>
      ) : null}
    </div>
  );

  return (
    <div {...stylex.props(styles.root)}>
      {row("startDate", "Start date", "Clear start date", startDate)}
      {row("dueDate", "Due date", "Clear due date", dueDate)}
      {rejected ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {ERROR}
        </p>
      ) : null}
    </div>
  );
}
