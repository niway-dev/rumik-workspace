"use client";

import type { Button as ButtonPrimitive } from "@base-ui/react/button";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { create, props as stylexProps } from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import type * as React from "react";

import { motion } from "@rumik/tokens/motion.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { customClassName } from "@/lib/utils.stylex";

// Icon sizing is not set here: StyleX has no descendant selectors, so size the icon at
// the call site (for example with className="size-4").
const styles = create({
  base: {
    alignItems: "center",
    borderColor: "transparent",
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    cursor: {
      ":disabled": "not-allowed",
      default: "pointer",
    },
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontWeight: 500,
    justifyContent: "center",
    lineHeight: "1.25rem",
    opacity: {
      ":disabled": 0.42,
      default: 1,
    },
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: {
      ":focus-visible": "solid",
      default: "none",
    },
    outlineWidth: "2px",
    pointerEvents: {
      ":disabled": "none",
      default: null,
    },
    transitionDuration: {
      default: "120ms",
      [motion.reducedMotion]: "0s",
    },
    transitionProperty: "background-color, border-color, color, opacity",
    userSelect: "none",
    whiteSpace: "nowrap",
  },
  // Primary is the neutral call to action, never the accent.
  default: {
    backgroundColor: v5.cta,
    borderColor: v5.cta,
    color: v5.ctaInk,
    opacity: {
      ":active": 0.78,
      ":disabled": 0.42,
      ":hover": 0.9,
      default: 1,
    },
  },
  // Contrast reasons for these mixes: docs/features/web-ui-and-tokens.md.
  destructive: {
    backgroundColor: {
      ":active": `color-mix(in srgb, ${v5.danger} 18%, ${v5.surf})`,
      ":hover": `color-mix(in srgb, ${v5.danger} 15%, ${v5.surf})`,
      default: `color-mix(in srgb, ${v5.danger} 12%, ${v5.surf})`,
    },
    color: {
      ":active": `color-mix(in srgb, ${v5.danger} 85%, ${v5.ink})`,
      ":hover": `color-mix(in srgb, ${v5.danger} 85%, ${v5.ink})`,
      default: v5.danger,
    },
    outlineColor: v5.danger,
  },
  ghost: {
    backgroundColor: {
      ":active": v5.line2,
      ":hover": v5.hov,
      default: "transparent",
    },
    color: {
      ":active": v5.ink,
      ":hover": v5.ink,
      default: v5.ink2,
    },
  },
  link: {
    backgroundColor: "transparent",
    color: v5Accent.acc,
    opacity: {
      ":active": 0.7,
      ":disabled": 0.42,
      default: 1,
    },
    textDecorationLine: {
      ":hover": "underline",
      default: "none",
    },
    textUnderlineOffset: "3px",
  },
  // A link has no box, so this comes after the size.
  linkBox: {
    borderRadius: "3px",
    borderWidth: 0,
    height: "auto",
    paddingBlock: "2px",
    paddingInline: 0,
  },
  outline: {
    backgroundColor: {
      ":active": v5.line2,
      ":hover": v5.hov,
      default: "transparent",
    },
    borderColor: v5.line2,
    color: v5.ink,
  },
  // Publishing a private draft, the only green button.
  publish: {
    // Pressed changes the fill, not the opacity, so the label keeps 4.5:1.
    backgroundColor: {
      ":active": `color-mix(in srgb, ${v5.pub} 85%, ${v5.ink})`,
      default: v5.pub,
    },
    borderColor: {
      ":active": `color-mix(in srgb, ${v5.pub} 85%, ${v5.ink})`,
      default: v5.pub,
    },
    color: v5.pubInk,
    fontWeight: 600,
    opacity: {
      ":disabled": 0.42,
      ":hover": 0.9,
      default: 1,
    },
  },
  secondary: {
    backgroundColor: {
      ":active": v5.line2,
      ":hover": v5.hov,
      default: v5.chip,
    },
    borderColor: {
      ":active": v5.line2,
      ":hover": v5.line2,
      default: v5.line,
    },
    color: v5.ink,
  },
  sizeDefault: {
    fontSize: typeScale.ui,
    gap: "6px",
    height: "32px",
    paddingBlock: 0,
    paddingInline: "12px",
  },
  sizeIcon: {
    fontSize: typeScale.ui,
    height: "32px",
    paddingBlock: 0,
    paddingInline: 0,
    width: "32px",
  },
  sizeIconLg: {
    fontSize: "13.5px",
    height: "36px",
    paddingBlock: 0,
    paddingInline: 0,
    width: "36px",
  },
  sizeIconSm: {
    borderRadius: radii.chip,
    fontSize: typeScale.label,
    height: "28px",
    paddingBlock: 0,
    paddingInline: 0,
    width: "28px",
  },
  sizeIconXs: {
    borderRadius: radii.chip,
    fontSize: typeScale.small,
    height: "24px",
    paddingBlock: 0,
    paddingInline: 0,
    width: "24px",
  },
  sizeLg: {
    fontSize: "13.5px",
    gap: "6px",
    height: "36px",
    paddingBlock: 0,
    paddingInline: "14px",
  },
  sizeSm: {
    borderRadius: radii.chip,
    fontSize: typeScale.label,
    gap: "6px",
    height: "28px",
    paddingBlock: 0,
    paddingInline: "10px",
  },
  sizeXs: {
    borderRadius: radii.chip,
    fontSize: typeScale.small,
    gap: "4px",
    height: "24px",
    paddingBlock: 0,
    paddingInline: "8px",
  },
});

export type ButtonVariant =
  | "default"
  | "destructive"
  | "outline"
  | "secondary"
  | "ghost"
  | "link"
  | "publish";

export type ButtonSize =
  | "default"
  | "xs"
  | "sm"
  | "lg"
  | "icon"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg";

const variantStyles: Record<ButtonVariant, StyleXStyles> = {
  default: styles.default,
  destructive: styles.destructive,
  ghost: styles.ghost,
  link: styles.link,
  outline: styles.outline,
  publish: styles.publish,
  secondary: styles.secondary,
};

const sizeStyles: Record<ButtonSize, StyleXStyles> = {
  default: styles.sizeDefault,
  icon: styles.sizeIcon,
  "icon-lg": styles.sizeIconLg,
  "icon-sm": styles.sizeIconSm,
  "icon-xs": styles.sizeIconXs,
  lg: styles.sizeLg,
  sm: styles.sizeSm,
  xs: styles.sizeXs,
};

export type ButtonProps = Omit<React.ComponentProps<"button">, "style"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  style?: StyleXStyles;
  render?: ButtonPrimitive.Props["render"];
};

const Button = ({
  className,
  style,
  variant = "default",
  size = "default",
  render,
  ...restProps
}: ButtonProps) => {
  const styleProps = stylexProps(
    styles.base,
    variantStyles[variant],
    sizeStyles[size],
    variant === "link" && styles.linkBox,
    customClassName(className),
    style,
  );

  return useRender({
    defaultTagName: "button",
    props: mergeProps(
      {
        className: styleProps.className,
        "data-size": size,
        "data-slot": "button",
        "data-variant": variant,
        style: styleProps.style,
      },
      restProps,
    ),
    render,
    state: {
      disabled: restProps.disabled ?? false,
      size,
      slot: "button" as const,
      variant,
    },
  });
};

export { Button, styles as buttonStyles };
