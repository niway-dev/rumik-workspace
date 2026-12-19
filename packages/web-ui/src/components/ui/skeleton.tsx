"use client";

import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import * as React from "react";

import { colors, radius } from "@/lib/tokens.stylex";
import { customClassName } from "@/lib/utils.stylex";

/** The highlight crosses the block once per cycle; the sweep is a masked layer, so the base color never moves. */
const sweepKeyframes = stylex.keyframes({
  "0%": { transform: "translateX(-100%)" },
  "100%": { transform: "translateX(100%)" },
});

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)";

const styles = stylex.create({
  skeleton: {
    backgroundColor: colors.muted,
    borderRadius: radius.md,
    overflow: "hidden",
    position: "relative",
    "::after": {
      animationDuration: "1.6s",
      animationIterationCount: "infinite",
      animationName: {
        default: sweepKeyframes,
        [REDUCED_MOTION]: "none",
      },
      animationTimingFunction: "linear",
      backgroundColor: colors.foreground,
      content: "''",
      inset: 0,
      maskImage: "linear-gradient(90deg, transparent 0, #000 50%, transparent 100%)",
      WebkitMaskImage: "linear-gradient(90deg, transparent 0, #000 50%, transparent 100%)",
      // Reduced motion: no highlight at all, so the block is a flat, still placeholder.
      opacity: {
        default: 0.06,
        [REDUCED_MOTION]: 0,
      },
      position: "absolute",
    },
  },
});

export type SkeletonProps = Omit<React.ComponentProps<"div">, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const Skeleton = ({ className, style, ...props }: SkeletonProps) => (
  <div
    data-slot="skeleton"
    {...stylex.props(styles.skeleton, customClassName(className), style as StyleXStyles)}
    {...props}
  />
);

export { Skeleton };
