"use client";

import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { XIcon } from "lucide-react";
import * as React from "react";

import { colors, radius } from "@/lib/tokens.stylex";
import { customClassName } from "@/lib/utils.stylex";
import { useDialogFocus } from "@/components/ui/dialog-focus";
import { overlayMotion } from "@/components/ui/motion";
import { Button } from "@/components/ui/button";

const styles = stylex.create({
  closeButton: {
    position: "absolute",
    right: "0.75rem",
    top: "0.75rem",
  },
  content: {
    backgroundClip: "padding-box",
    backgroundColor: colors.popover,
    boxShadow: "0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)",
    color: colors.popoverForeground,
    display: "flex",
    flexDirection: "column",
    fontSize: "0.875rem",
    gap: "1rem",
    lineHeight: "1.25rem",
    outline: "none",
    position: "fixed",
    zIndex: 50,
  },
  description: {
    color: colors.mutedForeground,
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
    margin: 0,
  },
  footer: {
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
    marginTop: "auto",
    padding: "1rem",
  },
  header: {
    display: "flex",
    flexDirection: "column",
    gap: "0.125rem",
    padding: "1rem",
  },
  overlay: {
    WebkitBackdropFilter: "blur(4px)",
    backdropFilter: "blur(4px)",
    backgroundColor: "color-mix(in oklab, black 10%, transparent)",
    inset: 0,
    position: "fixed",
    zIndex: 50,
  },
  sideBottom: {
    borderTopLeftRadius: radius["2xl"],
    borderTopRightRadius: radius["2xl"],
    borderTopColor: colors.border,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    bottom: 0,
    height: "auto",
    left: 0,
    right: 0,
  },
  sideLeft: {
    borderBottomRightRadius: radius["2xl"],
    borderTopRightRadius: radius["2xl"],
    borderRightColor: colors.border,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    bottom: 0,
    height: "100%",
    left: 0,
    maxWidth: {
      "@media (min-width: 640px)": "24rem",
      default: null,
    },
    top: 0,
    width: "75%",
  },
  sideRight: {
    borderBottomLeftRadius: radius["2xl"],
    borderTopLeftRadius: radius["2xl"],
    borderLeftColor: colors.border,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    bottom: 0,
    height: "100%",
    maxWidth: {
      "@media (min-width: 640px)": "24rem",
      default: null,
    },
    right: 0,
    top: 0,
    width: "75%",
  },
  sideTop: {
    borderBottomLeftRadius: radius["2xl"],
    borderBottomRightRadius: radius["2xl"],
    borderBottomColor: colors.border,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    height: "auto",
    left: 0,
    right: 0,
    top: 0,
  },
  srOnly: {
    borderWidth: 0,
    clip: "rect(0, 0, 0, 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  title: {
    color: colors.foreground,
    fontSize: "1rem",
    fontWeight: 500,
    lineHeight: "1.5rem",
    margin: 0,
  },
});

type SheetSide = "top" | "right" | "bottom" | "left";

const sideStyles: Record<SheetSide, StyleXStyles> = {
  bottom: styles.sideBottom,
  left: styles.sideLeft,
  right: styles.sideRight,
  top: styles.sideTop,
};

type SheetProps = SheetPrimitive.Root.Props;

const Sheet = ({ ...props }: SheetProps) => <SheetPrimitive.Root data-slot="sheet" {...props} />;

type SheetTriggerProps = SheetPrimitive.Trigger.Props;

const SheetTrigger = ({ ...props }: SheetTriggerProps) => (
  <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
);

type SheetCloseProps = SheetPrimitive.Close.Props;

const SheetClose = ({ ...props }: SheetCloseProps) => (
  <SheetPrimitive.Close data-slot="sheet-close" {...props} />
);

type SheetPortalProps = SheetPrimitive.Portal.Props;

const SheetPortal = ({ ...props }: SheetPortalProps) => (
  <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
);

type SheetOverlayProps = Omit<SheetPrimitive.Backdrop.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SheetOverlay = ({ className, style, ...props }: SheetOverlayProps) => (
  <SheetPrimitive.Backdrop
    data-slot="sheet-overlay"
    className={(state) =>
      stylex.props(
        styles.overlay,
        ...overlayMotion("backdrop", state.transitionStatus),
        customClassName(className),
        style,
      ).className
    }
    {...props}
  />
);

type SheetContentProps = Omit<SheetPrimitive.Popup.Props, "style"> & {
  side?: SheetSide;
  showCloseButton?: boolean;
  className?: string;
  style?: StyleXStyles;
};

const SheetContent = ({
  className,
  children,
  side = "right",
  showCloseButton = true,
  style,
  ref,
  ...props
}: SheetContentProps) => {
  const { popupProps, probe } = useDialogFocus(ref);
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Popup
        {...popupProps}
        data-slot="sheet-content"
        data-side={side}
        className={(state) =>
          stylex.props(
            styles.content,
            sideStyles[side],
            ...overlayMotion(`sheet-${side}`, state.transitionStatus),
            customClassName(className),
            style,
          ).className
        }
        {...props}
      >
        {probe}
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button variant="ghost" size="icon-sm" style={styles.closeButton}>
                <XIcon />
                <span {...stylex.props(styles.srOnly)}>Close</span>
              </Button>
            }
          />
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  );
};

type SheetHeaderProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SheetHeader = ({ className, style, ...props }: SheetHeaderProps) => (
  <div
    data-slot="sheet-header"
    {...stylex.props(styles.header, customClassName(className), style)}
    {...props}
  />
);

type SheetFooterProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SheetFooter = ({ className, style, ...props }: SheetFooterProps) => (
  <div
    data-slot="sheet-footer"
    {...stylex.props(styles.footer, customClassName(className), style)}
    {...props}
  />
);

type SheetTitleProps = Omit<SheetPrimitive.Title.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SheetTitle = ({ className, style, ...props }: SheetTitleProps) => (
  <SheetPrimitive.Title
    data-slot="sheet-title"
    {...stylex.props(styles.title, customClassName(className), style)}
    {...props}
  />
);

type SheetDescriptionProps = Omit<SheetPrimitive.Description.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const SheetDescription = ({ className, style, ...props }: SheetDescriptionProps) => (
  <SheetPrimitive.Description
    data-slot="sheet-description"
    {...stylex.props(styles.description, customClassName(className), style)}
    {...props}
  />
);

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetPortal,
  SheetOverlay,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
  styles as sheetStyles,
};

export type {
  SheetProps,
  SheetTriggerProps,
  SheetCloseProps,
  SheetPortalProps,
  SheetOverlayProps,
  SheetContentProps,
  SheetHeaderProps,
  SheetFooterProps,
  SheetTitleProps,
  SheetDescriptionProps,
  SheetSide,
};
