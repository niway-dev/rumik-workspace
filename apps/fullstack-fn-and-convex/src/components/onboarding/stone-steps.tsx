import * as stylex from "@stylexjs/stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

export type StepState = "done" | "current" | "upcoming";

export const STEP_LABELS = ["You", "Workspace", "First team", "Time zone"] as const;

/*
 * Four stones on a 2x2 grid, turned 45 degrees so they form a diamond, like a dry-stone wall that
 * fills one stone per step. Each cell is 24 units with a 3 unit gap (centres 27 apart); a stroke
 * of 2 takes 1 unit from each edge, so the visible gap stays 3. Step order: left, top, right, bottom.
 *
 * The points are an irregular twelve-angled stone: three vertices per side, with the corners cut
 * by the chamfer between two sides. Each stone is a variation on the same shape, not a copy.
 */
const CELLS = [
  {
    x: -13.5,
    y: 13.5,
    points:
      "-8,-11 1,-10.2 8,-11 10.8,-8 10,0.6 11,8 8,11 -1,10.4 -8.8,10.8 -10.8,7.6 -11,-0.6 -10.6,-8",
  },
  {
    x: -13.5,
    y: -13.5,
    points:
      "-7.6,-10.8 0.8,-11 8.6,-10.4 11,-7.4 10.6,1 10.9,8.8 7.4,10.9 -0.6,10.2 -8,11 -11,7 -10.5,-0.8 -10.9,-8.2",
  },
  {
    x: 13.5,
    y: -13.5,
    points:
      "-8.4,-10.6 0.4,-11.1 7.6,-11 10.6,-8.6 11.1,-0.4 10.4,7.4 8.8,11 -0.8,10.8 -7.4,10.6 -10.6,8.2 -11,0.4 -10.8,-7.8",
  },
  {
    x: 13.5,
    y: 13.5,
    points:
      "-7.2,-11 1.4,-10.6 8,-10.9 11,-7.8 10.4,0.2 11,8.2 7.8,10.8 -0.4,11.1 -8.6,10.4 -10.4,7.8 -10.9,-0.2 -11,-8.6",
  },
] as const;

const drop = stylex.keyframes({
  "0%": { transform: "translateY(-8px)" },
  "60%": { transform: "translateY(1px)" },
  "100%": { transform: "translateY(0)" },
});

const styles = stylex.create({
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "16px",
    marginBottom: "20px",
    paddingBottom: "16px",
  },
  svg: {
    display: "block",
    flexShrink: 0,
    height: "76px",
    overflow: "visible",
    width: "76px",
  },
  caption: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  count: {
    color: v5.ink3,
    fontSize: "12px",
    lineHeight: 1.2,
  },
  name: {
    color: v5.ink,
    fontSize: "15px",
    fontWeight: 600,
    lineHeight: 1.3,
  },
  dropped: {
    animationDuration: "420ms",
    animationName: {
      default: drop,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationTimingFunction: "ease-out",
  },
  stoneUpcoming: {
    fill: "none",
    stroke: v5.line,
  },
  stoneCurrent: {
    fill: "none",
    stroke: v5Accent.acc,
  },
  stoneDone: {
    fill: v5Accent.acc,
    stroke: v5Accent.acc,
  },
});

export type StoneStepsProps = {
  /** Zero-based index of the step on screen. */
  current: number;
};

export function StoneSteps({ current }: StoneStepsProps) {
  const total = STEP_LABELS.length;
  const done = STEP_LABELS.slice(0, current);
  const label = STEP_LABELS[current];
  const doneSentence = done.length > 0 ? ` Done: ${done.join(", ")}.` : "";

  return (
    <div {...stylex.props(styles.header)}>
      <svg
        role="img"
        aria-label={`Step ${current + 1} of ${total}: ${label}.${doneSentence}`}
        viewBox="0 0 76 76"
        {...stylex.props(styles.svg)}
      >
        <g transform="translate(38 38)">
          {CELLS.map((cell, index) => {
            const state: StepState =
              index < current ? "done" : index === current ? "current" : "upcoming";
            const stoneStyle =
              state === "done"
                ? styles.stoneDone
                : state === "current"
                  ? styles.stoneCurrent
                  : styles.stoneUpcoming;
            return (
              <g key={STEP_LABELS[index]} {...stylex.props(state === "done" && styles.dropped)}>
                <polygon
                  transform={`rotate(45) translate(${cell.x} ${cell.y})`}
                  points={cell.points}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  {...stylex.props(stoneStyle)}
                />
              </g>
            );
          })}
        </g>
      </svg>
      <div {...stylex.props(styles.caption)}>
        <span {...stylex.props(styles.count)}>
          Step {current + 1} of {total}
        </span>
        <span {...stylex.props(styles.name)}>{label}</span>
      </div>
    </div>
  );
}
