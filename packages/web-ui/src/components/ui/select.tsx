"use client";

import { Select as SelectPrimitive } from "@base-ui/react/select";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import * as React from "react";

import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { customClassName } from "@/lib/utils.stylex";
import { fieldStyles, isAriaInvalid } from "@/components/ui/field-control";
import { overlayMotion } from "@/components/ui/motion";
import { popupStyles, usePopupLayer } from "@/components/ui/popup";

const styles = stylex.create({
  content: {
    isolation: "isolate",
    maxHeight: "var(--available-height)",
    minWidth: "9rem",
    overflowX: "hidden",
    overflowY: "auto",
    position: "relative",
    width: "var(--anchor-width)",
  },
  group: {
    scrollMarginBlock: "0.25rem",
  },
  icon: {
    flexShrink: 0,
    height: "1rem",
    pointerEvents: "none",
    width: "1rem",
  },
  item: {
    ":is(svg)": {
      flexShrink: 0,
      height: "1rem",
      pointerEvents: "none",
      width: "1rem",
    },
    backgroundColor: {
      ":focus": v5.hov,
      ":hover": v5.hov,
      default: "transparent",
    },
    paddingRight: "2rem",
    width: "100%",
  },
  itemIndicator: {
    alignItems: "center",
    display: "flex",
    height: "1rem",
    justifyContent: "center",
    pointerEvents: "none",
    position: "absolute",
    right: "0.5rem",
    width: "1rem",
  },
  itemText: {
    display: "flex",
    flex: 1,
    flexShrink: 0,
    gap: "0.5rem",
    whiteSpace: "nowrap",
  },
  list: {
    boxSizing: "border-box",
    padding: "5px",
  },
  positioner: {
    isolation: "isolate",
    outline: "none",
  },
  scrollButton: {
    alignItems: "center",
    backgroundColor: v5.surf,
    cursor: "default",
    display: "flex",
    justifyContent: "center",
    paddingBlock: "0.25rem",
    position: "relative",
    width: "100%",
    zIndex: 10,
  },
  scrollButtonDown: {
    bottom: 0,
  },
  scrollButtonUp: {
    top: 0,
  },
  trigger: {
    ":is(svg)": {
      flexShrink: 0,
      height: "1rem",
      pointerEvents: "none",
      width: "1rem",
    },
    alignItems: "center",
    cursor: {
      ":disabled": "not-allowed",
      default: "pointer",
    },
    display: "flex",
    gap: "0.375rem",
    justifyContent: "space-between",
    paddingBlock: 0,
    paddingLeft: "10px",
    paddingRight: "8px",
    pointerEvents: {
      ":disabled": "none",
      default: null,
    },
    userSelect: "none",
    whiteSpace: "nowrap",
    width: "100%",
  },
  triggerDefault: {
    height: "32px",
  },
  triggerIcon: {
    color: v5.ink3,
    flexShrink: 0,
    height: "1rem",
    pointerEvents: "none",
    width: "1rem",
  },
  triggerSm: {
    borderRadius: radii.chip,
    fontSize: {
      "@media (pointer: coarse)": "16px",
      default: typeScale.label,
    },
    height: "28px",
  },
  value: {
    display: "flex",
    flex: 1,
    textAlign: "left",
  },
});

const Select = SelectPrimitive.Root;

type SelectProps<
  Value = unknown,
  Multiple extends boolean | undefined = boolean | undefined,
> = SelectPrimitive.Root.Props<Value, Multiple>;

type SelectGroupProps = Omit<SelectPrimitive.Group.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SelectGroup = ({ className, style, ...props }: SelectGroupProps) => (
  <SelectPrimitive.Group
    data-slot="select-group"
    {...stylex.props(styles.group, customClassName(className), style)}
    {...props}
  />
);

type SelectValueProps = Omit<SelectPrimitive.Value.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SelectValue = ({ className, style, ...props }: SelectValueProps) => (
  <SelectPrimitive.Value
    data-slot="select-value"
    {...stylex.props(styles.value, customClassName(className), style)}
    {...props}
  />
);

type SelectTriggerProps = Omit<SelectPrimitive.Trigger.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
  size?: "sm" | "default";
};

