// The head of the recording card: the title, then one status row (the state, the clock, each
// source and one line of detail), then the controls at the right.
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useState, type ReactNode } from "react";
import type { ActiveRecording, RecordingBlockLabels } from "./recording-block-context";
import type { CardPhase } from "./recording-card-model";
import {
  RecordingDot,
  RecordingIcon,
  RecordingLevelBars,
  type RecordingIconName,
} from "./recording-glyphs";

// The head is grabbed by what is only shown. The title and the buttons stay outside, so selecting
// or dragging there never drags the block.
export const DRAG_HANDLE = { "data-drag-handle": "" };

const styles = stylex.create({
  head: {
    alignItems: "flex-start",
    display: "flex",
    gap: "12px",
    paddingBlock: "10px 11px",
    paddingInline: "14px 10px",
  },
  main: { flex: "1 1 0", minWidth: 0 },
  title: {
    backgroundColor: "transparent",
    borderColor: { default: "transparent", ":hover": v5.line2 },
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "block",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 600,
    height: "22px",
    letterSpacing: "-0.005em",
    lineHeight: "inherit",
    marginBlock: 0,
    marginInline: "-5px 0",
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingBlock: 0,
    paddingInline: "4px",
    textOverflow: "ellipsis",
    width: "100%",
  },
  status: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.small,
    gap: "4px 12px",
    minHeight: "20px",
    marginTop: "3px",
  },
  state: {
    alignItems: "center",
    display: "inline-flex",
    fontWeight: 600,
    gap: "6px",
    height: "20px",
    whiteSpace: "nowrap",
  },
  stateRecording: { color: v5.danger },
  statePaused: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.dink,
    paddingInline: "6px 7px",
  },
  clock: {
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    fontVariantNumeric: "tabular-nums",
  },
  clockLive: { color: v5.ink },
  sources: { alignItems: "center", display: "inline-flex", flexWrap: "wrap", gap: "4px 14px" },
  ownLine: { flexBasis: "100%" },
  source: { alignItems: "center", display: "inline-flex", gap: "5px", whiteSpace: "nowrap" },
  sourceOff: { color: v5.ink },
  controls: { flex: "none", marginInlineStart: "auto" },
});

/** The title as a text field with a local draft: the node's own value arrives a frame later. */
export function TitleInput({
  value,
  readOnly,
  placeholder,
  label,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  placeholder: string;
  label: string;
  onChange(title: string): void;
}) {
  const [draft, setDraft] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(value);
  }
  return (
    <input
      aria-label={label}
      value={draft}
      readOnly={readOnly}
      placeholder={placeholder}
      onChange={(event) => {
        setDraft(event.target.value);
        setLast(event.target.value);
        onChange(event.target.value);
      }}
      {...stylex.props(styles.title)}
    />
  );
}

type Source = {
  icon: RecordingIconName;
  label: string;
  /** A level while the source is open; a crossed icon and no bars when it is not. */
  level: "me" | "them" | null;
};

function sourcesOf(
  phase: CardPhase,
  meeting: boolean,
  micMuted: boolean,
  labels: RecordingBlockLabels,
): Source[] {
  if (phase !== "recording" && phase !== "paused") return [];
  const recording = phase === "recording";
  const micOpen = recording && !micMuted;
  return [
    {
      icon: micOpen ? "mic" : "micOff",
      label: micOpen ? labels.mic : labels.micOff,
      level: micOpen ? "me" : null,
    },
    ...(meeting
      ? [
          {
            icon: (recording ? "call" : "callOff") as RecordingIconName,
            label: recording ? labels.call : labels.callOff,
            level: recording ? ("them" as const) : null,
          },
        ]
      : []),
  ];
}

function StateMark({
  phase,
  silent,
  saved,
}: {
  phase: CardPhase;
  silent: boolean;
  saved: boolean;
}) {
  if (phase === "recording") return <RecordingDot still={silent} />;
  if (phase === "paused") return <RecordingIcon name="pause" size={11} />;
  if (phase === "finished") return saved ? <RecordingIcon name="check" size={12} /> : null;
  if (phase === "starting" || phase === "finishing") return <RecordingIcon name="busy" size={12} />;
  return null;
}

export type CardHeaderProps = {
  title: ReactNode;
  phase: CardPhase;
  /** The word of the state; a finished card that cannot vouch for its saving names its kind. */
  word: string;
  /** Mark a finished card with the check of a saved recording. */
  saved: boolean;
  meeting: boolean;
  clock: string;
  active: ActiveRecording | null;
  labels: RecordingBlockLabels;
  /** The line after the sources: what the card is doing, or when it was made. */
  detail: string;
  /** Prolonged silence: the dot holds still and the bars lie flat. */
  silent: boolean;
  controls: ReactNode;
};

export function CardHeader({
  title,
  phase,
  word,
  saved,
  meeting,
  clock,
  active,
  labels,
  detail,
  silent,
  controls,
}: CardHeaderProps) {
  const sources = sourcesOf(phase, meeting, active?.micMuted === true, labels);
  return (
    <div {...stylex.props(styles.head)}>
      <div {...stylex.props(styles.main)}>
        {title}
        {phase === "ready" ? null : (
          <div {...DRAG_HANDLE} {...stylex.props(styles.status)}>
            <span
              {...stylex.props(
                styles.state,
                phase === "recording" && styles.stateRecording,
                phase === "paused" && styles.statePaused,
              )}
            >
              <StateMark phase={phase} silent={silent} saved={saved} />
              {word}
            </span>
            <span
              data-recording-clock=""
              {...stylex.props(styles.clock, phase === "recording" && styles.clockLive)}
            >
              {clock}
            </span>
            {/* Drawn even when empty: its gap is part of the board's spacing, and for a meeting it breaks the line. */}
            {
              <span {...stylex.props(styles.sources, meeting && styles.ownLine)}>
                {sources.map((source) => (
                  <span
                    key={source.icon}
                    {...stylex.props(styles.source, source.level === null && styles.sourceOff)}
                  >
                    <RecordingIcon name={source.icon} size={13} />
                    {source.label}
                    {source.level === null ? null : (
                      <RecordingLevelBars
                        source={source.level}
                        silent={silent}
                        {...(active?.levels === undefined ? {} : { levels: active.levels })}
                      />
                    )}
                  </span>
                ))}
              </span>
            }
            {detail === "" ? null : (
              <span {...stylex.props(meeting && styles.ownLine)}>{detail}</span>
            )}
          </div>
        )}
      </div>
      <div {...stylex.props(styles.controls)}>{controls}</div>
    </div>
  );
}
