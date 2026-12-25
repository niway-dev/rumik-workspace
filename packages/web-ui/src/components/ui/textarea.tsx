"use client";

import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import * as React from "react";

import { customClassName } from "@/lib/utils.stylex";
import { fieldStyles, isAriaInvalid } from "@/components/ui/field-control";

const styles = stylex.create({
  root: {
    cursor: {
      ":disabled": "not-allowed",
      default: "auto",
    },
    display: "flex",
    fieldSizing: "content",
    lineHeight: 1.55,
    minHeight: "4rem",
    paddingBlock: "8px",
    paddingInline: "10px",
    width: "100%",
  },
});

export type TextareaProps = Omit<React.ComponentProps<"textarea">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const Textarea = ({ className, style, "aria-invalid": ariaInvalid, ...props }: TextareaProps) => (
  <textarea
    data-slot="textarea"
    aria-invalid={ariaInvalid}
    {...stylex.props(
      fieldStyles.control,
      styles.root,
      props.readOnly && fieldStyles.readOnly,
      isAriaInvalid(ariaInvalid) && fieldStyles.invalid,
      customClassName(className),
      style as StyleXStyles,
    )}
    {...props}
  />
);

export { Textarea };
