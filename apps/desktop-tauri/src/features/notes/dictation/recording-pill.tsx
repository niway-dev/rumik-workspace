import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useActiveRecording } from "./use-active-recording";
import { useDictationActions } from "./dictation-provider";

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
  label: {
    maxWidth: "160px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  clock: { fontFamily: v5.fontMono },
  square: { backgroundColor: v5.danger, borderRadius: "1px", height: "8px", width: "8px" },
});

/** The running recording in the title bar: it leads back to its note, and stops it. */
export function RecordingPill({ onOpenNote }: { onOpenNote(noteId: string): void }) {
  const t = useTranslations("notes");
  const { stop } = useDictationActions();
  const recording = useActiveRecording();
  if (recording === null) return null;
  const label = recording.title || t(recording.meeting ? "recording.meeting" : "recording.voice");
  return (
    <span {...stylex.props(styles.pill)}>
      <button
        type="button"
        title={t("openRecording")}
        onClick={() => onOpenNote(recording.noteId)}
        {...stylex.props(styles.button)}
      >
        <span aria-hidden="true" {...stylex.props(styles.dot)} />
        <span {...stylex.props(styles.label)}>{label}</span>
        <span {...stylex.props(styles.clock)}>{recording.clock}</span>
      </button>
      <button
        type="button"
        aria-label={t("stopRecording")}
        title={t("stopRecording")}
        onClick={() => void stop()}
        {...stylex.props(styles.button)}
      >
        <span aria-hidden="true" {...stylex.props(styles.square)} />
      </button>
    </span>
  );
}
