"use client";

import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";

import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { customClassName } from "@/lib/utils.stylex";
import { overlayMotion } from "@/components/ui/motion";
import { popupStyles, usePopupLayer } from "@/components/ui/popup";

const styles = stylex.create({
  description: {
    color: v5.ink2,
    fontSize: typeScale.label,
    lineHeight: "1.25rem",
    margin: 0,
  },
  popup: {
    fontSize: typeScale.ui,
    padding: "0.5rem",
    width: "max-content",
  },
  title: {
    color: v5.ink,
    fontSize: typeScale.ui,
    fontWeight: 600,
    margin: 0,
  },
});

type PopoverProps = PopoverPrimitive.Root.Props;

/** An anchored panel that opens from a trigger and holds any content (a form, a picker). */
const Popover = ({ ...props }: PopoverProps) => (
  <PopoverPrimitive.Root data-slot="popover" {...props} />
);

type PopoverTriggerProps = PopoverPrimitive.Trigger.Props;

const PopoverTrigger = ({ ...props }: PopoverTriggerProps) => (
  <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
);

type PopoverCloseProps = PopoverPrimitive.Close.Props;

const PopoverClose = ({ ...props }: PopoverCloseProps) => (
  <PopoverPrimitive.Close data-slot="popover-close" {...props} />
);

type PopoverContentProps = Omit<PopoverPrimitive.Popup.Props, "style" | "className"> &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "anchor" | "collisionPadding" | "side" | "sideOffset"
  > & {
    className?: string;
    style?: StyleXStyles;
  };

/**
 * The floating panel: portal, positioner and popup in one. It scales in from the trigger
 * (`--transform-origin`) and fades out, per the motion tokens, and closes on Escape or an
 * outside press. Focus moves into it on open and back to the trigger on close.
 */
const PopoverContent = ({
  className,
  style,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  collisionPadding,
  children,
  ...props
}: PopoverContentProps) => {
  const layer = usePopupLayer();
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionPadding={collisionPadding}
        side={side}
        sideOffset={sideOffset}
        {...stylex.props(layer)}
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={(state) =>
            stylex.props(
              popupStyles.surface,
              popupStyles.menuShape,
              styles.popup,
              ...overlayMotion("menu", state.transitionStatus),
              customClassName(className),
              style,
            ).className
          }
          {...props}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
};

type PopoverTitleProps = Omit<PopoverPrimitive.Title.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const PopoverTitle = ({ className, style, ...props }: PopoverTitleProps) => (
  <PopoverPrimitive.Title
    data-slot="popover-title"
    {...stylex.props(styles.title, customClassName(className), style)}
    {...props}
  />
);

type PopoverDescriptionProps = Omit<PopoverPrimitive.Description.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const PopoverDescription = ({ className, style, ...props }: PopoverDescriptionProps) => (
  <PopoverPrimitive.Description
    data-slot="popover-description"
    {...stylex.props(styles.description, customClassName(className), style)}
    {...props}
  />
);

export {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
  styles as popoverStyles,
};

export type {
  PopoverCloseProps,
  PopoverContentProps,
  PopoverDescriptionProps,
  PopoverProps,
  PopoverTitleProps,
  PopoverTriggerProps,
};
