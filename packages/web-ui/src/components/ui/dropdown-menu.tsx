"use client";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { CheckIcon, ChevronRightIcon, CircleIcon } from "lucide-react";

import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { customClassName } from "@/lib/utils.stylex";
import { overlayMotion } from "@/components/ui/motion";
import { popupStyles, usePopupLayer } from "@/components/ui/popup";

const styles = stylex.create({
  icon: {
    display: "block",
    height: "1rem",
    width: "1rem",
  },
  indicatorWrap: {
    alignItems: "center",
    display: "flex",
    height: "0.875rem",
    insetInlineStart: "0.5rem",
    justifyContent: "center",
    pointerEvents: "none",
    position: "absolute",
    width: "0.875rem",
  },
  indicatorEnd: {
    insetInlineEnd: "0.5rem",
    insetInlineStart: "auto",
  },
  item: {
    transition: "background-color 0.1s ease, color 0.1s ease",
  },
  itemDestructive: {
    color: v5.danger,
  },
  itemDestructiveHighlighted: {
    backgroundColor: `color-mix(in oklab, ${v5.danger} 12%, transparent)`,
  },
  itemIndented: {
    paddingInlineStart: "2rem",
  },
  itemIndentedEnd: {
    paddingInlineEnd: "2rem",
  },
  itemInset: {
    paddingInlineStart: "2rem",
  },
  labelInset: {
    paddingInlineStart: "2rem",
  },
  popup: {
    minWidth: "8rem",
    overflowX: "hidden",
    overflowY: "auto",
    padding: "5px",
  },
  radioDot: {
    fill: "currentColor",
    height: "0.5rem",
    width: "0.5rem",
  },
  shortcut: {
    color: v5.ink3,
    fontSize: typeScale.small,
    marginInlineStart: "auto",
  },
});

const DropdownMenu = (props: React.ComponentProps<typeof MenuPrimitive.Root>) => (
  <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
);

const DropdownMenuPortal = (props: React.ComponentProps<typeof MenuPrimitive.Portal>) => (
  <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
);

const DropdownMenuTrigger = (props: React.ComponentProps<typeof MenuPrimitive.Trigger>) => (
  <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
);

const DropdownMenuGroup = (props: React.ComponentProps<typeof MenuPrimitive.Group>) => (
  <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
);

const DropdownMenuRadioGroup = (props: React.ComponentProps<typeof MenuPrimitive.RadioGroup>) => (
  <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
);

const DropdownMenuSub = (props: React.ComponentProps<typeof MenuPrimitive.SubmenuRoot>) => (
  <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />
);

