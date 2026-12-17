import * as stylex from "@stylexjs/stylex";
import { Kanban, List } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  group: {
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    flexShrink: 0,
    padding: "1px",
  },
  button: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: "4px",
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
  value: "board" | "list";
  /** Grouping other than by status has no board: the board button is then hidden. */
  boardOffered: boolean;
  onChange(value: "board" | "list"): void;
};

/** Board / list segmented icon toggle. */
export function LayoutToggle({ value, boardOffered, onChange }: LayoutToggleProps) {
  const options = boardOffered ? (["board", "list"] as const) : (["list"] as const);
  return (
    <div role="group" aria-label="Layout" {...stylex.props(styles.group)}>
      {options.map((option) => {
        const on = value === option;
        const Icon = option === "board" ? Kanban : List;
        return (
          <button
            key={option}
            type="button"
            aria-label={option === "board" ? "Board" : "List"}
            aria-pressed={on}
            title={option === "board" ? "Board" : "List"}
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
