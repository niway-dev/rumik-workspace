import * as stylex from "@stylexjs/stylex";
import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "@rumik/i18n";
import { isMac } from "@/features/tabs/native-window";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import {
  RecordingDot,
  RecordingIcon,
  RecordingLevelBars,
  formatClock,
  isPlainEnter,
  type RecordingLevelStore,
} from "@rumik/web-ui";
import {
  clockAt,
  countdownAt,
  type PanelAvailability,
  type PanelRecent,
  type PanelSaved,
  type PanelSession,
  type PanelSnapshot,
} from "./protocol";

const REDUCED = "@media (prefers-reduced-motion: reduce)";
const recBorder = `color-mix(in srgb, ${v5.danger} 50%, transparent)`;

const blink = stylex.keyframes({ "0%, 100%": { opacity: 1 }, "50%": { opacity: 0 } });

const styles = stylex.create({
  panel: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    fontSize: "13px",
    lineHeight: 1.4,
    overflow: "hidden",
    textAlign: "left",
    width: "344px",
  },
  shadow: { boxShadow: v5.shadow },
  flush: { borderRadius: 0 },
  section: { boxSizing: "border-box", paddingBlock: "12px", paddingInline: "14px" },
  top: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  topRow: { alignItems: "center", display: "flex", minHeight: "24px" },
  divided: { borderTopColor: v5.line, borderTopStyle: "solid", borderTopWidth: "1px" },
  title: {
    fontSize: "15px",
    fontWeight: 600,
    letterSpacing: "-.01em",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  clockRow: { alignItems: "center", display: "flex", minHeight: "36px" },
  mono: { fontFamily: v5.fontMono, fontVariantNumeric: "tabular-nums" },
  big: { fontSize: "27px", letterSpacing: "-.03em", lineHeight: "34px" },
  controls: { display: "flex", flex: "none", gap: "6px", marginInlineStart: "auto" },
  state: {
    alignItems: "center",
    display: "inline-flex",
    fontWeight: 600,
    gap: "6px",
    height: "20px",
    whiteSpace: "nowrap",
  },
  stateRec: { color: v5.danger },
  statePaused: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "5px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    paddingInlineEnd: "7px",
    paddingInlineStart: "6px",
  },
  ghost: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "13px",
    gap: "6px",
    height: "28px",
    justifyContent: "center",
    lineHeight: "inherit",
    outlineColor: { default: "transparent", ":focus-visible": v5Accent.acc },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    paddingBlock: 0,
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  ghostSmall: {
    fontSize: "12px",
    height: "24px",
    marginInlineEnd: "-6px",
    marginInlineStart: "auto",
  },
  button: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line2,
    borderRadius: "7px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "12.5px",
    fontWeight: 500,
    gap: "7px",
    height: "30px",
    justifyContent: "center",
    lineHeight: "inherit",
    minWidth: "32px",
    outlineColor: { default: "transparent", ":focus-visible": v5Accent.acc },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    paddingBlock: 0,
    paddingInline: "10px",
    position: "relative",
    whiteSpace: "nowrap",
  },
  tall: { height: "34px" },
  stop: { borderColor: recBorder, color: v5.danger },
  solid: {
    backgroundColor: { default: v5.cta, ":hover": v5.cta },
    borderColor: "transparent",
    color: v5.ctaInk,
    opacity: { default: 1, ":hover": 0.9 },
  },
  pressed: {
    backgroundColor: { default: v5.ink, ":hover": v5.ink },
    borderColor: v5.ink,
    color: v5.bg,
  },
  disabled: {
    backgroundColor: { default: "transparent", ":hover": "transparent" },
    borderColor: v5.line,
    color: v5.ink3,
    cursor: "default",
  },
  labels: { display: "inline-grid", textAlign: "left" },
  label: { gridArea: "1 / 1" },
  hidden: { visibility: "hidden" },
  srOnly: {
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  tip: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "7px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: "0 8px 22px rgba(0,0,0,.3)",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    fontFamily: v5.fontUi,
    fontSize: "12px",
    fontWeight: 400,
    height: "28px",
    insetInlineEnd: 0,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":focus-visible")]: 1,
    },
    paddingBlock: 0,
    paddingInline: "10px",
    pointerEvents: "none",
    position: "absolute",
    top: "calc(100% + 7px)",
    whiteSpace: "nowrap",
    zIndex: 40,
  },
  warn: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderTopColor: v5.dline,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    fontSize: "12.5px",
    gap: "10px",
    paddingBlock: "8px",
    paddingInlineEnd: "10px",
    paddingInlineStart: "14px",
  },
  warnIcon: { color: v5.dink, display: "inline-flex" },
  warnText: { flex: 1, lineHeight: 1.4, minWidth: 0 },
  warnStrong: { color: v5.dink, fontWeight: 600 },
  warnButton: { borderColor: v5.dline },
  info: { color: v5.ink2, fontSize: "12.5px" },
  sourceRow: {
    alignItems: "center",
    boxSizing: "border-box",
    display: "flex",
    gap: "10px",
    minHeight: "44px",
    paddingBlock: "4px",
    paddingInline: "14px",
  },
  sourceText: { display: "flex", flex: 1, flexDirection: "column", minWidth: 0 },
  sourceName: { fontWeight: 500 },
  ellipsis: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  sub: { color: v5.ink2, fontSize: "12px" },
  lines: { boxSizing: "border-box", minHeight: "66px", paddingBlock: "7px" },
  line: {
    boxSizing: "border-box",
    display: "flex",
    fontSize: "12.5px",
    gap: "10px",
    lineHeight: 1.5,
    paddingBlock: "2px",
    paddingInline: "14px",
  },
  who: {
    flex: "none",
    fontSize: "11px",
    fontWeight: 600,
    letterSpacing: ".04em",
    paddingTop: "1px",
    textTransform: "uppercase",
    width: "44px",
  },
  whoMe: { color: v5Accent.acc },
  whoThem: { color: v5.ink2 },
  live: { color: v5.ink2, fontStyle: "italic" },
  caret: {
    animationDuration: "1.1s",
    animationIterationCount: "infinite",
    animationName: { default: blink, [REDUCED]: "none" },
    animationTimingFunction: "step-end",
    backgroundColor: v5.ink2,
    borderRadius: "1px",
    display: "inline-block",
    height: "14px",
    marginInlineStart: "3px",
    verticalAlign: "-2px",
    width: "2px",
  },
  jot: {
    alignItems: "center",
    backgroundColor: v5.bg,
    borderColor: { default: v5.line2, ":focus-within": v5Accent.acc },
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    gap: "8px",
    height: "34px",
    paddingBlock: 0,
    paddingInlineEnd: "6px",
    paddingInlineStart: "10px",
  },
  jotInput: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    flex: 1,
    fontFamily: "inherit",
    fontSize: "inherit",
    height: "100%",
    lineHeight: "inherit",
    minWidth: 0,
    outlineStyle: "none",
    paddingBlock: 0,
    paddingInline: "2px",
    "::placeholder": { color: v5.ink3, opacity: 1 },
  },
  key: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    height: "20px",
    paddingBlock: 0,
    paddingInline: "6px",
    whiteSpace: "nowrap",
  },
  error: { color: v5.danger, fontSize: "12px", marginTop: "6px" },
  savedRow: { alignItems: "center", display: "flex", gap: "10px" },
  savedText: { display: "flex", flex: 1, flexDirection: "column", gap: "1px", minWidth: 0 },
  savedHead: { alignItems: "center", display: "flex", fontWeight: 600, gap: "6px" },
  tiles: { display: "flex", gap: "8px" },
  tile: {
    alignItems: "flex-start",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line2,
    borderRadius: "9px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexBasis: 0,
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 1,
    fontFamily: "inherit",
    fontSize: "13px",
    gap: "8px",
    lineHeight: "inherit",
    outlineColor: { default: "transparent", ":focus-visible": v5Accent.acc },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    padding: "12px",
    position: "relative",
    textAlign: "left",
  },
  tileOff: {
    backgroundColor: { default: "transparent", ":hover": "transparent" },
    color: v5.ink3,
    cursor: "default",
  },
  tileText: { display: "flex", flexDirection: "column", gap: "1px" },
  tileName: { fontWeight: 600 },
  reason: { color: v5.ink2, fontSize: "12px", lineHeight: 1.4, margin: 0, paddingTop: "8px" },
  recents: { boxSizing: "border-box", paddingBlock: "8px" },
  cap: {
    color: v5.ink3,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: ".08em",
    paddingBlock: "2px 6px",
    paddingInline: "14px",
    textTransform: "uppercase",
  },
  recent: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "13px",
    gap: "10px",
    lineHeight: "inherit",
    minHeight: "32px",
    outlineColor: { default: "transparent", ":focus-visible": v5Accent.acc },
    outlineOffset: "-2px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    paddingBlock: 0,
    paddingInline: "14px",
    textAlign: "left",
    width: "100%",
  },
  recentIcon: { color: v5.dink, display: "flex", flex: "none" },
  recentAt: { color: v5.ink3, fontSize: "11px" },
  empty: { color: v5.ink3, paddingBlock: "4px", paddingInline: "14px" },
  footer: { alignItems: "center", display: "flex", padding: "6px" },
  spacer: { flex: 1 },
  noShrink: { flex: "none" },
  grow: { flex: 1 },
  pointer: { cursor: "pointer" },
  noTop: { paddingTop: 0 },
  clockOn: { color: v5.ink },
  clockOff: { color: v5.ink2 },
});