const DropdownMenuContent = ({
  className,
  style,
  sideOffset = 4,
  align = "center",
  side = "bottom",
  alignOffset,
  collisionPadding,
  anchor,
  children,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.Popup>, "className"> & {
  className?: string;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  alignOffset?: number;
  sideOffset?: number;
  collisionPadding?: number;
  /** The element the menu positions against when no trigger is rendered. */
  anchor?: React.ComponentProps<typeof MenuPrimitive.Positioner>["anchor"];
}) => {
  const layer = usePopupLayer();
  return (
    <MenuPrimitive.Portal>
      {/* The positioner, not the popup, is the stacking box: without a z-index here a panel that
          stacks above the page (the issue peek) covers the open menu. */}
      <MenuPrimitive.Positioner
        align={align}
        anchor={anchor}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        side={side}
        sideOffset={sideOffset}
        {...stylex.props(layer)}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={(state) =>
            stylex.props(
              popupStyles.surface,
              popupStyles.menuShape,
              styles.popup,
              ...overlayMotion("menu", state.transitionStatus),
              customClassName(className),
            ).className
          }
          style={style}
          {...props}
        >
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
};

const DropdownMenuItem = ({
  className,
  style,
  inset,
  variant = "default",
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.Item>, "className"> & {
  className?: string;
  inset?: boolean;
  variant?: "default" | "destructive";
}) => (
  <MenuPrimitive.Item
    data-slot="dropdown-menu-item"
    data-inset={inset ? "" : undefined}
    data-variant={variant}
    className={(state) =>
      stylex.props(
        popupStyles.option,
        styles.item,
        inset && styles.itemInset,
        variant === "destructive" && styles.itemDestructive,
        state.highlighted &&
          (variant === "destructive"
            ? styles.itemDestructiveHighlighted
            : popupStyles.optionHighlighted),
        state.disabled && popupStyles.optionDisabled,
        customClassName(className),
      ).className
    }
    style={style}
    {...props}
  />
);

const DropdownMenuCheckboxItem = ({
  className,
  style,
  children,
  indicatorSide = "start",
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.CheckboxItem>, "className"> & {
  className?: string;
  indicatorSide?: "start" | "end";
}) => {
  const indicator = stylex.props(
    styles.indicatorWrap,
    indicatorSide === "end" && styles.indicatorEnd,
  );
  const icon = stylex.props(styles.icon);
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={(state) =>
        stylex.props(
          popupStyles.option,
          styles.item,
          indicatorSide === "end" ? styles.itemIndentedEnd : styles.itemIndented,
          state.highlighted && popupStyles.optionHighlighted,
          state.disabled && popupStyles.optionDisabled,
          customClassName(className),
        ).className
      }
      style={style}
      {...props}
    >
      <span
        className={indicator.className}
        style={indicator.style}
        data-indicator-side={indicatorSide}
      >
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckIcon className={icon.className} style={icon.style} />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
};

const DropdownMenuRadioItem = ({
  className,
  style,
  children,
  indicatorSide = "start",
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.RadioItem>, "className"> & {
  className?: string;
  indicatorSide?: "start" | "end";
}) => {
  const indicator = stylex.props(
    styles.indicatorWrap,
    indicatorSide === "end" && styles.indicatorEnd,
  );
  const icon = stylex.props(styles.icon);
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={(state) =>
        stylex.props(
          popupStyles.option,
          styles.item,
          indicatorSide === "end" ? styles.itemIndentedEnd : styles.itemIndented,
          state.highlighted && popupStyles.optionHighlighted,
          state.disabled && popupStyles.optionDisabled,
          customClassName(className),
        ).className
      }
      style={style}
      {...props}
    >
      <span
        className={indicator.className}
        style={indicator.style}
        data-indicator-side={indicatorSide}
      >
        <MenuPrimitive.RadioItemIndicator>
          {indicatorSide === "end" ? (
            <CheckIcon className={icon.className} style={icon.style} />
          ) : (
            <CircleIcon {...stylex.props(styles.radioDot)} />
          )}
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
};

const DropdownMenuLabel = ({
  className,
  style,
  inset,
  ...props
}: Omit<React.ComponentProps<"div">, "style"> & { inset?: boolean; style?: StyleXStyles }) => (
  <div
    data-slot="dropdown-menu-label"
    data-inset={inset ? "" : undefined}
    {...stylex.props(
      popupStyles.optionLabel,
      inset && styles.labelInset,
      customClassName(className),
      style,
    )}
    {...props}
  />
);

const DropdownMenuSeparator = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.Separator>, "className" | "style"> & {
  className?: string;
  style?: StyleXStyles;
}) => (
  <MenuPrimitive.Separator
    data-slot="dropdown-menu-separator"
    {...stylex.props(popupStyles.separator, customClassName(className), style)}
    {...props}
  />
);

const DropdownMenuShortcut = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<"span">, "style"> & { style?: StyleXStyles }) => (
  <span
    data-slot="dropdown-menu-shortcut"
    {...stylex.props(styles.shortcut, customClassName(className), style)}
    {...props}
  />
);

const DropdownMenuSubTrigger = ({
  className,
  style,
  inset,
  children,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.SubmenuTrigger>, "className"> & {
  className?: string;
  inset?: boolean;
}) => {
  const icon = stylex.props(styles.icon);
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset ? "" : undefined}
      className={(state) =>
        stylex.props(
          popupStyles.option,
          styles.item,
          inset && styles.itemInset,
          state.highlighted && popupStyles.optionHighlighted,
          state.disabled && popupStyles.optionDisabled,
          customClassName(className),
        ).className
      }
      style={style}
      {...props}
    >
      {children}
      <ChevronRightIcon
        className={icon.className}
        style={{ ...icon.style, marginInlineStart: "auto" }}
      />
    </MenuPrimitive.SubmenuTrigger>
  );
};

const DropdownMenuSubContent = ({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.Popup>, "className"> & {
  className?: string;
}) => {
  const layer = usePopupLayer();
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner {...stylex.props(layer)}>
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-sub-content"
          className={(state) =>
            stylex.props(
              popupStyles.surface,
              popupStyles.menuShape,
              styles.popup,
              ...overlayMotion("menu", state.transitionStatus),
              customClassName(className),
            ).className
          }
          style={style}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
};

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
