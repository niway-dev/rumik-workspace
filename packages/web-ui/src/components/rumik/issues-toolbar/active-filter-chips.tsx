import * as stylex from "@stylexjs/stylex";
import { X } from "lucide-react";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { useUiCopy } from "../../../lib/copy/context";
import { filterGroupIcon } from "./field-icons";
import { FilterOptionGlyph } from "./filter-option-glyph";
import { FilterOptionItems, moveFocus } from "./filter-option-list";
import { useLocalizedFilterGroups } from "./localize";
import type { FilterMenuGroup } from "./types";

const styles = stylex.create({
  row: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px", minWidth: 0 },
  chip: {
    alignItems: "stretch",
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    flexShrink: 0,
    fontSize: typeScale.small,
    height: "24px",
    maxWidth: "100%",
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
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    borderStyle: "none",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    fontWeight: 500,
    maxWidth: "260px",
    minWidth: 0,
  },
  valueOpen: { backgroundColor: v5.hov },
  valueText: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  glyphs: { display: "inline-flex", flexShrink: 0, gap: "2px" },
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
  popup: { padding: "0", width: "260px" },
  search: {
    backgroundColor: "transparent",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: typeScale.label,
    height: "36px",
    outline: "none",
    paddingInline: "12px",
    width: "100%",
    "::placeholder": { color: v5.ink3 },
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    maxHeight: "300px",
    overflowY: "auto",
    padding: "5px",
  },
  separator: { backgroundColor: v5.line, flexShrink: 0, height: "1px", marginBlock: "4px" },
  empty: { color: v5.ink2, fontSize: typeScale.small, padding: "8px" },
});

/** How many of the selected values show their glyph in the chip; the names list them all. */
const GLYPHS_SHOWN = 3;

export type ActiveFilterChipsProps = {
  groups: readonly FilterMenuGroup[];
  /** The whole new selection of one field; an empty list removes its filter. */
  onChange(field: string, selected: string[]): void;
};

/**
 * One segmented chip per field that is filtered: `Status | is any of | ◔ Backlog, ◑ In Progress | ×`.
 * The value segment opens that field's picker, so a value is added or removed without going back
 * to the Filter menu.
 */
export function ActiveFilterChips({ groups: given, onChange }: ActiveFilterChipsProps) {
  const copy = useUiCopy().issues.toolbar;
  const groups = useLocalizedFilterGroups(given);
  // The chip whose picker is open stays while its last value is unchecked, so the list does not
  // vanish under the pointer; it goes when the picker closes.
  const [openField, setOpenField] = useState<string | null>(null);
  const filtered = groups.filter((group) => group.selected.length > 0 || group.field === openField);
  if (filtered.length === 0) return null;
  return (
    <div role="list" aria-label={copy.activeFilters} {...stylex.props(styles.row)}>
      {filtered.map((group) => (
        <FilterChip
          key={group.field}
          group={group}
          open={group.field === openField}
          onOpenChange={(next) => setOpenField(next ? group.field : null)}
          onChange={onChange}
        />
      ))}
    </div>
  );
}

function FilterChip({
  group,
  open,
  onOpenChange,
  onChange,
}: {
  group: FilterMenuGroup;
  open: boolean;
  onOpenChange(open: boolean): void;
  onChange: ActiveFilterChipsProps["onChange"];
}) {
  const copy = useUiCopy().issues.toolbar;
  const [query, setQuery] = useState("");
  // The order the picker opened with: checking a value does not move it under the pointer.
  const [pinned, setPinned] = useState<readonly string[]>(group.selected);
  const selectedOptions = group.selected.map(
    (value) => group.options.find((option) => option.value === value) ?? { value, label: value },
  );
  const names = selectedOptions.map((option) => option.label);
  const summary = names.length > 0 ? names.join(", ") : copy.noValues;
  const Icon = filterGroupIcon(group);

  const needle = query.trim().toLowerCase();
  const matches = group.options.filter(
    (option) => needle === "" || option.label.toLowerCase().includes(needle),
  );
  const top = matches.filter((option) => pinned.includes(option.value));
  const rest = matches.filter((option) => !pinned.includes(option.value));

  return (
    <div role="listitem" {...stylex.props(styles.chip)}>
      <span {...stylex.props(styles.segment, styles.property)}>
        {Icon ? <Icon size={12} aria-hidden {...stylex.props(styles.propertyIcon)} /> : null}
        {group.label}
      </span>
      <span {...stylex.props(styles.segment, styles.operator)}>
        {names.length > 1 ? copy.isAnyOf : copy.is}
      </span>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setPinned(group.selected);
            setQuery("");
          }
          onOpenChange(next);
        }}
      >
        <PopoverTrigger
          aria-label={copy.changeValues({ label: group.label, summary })}
          title={summary}
          {...stylex.props(styles.segment, styles.value, open && styles.valueOpen)}
        >
          <span {...stylex.props(styles.glyphs)}>
            {selectedOptions.slice(0, GLYPHS_SHOWN).map((option) => (
              <FilterOptionGlyph key={option.value} field={group.field} option={option} />
            ))}
          </span>
          <span {...stylex.props(styles.valueText)}>{summary}</span>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={6}
          aria-label={copy.values({ label: group.label })}
          style={styles.popup}
        >
          <input
            aria-label={copy.filterValues({ label: group.label })}
            placeholder={`${group.label}…`}
            value={query}
            autoFocus
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown") return;
              event.preventDefault();
              event.currentTarget.parentElement
                ?.querySelector<HTMLElement>('[role="checkbox"]')
                ?.focus();
            }}
            {...stylex.props(styles.search)}
          />
          <div
            role="group"
            aria-label={copy.values({ label: group.label })}
            onKeyDown={(event) => moveFocus(event, '[role="checkbox"]')}
            {...stylex.props(styles.list)}
          >
            {matches.length === 0 ? (
              <span {...stylex.props(styles.empty)}>{copy.noMatchingValues}</span>
            ) : null}
            <FilterOptionItems group={group} options={top} onChange={onChange} />
            {top.length > 0 && rest.length > 0 ? (
              <div role="separator" {...stylex.props(styles.separator)} />
            ) : null}
            <FilterOptionItems group={group} options={rest} onChange={onChange} />
          </div>
        </PopoverContent>
      </Popover>
      <button
        type="button"
        aria-label={copy.removeFilter({ label: group.label })}
        onClick={() => onChange(group.field, [])}
        {...stylex.props(styles.remove)}
      >
        <X size={11} aria-hidden />
      </button>
    </div>
  );
}
