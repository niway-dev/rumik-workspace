"use client";

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { CheckIcon, MinusIcon } from "lucide-react";

import { submitOnEnter } from "@/lib/native-enter";
import { customClassName } from "@/lib/utils.stylex";

const styles = stylex.create({
  checked: {
    backgroundColor: v5Accent.acc,
    borderColor: v5Accent.acc,
    color: v5.bg,
  },
  disabled: {
    cursor: "not-allowed",
    opacity: 0.42,
  },
  icon: {
    height: "0.75rem",
    pointerEvents: "none",
    width: "0.75rem",
  },
  indicator: {
    color: "currentColor",
    display: "grid",
    placeContent: "center",
    transitionProperty: "none",
  },
  invalid: {
    borderColor: v5.danger,
  },
  invalidChecked: {
    backgroundColor: v5.danger,
    borderColor: v5.danger,
  },
  root: {
    "::after": {
      bottom: "-0.5rem",
      content: '""',
      left: "-0.75rem",
      position: "absolute",
      right: "-0.75rem",
      top: "-0.5rem",
    },
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: {
      ":hover:not([data-disabled])": v5.ink3,
      default: v5.line2,
    },
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    height: "16px",
    justifyContent: "center",
    outlineColor: v5Accent.acc,
    outlineOffset: "2px",
    outlineStyle: {
      ":focus-visible": "solid",
      default: "none",
    },
    outlineWidth: "2px",
    padding: 0,
    position: "relative",
    transitionDuration: {
      default: "120ms",
      [motion.reducedMotion]: "0s",
    },
    transitionProperty: "background-color, border-color",
    width: "16px",
  },
});

export type CheckboxProps = Omit<CheckboxPrimitive.Root.Props, "className" | "style"> & {
  className?: string | ((state: CheckboxPrimitive.Root.State) => string | undefined);
  style?: StyleXStyles;
  "data-invalid"?: boolean | string;
  "data-disabled"?: boolean | string;
};

const Checkbox = ({ className, style, ...props }: CheckboxProps) => {
  const isAriaInvalid =
    props["aria-invalid"] === true ||
    props["aria-invalid"] === "true" ||
    props["data-invalid"] === true ||
    props["data-invalid"] === "" ||
    props["data-invalid"] === "true";

  const isDisabled =
    props.disabled === true ||
    props["data-disabled"] === true ||
    props["data-disabled"] === "" ||
    props["data-disabled"] === "true" ||
    props["aria-disabled"] === true ||
    props["aria-disabled"] === "true";

  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={(state) =>
        stylex.props(
          styles.root,
          (state.disabled || isDisabled) && styles.disabled,
          (state.valid === false || isAriaInvalid) && styles.invalid,
          (state.checked || state.indeterminate) && styles.checked,
          (state.valid === false || isAriaInvalid) &&
            (state.checked || state.indeterminate) &&
            styles.invalidChecked,
          customClassName(typeof className === "function" ? className(state) : className),
          style,
        ).className
      }
      {...props}
      onKeyDown={(event) => {
        props.onKeyDown?.(event);
        submitOnEnter(event);
      }}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        {...stylex.props(styles.indicator)}
        render={(indicatorProps, state) => (
          <span {...indicatorProps}>
            {state.indeterminate ? (
              <MinusIcon {...stylex.props(styles.icon)} />
            ) : (
              <CheckIcon {...stylex.props(styles.icon)} />
            )}
          </span>
        )}
      />
    </CheckboxPrimitive.Root>
  );
};

export { Checkbox };
