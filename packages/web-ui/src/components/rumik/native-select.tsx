import * as stylex from "@stylexjs/stylex";
import type { ComponentProps } from "react";

import { fieldStyles, isAriaInvalid } from "../ui/field-control";

const styles = stylex.create({
  select: {
    cursor: {
      ":disabled": "not-allowed",
      default: "pointer",
    },
    height: "32px",
    paddingInline: "8px",
  },
});

/** A native select: it keeps keyboard and screen-reader behavior without extra wiring. */
export function NativeSelect(props: Omit<ComponentProps<"select">, "className" | "style">) {
  return (
    <select
      {...props}
      {...stylex.props(
        fieldStyles.control,
        styles.select,
        isAriaInvalid(props["aria-invalid"]) && fieldStyles.invalid,
      )}
    />
  );
}
