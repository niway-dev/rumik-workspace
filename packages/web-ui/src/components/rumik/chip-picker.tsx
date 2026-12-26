import * as stylex from "@stylexjs/stylex";
import { ChevronDown } from "lucide-react";
import { useState, useRef } from "react";
import type { ReactNode } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { fieldText, typeScale } from "@rumik/tokens/type.stylex";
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
import { useUiCopy } from "../../lib/copy/context";

// Inline, because the vendored popup pins min-width to the anchor through its own class.
const POPUP_STYLE = { minWidth: "220px" } as const;

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: v5.chip },
    borderColor: { ":focus-visible": v5.ink3, default: v5.line },
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.small,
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
  // The peek's plain value (status, assignee, estimate): no border, tinted on hover and focus,
  // pulled left by its padding so the text lines up with the column.
  triggerPlain: {
    backgroundColor: { ":focus-visible": v5.hov, ":hover": v5.hov, default: "transparent" },
    borderColor: { ":focus-visible": v5.ink3, default: "transparent" },
    borderRadius: radii.chip,
    color: v5.ink,
    fontSize: typeScale.ui,
    marginInlineStart: "-8px",
    maxWidth: "260px",
  },
  // The peek's property pill (v5 Main `.chip`): a 22px bordered, tinted chip. The hover keeps the
  // tint and only draws the border darker, as the design does.
  triggerPill: {
    backgroundColor: { ":focus-visible": v5.chip, ":hover": v5.chip, default: v5.chip },
    borderColor: { ":focus-visible": v5.ink3, ":hover": v5.line2, default: v5.line },
    borderRadius: radii.chip,
    color: v5.ink,
    height: "22px",
    maxWidth: "260px",
    paddingInline: "7px",
  },
  triggerCode: {
    backgroundColor: { ":focus-visible": v5.hov, ":hover": v5.hov, default: "transparent" },
    borderColor: "transparent",
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    gap: "4px",
    height: "24px",
    paddingInline: "6px",
  },
  chevron: { color: v5.ink3, flexShrink: 0 },
  triggerDisabled: { cursor: "default", opacity: 0.6 },
  empty: { color: v5.ink3 },
  text: { overflow: "hidden", textOverflow: "ellipsis" },
  icon: { alignItems: "center", display: "inline-flex", flexShrink: 0 },
  search: { fontSize: { default: typeScale.label, "@media (pointer: coarse)": fieldText.touch } },
  option: { alignItems: "center", display: "flex", gap: "8px", minWidth: 0 },
  // A square checkbox drawn with spans (no native control), for the multiple picker's rows.
  checkbox: {
    alignItems: "center",
    borderColor: v5.ink3,
    borderRadius: "3px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ctaInk,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "9px",
    height: "12px",
    justifyContent: "center",
    width: "12px",
  },
  checkboxOn: { backgroundColor: v5.ink, borderColor: v5.ink },
  createReason: {
    color: v5.ink3,
    fontSize: typeScale.small,
    marginInlineStart: "auto",
    whiteSpace: "nowrap",
  },
  createError: {
    color: v5.danger,
    fontSize: typeScale.small,
    paddingBlock: "4px",
    paddingInline: "8px",
  },
});

/** The row that creates the typed name; it is never a real option value. */
const CREATE_VALUE = "\u0000create";

/** One choice of a chip picker. `value` is unique within the picker; `""` is the "none" choice. */
export type ChipOption = { value: string; label: string; icon?: ReactNode };

