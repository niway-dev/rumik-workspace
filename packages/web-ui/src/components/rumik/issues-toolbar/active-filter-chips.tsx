import * as stylex from "@stylexjs/stylex";
import { X } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { filterGroupIcon } from "./field-icons";
import type { FilterMenuGroup } from "./types";

const styles = stylex.create({
  row: { alignItems: "center", display: "flex", gap: "6px", minWidth: 0 },
  chip: {
    alignItems: "stretch",
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "12px",
    height: "24px",
    overflow: "hidden",
  },
  segment: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    gap: "5px",
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  property: { color: v5.ink2 },
  propertyIcon: { color: v5.ink2, flexShrink: 0 },
  operator: {
    color: v5.ink3,
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
  },
  value: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    fontWeight: 500,
    maxWidth: "240px",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  remove: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    borderStyle: "none",
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    paddingInline: "6px",
  },
});

export type ActiveFilterChipsProps = {
  groups: readonly FilterMenuGroup[];
  /** Removes one field's filter: the field gets an empty selection. */
  onChange(field: string, selected: string[]): void;
};

/** One segmented chip per field that is filtered: `Status | is any of | Backlog, In Progress | ×`. */
export function ActiveFilterChips({ groups, onChange }: ActiveFilterChipsProps) {
  const filtered = groups.filter((group) => group.selected.length > 0);
  if (filtered.length === 0) return null;
  return (
    <div role="list" aria-label="Active filters" {...stylex.props(styles.row)}>
      {filtered.map((group) => {
        const names = group.selected.map(
          (value) => group.options.find((option) => option.value === value)?.label ?? value,
        );
        const Icon = filterGroupIcon(group);
        return (
          <div role="listitem" key={group.field} {...stylex.props(styles.chip)}>
            <span {...stylex.props(styles.segment, styles.property)}>
              {Icon ? <Icon size={12} aria-hidden {...stylex.props(styles.propertyIcon)} /> : null}
              {group.label}
            </span>
            <span {...stylex.props(styles.segment, styles.operator)}>
              {names.length > 1 ? "is any of" : "is"}
            </span>
            <span title={names.join(", ")} {...stylex.props(styles.segment, styles.value)}>
              {names.join(", ")}
            </span>
            <button
              type="button"
              aria-label={`Remove ${group.label} filter`}
              onClick={() => onChange(group.field, [])}
              {...stylex.props(styles.remove)}
            >
              <X size={11} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}
