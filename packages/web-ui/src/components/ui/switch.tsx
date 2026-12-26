"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { motion } from "@rumik/tokens/motion.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";

import { submitOnEnter } from "@/lib/native-enter";
import { customClassName } from "@/lib/utils.stylex";

const styles = stylex.create({
  checked: {
    backgroundColor: v5Accent.acc,
    borderColor: v5Accent.acc,
  },
  disabled: {
    cursor: "not-allowed",
    opacity: 0.42,
  },
  root: {
    backgroundColor: v5.chip,
    borderColor: {
      ":hover:not([data-disabled])": v5.ink3,
      default: v5.line2,
    },
    borderRadius: "9px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    cursor: "pointer",
    display: "inline-block",
    flexShrink: 0,
    height: "18px",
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
      default: "140ms",
      [motion.reducedMotion]: "0s",
    },
    transitionProperty: "background-color, border-color",
    width: "30px",
  },
  thumb: {
    backgroundColor: v5.ink3,
    borderRadius: "50%",
    height: "12px",
    left: "2px",
    position: "absolute",
    top: "2px",
    transitionDuration: {
      default: "140ms",
      [motion.reducedMotion]: "0s",
    },
    transitionProperty: "left, background-color",
    width: "12px",
  },
  thumbChecked: {
    backgroundColor: v5.bg,
    left: "14px",
  },
});

/** A switch has no text of its own, so a caller must name it. */
type SwitchName = { "aria-label": string } | { "aria-labelledby": string };

export type SwitchProps = Omit<
  SwitchPrimitive.Root.Props,
  "aria-label" | "aria-labelledby" | "className" | "style"
> & {
  className?: string;
  style?: StyleXStyles;
} & SwitchName;

/** An on/off setting that applies at once. Space and Enter toggle it. */
const Switch = ({ className, style, ...props }: SwitchProps) => (
  <SwitchPrimitive.Root
    data-slot="switch"
    className={(state) =>
      stylex.props(
        styles.root,
        state.checked && styles.checked,
        state.disabled && styles.disabled,
        customClassName(className),
        style,
      ).className
    }
    {...props}
    onKeyDown={(event) => {
      props.onKeyDown?.(event);
      submitOnEnter(event);
    }}
  >
    <SwitchPrimitive.Thumb
      data-slot="switch-thumb"
      className={(state) =>
        stylex.props(styles.thumb, state.checked && styles.thumbChecked).className
      }
    />
  </SwitchPrimitive.Root>
);

export { Switch };
