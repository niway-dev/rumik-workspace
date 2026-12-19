import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useDictation, type MeetingAvailability } from "./dictation-provider";

const styles = stylex.create({
  row: { alignItems: "center", display: "flex", gap: "10px", margin: "8px 0" },
  button: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "13px",
    padding: "3px 12px",
  },
  note: { color: v5.ink2, fontSize: "13px", margin: 0 },
});

/**
 * Starts and ends a meeting on the open note. Meeting mode is opt-in (Settings, after the
 * participant consent), so with it off nothing is shown; when this machine cannot capture system
 * audio the reason is shown instead of a button that would fail.
 */
export function MeetingControls({ noteId }: { noteId: string }) {
  const t = useTranslations("notes");
  const dictation = useDictation();
  const { phase, mode, targetNoteId } = dictation.snapshot;
  const meetingAvailability = dictation.meetingAvailability;
  const [availability, setAvailability] = useState<MeetingAvailability | null>(null);
  const idle = phase === "idle" || phase === "error";

  // Read the setting again whenever a session ends: Settings may have changed it meanwhile.
  useEffect(() => {
    if (!idle) return;
    let live = true;
    void meetingAvailability().then((next) => {
      if (live) setAvailability(next);
    });
    return () => {
      live = false;
    };
  }, [idle, meetingAvailability]);

  if (mode === "meeting" && phase === "listening" && targetNoteId === noteId) {
    return (
      <div {...stylex.props(styles.row)}>
        <button
          type="button"
          onClick={() => void dictation.stop()}
          {...stylex.props(styles.button)}
        >
          {t("meetingStop")}
        </button>
      </div>
    );
  }
  if (!idle || availability === null || !availability.enabled) return null;
  if (!availability.supported) {
    return availability.reason === null ? null : (
      <p {...stylex.props(styles.note)}>{availability.reason}</p>
    );
  }
  return (
    <div {...stylex.props(styles.row)}>
      <button
        type="button"
        onClick={() => void dictation.startMeetingInNote(noteId)}
        {...stylex.props(styles.button)}
      >
        {t("meetingStart")}
      </button>
    </div>
  );
}