type Common = {
  /** The field's name, the accessible name of the chip ("Status", "Assignee"). */
  label: string;
  options: ChipOption[];
  /** The search field's placeholder inside the popup. */
  searchPlaceholder?: string;
  /**
   * `chip` (default) is the bordered chip of the New issue modal; `property` is the bordered pill
   * of the peek's property column (priority, project, labels); `plain` is the borderless button of
   * the peek's other values (status, assignee, estimate); `code` is the muted mono label of a code
   * block header, with a chevron.
   */
  variant?: "chip" | "property" | "plain" | "code";
  /** Called whenever the popup opens or closes, with Base UI's reason, after state changes. */
  onOpenChange?: (open: boolean, reason: string) => void;
  disabled?: boolean;
  /**
   * Makes the picker creatable: a last row creates the typed name and selects the id that
   * `onCreate` resolves to. Leave it out and the picker only lists its options.
   */
  onCreate?: (name: string) => Promise<string | void>;
  /** The create row's text for the typed name (`+ Create project "X"`). */
  createLabel?: (name: string) => string;
  /** Shown on the create row, which is then disabled (for example "Needs a connection"). */
  createDisabledReason?: string;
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
 * A compact chip that opens a searchable list, for the New issue modal and the peek. Built on the
 * vendored Base UI combobox: the chip is the trigger, the search field lives in the popup, arrows
 * move, Enter picks and Esc closes only the popup (the dialog under it stays open).
 *
 * With `onCreate`, a row for a name that matches no option creates it. A multiple picker draws
 * checkboxes and lists the picked options first.
 */
export function ChipPicker(props: ChipPickerProps) {
  const {
    label,
    searchPlaceholder,
    variant = "chip",
    disabled = false,
    onCreate,
    createLabel: givenCreateLabel,
    createDisabledReason,
  } = props;
  const copy = useUiCopy().issues.picker;
  const createLabel = givenCreateLabel ?? ((name: string) => copy.create({ name }));
  // The peek's variants share the text rules: a set value's text, an empty one in muted ink.
  const inPeek = variant !== "chip";
  // Options created here stay listed until the caller's `options` carry them too.
  const [created, setCreated] = useState<ChipOption[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // A create pick closes the popup through Base UI; keep it open so a failure stays visible.
  const keepOpen = useRef(false);

  const allOptions = [
    ...props.options,
    ...created.filter((row) => !props.options.some((option) => option.value === row.value)),
  ];
  const byValue = new Map(allOptions.map((option) => [option.value, option]));
  const labelOf = (value: string) => byValue.get(value)?.label ?? value;
  const selected = new Set(props.multiple ? props.value : [props.value]);
  // The multiple picker lists its picks first; a single picker keeps the option order.
  const ordered = props.multiple
    ? [
        ...allOptions.filter((option) => selected.has(option.value)),
        ...allOptions.filter((option) => !selected.has(option.value)),
      ]
    : allOptions;

  const name = query.trim();
  const showCreate =
    onCreate !== undefined &&
    name !== "" &&
    !allOptions.some((option) => option.label.toLowerCase() === name.toLowerCase());
  const creatable = showCreate && !creating && createDisabledReason === undefined;

  let shown: ReactNode;
  let summary: string;
  let isSet: boolean;
  if (props.multiple) {
    const picked = props.value.map(labelOf);
    isSet = picked.length > 0;
    summary = isSet ? picked.join(", ") : copy.none;
    const first = props.value.length === 0 ? undefined : byValue.get(props.value[0] as string);
    const iconOf = (node: ReactNode) =>
      node === undefined ? null : (
        <span aria-hidden {...stylex.props(styles.icon)}>
          {node}
        </span>
      );
    // The peek button shows the first pick and a count ("sync +1"); the chip, a count only.
    shown = inPeek ? (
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
    summary = option?.label ?? copy.none;
    shown = (
      <>
        {option?.icon === undefined ? null : (
          <span aria-hidden {...stylex.props(styles.icon)}>
            {option.icon}
          </span>
        )}
        <span {...stylex.props(styles.text, inPeek && props.value === "" && styles.empty)}>
          {option?.label ?? ""}
        </span>
      </>
    );
  }

  // Picks an id: appended for a multiple picker, replacing the value for a single one.
  const select = (id: string) => {
    if (props.multiple) props.onChange([...props.value, id]);
    else props.onChange(id);
  };

  const startCreate = async () => {
    if (onCreate === undefined || !creatable) return;
    setCreating(true);
    setCreateError(null);
    try {
      const id = await onCreate(name);
      if (typeof id === "string") {
        setCreated((rows) => [
          ...rows.filter((row) => row.value !== id),
          { value: id, label: name },
        ]);
        select(id);
      }
      if (!props.multiple) setOpen(false);
    } catch (error) {
      setCreateError(
        error instanceof Error && error.message !== ""
          ? error.message
          : copy.createFailed({ name }),
      );
    } finally {
      setCreating(false);
      keepOpen.current = false;
    }
  };

  const list = (
    <ComboboxContent aria-label={label} style={POPUP_STYLE}>
      <ComboboxInput
        showTrigger={false}
        placeholder={searchPlaceholder ?? `${label}…`}
        aria-label={copy.search({ label: label.toLowerCase() })}
        style={styles.search}
      />
      <ComboboxEmpty>{copy.noMatches}</ComboboxEmpty>
      <ComboboxList>
        {(value: string) => {
          if (value === CREATE_VALUE) {
            return (
              <ComboboxItem key={CREATE_VALUE} value={CREATE_VALUE} disabled={!creatable}>
                <span {...stylex.props(styles.option)}>
                  <span {...stylex.props(styles.text)}>
                    {creating ? copy.creating({ name }) : createLabel(name)}
                  </span>
                  {createDisabledReason === undefined ? null : (
                    <span {...stylex.props(styles.createReason)}>{createDisabledReason}</span>
                  )}
                </span>
              </ComboboxItem>
            );
          }
          const option = byValue.get(value);
          const picked = selected.has(value);
          return (
            <ComboboxItem key={value} value={value} checkIndicator={!props.multiple}>
              <span {...stylex.props(styles.option)}>
                {props.multiple ? (
                  <span aria-hidden {...stylex.props(styles.checkbox, picked && styles.checkboxOn)}>
                    {picked ? "✓" : null}
                  </span>
                ) : null}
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
      {createError === null ? null : (
        <div role="alert" {...stylex.props(styles.createError)}>
          {createError}
        </div>
      )}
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
          variant === "property" && styles.triggerPill,
          variant === "plain" && styles.triggerPlain,
          variant === "code" && styles.triggerCode,
          disabled && styles.triggerDisabled,
        ] as never
      }
    >
      {shown}
      {variant === "code" ? (
        <ChevronDown size={12} aria-hidden {...stylex.props(styles.chevron)} />
      ) : null}
    </ComboboxTrigger>
  );

  // The create row is the last item; it is listed only while the typed name is new.
  const items = [...ordered.map((option) => option.value), ...(showCreate ? [CREATE_VALUE] : [])];
  const itemToStringLabel = (value: string) =>
    value === CREATE_VALUE ? createLabel(name) : labelOf(value);
  const onInputValueChange = (value: string) => {
    setQuery(value);
    setCreateError(null);
  };
  const onOpenChange = (next: boolean, details?: { reason?: string }) => {
    // The create pick closes the popup through Base UI; keep it open for the in-flight create.
    if (!next && keepOpen.current) return;
    setOpen(next);
    props.onOpenChange?.(next, details?.reason ?? "");
  };
  const onCreatePick = () => {
    keepOpen.current = true;
    void startCreate();
  };

  if (props.multiple) {
    return (
      <Combobox
        multiple
        autoHighlight
        disabled={disabled}
        items={items}
        open={open}
        onOpenChange={onOpenChange}
        value={props.value}
        itemToStringLabel={itemToStringLabel}
        onInputValueChange={onInputValueChange}
        onValueChange={(next) => {
          const values = (next as string[] | null) ?? [];
          if (values.includes(CREATE_VALUE)) {
            onCreatePick();
            return;
          }
          props.onChange(values);
        }}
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
      open={open}
      onOpenChange={onOpenChange}
      value={props.value}
      itemToStringLabel={itemToStringLabel}
      onInputValueChange={onInputValueChange}
      onValueChange={(next) => {
        if (next === CREATE_VALUE) {
          onCreatePick();
          return;
        }
        // A click on the picked item again would clear it: a single picker always keeps a value.
        if (typeof next === "string") props.onChange(next);
      }}
    >
      {trigger}
      {list}
    </Combobox>
  );
}