const SelectTrigger = ({
  className,
  size = "default",
  children,
  style,
  ...props
}: SelectTriggerProps) => {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      {...stylex.props(
        fieldStyles.control,
        styles.trigger,
        size === "sm" ? styles.triggerSm : styles.triggerDefault,
        isAriaInvalid(props["aria-invalid"]) && fieldStyles.invalid,
        customClassName(className),
        style,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon render={<ChevronDownIcon {...stylex.props(styles.triggerIcon)} />} />
    </SelectPrimitive.Trigger>
  );
};

type SelectScrollUpButtonProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>,
  "style"
> & {
  className?: string;
  style?: StyleXStyles;
};

const SelectScrollUpButton = ({ className, style, ...props }: SelectScrollUpButtonProps) => (
  <SelectPrimitive.ScrollUpArrow
    data-slot="select-scroll-up-button"
    {...stylex.props(styles.scrollButton, styles.scrollButtonUp, customClassName(className), style)}
    {...props}
  >
    <ChevronUpIcon {...stylex.props(styles.icon)} />
  </SelectPrimitive.ScrollUpArrow>
);

type SelectScrollDownButtonProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>,
  "style"
> & {
  className?: string;
  style?: StyleXStyles;
};

const SelectScrollDownButton = ({ className, style, ...props }: SelectScrollDownButtonProps) => (
  <SelectPrimitive.ScrollDownArrow
    data-slot="select-scroll-down-button"
    {...stylex.props(
      styles.scrollButton,
      styles.scrollButtonDown,
      customClassName(className),
      style,
    )}
    {...props}
  >
    <ChevronDownIcon {...stylex.props(styles.icon)} />
  </SelectPrimitive.ScrollDownArrow>
);

type SelectContentProps = Omit<SelectPrimitive.Popup.Props, "style"> &
  Pick<
    SelectPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "alignItemWithTrigger"
  > & {
    className?: string;
    style?: StyleXStyles;
  };

const SelectContent = ({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "center",
  alignOffset = 0,
  alignItemWithTrigger = true,
  style,
  ...props
}: SelectContentProps) => {
  const layer = usePopupLayer();
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        {...stylex.props(styles.positioner, layer)}
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          data-align-trigger={alignItemWithTrigger}
          className={(state) =>
            stylex.props(
              popupStyles.surface,
              popupStyles.menuShape,
              styles.content,
              // Aligned with the trigger, Base UI measures the popup and owns its transform
              // origin, so it only fades; unaligned it scales from the trigger like every menu.
              ...overlayMotion(alignItemWithTrigger ? "menu-fade" : "menu", state.transitionStatus),
              customClassName(className),
              style,
            ).className
          }
          {...props}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List {...stylex.props(styles.list)}>{children}</SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
};

type SelectLabelProps = Omit<SelectPrimitive.GroupLabel.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SelectLabel = ({ className, style, ...props }: SelectLabelProps) => (
  <SelectPrimitive.GroupLabel
    data-slot="select-label"
    {...stylex.props(popupStyles.optionLabel, customClassName(className), style)}
    {...props}
  />
);

type SelectItemProps = Omit<SelectPrimitive.Item.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SelectItem = ({ className, children, style, ...props }: SelectItemProps) => (
  <SelectPrimitive.Item
    data-slot="select-item"
    className={(state) =>
      stylex.props(
        popupStyles.option,
        styles.item,
        state.highlighted && popupStyles.optionHighlighted,
        state.disabled && popupStyles.optionDisabled,
        customClassName(className),
        style,
      ).className
    }
    {...props}
  >
    <SelectPrimitive.ItemText {...stylex.props(styles.itemText)}>
      {children}
    </SelectPrimitive.ItemText>
    <SelectPrimitive.ItemIndicator
      render={
        <span {...stylex.props(styles.itemIndicator)}>
          <CheckIcon {...stylex.props(styles.icon)} />
        </span>
      }
    />
  </SelectPrimitive.Item>
);

type SelectSeparatorProps = Omit<SelectPrimitive.Separator.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SelectSeparator = ({ className, style, ...props }: SelectSeparatorProps) => (
  <SelectPrimitive.Separator
    data-slot="select-separator"
    {...stylex.props(popupStyles.separator, customClassName(className), style)}
    {...props}
  />
);

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  styles as selectStyles,
};

export type {
  SelectContentProps,
  SelectGroupProps,
  SelectItemProps,
  SelectLabelProps,
  SelectProps,
  SelectScrollDownButtonProps,
  SelectScrollUpButtonProps,
  SelectSeparatorProps,
  SelectTriggerProps,
  SelectValueProps,
};
