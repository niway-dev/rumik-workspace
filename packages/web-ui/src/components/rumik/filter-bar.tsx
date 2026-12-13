import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";

const styles = stylex.create({
  root: { alignItems: "flex-start", display: "flex", flexWrap: "wrap", gap: "6px" },
  group: { position: "relative" },
  summary: {
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    fontSize: "12px",
    listStyle: "none",
    paddingBlock: "4px",
    paddingInline: "10px",
  },
  summaryOn: { backgroundColor: v5.line, fontWeight: 600 },
  menu: {
    backgroundColor: "var(--background)",
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    insetBlockStart: "100%",
    marginBlockStart: "4px",
    maxHeight: "260px",
    minWidth: "180px",
    overflowY: "auto",
    padding: "8px",
    position: "absolute",
    zIndex: 20,
  },
  option: { alignItems: "center", color: v5.ink, display: "flex", fontSize: "12px", gap: "8px" },
});

export type FilterBarGroup = {
  field: string;
  label: string;
  options: readonly { value: string; label: string }[];
  selected: readonly string[];
};

export type FilterBarProps = {
  groups: readonly FilterBarGroup[];
  /** The whole new selection of one field; an empty list removes the filter. */
  onChange(field: string, selected: string[]): void;
  onClear(): void;
};

/** One checkbox dropdown per filter field, native `<details>` so it works from the keyboard. */
export function FilterBar({ groups, onChange, onClear }: FilterBarProps) {
  const anySelected = groups.some((group) => group.selected.length > 0);
  return (
    <div role="group" aria-label="Filters" {...stylex.props(styles.root)}>
      {groups.map((group) => {
        const count = group.selected.length;
        return (
          <details key={group.field} {...stylex.props(styles.group)}>
            <summary {...stylex.props(styles.summary, count > 0 && styles.summaryOn)}>
              {count > 0 ? `${group.label} (${count})` : group.label}
            </summary>
            <div {...stylex.props(styles.menu)}>
              {group.options.length === 0 ? (
                <span {...stylex.props(styles.option)}>Nothing to filter by yet</span>
              ) : (
                group.options.map((option) => {
                  const checked = group.selected.includes(option.value);
                  return (
                    <label key={option.value} {...stylex.props(styles.option)}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          onChange(
                            group.field,
                            checked
                              ? group.selected.filter((value) => value !== option.value)
                              : [...group.selected, option.value],
                          )
                        }
                      />
                      {option.label}
                    </label>
                  );
                })
              )}
            </div>
          </details>
        );
      })}
      {anySelected ? (
        <Button size="sm" variant="ghost" onClick={onClear}>
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}