type Tone = "rec" | "paused" | "plain";

function Tip({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} role="tooltip" {...stylex.props(styles.tip)}>
      {children}
    </span>
  );
}

function BusyGlyph() {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height={12}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 16 16"
      width={12}
    >
      <path d="M8 2.5a5.5 5.5 0 1 1-5.5 5.5" />
    </svg>
  );
}

function PeopleIcon() {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height={18}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 16 16"
      width={18}
      {...stylex.props(styles.noShrink)}
    >
      <path d="M5.5 3.5a2 2 0 1 0 0 4a2 2 0 1 0 0-4z M2 13a3.5 3.5 0 0 1 7 0 M10.5 4a1.8 1.8 0 1 1 0 3.6 M11 9.6a3.3 3.3 0 0 1 3 3.4" />
    </svg>
  );
}

function LineIcon({ d, size }: { d: string; size: number }) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height={size}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 16 16"
      width={size}
      {...stylex.props(styles.noShrink)}
    >
      <path d={d} />
    </svg>
  );
}

const NOTE_ICON = "M10.5 2.5 13.5 5.5 6 13H3v-3z M8.5 4.5l3 3";
const MIC_ICON = "M8 2a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0V4a2 2 0 0 0-2-2z M4 8a4 4 0 0 0 8 0 M8 12v2";

