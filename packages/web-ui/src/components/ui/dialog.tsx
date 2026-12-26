"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { XIcon } from "lucide-react";
import * as React from "react";

import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { colors } from "@/lib/tokens.stylex";
import { customClassName } from "@/lib/utils.stylex";
import { Button } from "@/components/ui/button";
import { useDialogFocus } from "@/components/ui/dialog-focus";
import { overlayMotion } from "@/components/ui/motion";
import { DialogLayer, popupStyles } from "@/components/ui/popup";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  closeButton: {
    position: "absolute",
    right: "0.5rem",
    top: "0.5rem",
  },
  content: {
    display: "grid",
    fontSize: "0.875rem",
    gap: "1rem",
    // One column that may shrink, so a wide table scrolls inside itself instead of widening the box.
    gridTemplateColumns: "minmax(0, 1fr)",
    left: "50%",
    lineHeight: "1.25rem",
    maxHeight: "calc(100dvh - 2rem)",
    maxWidth: {
      "@media (min-width: 640px)": "24rem",
      default: "calc(100% - 2rem)",
    },
    // The shorthand, so a caller's `overflow: "hidden"` replaces it: under StyleX's
    // property-specificity a longhand here would beat the caller's shorthand.
    overflow: "auto",
    padding: "1rem",
    position: "fixed",
    top: "50%",
    width: "100%",
  },
  description: {
    color: colors.mutedForeground,
    fontFamily: "inherit",
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
    margin: 0,
  },
  footer: {
    backgroundColor: `color-mix(in oklab, ${colors.muted} 50%, transparent)`,
    borderBottomLeftRadius: `calc(${radii.dialog} - 1px)`,
    borderBottomRightRadius: `calc(${radii.dialog} - 1px)`,
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: {
      "@media (min-width: 640px)": "row",
      default: "column-reverse",
    },
    gap: "0.5rem",
    justifyContent: {
      "@media (min-width: 640px)": "flex-end",
      default: "flex-start",
    },
    marginBottom: "-1rem",
    marginInline: "-1rem",
    padding: "1rem",
  },
  header: {
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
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
    fontFamily: "inherit",
    fontSize: "1rem",
    fontWeight: 500,
    lineHeight: 1,
    margin: 0,
  },
});

export type DialogProps = DialogPrimitive.Root.Props;

const Dialog = ({ ...props }: DialogProps) => (
  <DialogPrimitive.Root data-slot="dialog" {...props} />
);

export type DialogTriggerProps = DialogPrimitive.Trigger.Props;

const DialogTrigger = ({ ...props }: DialogTriggerProps) => (
  <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
);

export type DialogPortalProps = DialogPrimitive.Portal.Props;

const DialogPortal = ({ ...props }: DialogPortalProps) => (
  <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
);

export type DialogCloseProps = DialogPrimitive.Close.Props;

const DialogClose = ({ ...props }: DialogCloseProps) => (
  <DialogPrimitive.Close data-slot="dialog-close" {...props} />
);

export type DialogOverlayProps = Omit<DialogPrimitive.Backdrop.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const DialogOverlay = ({ className, style, ...props }: DialogOverlayProps) => (
  <DialogPrimitive.Backdrop
    data-slot="dialog-overlay"
    className={(state) =>
      stylex.props(
        popupStyles.overlay,
        ...overlayMotion("backdrop", state.transitionStatus),
        customClassName(className),
        style,
      ).className
    }
    {...props}
  />
);

export type DialogContentProps = Omit<DialogPrimitive.Popup.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
  showCloseButton?: boolean;
  /** The accessible name of the close button, for a screen in another language. */
  closeLabel?: string;
};

const DialogContent = ({
  className,
  children,
  showCloseButton = true,
  closeLabel,
  style,
  ref,
  ...props
}: DialogContentProps) => {
  const { popupProps, probe } = useDialogFocus(ref);
  const words = useUiCopy().common;
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        {...popupProps}
        data-slot="dialog-content"
        className={(state) =>
          stylex.props(
            popupStyles.surface,
            popupStyles.dialogShape,
            popupStyles.layerDialog,
            styles.content,
            ...overlayMotion("dialog", state.transitionStatus),
            customClassName(className),
            style,
          ).className
        }
        {...props}
      >
        <DialogLayer>
          {probe}
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              data-slot="dialog-close"
              render={
                <Button variant="ghost" size="icon-sm" style={styles.closeButton}>
                  <XIcon size={16} />
                  <span {...stylex.props(styles.srOnly)}>{closeLabel ?? words.close}</span>
                </Button>
              }
            />
          )}
        </DialogLayer>
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
};

export type DialogHeaderProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const DialogHeader = ({ className, style, ...props }: DialogHeaderProps) => (
  <div
    data-slot="dialog-header"
    {...stylex.props(styles.header, customClassName(className), style)}
    {...props}
  />
);

export type DialogFooterProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
  showCloseButton?: boolean;
};

const DialogFooter = ({
  className,
  showCloseButton = false,
  children,
  style,
  ...props
}: DialogFooterProps) => {
  const words = useUiCopy().common;
  return (
    <div
      data-slot="dialog-footer"
      {...stylex.props(styles.footer, customClassName(className), style)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline">{words.close}</Button>} />
      )}
    </div>
  );
};

export type DialogTitleProps = Omit<DialogPrimitive.Title.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const DialogTitle = ({ className, style, ...props }: DialogTitleProps) => (
  <DialogPrimitive.Title
    data-slot="dialog-title"
    {...stylex.props(styles.title, customClassName(className), style)}
    {...props}
  />
);

export type DialogDescriptionProps = Omit<DialogPrimitive.Description.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const DialogDescription = ({ className, style, ...props }: DialogDescriptionProps) => (
  <DialogPrimitive.Description
    data-slot="dialog-description"
    {...stylex.props(styles.description, customClassName(className), style)}
    {...props}
  />
);

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
