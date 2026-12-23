import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useActiveRecording } from "./use-active-recording";

const styles = stylex.create({
  row: { color: v5.ink2, fontSize: "12px" },
});

/**
 * The notes list row of the note being recorded. It owns the one-second clock, so the list and the
 * editor around it do not render with it.
 */
export function RecordingRowStatus() {
  const t = useTranslations("notes");
  const recording = useActiveRecording();
  if (recording === null) return null;
  const key = recording.phase === "paused" ? "recordingRowPaused" : "recordingRow";
  return <span {...stylex.props(styles.row)}>{t(key, { time: recording.clock })}</span>;
}