/** Both words of a toggling label stay in the layout, so a button keeps one width. */
function Toggle({
  first,
  second,
  showSecond,
}: {
  first: string;
  second: string;
  showSecond: boolean;
}) {
  return (
    <span aria-hidden="true" {...stylex.props(styles.labels)}>
      <span {...stylex.props(styles.label, showSecond && styles.hidden)}>{first}</span>
      <span {...stylex.props(styles.label, !showSecond && styles.hidden)}>{second}</span>
    </span>
  );
}

export type RecorderPanelViewProps = {
  snapshot: PanelSnapshot;
  /** Epoch ms now; the clocks are read against it. */
  now: number;
  levels?: RecordingLevelStore;
  quick: string;
  line: string;
  onQuickChange(text: string): void;
  onLineChange(text: string): void;
  onSubmitQuick(): void;
  onSubmitLine(): void;
  /** A message under the input that failed; the typed text is still in the field. */
  error: string | null;
  onPause(): void;
  onResume(): void;
  onStop(): void;
  onMute(muted: boolean): void;
  onKeep(): void;
  onOpenNote(noteId: string): void;
  onRecordVoice(): void;
  onRecordMeeting(): void;
  onContinue(saved: PanelSaved): void;
  onShowWindow(): void;
  onOpenSettings(): void;
  onQuit(): void;
  /** `flush` is the square, opaque window of macOS; `round` draws its own corners. */
  frame?: "round" | "flush";
  withShadow?: boolean;
};

