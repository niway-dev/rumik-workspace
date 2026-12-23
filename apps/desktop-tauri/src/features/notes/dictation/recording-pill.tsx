import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useActiveRecording } from "./use-active-recording";
import { useDictation } from "./dictation-provider";

const styles = stylex.create({
  pill: {
    alignItems: "center",
    alignSelf: "center",
    borderColor: `color-mix(in srgb, ${v5.danger} 45%, transparent)`,
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    flex: "0 0 auto",
    fontFamily: v5.fontUi,
    fontSize: "12px",
    gap: "2px",
    marginInlineEnd: "8px",
    padding: "1px 4px",
  },
  paused: { borderColor: v5.dline },
  button: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "999px",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "inherit",
    gap: "6px",
    padding: "2px 6px",
  },
  dot: { backgroundColor: v5.danger, borderRadius: "999px", height: "7px", width: "7px" },
  dotPaused: { backgroundColor: v5.dink },
  label: {
    maxWidth: "160px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  clock: { fontFamily: v5.fontMono },
  square: { backgroundColor: v5.danger, borderRadius: "1px", height: "8px", width: "8px" },
  glyph: {
    alignItems: "center",
    display: "inline-flex",
    height: "10px",
    justifyContent: "center",
    width: "10px",
  },
  bars: { display: "inline-flex", gap: "2px" },
  bar: { backgroundColor: v5.ink, height: "8px", width: "2px" },
  triangle: {
    borderBottomColor: "transparent",
    borderBottomStyle: "solid",
    borderBottomWidth: "4px",
    borderLeftColor: v5.ink,
    borderLeftStyle: "solid",
    borderLeftWidth: "6px",
    borderTopColor: "transparent",
    borderTopStyle: "solid",
    borderTopWidth: "4px",
    display: "inline-block",
    height: 0,
    width: 0,
  },
});

/** The running recording in the title bar: it leads back to its note, pauses/resumes and stops it. */
export function RecordingPill({ onOpenNote }: { onOpenNote(noteId: string): void }) {
  const t = useTranslations("notes");
  const dictation = useDictation();
  const recording = useActiveRecording();
  if (recording === null) return null;
  const paused = recording.phase === "paused";
  const label = paused
    ? t(recording.meeting ? "recording.pausedMeeting" : "recording.pausedVoice")
    : recording.title || t(recording.meeting ? "recording.meeting" : "recording.voice");
  return (
    <span {...stylex.props(styles.pill, paused && styles.paused)}>
      <button
        type="button"
        title={t("openRecording")}
        onClick={() => onOpenNote(recording.noteId)}
        {...stylex.props(styles.button)}
      >
        <span aria-hidden="true" {...stylex.props(styles.dot, paused && styles.dotPaused)} />
        <span {...stylex.props(styles.label)}>{label}</span>
        <span {...stylex.props(styles.clock)}>{recording.clock}</span>
      </button>
      {recording.phase === "listening" ? (
        <button
          type="button"
          aria-label={t("recording.pauseRecording")}
          title={t("recording.pauseRecording")}
          onClick={() => void dictation.pause()}
          {...stylex.props(styles.button)}
        >
          <span aria-hidden="true" {...stylex.props(styles.glyph, styles.bars)}>
            <span {...stylex.props(styles.bar)} />
            <span {...stylex.props(styles.bar)} />
          </span>
        </button>
      ) : paused ? (
        <button
          type="button"
          aria-label={t("recording.resumeRecording")}
          title={t("recording.resumeRecording")}
          onClick={() => void dictation.resume()}
          {...stylex.props(styles.button)}
        >
          <span aria-hidden="true" {...stylex.props(styles.glyph)}>
            <span {...stylex.props(styles.triangle)} />
          </span>
        </button>
      ) : null}
      <button
        type="button"
        aria-label={t("stopRecording")}
        title={t("stopRecording")}
        onClick={() => void dictation.stop()}
        {...stylex.props(styles.button)}
      >
        <span aria-hidden="true" {...stylex.props(styles.square)} />
      </button>
    </span>
  );
}
