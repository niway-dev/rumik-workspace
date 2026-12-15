import * as stylex from "@stylexjs/stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

export type StepState = "done" | "current" | "upcoming";

export const STEP_LABELS = ["You", "Workspace", "First team", "Time zone"] as const;

/*
 * Four irregular blocks, one per step, drawn in a 60 by 44 box. Each one is cut to fit the next
 * like a dry-stone wall: its side edges echo the neighbour's, so the row reads as one wall.
 */
const STONE_POINTS = [
  "4,12 20,3 42,6 54,16 50,40 8,41 2,24",
  "6,8 26,2 56,9 58,30 44,42 12,40 3,26",
  "3,14 18,4 38,4 57,12 53,36 34,42 10,38",
  "5,6 30,2 50,10 56,28 46,41 16,43 4,30",
] as const;

const settle = stylex.keyframes({
  "0%": { transform: "translateY(-10px)" },
  "60%": { transform: "translateY(2px)" },
  "100%": { transform: "translateY(0)" },
});

const styles = stylex.create({
  list: {
    alignItems: "end",
    display: "grid",
    gap: "10px",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    listStyle: "none",
    margin: 0,
    marginBottom: "20px",
    padding: 0,
    paddingBottom: "16px",
  },
  item: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
  },
  svg: {
    display: "block",
    height: "44px",
    overflow: "visible",
    width: "60px",
  },
  stoneUpcoming: {
    fill: v5.chip,
    stroke: v5.line,
  },
  stoneCurrent: {
    fill: v5.surf,
    stroke: v5Accent.acc,
  },
  stoneDone: {
    fill: v5Accent.acc,
    stroke: v5Accent.acc,
  },
  settle: {
    animationDuration: "420ms",
    animationName: {
      default: settle,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationTimingFunction: "ease-out",
  },
  label: {
    color: v5.ink3,
    fontSize: "12px",
    lineHeight: 1.2,
    textAlign: "center",
  },
  labelCurrent: {
    color: v5.ink,
    fontWeight: 600,
  },
});

export type StoneStepsProps = {
  /** Zero-based index of the step on screen. */
  current: number;
};

export function StoneSteps({ current }: StoneStepsProps) {
  return (
    <ol aria-label="Onboarding progress" {...stylex.props(styles.list)}>
      {STEP_LABELS.map((label, index) => {
        const state: StepState =
          index < current ? "done" : index === current ? "current" : "upcoming";
        const stoneStyle =
          state === "done"
            ? styles.stoneDone
            : state === "current"
              ? styles.stoneCurrent
              : styles.stoneUpcoming;
        return (
          <li key={label} {...stylex.props(styles.item)}>
            <svg
              role="img"
              aria-label={`Step ${index + 1} of ${STEP_LABELS.length}: ${label}, ${state}`}
              viewBox="0 0 60 44"
              {...stylex.props(styles.svg, state === "done" && styles.settle)}
            >
              <polygon
                points={STONE_POINTS[index]}
                strokeWidth={2}
                strokeLinejoin="round"
                {...stylex.props(stoneStyle)}
              />
            </svg>
            <span {...stylex.props(styles.label, state === "current" && styles.labelCurrent)}>
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
