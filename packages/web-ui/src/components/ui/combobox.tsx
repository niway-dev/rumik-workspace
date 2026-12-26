"use client";

import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { CheckIcon, ChevronsUpDownIcon, XIcon } from "lucide-react";
import { useRef } from "react";

import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { customClassName } from "@/lib/utils.stylex";
import { fieldStyles, isAriaInvalid } from "@/components/ui/field-control";
import { overlayMotion } from "@/components/ui/motion";
import { popupStyles, usePopupLayer } from "@/components/ui/popup";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "inline-flex",
    fontSize: typeScale.small,
    gap: "0.25rem",
    height: "22px",
    paddingInlineEnd: "0.25rem",
    paddingInlineStart: "0.5rem",
  },
  chipRemove: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    borderWidth: 0,
    borderRadius: radii.chip,
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    height: "1rem",
    justifyContent: "center",
    padding: 0,
    width: "1rem",
  },
  // The box around the chips and the input takes the field's look; the input inside has none.
  chips: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: {
      ":focus-within": v5Accent.acc,
      ":hover:not(:focus-within)": v5.ink3,
      default: v5.line2,
    },
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: {
      ":focus-within": `0 0 0 3px ${v5Accent.accSoft}`,
      default: "none",
    },
    boxSizing: "border-box",
    display: "flex",
    flexWrap: "wrap",
    gap: "0.25rem",
    minHeight: "32px",
    paddingBlock: "3px",
    paddingInline: "8px",
    width: "100%",
  },
  chipsInput: {
    "::placeholder": { color: v5.ink3 },
    backgroundColor: "transparent",
    borderStyle: "none",
    borderWidth: 0,
    color: v5.ink,
    flex: 1,
    fontFamily: "inherit",
    fontSize: {
      "@media (pointer: coarse)": "16px",
      default: typeScale.ui,
    },
    minWidth: "4rem",
    outline: "none",
    padding: 0,
  },
  clear: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    borderWidth: 0,
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    insetInlineEnd: "0.5rem",
    justifyContent: "center",
    padding: 0,
    position: "absolute",
    top: "50%",
    transform: "translateY(-50%)",
  },
  content: {
    maxHeight: "min(var(--available-height), 20rem)",
    minWidth: "var(--anchor-width)",
    overflowY: "auto",
    padding: "5px",
    width: "var(--anchor-width)",
  },
  empty: {
    color: v5.ink3,
    fontSize: typeScale.ui,
    // Base UI always renders Empty and fills it only when nothing matches: no gap otherwise.
    paddingBlock: { default: "1.5rem", ":empty": 0 },
    textAlign: "center",
  },
  input: {
    height: "32px",
    paddingInlineEnd: "2rem",
    paddingInlineStart: "10px",
    width: "100%",
  },
  inputWrap: {
    position: "relative",
    width: "100%",
  },
  item: {
    paddingInlineEnd: "2rem",
  },
  itemIndicator: {
    alignItems: "center",
    display: "flex",
    height: "0.875rem",
    insetInlineEnd: "0.5rem",
    justifyContent: "center",
    position: "absolute",
    width: "0.875rem",
  },
  list: {
    overflowY: "auto",
  },
  trigger: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    borderWidth: 0,
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    insetInlineEnd: "0.5rem",
    justifyContent: "center",
    padding: 0,
    position: "absolute",
    top: "50%",
    transform: "translateY(-50%)",
  },
});

const useComboboxAnchor = () => useRef<HTMLDivElement | null>(null);

const Combobox = ComboboxPrimitive.Root;

const ComboboxValue = ComboboxPrimitive.Value;

