import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { RecordingDot, RecordingIcon, type RecordingIconName } from "@rumik/web-ui";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { useActiveRecording } from "./use-active-recording";
import { useDictationActions } from "./dictation-provider";

const styles = stylex.create({
  // Flush with the strip's end: its 12 px end padding is taken back.
  segment: {
    alignItems: "stretch",
    alignSelf: "center",
    borderInlineStartColor: v5.line,
    borderInlineStartStyle: "solid",
    borderInlineStartWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "none",
    fontFamily: v5.fontUi,
    height: "39px",
    marginInlineEnd: "-12px",
    position: "relative",
    zIndex: layers.tabBar,
  },
  zone: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderBottomWidth: 0,
    borderInlineEndColor: v5.line,
    borderInlineEndStyle: "solid",
    borderInlineEndWidth: "1px",
    borderInlineStartWidth: 0,
    borderTopWidth: 0,
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "default",
    display: "flex",
    font: "inherit",
    fontSize: typeScale.label,
    gap: "8px",
    justifyContent: "center",
    margin: 0,
    outlineColor: { default: "transparent", ":focus-visible": v5Accent.acc },
    outlineOffset: "-3px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    padding: 0,
    position: "relative",
    width: "40px",
  },
  zoneFocus: { borderRadius: { default: 0, ":focus-visible": radii.chip } },
  main: {
    justifyContent: "flex-start",
    paddingInline: "12px",
    textAlign: "start",
    width: "272px",
  },
  mainWarm: { backgroundColor: v5.dbadge },
  stop: { color: v5.danger },
  pressed: {
    backgroundColor: { default: v5.ink, ":hover": v5.ink },
    color: v5.bg,
  },
  disabled: {
    backgroundColor: { default: "transparent", ":hover": "transparent" },
    color: v5.ink3,
  },
  word: { color: v5.dink, flex: "none", fontWeight: 600 },
  title: {
    flex: "1 1 0",
    fontWeight: 500,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  right: {
    color: v5.ink2,
    flex: "none",
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    fontVariantNumeric: "tabular-nums",
  },
  rightWarm: { color: v5.dink },
  warn: { color: v5.dink, display: "inline-flex", flex: "none" },
  tip: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    fontFamily: v5.fontUi,
    fontSize: typeScale.small,
    fontWeight: 400,
    height: "28px",
    insetInlineEnd: 0,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":focus-visible")]: 1,
    },
    paddingInline: "10px",
    pointerEvents: "none",
    position: "absolute",
    top: "calc(100% + 7px)",
    whiteSpace: "nowrap",
    zIndex: layers.tooltip,
  },
});

function Tip({ children }: { children: string }) {
  return (
    <span aria-hidden="true" {...stylex.props(styles.tip)}>
      {children}
    </span>
  );
}

type ZoneProps = {
  label: string;
  tip: string;
  disabled?: boolean;
  pressed?: boolean;
  danger?: boolean;
  icon: RecordingIconName;
  onClick(): void;
};

/** One 40 px button of the segment: a glyph, the tooltip below it, a disabled look that explains. */
function Zone({ label, tip, disabled = false, pressed, danger = false, icon, onClick }: ZoneProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={disabled}
      aria-pressed={pressed}
      onClick={() => {
        if (!disabled) onClick();
      }}
      {...stylex.props(
        stylex.defaultMarker(),
        styles.zone,
        styles.zoneFocus,
        danger && styles.stop,
        pressed === true && styles.pressed,
        disabled && styles.disabled,
      )}
    >
      <RecordingIcon name={icon} size={14} />
      <Tip>{tip}</Tip>
    </button>
  );
}

/** The arc of "Starting" and "Finishing". */
function BusyGlyph() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flex: "none" }}
    >
      <path d="M8 2.5a5.5 5.5 0 1 1-5.5 5.5" />
    </svg>
  );
}

/**
 * The running recording as a segment of the title bar: the note it leads back to, mute (meetings),
 * pause or resume, and stop. Each zone is 40 px wide inside the bar's 40 px height.
 */
export function RecordingSegment({ onOpenNote }: { onOpenNote(noteId: string): void }) {
  const t = useTranslations("notes");
  const r = useTranslations("recorder");
  const { stop, pause, resume, setMicMuted } = useDictationActions();
  const recording = useActiveRecording();
  if (recording === null) return null;
  const { phase, meeting, micMuted, silent, stopsIn } = recording;
  const listening = phase === "listening";
  const paused = phase === "paused";
  const starting = phase === "starting";
  const finishing = phase === "draining";
  const warm = paused || (silent && listening);
  const muted = micMuted && listening;
  const word = paused
    ? r("state.paused")
    : starting
      ? r("state.starting")
      : finishing
        ? r("state.finishing")
        : null;
  const off = paused
    ? meeting
      ? r("tip.micAndCallOff")
      : r("source.micOff")
    : muted
      ? r("source.micOff")
      : null;
  const openTip = off === null ? r("tip.open") : r("tip.openOff", { off });
  const title = recording.title || t(meeting ? "recording.meeting" : "recording.voice");
  const right =
    silent && stopsIn !== null ? r("stopsInShort", { clock: stopsIn }) : recording.clock;
  return (
    <div role="group" aria-label={r("state.recording")} {...stylex.props(styles.segment)}>
      <button
        type="button"
        aria-label={openTip}
        onClick={() => onOpenNote(recording.noteId)}
        {...stylex.props(
          stylex.defaultMarker(),
          styles.zone,
          styles.zoneFocus,
          styles.main,
          warm && styles.mainWarm,
        )}
      >
        {listening && !silent ? <RecordingDot /> : null}
        {silent && listening ? (
          <span aria-hidden="true" {...stylex.props(styles.warn)}>
            <RecordingIcon name="warn" size={13} />
          </span>
        ) : null}
        {paused ? (
          <span aria-hidden="true" {...stylex.props(styles.warn)}>
            <RecordingIcon name="pause" size={12} />
          </span>
        ) : null}
        {starting || finishing ? <BusyGlyph /> : null}
        {word === null ? null : <span {...stylex.props(styles.word)}>{word}</span>}
        <span {...stylex.props(styles.title)}>{title}</span>
        <span {...stylex.props(styles.right, silent && listening && styles.rightWarm)}>
          {right}
        </span>
        <Tip>{openTip}</Tip>
      </button>
      {meeting ? (
        <Zone
          label={!listening ? r("tip.micOff") : muted ? r("tip.unmute") : r("tip.mute")}
          tip={!listening ? r("tip.micOff") : muted ? r("tip.unmute") : r("tip.mute")}
          icon={muted || !listening ? "micOff" : "mic"}
          pressed={muted}
          disabled={!listening}
          onClick={() => void setMicMuted(!muted)}
        />
      ) : null}
      <Zone
        label={paused ? r("action.resume") : r("action.pause")}
        tip={paused ? r("tip.resume") : meeting ? r("tip.pauseMeeting") : r("tip.pause")}
        icon={paused ? "play" : "pause"}
        disabled={starting || finishing}
        onClick={() => void (paused ? resume() : pause())}
      />
      <Zone
        label={r("tip.stop")}
        tip={r("tip.stop")}
        icon="stop"
        danger
        disabled={finishing}
        onClick={() => void stop()}
      />
    </div>
  );
}
