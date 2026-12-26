import * as stylex from "@stylexjs/stylex";
import { CalendarDays, Kanban, List } from "lucide-react";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  group: {
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    flexShrink: 0,
    padding: "1px",
  },
  button: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink3,
    cursor: { ":disabled": "default", default: "pointer" },
    display: "inline-flex",
    height: "20px",
    justifyContent: "center",
    width: "24px",
  },
  on: { backgroundColor: v5.hov, color: v5.ink },
});

export type LayoutToggleProps = {
  value: "board" | "list" | "calendar";
  /** Grouping other than by status has no board: the board button is then hidden. */
  boardOffered: boolean;
  onChange(value: "board" | "list" | "calendar"): void;
};

const LABELS = { board: "Board", list: "List", calendar: "Calendar" } as const;
const ICONS = { board: Kanban, list: List, calendar: CalendarDays } as const;

/** Board / list / calendar segmented icon toggle. */
export function LayoutToggle({ value, boardOffered, onChange }: LayoutToggleProps) {
  const options = boardOffered
    ? (["board", "list", "calendar"] as const)
    : (["list", "calendar"] as const);
  return (
    <div role="group" aria-label="Layout" {...stylex.props(styles.group)}>
      {options.map((option) => {
        const on = value === option;
        const Icon = ICONS[option];
        return (
          <button
            key={option}
            type="button"
            aria-label={LABELS[option]}
            aria-pressed={on}
            title={LABELS[option]}
            onClick={() => onChange(option)}
            {...stylex.props(styles.button, on && styles.on)}
          >
            <Icon size={13} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}
