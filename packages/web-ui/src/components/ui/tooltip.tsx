"use client";

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";

import { layers } from "@rumik/tokens/layers.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { customClassName } from "@/lib/utils.stylex";
import { overlayMotion } from "@/components/ui/motion";
import { popupStyles } from "@/components/ui/popup";

const styles = stylex.create({
  arrow: {
    backgroundColor: v5.surf,
    borderRadius: "2px",
    bottom: {
      ":is([data-side=top])": "-0.625rem",
      default: null,
    },
    fill: v5.surf,
    height: "0.625rem",
    left: {
      ":is([data-side=right], [data-side=inline-end])": "-0.25rem",
      default: null,
    },
    right: {
      ":is([data-side=left], [data-side=inline-start])": "-0.25rem",
      default: null,
    },
    top: {
      ":is([data-side=bottom])": "0.25rem",
      default: null,
    },
    transform: {
      ":is([data-side=left], [data-side=right], [data-side=inline-start], [data-side=inline-end])":
        "rotate(45deg)",
      default: "translateY(calc(-50% - 2px)) rotate(45deg)",
    },
    width: "0.625rem",
  },
  popup: {
    ":is(*)": {
      margin: 0,
    },
    alignItems: "center",
    borderRadius: radii.chip,
    display: "inline-flex",
    fontSize: typeScale.small,
    gap: "8px",
    lineHeight: "1rem",
    maxWidth: "20rem",
    minHeight: "26px",
    paddingBlock: "4px",
    paddingInline: "8px",
    textAlign: "center",
    textWrap: "balance",
    width: "fit-content",
  },
  positioner: {
    isolation: "isolate",
    zIndex: layers.tooltip,
  },
});

type TooltipProviderProps = TooltipPrimitive.Provider.Props;

const TooltipProvider = ({ delay = 0, ...props }: TooltipProviderProps) => (
  <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={delay} {...props} />
);

type TooltipProps = TooltipPrimitive.Root.Props;

const Tooltip = ({ ...props }: TooltipProps) => (
  <TooltipProvider>
    <TooltipPrimitive.Root data-slot="tooltip" {...props} />
  </TooltipProvider>
);

type TooltipTriggerProps = TooltipPrimitive.Trigger.Props;

const TooltipTrigger = ({ ...props }: TooltipTriggerProps) => (
  <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
);

type TooltipPortalProps = TooltipPrimitive.Portal.Props;

const TooltipPortal = ({ ...props }: TooltipPortalProps) => (
  <TooltipPrimitive.Portal data-slot="tooltip-portal" {...props} />
);

type TooltipArrowProps = Omit<TooltipPrimitive.Arrow.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const TooltipArrow = ({ className, style, ...props }: TooltipArrowProps) => (
  <TooltipPrimitive.Arrow
    data-slot="tooltip-arrow"
    {...stylex.props(styles.arrow, customClassName(className), style)}
    {...props}
  />
);

type TooltipContentProps = Omit<TooltipPrimitive.Popup.Props, "style"> &
  Pick<TooltipPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset"> & {
    className?: string;
    style?: StyleXStyles;
  };

const TooltipContent = ({
  className,
  style,
  side = "top",
  sideOffset = 4,
  align = "center",
  alignOffset = 0,
  children,
  ...props
}: TooltipContentProps) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Positioner
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...stylex.props(styles.positioner)}
    >
      <TooltipPrimitive.Popup
        role="tooltip"
        data-slot="tooltip-content"
        className={(state) =>
          stylex.props(
            popupStyles.surface,
            styles.popup,
            ...overlayMotion("menu", state.transitionStatus),
            customClassName(className),
            style,
          ).className
        }
        {...props}
      >
        {children}
        {/* <TooltipArrow /> */}
      </TooltipPrimitive.Popup>
    </TooltipPrimitive.Positioner>
  </TooltipPrimitive.Portal>
);

export {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
  TooltipPortal,
  TooltipArrow,
  styles as tooltipStyles,
};

export type {
  TooltipProps,
  TooltipTriggerProps,
  TooltipContentProps,
  TooltipProviderProps,
  TooltipPortalProps,
  TooltipArrowProps,
};
