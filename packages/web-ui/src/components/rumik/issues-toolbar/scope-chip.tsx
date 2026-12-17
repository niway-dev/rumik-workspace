import * as stylex from "@stylexjs/stylex";
import { Lock, Users } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "12px",
    gap: "5px",
    height: "24px",
    paddingInline: "8px",
  },
});

export type ScopeChipProps = {
  scope: "team" | "private";
  /** The team's name, shown when the view is shared with the team. */
  teamLabel: string;
};

/** Who the view is for: the team, or only the member. Read-only; it describes the selection. */
export function ScopeChip({ scope, teamLabel }: ScopeChipProps) {
  const isPrivate = scope === "private";
  return (
    <span {...stylex.props(styles.chip)}>
      {isPrivate ? <Lock size={11} aria-hidden /> : <Users size={11} aria-hidden />}
      {isPrivate ? "Private" : teamLabel}
    </span>
  );
}
