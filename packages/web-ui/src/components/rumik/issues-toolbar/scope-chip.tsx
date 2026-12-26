import * as stylex from "@stylexjs/stylex";
import { Lock, Users } from "lucide-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../../lib/copy/context";

const styles = stylex.create({
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: typeScale.small,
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
  const copy = useUiCopy().issues.toolbar;
  return (
    <span {...stylex.props(styles.chip)}>
      {isPrivate ? <Lock size={11} aria-hidden /> : <Users size={11} aria-hidden />}
      {isPrivate ? copy.private : teamLabel}
    </span>
  );
}
