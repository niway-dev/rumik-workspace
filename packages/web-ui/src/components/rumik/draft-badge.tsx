import * as stylex from "@stylexjs/stylex";
import { Lock, Pencil } from "lucide-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  badge: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.dink,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: typeScale.caption,
    fontWeight: 600,
    gap: "4px",
    height: "19px",
    paddingInline: "7px",
  },
});

export type DraftBadgeProps = { kind: "draft" | "edited" };

/** The `Draft` or `Edited` pill; the draft bar draws its own `Private draft` label. */
export function DraftBadge({ kind }: DraftBadgeProps) {
  const Icon = kind === "draft" ? Lock : Pencil;
  return (
    <span title="Only you can see this until you publish" {...stylex.props(styles.badge)}>
      <Icon size={10} aria-hidden />
      {kind === "draft" ? "Draft" : "Edited"}
    </span>
  );
}
