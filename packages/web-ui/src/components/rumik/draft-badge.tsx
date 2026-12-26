import * as stylex from "@stylexjs/stylex";
import { Lock, Pencil } from "lucide-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  badge: {
    alignItems: "center",
    backgroundColor: v5.surf,
    // The amber tint is translucent, so it sits on an opaque surface.
    backgroundImage: `linear-gradient(${v5.dbadge}, ${v5.dbadge})`,
    borderColor: v5.dline,
    borderRadius: radii.pill,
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
    letterSpacing: ".01em",
    paddingLeft: "6px",
    paddingRight: "8px",
  },
});

export type DraftBadgeProps = { kind: "draft" | "edited" };

/** The `Draft` or `Edited` pill; the draft bar draws its own `Private draft` label. */
export function DraftBadge({ kind }: DraftBadgeProps) {
  const Icon = kind === "draft" ? Lock : Pencil;
  const copy = useUiCopy().issues.card;
  return (
    <span title={copy.privateUntilPublished} {...stylex.props(styles.badge)}>
      <Icon size={10} aria-hidden />
      {kind === "draft" ? copy.draft : copy.edited}
    </span>
  );
}
