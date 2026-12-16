import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "../ui/combobox";

// Inline, because the vendored popup pins min-width to the anchor through its own class.
const POPUP_STYLE = { minWidth: "220px" } as const;

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: v5.chip },
    borderColor: { ":focus-visible": v5.ink3, default: v5.line },
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "12px",
    gap: "6px",
    height: "26px",
    // The vendored trigger is an icon pinned inside an input (absolute, centred): undo that here.
    insetInlineEnd: "auto",
    position: "relative",
    top: "auto",
    transform: "none",
    maxWidth: "220px",
    outline: "none",
    paddingInline: "8px",
    whiteSpace: "nowrap",
    width: "auto",
  },
  triggerSet: { color: v5.ink },
  // The peek's property button (v7 Pickers `pbtn`): no border, tinted on hover and focus, pulled
  // left by its padding so the text lines up with the column.
  triggerProperty: {
    backgroundColor: { ":focus-visible": v5.hov, ":hover": v5.hov, default: "transparent" },
    borderColor: { ":focus-visible": v5.ink3, default: "transparent" },
    borderRadius: radii.chip,
    color: v5.ink,
    fontSize: "13px",
    marginInlineStart: "-8px",
    maxWidth: "260px",
  },
  triggerDisabled: { cursor: "default", opacity: 0.6 },
  empty: { color: v5.ink3 },
  text: { overflow: "hidden", textOverflow: "ellipsis" },
  icon: { alignItems: "center", display: "inline-flex", flexShrink: 0 },
  search: { fontSize: "12.5px" },
  option: { alignItems: "center", display: "flex", gap: "8px", minWidth: 0 },
});

/** One choice of a chip picker. `value` is unique within the picker; `""` is the "none" choice. */
export type ChipOption = { value: string; label: string; icon?: ReactNode };

type Common = {
  /** The field's name, the accessible name of the chip ("Status", "Assignee"). */
  label: string;
  options: ChipOption[];
  /** The search field's placeholder inside the popup. */
  searchPlaceholder?: string;
  /**
   * `chip` (default) is the bordered chip of the New issue modal; `property` is the borderless
   * button of the peek's property column.
   */
  variant?: "chip" | "property";
  disabled?: boolean;
};

export type ChipPickerProps =
  | (Common & {
      multiple?: false;
      value: string;
      onChange(value: string): void;
    })
  | (Common & {
      multiple: true;
      value: string[];
      onChange(value: string[]): void;
      /** What the chip says when nothing is picked ("Labels"). */
      emptyText: string;
    });

/**
 * A compact chip that opens a searchable list, for the New issue modal. Built on the vendored
 * Base UI combobox: the chip is the trigger, the search field lives in the popup, arrows move,
 * Enter picks and Esc closes only the popup (the dialog under it stays open).
 */
export function ChipPicker(props: ChipPickerProps) {
  const { label, options, searchPlaceholder, variant = "chip", disabled = false } = props;
  const property = variant === "property";
  const byValue = new Map(options.map((option) => [option.value, option]));
  const labelOf = (value: string) => byValue.get(value)?.label ?? value;

  let shown: ReactNode;
  let summary: string;
  let isSet: boolean;
  if (props.multiple) {
    const picked = props.value.map(labelOf);
    isSet = picked.length > 0;
    summary = isSet ? picked.join(", ") : "none";
    const first = props.value.length === 0 ? undefined : byValue.get(props.value[0] as string);
    const iconOf = (node: ReactNode) =>
      node === undefined ? null : (
        <span aria-hidden {...stylex.props(styles.icon)}>
          {node}
        </span>
      );
    // The property button shows the first pick and a count ("sync +1"); the chip, a count only.
    shown = property ? (
      <>
        {iconOf(first?.icon)}
        <span {...stylex.props(styles.text, picked.length === 0 && styles.empty)}>
          {picked.length === 0
            ? props.emptyText
            : picked.length === 1
              ? picked[0]
              : `${picked[0]} +${picked.length - 1}`}
        </span>
      </>
    ) : picked.length === 0 ? (
      props.emptyText
    ) : picked.length === 1 ? (
      picked[0]
    ) : (
      `${picked.length} ${label.toLowerCase()}`
    );
  } else {
    const option = byValue.get(props.value);
    isSet = props.value !== "";
    summary = option?.label ?? "none";
    shown = (
      <>
        {option?.icon === undefined ? null : (
          <span aria-hidden {...stylex.props(styles.icon)}>
            {option.icon}
          </span>
        )}
        <span {...stylex.props(styles.text, property && props.value === "" && styles.empty)}>
          {option?.label ?? ""}
        </span>
      </>
    );
  }

  const list = (
    <ComboboxContent style={POPUP_STYLE}>
      <ComboboxInput
        showTrigger={false}
        placeholder={searchPlaceholder ?? `${label}…`}
        aria-label={`Search ${label.toLowerCase()}`}
        style={styles.search}
      />
      <ComboboxEmpty>No matches</ComboboxEmpty>
      <ComboboxList>
        {(value: string) => {
          const option = byValue.get(value);
          return (
            <ComboboxItem key={value} value={value}>
              <span {...stylex.props(styles.option)}>
                {option?.icon === undefined ? null : (
                  <span aria-hidden {...stylex.props(styles.icon)}>
                    {option.icon}
                  </span>
                )}
                <span {...stylex.props(styles.text)}>{option?.label ?? value}</span>
              </span>
            </ComboboxItem>
          );
        }}
      </ComboboxList>
    </ComboboxContent>
  );

  const trigger = (
    <ComboboxTrigger
      aria-label={`${label}: ${summary}`}
      disabled={disabled}
      // The wrapper merges `style` through `stylex.props`, so StyleX styles are what it takes.
      style={
        [
          styles.trigger,
          isSet && styles.triggerSet,
          property && styles.triggerProperty,
          disabled && styles.triggerDisabled,
        ] as never
      }
    >
      {shown}
    </ComboboxTrigger>
  );

  const items = options.map((option) => option.value);
  if (props.multiple) {
    return (
      <Combobox
        multiple
        autoHighlight
        disabled={disabled}
        items={items}
        value={props.value}
        itemToStringLabel={labelOf}
        onValueChange={(next) => props.onChange((next as string[] | null) ?? [])}
      >
        {trigger}
        {list}
      </Combobox>
    );
  }
  return (
    <Combobox
      // Highlight the first match while filtering, so Enter alone picks it.
      autoHighlight
      disabled={disabled}
      items={items}
      value={props.value}
      itemToStringLabel={labelOf}
      onValueChange={(next) => {
        // A click on the picked item again would clear it: a single picker always keeps a value.
        if (typeof next === "string") props.onChange(next);
      }}
    >
      {trigger}
      {list}
    </Combobox>
  );
}
