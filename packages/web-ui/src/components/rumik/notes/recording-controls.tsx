// The buttons of the recording card: Mute, Pause or Resume and Stop while it runs, Continue and the
// More menu once it is saved. Labels are stacked in one grid cell, so a button keeps the width of
// its longest label and nothing beside it moves when the state flips.
import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useState, type ComponentProps, type ReactNode } from "react";
import type { CardPhase } from "./recording-card-model";
import type { RecordingBlockHost, RecordingBlockLabels } from "./recording-block-context";
import { RecordingIcon, type RecordingIconName } from "./recording-glyphs";

/** Below this width of the card the buttons keep their icon and drop the word. */
export const NARROW = "@container (max-width: 540px)";

const styles = stylex.create({
  button: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    flex: "none",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    fontWeight: 500,
    gap: "7px",
    height: "30px",
    justifyContent: "center",
    lineHeight: "inherit",
    margin: 0,
    minWidth: "32px",
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingBlock: 0,
    paddingInline: { default: "10px", [NARROW]: 0 },
    position: "relative",
    whiteSpace: "nowrap",
    width: { default: null, [NARROW]: "34px" },
  },
  stop: { borderColor: `color-mix(in srgb, ${v5.danger} 50%, transparent)`, color: v5.danger },
  solid: {
    backgroundColor: { default: v5.cta, ":hover": v5.cta },
    borderColor: "transparent",
    color: v5.ctaInk,
    opacity: { default: 1, ":hover": 0.9 },
  },
  pressed: { backgroundColor: v5.ink, borderColor: v5.ink, color: v5.bg },
  disabled: {
    backgroundColor: "transparent",
    borderColor: v5.line,
    color: v5.ink3,
    cursor: "default",
  },
  // Words stay beside the icon of a keeping button even where the others drop theirs.
  keep: { borderColor: v5.dline, paddingInline: "10px", width: "auto" },
  square: (size: number) => ({ paddingInline: 0, width: `${size}px` }),
  labels: {
    display: { default: "inline-grid", [NARROW]: "none" },
    textAlign: "left",
  },
  cell: { gridArea: "1 / 1" },
  hidden: { visibility: "hidden" },
  tip: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: "0 8px 22px rgba(0,0,0,.3)",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    fontFamily: v5.fontUi,
    fontSize: typeScale.small,
    fontWeight: 400,
    height: "28px",
    opacity: 0,
    paddingInline: "10px",
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    top: "calc(100% + 7px)",
    whiteSpace: "nowrap",
    zIndex: layers.popover,
  },
  tipShown: { opacity: 1 },
  group: { display: "flex", flex: "none", gap: "6px" },
});

export type RecordingButtonProps = Omit<
  ComponentProps<"button">,
  "aria-label" | "aria-pressed" | "children" | "className" | "name" | "style"
> & {
  /** The accessible name; also what the tooltip says. */
  name: string;
  tip?: string;
  icon?: ReactNode;
  /** Words stacked in one cell; `shown` picks the one that reads now. */
  words?: readonly string[];
  shown?: number;
  variant?: "plain" | "stop" | "solid" | "keep";
  pressed?: boolean;
  /** Looks and answers as off but stays in the tab order, so its tooltip can say why. */
  disabled?: boolean;
  /** A fixed width, for a button that holds only an icon. */
  square?: number;
  children?: ReactNode;
};

export function RecordingButton({
  name,
  tip,
  icon,
  words,
  shown = 0,
  variant = "plain",
  pressed,
  disabled = false,
  square,
  children,
  onClick,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  ...rest
}: RecordingButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <button
      type="button"
      {...rest}
      aria-label={name}
      aria-disabled={disabled ? true : undefined}
      aria-pressed={pressed}
      onClick={disabled ? undefined : onClick}
      onMouseEnter={(event) => {
        onMouseEnter?.(event);
        setHovered(true);
      }}
      onMouseLeave={(event) => {
        onMouseLeave?.(event);
        setHovered(false);
      }}
      onFocus={(event) => {
        onFocus?.(event);
        setFocused(event.currentTarget.matches(":focus-visible"));
      }}
      onBlur={(event) => {
        onBlur?.(event);
        setFocused(false);
      }}
      {...stylex.props(
        styles.button,
        variant === "stop" && styles.stop,
        variant === "solid" && styles.solid,
        variant === "keep" && styles.keep,
        pressed === true && styles.pressed,
        disabled && styles.disabled,
        square !== undefined && styles.square(square),
      )}
    >
      {icon}
      {words === undefined ? null : (
        <span aria-hidden="true" {...stylex.props(styles.labels)}>
          {words.map((word, index) => (
            <span key={index} {...stylex.props(styles.cell, index !== shown && styles.hidden)}>
              {word}
            </span>
          ))}
        </span>
      )}
      {children}
      {tip === undefined ? null : (
        <span role="tooltip" {...stylex.props(styles.tip, (hovered || focused) && styles.tipShown)}>
          {tip}
        </span>
      )}
    </button>
  );
}

const solidIcon = (name: RecordingIconName) => <RecordingIcon name={name} size={12} />;

type LiveControlsProps = {
  phase: Exclude<CardPhase, "ready" | "finished">;
  meeting: boolean;
  micMuted: boolean;
  labels: RecordingBlockLabels;
  host: RecordingBlockHost;
};

/** Mute, Pause or Resume, and Stop. A control the host cannot do is not drawn. */
export function LiveControls({ phase, meeting, micMuted, labels, host }: LiveControlsProps) {
  const recording = phase === "recording";
  const paused = phase === "paused";
  const busy = phase === "starting" || phase === "finishing";
  const muted = recording && micMuted;
  const toggle = paused ? host.onResume : host.onPause;
  return (
    <div {...stylex.props(styles.group)}>
      {meeting && host.onMuteMic !== undefined ? (
        <RecordingButton
          name={!recording ? labels.tipMicOff : muted ? labels.tipUnmute : labels.tipMute}
          tip={!recording ? labels.tipMicOff : muted ? labels.tipUnmute : labels.tipMute}
          icon={<RecordingIcon name={muted || !recording ? "micOff" : "mic"} size={13} />}
          words={[labels.mute, labels.unmute]}
          shown={muted ? 1 : 0}
          pressed={muted}
          disabled={!recording}
          onClick={() => host.onMuteMic?.(!muted)}
          data-recording-control={"mute"}
        />
      ) : null}
      {toggle === undefined ? null : (
        <RecordingButton
          name={paused ? labels.resumeRecording : labels.pauseRecording}
          tip={paused ? labels.tipResume : meeting ? labels.tipPauseMeeting : labels.tipPause}
          icon={solidIcon(paused ? "play" : "pause")}
          words={[labels.pauseRecording, labels.resumeRecording]}
          shown={paused ? 1 : 0}
          disabled={busy}
          onClick={toggle}
          data-recording-control={paused ? "resume" : "pause"}
        />
      )}
      {host.onStop === undefined ? null : (
        <RecordingButton
          name={labels.tipStop}
          tip={labels.tipStop}
          icon={solidIcon("stop")}
          words={[labels.stop]}
          variant="stop"
          disabled={phase === "finishing"}
          onClick={host.onStop}
          data-recording-control={"stop"}
        />
      )}
    </div>
  );
}