const ComboboxTrigger = ({
  className,
  style,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Trigger>, "className"> & {
  className?: string;
}) => (
  <ComboboxPrimitive.Trigger
    {...stylex.props(styles.trigger, customClassName(className), style as StyleXStyles)}
    data-slot="combobox-trigger"
    {...props}
  >
    {children ?? <ChevronsUpDownIcon size={16} />}
  </ComboboxPrimitive.Trigger>
);

const ComboboxClear = ({
  className,
  style,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Clear>, "className"> & {
  className?: string;
}) => (
  <ComboboxPrimitive.Clear
    {...stylex.props(styles.clear, customClassName(className), style as StyleXStyles)}
    data-slot="combobox-clear"
    {...props}
  >
    {children ?? <XIcon size={16} />}
  </ComboboxPrimitive.Clear>
);

const ComboboxInput = ({
  className,
  style,
  showTrigger = true,
  showClear = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Input>, "className" | "style"> & {
  className?: string;
  style?: StyleXStyles;
  showTrigger?: boolean;
  showClear?: boolean;
}) => {
  const wrap = stylex.props(styles.inputWrap);
  const words = useUiCopy().common;
  return (
    <div className={wrap.className} style={wrap.style}>
      <ComboboxPrimitive.Input
        {...stylex.props(
          fieldStyles.control,
          styles.input,
          props.readOnly && fieldStyles.readOnly,
          isAriaInvalid(props["aria-invalid"]) && fieldStyles.invalid,
          customClassName(className),
          style,
        )}
        data-slot="combobox-input"
        {...props}
      />
      {children}
      {showClear ? <ComboboxClear aria-label={words.clear} /> : null}
      {showTrigger && !showClear ? <ComboboxTrigger aria-label={words.showOptions} /> : null}
    </div>
  );
};

const ComboboxChips = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Chips>, "className"> & {
  className?: string;
}) => (
  <ComboboxPrimitive.Chips
    {...stylex.props(styles.chips, customClassName(className), style as StyleXStyles)}
    data-slot="combobox-chips"
    {...props}
  />
);

const ComboboxChip = ({
  className,
  style,
  children,
  showRemove = true,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Chip>, "className"> & {
  className?: string;
  showRemove?: boolean;
}) => {
  const remove = stylex.props(styles.chipRemove);
  return (
    <ComboboxPrimitive.Chip
      {...stylex.props(styles.chip, customClassName(className), style as StyleXStyles)}
      data-slot="combobox-chip"
      {...props}
    >
      {children}
      {showRemove ? (
        <ComboboxPrimitive.ChipRemove
          className={remove.className}
          data-slot="combobox-chip-remove"
          style={remove.style}
        >
          <XIcon size={12} />
        </ComboboxPrimitive.ChipRemove>
      ) : null}
    </ComboboxPrimitive.Chip>
  );
};

const ComboboxChipsInput = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Input>, "className"> & {
  className?: string;
}) => (
  <ComboboxPrimitive.Input
    {...stylex.props(styles.chipsInput, customClassName(className), style as StyleXStyles)}
    data-slot="combobox-chips-input"
    {...props}
  />
);

const ComboboxContent = ({
  className,
  style,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  anchor,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Popup>, "className"> & {
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  anchor?: React.ComponentProps<typeof ComboboxPrimitive.Positioner>["anchor"];
}) => {
  const layer = usePopupLayer();
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner
        align={align}
        anchor={anchor}
        side={side}
        sideOffset={sideOffset}
        {...stylex.props(layer)}
      >
        <ComboboxPrimitive.Popup
          className={(state) =>
            stylex.props(
              popupStyles.surface,
              popupStyles.menuShape,
              styles.content,
              ...overlayMotion("menu", state.transitionStatus),
              customClassName(className),
            ).className
          }
          data-slot="combobox-content"
          style={style}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
};

const ComboboxList = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.List>, "className"> & {
  className?: string;
}) => (
  <ComboboxPrimitive.List
    {...stylex.props(styles.list, customClassName(className), style as StyleXStyles)}
    data-slot="combobox-list"
    {...props}
  />
);

const ComboboxItem = ({
  className,
  style,
  children,
  checkIndicator = true,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Item>, "className"> & {
  className?: string;
  /** Set to false when the row already shows its own selected state (a checkbox, for one). */
  checkIndicator?: boolean;
}) => {
  const indicator = stylex.props(styles.itemIndicator);
  return (
    <ComboboxPrimitive.Item
      className={(state) =>
        stylex.props(
          popupStyles.option,
          styles.item,
          state.highlighted && popupStyles.optionHighlighted,
          state.disabled && popupStyles.optionDisabled,
          customClassName(className),
        ).className
      }
      data-slot="combobox-item"
      style={style}
      {...props}
    >
      {children}
      {checkIndicator ? (
        <ComboboxPrimitive.ItemIndicator className={indicator.className} style={indicator.style}>
          <CheckIcon size={16} />
        </ComboboxPrimitive.ItemIndicator>
      ) : null}
    </ComboboxPrimitive.Item>
  );
};

const ComboboxGroup = (props: React.ComponentProps<typeof ComboboxPrimitive.Group>) => (
  <ComboboxPrimitive.Group data-slot="combobox-group" {...props} />
);

const ComboboxCollection = (props: React.ComponentProps<typeof ComboboxPrimitive.Collection>) => (
  <ComboboxPrimitive.Collection {...props} />
);

const ComboboxSeparator = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
}) => (
  <div
    data-slot="combobox-separator"
    {...stylex.props(popupStyles.separator, customClassName(className), style)}
    {...props}
  />
);

const ComboboxGroupLabel = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.GroupLabel>, "className"> & {
  className?: string;
}) => (
  <ComboboxPrimitive.GroupLabel
    {...stylex.props(popupStyles.optionLabel, customClassName(className), style as StyleXStyles)}
    data-slot="combobox-group-label"
    {...props}
  />
);

const ComboboxEmpty = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.Empty>, "className"> & {
  className?: string;
}) => (
  <ComboboxPrimitive.Empty
    {...stylex.props(styles.empty, customClassName(className), style as StyleXStyles)}
    data-slot="combobox-empty"
    {...props}
  />
);

export {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxClear,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxGroupLabel as ComboboxLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxSeparator,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor,
};
