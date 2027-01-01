// The transcript of the recording card: spoken lines in order, a divider where the recording was
// paused, the words being heard right now, and the hint that says what the card waits for.
import * as stylex from "@stylexjs/stylex";
import type { RecordingLine, RecordingPause } from "@rumik/markdown";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";
import type { RecordingBlockLabels } from "./recording-block-context";
import { spanText, transcriptRows } from "./recording-card-model";
import { formatClock } from "./recording-model";

const REDUCED = "@media (prefers-reduced-motion: reduce)";
const blink = stylex.keyframes({ "0%, 100%": { opacity: 1 }, "50%": { opacity: 0 } });

const styles = stylex.create({
  body: {
    outlineStyle: "none",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    paddingBlock: "7px 8px",
  },
  line: {
    display: "flex",
    fontSize: typeScale.ui,
    gap: "10px",
    lineHeight: 1.5,
    paddingBlock: "4px",
    paddingInline: "14px",
  },
  lit: { backgroundColor: v5.hov },
  who: {
    color: v5.ink2,
    flex: "none",
    fontSize: typeScale.caption,
    fontWeight: 600,
    letterSpacing: "0.04em",
    paddingTop: "2px",
    textTransform: "uppercase",
    width: "44px",
  },
  mine: { color: v5Accent.acc },
  text: { flex: "1 1 0", minWidth: 0, overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  // What is being heard right now: not committed yet, so it reads as provisional.
  live: { color: v5.ink2, fontStyle: "italic" },
  at: {
    color: v5.ink3,
    flex: "none",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontVariantNumeric: "tabular-nums",
    paddingTop: "2px",
  },
  stamp: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: "inherit",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "inherit",
    fontVariantNumeric: "inherit",
    lineHeight: "inherit",
    padding: 0,
    textDecoration: { default: "none", ":hover": "underline" },
  },
  caret: {
    animationDuration: "1.1s",
    animationIterationCount: "infinite",
    animationName: { default: blink, [REDUCED]: "none" },
    animationTimingFunction: "step-end",
    backgroundColor: v5.ink2,
    borderRadius: "1px",
    display: "inline-block",
    height: "14px",
    marginLeft: "3px",
    verticalAlign: "-2px",
    width: "2px",
  },
  divider: {
    "::after": { backgroundColor: v5.line, content: "''", flex: "1 1 0", height: "1px" },
    "::before": { backgroundColor: v5.line, content: "''", flex: "1 1 0", height: "1px" },
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontSize: typeScale.small,
    gap: "10px",
    paddingBlock: "5px",
    paddingInline: "14px",
  },
  hint: {
    color: v5.ink3,
    fontSize: typeScale.ui,
    paddingBlock: "4px",
    paddingInline: "68px 14px",
  },
  more: {
    alignSelf: "flex-start",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: radii.chip,
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    lineHeight: "inherit",
    marginBlock: "3px 0",
    marginInline: "62px 0",
    paddingBlock: "3px",
    paddingInline: "8px",
  },
  empty: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.ui,
    gap: "8px",
    paddingBlock: "4px",
    paddingInline: "14px",
  },
});

export function speakerName(speaker: string, labels: RecordingBlockLabels): string {
  return speaker === "me" ? labels.me : speaker === "them" ? labels.them : speaker;
}

function Line({
  speaker,
  me,
  at,
  lit,
  live,
  caret,
  labels,
  children,
}: {
  speaker: string;
  me: boolean;
  at: ReactNode;
  lit?: boolean;
  live?: boolean;
  caret?: boolean;
  labels: RecordingBlockLabels;
  children: ReactNode;
}) {
  return (
    <div {...stylex.props(styles.line, lit === true && styles.lit)}>
      <span {...stylex.props(styles.who, me && styles.mine)}>{speakerName(speaker, labels)}</span>
      <span {...stylex.props(styles.text, live === true && styles.live)}>
        {children}
        {caret === true ? <span aria-hidden="true" {...stylex.props(styles.caret)} /> : null}
      </span>
      <span {...stylex.props(styles.at)}>{at}</span>
    </div>
  );
}

export type CardBodyProps = {
  lines: readonly RecordingLine[];
  pauses: readonly RecordingPause[];
  labels: RecordingBlockLabels;
  /** The words being heard now, with the clock to stamp them at. */
  partial?: { speaker: string; text: string; clock: string; caret: boolean } | null;
  /** What to say under the lines, if anything: `Listening…`, or what the card waits for. */
  hint?: string;
  /** The line playing now. */
  litIndex?: number;
  /** With saved audio, a line's timestamp jumps the player there. */
  onSeek?: ((offsetMs: number) => void) | undefined;
  /** What follows the lines inside the body: the rows that expand or regenerate. */
  children?: ReactNode;
};

export function CardBody({
  lines,
  pauses,
  labels,
  partial = null,
  hint = "",
  litIndex = -1,
  onSeek,
  children,
}: CardBodyProps) {
  return (
    // Selected words are for copying. The body takes the focus on a press, so a key typed over them
    // never reaches the editor around it, and they cannot be dragged and dropped into the note.
    <div
      data-recording-transcript=""
      tabIndex={-1}
      onDragStart={(event) => event.preventDefault()}
      {...stylex.props(styles.body)}
    >
      {transcriptRows(lines, pauses).map((row) =>
        row.kind === "pause" ? (
          <div
            key={`p${row.pause.offsetMs}`}
            data-recording-pause=""
            {...stylex.props(styles.divider)}
          >
            {labels.pausedFor(spanText(row.pause.durationMs, labels))}
          </div>
        ) : (
          <Line
            key={row.index}
            speaker={row.line.speaker}
            me={row.line.speaker === "me"}
            lit={row.index === litIndex}
            labels={labels}
            at={
              onSeek === undefined ? (
                formatClock(row.line.offsetMs)
              ) : (
                <button
                  type="button"
                  onClick={() => onSeek(row.line.offsetMs)}
                  {...stylex.props(styles.stamp)}
                >
                  {formatClock(row.line.offsetMs)}
                </button>
              )
            }
          >
            {row.line.text}
          </Line>
        ),
      )}
      {partial === null ? null : (
        <div data-recording-partial="">
          <Line
            speaker={partial.speaker}
            me={partial.speaker === "me"}
            live
            caret={partial.caret}
            labels={labels}
            at={partial.clock}
          >
            {partial.text}
          </Line>
        </div>
      )}
      {hint === "" ? null : <div {...stylex.props(styles.hint)}>{hint}</div>}
      {children}
    </div>
  );
}

/** What a saved recording with no lines says, and what it can do about it. */
export function EmptyTranscript({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.empty)}>{children}</div>;
}

/** The row that shows or hides the lines past the preview. */
export function ExpandLines({
  expanded,
  label,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      {...stylex.props(styles.more)}
    >
      {label}
    </button>
  );
}
