import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  svg: { flexShrink: 0, display: "block" },
  backlog: { stroke: v5.ink3 },
  unstarted: { stroke: v5.ink2 },
  started: { stroke: v5.started },
  review: { stroke: v5.review },
  completed: { stroke: v5.live },
  canceled: { stroke: v5.ink3 },
  check: { stroke: v5.live },
  x: { stroke: v5.ink3 },
  specWedge: { fill: v5.spec },
  startedWedge: { fill: v5.started },
  reviewWedge: { fill: v5.review },
});

export type StatusCategory =
  | "backlog"
  | "unstarted"
  | "started"
  | "review"
  | "completed"
  | "canceled";

export type StatusGlyphProps = {
  category: StatusCategory;
  label: string;
  /** Draws the Spec Review quarter wedge on an `unstarted` status. */
  specReview?: boolean;
};

const QUARTER = "M7 7 V1.5 A5.5 5.5 0 0 1 12.5 7 Z";
const HALF = "M7 7 V1.5 A5.5 5.5 0 0 1 7 12.5 Z";
const THREE_QUARTER = "M7 7 V1.5 A5.5 5.5 0 1 1 1.5 7 Z";
const CHECK = "M4.5 7.2 L6.3 9 L9.7 5";
const CROSS = "M4.8 4.8 L9.2 9.2 M9.2 4.8 L4.8 9.2";

/** The 14px status glyph of README section 6: a ring with a wedge, a check or an x per category. */
export function StatusGlyph({ category, label, specReview = false }: StatusGlyphProps) {
  return (
    <svg
      role="img"
      aria-label={label}
      width={14}
      height={14}
      viewBox="0 0 14 14"
      {...stylex.props(styles.svg)}
    >
      <circle
        cx="7"
        cy="7"
        r="5.5"
        fill="none"
        strokeWidth="1.5"
        strokeDasharray={category === "backlog" ? "2 2.5" : undefined}
        {...stylex.props(styles[category])}
      />
      {category === "unstarted" && specReview ? (
        <path d={QUARTER} stroke="none" {...stylex.props(styles.specWedge)} />
      ) : null}
      {category === "started" ? (
        <path d={HALF} stroke="none" {...stylex.props(styles.startedWedge)} />
      ) : null}
      {category === "review" ? (
        <path d={THREE_QUARTER} stroke="none" {...stylex.props(styles.reviewWedge)} />
      ) : null}
      {category === "completed" ? (
        <path d={CHECK} fill="none" strokeWidth="1.5" {...stylex.props(styles.check)} />
      ) : null}
      {category === "canceled" ? (
        <path d={CROSS} fill="none" strokeWidth="1.5" {...stylex.props(styles.x)} />
      ) : null}
    </svg>
  );
}
