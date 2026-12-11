import * as stylex from "@stylexjs/stylex";
import { Lock, Pencil } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  badge: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.dink,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "10.5px",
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
