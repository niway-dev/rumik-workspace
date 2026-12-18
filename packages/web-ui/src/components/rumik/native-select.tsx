import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import type { ComponentProps } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  select: {
    backgroundColor: "var(--background)",
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "13px",
    height: "32px",
    paddingInline: "8px",
  },
});

/** A native select: it keeps keyboard and screen-reader behavior without extra wiring. */
export function NativeSelect(props: Omit<ComponentProps<"select">, "className" | "style">) {
  return <select {...props} {...stylex.props(styles.select)} />;
}
