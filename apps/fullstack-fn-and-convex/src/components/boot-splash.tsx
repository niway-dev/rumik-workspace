import { useLayoutEffect, useRef } from "react";
import * as stylex from "@stylexjs/stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { tokens } from "@rumik/tokens/tokens.stylex";
import { RumikMark } from "@rumik/web-ui";

const reduced = motion.reducedMotion;

const STONE_STAGGER_MS = 160;

const lift = stylex.keyframes({
  "0%": { opacity: 1, transform: "scale(1)" },
  "16%": { opacity: 0.3, transform: "scale(0.9)" },
  "42%": { opacity: 1, transform: "scale(1)" },
  "100%": { opacity: 1, transform: "scale(1)" },
});

const styles = stylex.create({
  splash: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: tokens.space5,
    inset: 0,
    justifyContent: "center",
    pointerEvents: "none",
    position: "fixed",
  },
  stone: {
    animationDuration: "2.2s",
    animationIterationCount: "infinite",
    animationName: { default: lift, [reduced]: "none" },
    animationTimingFunction: "ease-in-out",
    transformBox: "fill-box",
    transformOrigin: "center",
  },
  wordmark: {
    fontFamily: tokens.fontSans,
    fontSize: tokens.fontSizeTitle3,
    fontWeight: tokens.fontWeightSemibold,
  },
});

// Keep one start time for every splash, or the motion restarts between waits:
// docs/features/web-ui-and-tokens.md.
let firstStart: CSSNumberish | null = null;

export function BootSplash() {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const animations = ref.current?.getAnimations?.({ subtree: true }) ?? [];
    for (const animation of animations) {
      firstStart ??= animation.startTime ?? document.timeline.currentTime;
      animation.startTime = firstStart;
    }
  }, []);

  return (
    <div
      ref={ref}
      role="status"
      aria-busy="true"
      aria-label="Opening Rumik"
      data-boot="splash"
      {...stylex.props(styles.splash)}
    >
      <RumikMark
        size={72}
        stoneProps={(index) => {
          const { className, style } = stylex.props(styles.stone);
          return {
            className,
            style: { ...style, animationDelay: `${index * STONE_STAGGER_MS}ms` },
          };
        }}
      />
      <span aria-hidden="true" {...stylex.props(styles.wordmark)}>
        Rumik
      </span>
    </div>
  );
}
