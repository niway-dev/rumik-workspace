import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

const styles = stylex.create({
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "12px",
    gap: "5px",
    height: "22px",
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  tight: { paddingInline: "5px" },
  dot: { borderRadius: "50%", flexShrink: 0, height: "6px", width: "6px" },
});

export type ChipProps = {
  dotColor?: string;
  icon?: ReactNode;
  tight?: boolean;
  children?: ReactNode;
};

/** A 22px chip: an optional 6px colour dot or icon, then text. Colour is the dot, never the pill. */
export function Chip({ dotColor, icon, tight = false, children }: ChipProps) {
  return (
    <span {...stylex.props(styles.chip, tight && styles.tight)}>
      {dotColor === undefined ? null : (
        <span aria-hidden {...stylex.props(styles.dot)} style={{ backgroundColor: dotColor }} />
      )}
      {icon}
      {children}
    </span>
  );
}
