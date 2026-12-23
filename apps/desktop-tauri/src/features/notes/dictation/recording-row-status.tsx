import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useActiveRecording } from "./use-active-recording";

const styles = stylex.create({
  row: { alignItems: "center", color: v5.danger, display: "flex", fontSize: "12px", gap: "6px" },
  dot: { backgroundColor: v5.danger, borderRadius: "999px", height: "7px", width: "7px" },
});

/**
 * The notes list row of the note being recorded. It owns the one-second clock, so the list and the
 * editor around it do not render with it.
 */
export function RecordingRowStatus() {
  const t = useTranslations("notes");
  const recording = useActiveRecording();
  if (recording === null) return null;
  return (
    <span {...stylex.props(styles.row)}>
      <span aria-hidden="true" {...stylex.props(styles.dot)} />
      {t("recordingRow", { time: recording.clock })}
    </span>
  );
}
