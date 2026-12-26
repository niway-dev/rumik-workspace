import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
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
    fontSize: typeScale.small,
    gap: "5px",
    height: "22px",
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  tight: { paddingInline: "5px" },
  dot: { borderRadius: "50%", flexShrink: 0, height: "6px", width: "6px" },
  // The agent tone: the cyan lease chip. Its border is transparent, the fill carries it.
  agent: {
    backgroundColor: v5.agentBg,
    borderColor: "transparent",
    color: v5.agent,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    height: "20px",
  },
});

export type ChipProps = {
  /** `agent` marks a chip that an agent owns (a lease): cyan on a faint cyan fill. */
  tone?: "agent";
  dotColor?: string;
  icon?: ReactNode;
  tight?: boolean;
  children?: ReactNode;
};

/** A 22px chip (20px and mono for the agent tone): an optional 6px colour dot or icon, then text. Colour is the dot, never the pill, except the agent tone. */
export function Chip({ tone, dotColor, icon, tight = false, children }: ChipProps) {
  return (
    <span {...stylex.props(styles.chip, tight && styles.tight, tone === "agent" && styles.agent)}>
      {dotColor === undefined ? null : (
        <span aria-hidden {...stylex.props(styles.dot)} style={{ backgroundColor: dotColor }} />
      )}
      {icon}
      {children}
    </span>
  );
}
