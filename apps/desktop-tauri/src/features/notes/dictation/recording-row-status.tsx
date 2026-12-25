import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { useActiveRecording } from "./use-active-recording";

const styles = stylex.create({
  row: { color: v5.ink2, fontSize: typeScale.small },
});

/**
 * The notes list row of the note being recorded. It owns the one-second clock, so the list and the
 * editor around it do not render with it.
 */
export function RecordingRowStatus() {
  const t = useTranslations("recorder");
  const recording = useActiveRecording();
  if (recording === null) return null;
  const state =
    recording.phase === "paused"
      ? t("state.paused")
      : recording.phase === "starting"
        ? t("state.starting")
        : recording.phase === "draining"
          ? t("state.finishing")
          : t("state.recording");
  return (
    <span {...stylex.props(styles.row)}>
      {state} · {recording.clock}
    </span>
  );
}
