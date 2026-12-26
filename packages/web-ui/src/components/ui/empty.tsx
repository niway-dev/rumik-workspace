"use client";

import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import * as React from "react";

import { customClassName } from "@/lib/utils.stylex";

const styles = stylex.create({
  content: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    fontSize: typeScale.label,
    gap: "10px",
    maxWidth: "24rem",
    minWidth: 0,
    textWrap: "balance",
    width: "100%",
  },
  description: {
    color: v5.ink2,
    fontFamily: "inherit",
    fontSize: typeScale.label,
    lineHeight: 1.5,
    margin: 0,
    maxWidth: "280px",
  },
  empty: {
    alignItems: "center",
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: 1,
    flexDirection: "column",
    gap: "10px",
    justifyContent: "center",
    minHeight: "220px",
    minWidth: 0,
    padding: "1.5rem",
    textAlign: "center",
    textWrap: "balance",
    width: "100%",
  },
  header: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
    maxWidth: "24rem",
  },
  // Icon sizing is not set here: StyleX has no descendant selectors, so size the icon at
  // the call site (for example with className="size-4").
  mediaBase: {
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    justifyContent: "center",
    marginBottom: "0.5rem",
  },
  mediaDefault: {
    backgroundColor: "transparent",
  },
  mediaIcon: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "flex",
    flexShrink: 0,
    height: "36px",
    justifyContent: "center",
    width: "36px",
  },
  title: {
    fontFamily: "inherit",
    fontSize: typeScale.body,
    fontWeight: 600,
    margin: 0,
  },
});

export type EmptyProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const Empty = ({ className, style, ...props }: EmptyProps) => (
  <div
    data-slot="empty"
    {...stylex.props(styles.empty, customClassName(className), style as StyleXStyles)}
    {...props}
  />
);

export type EmptyHeaderProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const EmptyHeader = ({ className, style, ...props }: EmptyHeaderProps) => (
  <div
    data-slot="empty-header"
    {...stylex.props(styles.header, customClassName(className), style as StyleXStyles)}
    {...props}
  />
);

export type EmptyMediaVariant = "default" | "icon";

const mediaVariantStyles: Record<EmptyMediaVariant, StyleXStyles> = {
  default: styles.mediaDefault,
  icon: styles.mediaIcon,
};

export type EmptyMediaProps = Omit<React.ComponentProps<"div">, "style"> & {
  variant?: EmptyMediaVariant;
  className?: string;
  style?: StyleXStyles;
};

const EmptyMedia = ({ className, style, variant = "default", ...props }: EmptyMediaProps) => (
  <div
    data-slot="empty-icon"
    data-variant={variant}
    {...stylex.props(
      styles.mediaBase,
      mediaVariantStyles[variant],
      customClassName(className),
      style as StyleXStyles,
    )}
    {...props}
  />
);

export type EmptyTitleProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const EmptyTitle = ({ className, style, ...props }: EmptyTitleProps) => (
  <div
    data-slot="empty-title"
    {...stylex.props(styles.title, customClassName(className), style as StyleXStyles)}
    {...props}
  />
);

export type EmptyDescriptionProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const EmptyDescription = ({ className, style, ...props }: EmptyDescriptionProps) => (
  <div
    data-slot="empty-description"
    {...stylex.props(styles.description, customClassName(className), style as StyleXStyles)}
    {...props}
  />
);

export type EmptyContentProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const EmptyContent = ({ className, style, ...props }: EmptyContentProps) => (
  <div
    data-slot="empty-content"
    {...stylex.props(styles.content, customClassName(className), style as StyleXStyles)}
    {...props}
  />
);

export { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent, EmptyMedia };