/**
 * What the panel shows when the main window sends nothing: nobody is signed in yet, or the app is
 * still starting. It never offers to record, because only the main window can.
 */
export function RecorderPanelNotReady({
  frame = "round",
  withShadow = false,
  onShowWindow,
  onQuit,
}: Pick<RecorderPanelViewProps, "frame" | "withShadow" | "onShowWindow" | "onQuit">) {
  const t = useTranslations("recorder");
  return (
    <div
      role="dialog"
      aria-label={t("panel.label")}
      {...stylex.props(
        styles.panel,
        frame === "flush" && styles.flush,
        withShadow && styles.shadow,
      )}
    >
      <div {...stylex.props(styles.section, styles.info)}>{t("panel.notReady")}</div>
      <div {...stylex.props(styles.divided, styles.footer)}>
        <button type="button" onClick={onShowWindow} {...stylex.props(styles.ghost)}>
          {t("panel.showWindow")}
        </button>
        <span {...stylex.props(styles.spacer)} />
        <button type="button" onClick={onQuit} {...stylex.props(styles.ghost)}>
          {t("panel.quit")}
        </button>
      </div>
    </div>
  );
}

export function RecorderPanelView(props: RecorderPanelViewProps) {
  const t = useTranslations("recorder");
  const { snapshot, frame = "round", withShadow = false } = props;
  return (
    <div
      role="dialog"
      aria-label={t("panel.label")}
      {...stylex.props(
        styles.panel,
        frame === "flush" && styles.flush,
        withShadow && styles.shadow,
      )}
    >
      {snapshot.session === null ? (
        <IdleBody {...props} />
      ) : (
        <ActiveBody {...props} session={snapshot.session} />
      )}
    </div>
  );
}

