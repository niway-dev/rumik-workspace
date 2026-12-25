"use client";

import { Input as InputPrimitive } from "@base-ui/react/input";
import { v5 } from "@rumik/tokens/v5.stylex";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import type * as React from "react";

import { customClassName } from "@/lib/utils.stylex";
import { fieldStyles, isAriaInvalid } from "@/components/ui/field-control";

const styles = stylex.create({
  root: {
    "::file-selector-button": {
      backgroundColor: "transparent",
      borderWidth: 0,
      color: v5.ink,
      display: "inline-flex",
      fontSize: "0.875rem",
      fontWeight: 500,
      height: "1.5rem",
    },
    cursor: {
      ":disabled": "not-allowed",
      default: "auto",
    },
    height: "32px",
    minWidth: 0,
    paddingBlock: "4px",
    paddingInline: "10px",
    pointerEvents: {
      ":disabled": "none",
      default: null,
    },
    width: "100%",
  },
});

export type InputProps = Omit<React.ComponentProps<"input">, "style"> & {
  style?: StyleXStyles;
};

const Input = ({ className, style, type, "aria-invalid": ariaInvalid, ...props }: InputProps) => (
  <InputPrimitive
    type={type}
    data-slot="input"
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

export { Input };
