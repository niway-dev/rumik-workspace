import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { deploymentLabel } from "./deployment-label";

const styles = stylex.create({
  badge: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-block",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.04em",
    lineHeight: typeScale.captionLine,
    maxWidth: "min(60vw, 320px)",
    overflow: "hidden",
    paddingBlock: "3px",
    paddingInline: "8px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  floating: {
    bottom: "12px",
    pointerEvents: "none",
    position: "fixed",
    right: "68px",
    zIndex: layers.chrome,
  },
});

export type DevBadgeProps = {
  /** The Convex deployment URL; its host or deployment name is shown beside DEV. */
  deploymentUrl?: string;
  /** Pins the badge beside the bottom-right query devtools button without blocking clicks. */
  floating?: boolean;
};

/** Marks a dev build and the deployment it points at. Never focusable. */
export function DevBadge({ deploymentUrl, floating = false }: DevBadgeProps) {
  const label = deploymentUrl === undefined ? null : deploymentLabel(deploymentUrl);
  return (
    <span
      title={deploymentUrl === undefined ? undefined : deploymentUrl}
      {...stylex.props(styles.badge, floating && styles.floating)}
    >
      {label === null ? "DEV" : `DEV · ${label}`}
    </span>
  );
}