function ActiveBody(props: RecorderPanelViewProps & { session: PanelSession }) {
  const t = useTranslations("recorder");
  const tAnnounce = useTranslations("dictation.announce");
  const { session, now, levels } = props;
  const id = useId();
  const recording = session.phase === "recording";
  const paused = session.phase === "paused";
  const starting = session.phase === "starting";
  const finishing = session.phase === "finishing";
  const meeting = session.mode === "meeting";
  const muted = session.micMuted && meeting;
  const silent = recording && session.silence !== null;
  const micOn = recording && !muted;
  const callOn = recording && meeting;
  const clock = formatClock(clockAt(session, now));
  const tone: Tone = recording ? "rec" : paused ? "paused" : "plain";
  const stopIn = countdownAt(session, session.silence?.stopInMs ?? null, now);
  const stateWord = recording
    ? t("state.recording")
    : paused
      ? t("state.paused")
      : starting
        ? t("state.starting")
        : t("state.finishing");
  // The warning on screen counts down; a screen reader hears it once, when it starts.
  const stopInMs = silent ? (session.silence?.stopInMs ?? null) : null;
  const [spokenMinutes, setSpokenMinutes] = useState<number | null>(null);
  if ((stopInMs === null) !== (spokenMinutes === null)) {
    setSpokenMinutes(stopInMs === null ? null : Math.max(1, Math.round(stopInMs / 60_000)));
  }
  const spoken = !silent
    ? stateWord
    : spokenMinutes === null
      ? tAnnounce("silenceNoStop")
      : tAnnounce("silence", { minutes: spokenMinutes });
  const pauseDisabled = starting || finishing;
  const pauseWord = paused ? t("action.resume") : t("action.pause");
  const pauseTip = paused ? t("tip.resume") : meeting ? t("tip.pauseMeeting") : t("tip.pause");
  const info = starting
    ? meeting
      ? t("openingMeeting")
      : t("openingMic")
    : finishing
      ? t("writingLast")
      : null;
  const sources: Array<"mic" | "call"> =
    starting || finishing ? [] : meeting ? ["mic", "call"] : ["mic"];
  const lines = session.lines.slice(-2);
  const partial = session.partial;
  const rows: Array<{ key: string; speaker: "me" | "them"; text: string; live: boolean }> =
    lines.map((line, index) => ({
      key: `l${index}`,
      speaker: line.speaker,
      text: line.text,
      live: false,
    }));
  if (partial !== null && partial.text !== "") {
    rows.push({ key: "partial", speaker: partial.speaker, text: partial.text, live: true });
  }
  const shown = rows.slice(-2);

  return (
    <>
      <div {...stylex.props(styles.section, styles.top)}>
        <div {...stylex.props(styles.topRow)}>
          <span
            {...stylex.props(
              styles.state,
              tone === "rec" && styles.stateRec,
              tone === "paused" && styles.statePaused,
            )}
          >
            {recording ? <RecordingDot still={silent} /> : null}
            {paused ? <RecordingIcon name="pause" size={11} /> : null}
            {starting || finishing ? <BusyGlyph /> : null}
            <span aria-hidden="true">{stateWord}</span>
            <span aria-live="polite" {...stylex.props(styles.srOnly)}>
              {spoken}
            </span>
          </span>
          {session.noteId !== null ? (
            <button
              type="button"
              onClick={() => props.onOpenNote(session.noteId!)}
              {...stylex.props(styles.ghost, styles.ghostSmall)}
            >
              {t("action.openNote")}
            </button>
          ) : null}
        </div>
        <span {...stylex.props(styles.title)}>{session.title}</span>
        <div {...stylex.props(styles.clockRow)}>
          <span
            {...stylex.props(styles.mono, styles.big, recording ? styles.clockOn : styles.clockOff)}
          >
            {clock}
          </span>
          <div {...stylex.props(styles.controls)}>
            <button
              type="button"
              aria-label={pauseWord}
              aria-describedby={`${id}-pause`}
              aria-disabled={pauseDisabled}
              onClick={pauseDisabled ? undefined : paused ? props.onResume : props.onPause}
              {...stylex.props(
                styles.button,
                styles.tall,
                pauseDisabled && styles.disabled,
                stylex.defaultMarker(),
              )}
            >
              <RecordingIcon name={paused ? "play" : "pause"} size={12} />
              <Toggle first={t("action.pause")} second={t("action.resume")} showSecond={paused} />
              <Tip id={`${id}-pause`}>{pauseTip}</Tip>
            </button>
            <button
              type="button"
              aria-label={t("tip.stop")}
              aria-describedby={`${id}-stop`}
              aria-disabled={finishing}
              onClick={finishing ? undefined : props.onStop}
              {...stylex.props(
                styles.button,
                styles.tall,
                styles.stop,
                finishing && styles.disabled,
                stylex.defaultMarker(),
              )}
            >
              <RecordingIcon name="stop" size={12} />
              <span aria-hidden="true">{t("action.stop")}</span>
              <Tip id={`${id}-stop`}>{t("tip.stop")}</Tip>
            </button>
          </div>
        </div>
      </div>

      {silent ? (
        <div {...stylex.props(styles.warn)}>
          <span {...stylex.props(styles.warnIcon)}>
            <RecordingIcon name="warn" size={14} />
          </span>
          <span {...stylex.props(styles.warnText)}>
            <b {...stylex.props(styles.warnStrong)}>
              {t("noSpeechFor", {
                time: t("minutes", {
                  count: Math.max(1, Math.round((session.silence?.silentMs ?? 0) / 60_000)),
                }),
              })}
            </b>
            <br />
            {stopIn === null ? t("autoStopOff") : t("stopsIn", { time: formatClock(stopIn) })}
          </span>
          {stopIn !== null ? (
            <button
              type="button"
              onClick={props.onKeep}
              {...stylex.props(styles.button, styles.warnButton)}
            >
              {t("action.keepRecording")}
            </button>
          ) : null}
        </div>
      ) : null}

      {info !== null ? (
        <div {...stylex.props(styles.section, styles.divided, styles.info)}>{info}</div>
      ) : null}

      {sources.map((source) => {
        const isMic = source === "mic";
        const on = isMic ? micOn : callOn;
        const sub = isMic
          ? micOn
            ? (session.micDevice ?? t("source.microphone"))
            : paused
              ? t("source.pausedHint")
              : t("source.mutedHint")
          : callOn
            ? t(isMac() ? "source.callPlaysMac" : "source.callPlays")
            : t("source.pausedHint");
        const icon = isMic ? (on ? "mic" : "micOff") : on ? "call" : "callOff";
        return (
          <div key={source} {...stylex.props(styles.sourceRow, styles.divided)}>
            <RecordingIcon name={icon} size={16} />
            <span {...stylex.props(styles.sourceText)}>
              <span {...stylex.props(styles.sourceName)}>
                {isMic ? t("source.microphone") : t("source.call")}
              </span>
              <span {...stylex.props(styles.ellipsis, styles.sub)}>{sub}</span>
            </span>
            {on ? (
              <RecordingLevelBars levels={levels} source={isMic ? "me" : "them"} silent={silent} />
            ) : null}
            {isMic && meeting ? (
              <button
                type="button"
                aria-label={muted ? t("tip.unmute") : recording ? t("tip.mute") : t("tip.micOff")}
                aria-describedby={`${id}-mute`}
                aria-pressed={muted}
                aria-disabled={!recording}
                onClick={recording ? () => props.onMute(!muted) : undefined}
                {...stylex.props(
                  styles.button,
                  muted && styles.pressed,
                  !recording && styles.disabled,
                  stylex.defaultMarker(),
                )}
              >
                <Toggle first={t("action.mute")} second={t("action.unmute")} showSecond={muted} />
                <Tip id={`${id}-mute`}>
                  {muted ? t("tip.unmute") : recording ? t("tip.mute") : t("tip.micOff")}
                </Tip>
              </button>
            ) : null}
          </div>
        );
      })}

      <div {...stylex.props(styles.divided, styles.lines)}>
        {shown.map((row) => (
          <div key={row.key} {...stylex.props(styles.line)}>
            <span
              {...stylex.props(styles.who, row.speaker === "me" ? styles.whoMe : styles.whoThem)}
            >
              {row.speaker === "me" ? t("panel.me") : t("panel.them")}
            </span>
            <span {...stylex.props(styles.ellipsis, styles.grow)}>
              <span {...stylex.props(row.live && styles.live)}>{row.text}</span>
              {row.live && recording ? (
                <span aria-hidden="true" {...stylex.props(styles.caret)} />
              ) : null}
            </span>
          </div>
        ))}
      </div>

      <div {...stylex.props(styles.section, styles.divided)}>
        <Jot
          value={props.line}
          placeholder={t("panel.addLine", { clock })}
          onChange={props.onLineChange}
          onSubmit={props.onSubmitLine}
          submitLabel={t("panel.submit")}
        />
        {props.error !== null ? <Alert text={props.error} /> : null}
      </div>
    </>
  );
}

