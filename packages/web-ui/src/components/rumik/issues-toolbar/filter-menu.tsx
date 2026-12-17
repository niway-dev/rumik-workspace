import * as stylex from "@stylexjs/stylex";
import { Check, Filter } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { filterGroupIcon } from "./field-icons";
import type { FilterMenuGroup } from "./types";

const styles = stylex.create({
  // Closed: a plain icon and label. Open: the same button with a border, like the design.
  trigger: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: "transparent",
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "12px",
    gap: "6px",
    height: "24px",
    paddingInline: "8px",
  },
  triggerOpen: { borderColor: v5.line },
  // The popover's own padding is dropped so the panel is the design's 432px.
  popup: { padding: "0", width: "432px" },
  body: { display: "flex", flexDirection: "column", width: "432px" },
  panes: { display: "flex", minWidth: 0 },
  optionName: { alignItems: "center", display: "inline-flex", minWidth: 0 },
  fields: {
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    padding: "5px",
    width: "168px",
  },
  values: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    maxHeight: "300px",
    minWidth: 0,
    overflowY: "auto",
    padding: "5px",
    flex: "1 1 auto",
  },
  item: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "12.5px",
    gap: "8px",
    height: "30px",
    justifyContent: "space-between",
    paddingInline: "8px",
    textAlign: "start",
    width: "100%",
  },
  itemOn: { color: v5.ink, fontWeight: 500 },
  itemLabel: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  itemIcon: { color: v5.ink2, flexShrink: 0 },
  fieldName: { alignItems: "center", display: "inline-flex", gap: "8px", minWidth: 0 },
  count: { color: v5Accent.acc, fontFamily: v5.fontMono, fontSize: "11px" },
  box: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    flexShrink: 0,
    height: "14px",
    justifyContent: "center",
    marginInlineEnd: "8px",
    width: "14px",
  },
  boxOn: { backgroundColor: v5Accent.acc, borderColor: v5Accent.acc, color: v5.ctaInk },
  empty: { color: v5.ink2, fontSize: "12px", padding: "8px" },
  footer: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    justifyContent: "flex-end",
    padding: "6px",
  },
});

export type FilterMenuProps = {
  groups: readonly FilterMenuGroup[];
  /** The whole new selection of one field; an empty list removes the filter. */
  onChange(field: string, selected: string[]): void;
  onClear(): void;
};

/** Moves focus to the next or previous item of a list, so the arrow keys work inside a pane. */
function moveFocus(event: KeyboardEvent<HTMLElement>, selector: string) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(selector));
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (items.length === 0) return;
  event.preventDefault();
  const next = event.key === "ArrowDown" ? at + 1 : at - 1;
  items[(next + items.length) % items.length]?.focus();
}

/**
 * The `Filter` button and its popover: fields on the left (with the count selected in each),
 * the hovered or selected field's options on the right as checkboxes. Arrow keys move through a
 * pane, Space or Enter checks an option, Escape closes. Checkboxes are styled buttons, not native
 * inputs, so the product's look holds.
 */
export function FilterMenu({ groups, onChange, onClear }: FilterMenuProps) {
  const [open, setOpen] = useState(false);
  const [activeField, setActiveField] = useState<string | null>(null);
  const active = groups.find((group) => group.field === activeField) ?? groups[0];
  const anySelected = groups.some((group) => group.selected.length > 0);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Filter"
        {...stylex.props(styles.trigger, open && styles.triggerOpen)}
      >
        <Filter size={14} aria-hidden />
        <span>Filter</span>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={8} aria-label="Filter issues" style={styles.popup}>
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.panes)}>
            <div
              role="tablist"
              aria-orientation="vertical"
              aria-label="Filter fields"
              onKeyDown={(event) => moveFocus(event, '[role="tab"]')}
              {...stylex.props(styles.fields)}
            >
              {groups.map((group) => {
                const count = group.selected.length;
                const selected = group.field === active?.field;
                const Icon = filterGroupIcon(group);
                return (
                  <button
                    key={group.field}
                    type="button"
                    role="tab"
                    data-field={group.field}
                    aria-selected={selected}
                    onMouseEnter={() => setActiveField(group.field)}
                    onFocus={() => setActiveField(group.field)}
                    onClick={() => setActiveField(group.field)}
                    {...stylex.props(styles.item, selected && styles.itemOn)}
                  >
                    <span {...stylex.props(styles.fieldName)}>
                      {Icon ? (
                        <Icon size={13} aria-hidden {...stylex.props(styles.itemIcon)} />
                      ) : null}
                      <span {...stylex.props(styles.itemLabel)}>{group.label}</span>
                    </span>
                    {count > 0 ? <span {...stylex.props(styles.count)}>{count}</span> : null}
                  </button>
                );
              })}
            </div>
            <div
              role="group"
              aria-label={active ? `${active.label} values` : "Values"}
              onKeyDown={(event) => moveFocus(event, '[role="checkbox"]')}
              {...stylex.props(styles.values)}
            >
              {active === undefined || active.options.length === 0 ? (
                <span {...stylex.props(styles.empty)}>Nothing to filter by yet</span>
              ) : (
                active.options.map((option) => {
                  const checked = active.selected.includes(option.value);
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() =>
                        onChange(
                          active.field,
                          checked
                            ? active.selected.filter((value) => value !== option.value)
                            : [...active.selected, option.value],
                        )
                      }
                      {...stylex.props(styles.item, checked && styles.itemOn)}
                    >
                      <span {...stylex.props(styles.optionName)}>
                        <span {...stylex.props(styles.box, checked && styles.boxOn)}>
                          {checked ? <Check size={10} aria-hidden /> : null}
                        </span>
                        <span {...stylex.props(styles.itemLabel)}>{option.label}</span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
          {anySelected ? (
            <div {...stylex.props(styles.footer)}>
              <Button size="sm" variant="ghost" onClick={onClear}>
                Clear filters
              </Button>
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
