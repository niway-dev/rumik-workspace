import * as stylex from "@stylexjs/stylex";
import type { CSSProperties } from "react";
import { motion } from "@rumik/tokens/motion.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { RUMIK_STONE_PATHS } from "./rumik-mark";

/** How one stone of the mark reads: placed, the step in hand, skipped for later, or not reached. */
export type StoneState = "done" | "current" | "skipped" | "todo";

/** How the stones arrive: they drop in one by one, or settle into place from a loose pile. */
export type StoneEntrance = "none" | "assemble" | "settle";

export type StoneProgressProps = {
  /** One state per stone, in the mark's order (NW, N, NE, E, SE, S, SW, W, the twelve-angled stone). */
  states: ReadonlyArray<StoneState>;
  /** Edge length in px, or `"fill"` to take the container's width. */
  size?: number | "fill";
  /** The accessible name, e.g. "4 of 9 stone pieces placed". Decorative when omitted. */
  label?: string;
  entrance?: StoneEntrance;
  /** Change it to play the entrance again. */
  replayKey?: number | string;
};

const reduced = motion.reducedMotion;

const assemble = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(-18px) scale(0.94)" },
});

/* Each stone starts from its own offset, set on the path as `--dx`, `--dy` and `--r`. */
const settle = stylex.keyframes({
  from: { opacity: 0, transform: "translate(var(--dx), var(--dy)) rotate(var(--r))" },
});

const pulse = stylex.keyframes({
  "50%": { opacity: 0.55 },
});

/* Where each stone lies before it settles, in the mark's order. */
const LOOSE: ReadonlyArray<readonly [string, string, string]> = [
  ["-27px", "-40px", "-4deg"],
  ["-4px", "-38px", "5deg"],
  ["22px", "-32px", "-6deg"],
  ["33px", "0px", "7deg"],
  ["28px", "20px", "-8deg"],
  ["5px", "21px", "9deg"],
  ["-23px", "22px", "-10deg"],
  ["-31px", "-8px", "11deg"],
  ["-1px", "-5px", "-12deg"],
];

const styles = stylex.create({
  svg: { display: "block", flexShrink: 0 },
  fill: { aspectRatio: "1", height: "auto", width: "100%" },
  stone: {
    transformBox: "fill-box",
    transformOrigin: "center",
    transitionDuration: { default: "240ms", [reduced]: "0s" },
    transitionProperty: "fill, stroke",
  },
  done: { fill: v5.ink, stroke: "none" },
  current: {
    animationDuration: "1.8s",
    animationIterationCount: "infinite",
    animationName: { default: pulse, [reduced]: "none" },
    animationTimingFunction: "ease-in-out",
    fill: v5Accent.accSoft,
    stroke: v5Accent.acc,
    strokeWidth: 5,
  },
  skipped: { fill: v5.dbadge, stroke: v5.dline, strokeDasharray: "12 9", strokeWidth: 5 },
  todo: { fill: v5.hov, stroke: v5.line2, strokeWidth: 3 },
  assemble: {
    animationDuration: "0.8s",
    animationFillMode: "backwards",
    animationName: { default: assemble, [reduced]: "none" },
    animationTimingFunction: "cubic-bezier(0.2, 0.7, 0.2, 1)",
  },
  settle: {
    animationDuration: "1.1s",
    animationFillMode: "backwards",
    animationName: { default: settle, [reduced]: "none" },
    animationTimingFunction: "cubic-bezier(0.16, 0.8, 0.24, 1)",
  },
});

/**
 * The Rumik mark as a progress meter: nine stones, each one a step. A placed stone is solid ink,
 * the current one is outlined in the accent and breathes, a skipped one is dashed amber (the
 * private-draft language: it waits for you), and the rest are empty sockets.
 *
 * Every animation stops under `prefers-reduced-motion: reduce`; the states still read by color.
 */
export function StoneProgress({
  states,
  size = 52,
  label,
  entrance = "none",
  replayKey,
}: StoneProgressProps) {
  const fill = size === "fill";
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={fill ? undefined : size}
      height={fill ? undefined : size}
      viewBox="-8 -8 272 272"
      role={label === undefined ? undefined : "img"}
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
      {...stylex.props(styles.svg, fill && styles.fill)}
    >
      <g key={replayKey}>
        {RUMIK_STONE_PATHS.map((piece, index) => {
          const state = states[index] ?? "todo";
          const [dx, dy, r] = LOOSE[index] ?? ["0px", "0px", "0deg"];
          const props = stylex.props(
            styles.stone,
            styles[state],
            entrance === "assemble" && styles.assemble,
            entrance === "settle" && styles.settle,
          );
          const delay = entrance === "assemble" ? `${index * 90}ms` : undefined;
          return (
            <path
              key={piece.id}
              d={piece.d}
              data-state={state}
              className={props.className}
              style={
                {
                  ...props.style,
                  animationDelay: delay,
                  "--dx": dx,
                  "--dy": dy,
                  "--r": r,
                } as CSSProperties
              }
            />
          );
        })}
      </g>
    </svg>
  );
}