function Alert({ text }: { text: string }) {
  return (
    <div role="alert" {...stylex.props(styles.error)}>
      {text}
    </div>
  );
}

function Jot({
  value,
  placeholder,
  onChange,
  onSubmit,
  submitLabel,
}: {
  value: string;
  placeholder: string;
  onChange(text: string): void;
  onSubmit(): void;
  submitLabel: string;
}) {
  return (
    <div {...stylex.props(styles.jot)}>
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isPlainEnter(event)) {
            event.preventDefault();
            onSubmit();
          }
        }}
        {...stylex.props(styles.jotInput)}
      />
      <button
        type="button"
        aria-label={submitLabel}
        onClick={onSubmit}
        tabIndex={-1}
        {...stylex.props(styles.key, styles.pointer)}
      >
        ↵
      </button>
    </div>
  );
}

function IdleBody(props: RecorderPanelViewProps) {
  const t = useTranslations("recorder");
  const id = useId();
  const { snapshot } = props;
  const { saved, voice, meeting, recents } = snapshot;
  const reasons = [voice.enabled ? null : voice.reason, meeting.enabled ? null : meeting.reason]
    .filter((reason): reason is string => reason !== null && reason !== "")
    .filter((reason, index, all) => all.indexOf(reason) === index);
  /** The line under the tiles that says why this one is off; there is none without a reason. */
  const reasonId = (tile: PanelAvailability): string | undefined => {
    const index = tile.enabled ? -1 : reasons.indexOf(tile.reason ?? "");
    return index === -1 ? undefined : `${id}-reason-${index}`;
  };
  return (
    <>
      {saved !== null ? (
        <div {...stylex.props(styles.section, styles.savedRow)}>
          <span {...stylex.props(styles.savedText)}>
            <span {...stylex.props(styles.savedHead)}>
              <RecordingIcon name="check" size={13} />
              {t("state.saved")}
            </span>
            <span {...stylex.props(styles.ellipsis, styles.sub)}>{saved.title}</span>
          </span>
          <button
            type="button"
            onClick={() => props.onContinue(saved)}
            {...stylex.props(styles.button)}
          >
            {t("action.continue")}
          </button>
          <button
            type="button"
            onClick={() => props.onOpenNote(saved.noteId)}
            {...stylex.props(styles.button, styles.solid)}
          >
            {t("action.openNote")}
          </button>
        </div>
      ) : null}

      <div {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.tiles)}>
          <button
            type="button"
            aria-disabled={!voice.enabled}
            aria-describedby={reasonId(voice)}
            onClick={voice.enabled ? props.onRecordVoice : undefined}
            {...stylex.props(styles.tile, !voice.enabled && styles.tileOff, stylex.defaultMarker())}
          >
            <RecordingIcon name="mic" size={18} />
            <span {...stylex.props(styles.tileText)}>
              <span {...stylex.props(styles.tileName)}>{t("panel.recordVoice")}</span>
              <span {...stylex.props(styles.sub)}>{t("panel.recordVoiceHint")}</span>
            </span>
          </button>
          <button
            type="button"
            aria-disabled={!meeting.enabled}
            aria-describedby={reasonId(meeting)}
            onClick={meeting.enabled ? props.onRecordMeeting : undefined}
            {...stylex.props(
              styles.tile,
              !meeting.enabled && styles.tileOff,
              stylex.defaultMarker(),
            )}
          >
            <PeopleIcon />
            <span {...stylex.props(styles.tileText)}>
              <span {...stylex.props(styles.tileName)}>{t("panel.recordMeeting")}</span>
              <span {...stylex.props(styles.sub)}>{t("panel.recordMeetingHint")}</span>
            </span>
          </button>
        </div>
        {reasons.map((reason, index) => (
          <p key={reason} id={`${id}-reason-${index}`} {...stylex.props(styles.reason)}>
            {reason}
          </p>
        ))}
      </div>

      <div {...stylex.props(styles.section, styles.noTop)}>
        <Jot
          value={props.quick}
          placeholder={t("panel.quickNote")}
          onChange={props.onQuickChange}
          onSubmit={props.onSubmitQuick}
          submitLabel={t("panel.submit")}
        />
        {props.error !== null ? <Alert text={props.error} /> : null}
      </div>

      <div {...stylex.props(styles.divided, styles.recents)}>
        <span {...stylex.props(styles.cap)}>{t("panel.recent")}</span>
        {recents.length === 0 ? (
          <div {...stylex.props(styles.empty)}>{t("panel.noRecents")}</div>
        ) : (
          recents.map((recent) => (
            <RecentRow key={recent.noteId} recent={recent} onOpen={props.onOpenNote} />
          ))
        )}
      </div>

      <div {...stylex.props(styles.divided, styles.footer)}>
        <button type="button" onClick={props.onShowWindow} {...stylex.props(styles.ghost)}>
          {t("panel.showWindow")}
        </button>
        <button type="button" onClick={props.onOpenSettings} {...stylex.props(styles.ghost)}>
          {t("panel.settings")}
        </button>
        <span {...stylex.props(styles.spacer)} />
        <button type="button" onClick={props.onQuit} {...stylex.props(styles.ghost)}>
          {t("panel.quit")}
        </button>
      </div>
    </>
  );
}

function RecentRow({ recent, onOpen }: { recent: PanelRecent; onOpen(noteId: string): void }) {
  return (
    <button type="button" onClick={() => onOpen(recent.noteId)} {...stylex.props(styles.recent)}>
      <span {...stylex.props(styles.recentIcon)}>
        <LineIcon d={recent.recorded ? MIC_ICON : NOTE_ICON} size={14} />
      </span>
      <span {...stylex.props(styles.ellipsis, styles.grow)}>{recent.title}</span>
      <span {...stylex.props(styles.mono, styles.recentAt)}>{recent.at}</span>
    </button>
  );
}
