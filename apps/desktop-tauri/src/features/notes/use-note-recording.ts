import { useCallback, useRef, useState, type RefObject } from "react";
import { useTranslations } from "@rumik/i18n";
import type { DescriptionEditorHandle } from "@rumik/web-ui";
import { useDictationActions } from "./dictation/dictation-provider";
import { endedAtOf, recordingIn } from "./note-recording";

export type RecordingRefusal = { message: string; settings: boolean };

/**
 * Starts a recording into the note on screen. A mode the member has not turned on starts nothing
 * and says so (the Rust core refuses too): the refusal offers Settings.
 */
export function useNoteRecording(
  noteId: string,
  handle: RefObject<DescriptionEditorHandle | null>,
) {
  const t = useTranslations("notes");
  const tDictation = useTranslations("dictation");
  const dictation = useDictationActions();
  const latest = useRef(dictation);
  latest.current = dictation;
  const [refusal, setRefusal] = useState<RecordingRefusal | null>(null);

  const record = useCallback(
    async (kind: "voice" | "meeting", recordingId?: string) => {
      setRefusal(null);
      const { phase } = latest.current.getSnapshot();
      if (phase !== "idle" && phase !== "error") {
        setRefusal({ message: t("recordingBusy"), settings: false });
        return;
      }
      if (kind === "meeting") {
        const { enabled, supported, reason } = await latest.current.meetingAvailability();
        // A machine with a known reason says it first: turning the mode on would not help.
        if (!supported && reason !== null) {
          return setRefusal({ message: reason, settings: false });
        }
        if (!enabled) return setRefusal({ message: t("meetingOff"), settings: true });
        if (!supported) return setRefusal({ message: t("meetingUnsupported"), settings: false });
      } else if (!(await latest.current.isEnabled())) {
        return setRefusal({ message: tDictation("offNotice"), settings: true });
      }
      const existing =
        recordingId === undefined ? null : recordingIn(handle.current?.getContent(), recordingId);
      await latest.current.recordInNote(noteId, kind, {
        ...(recordingId === undefined ? {} : { recordingId }),
        ...(existing === null
          ? {}
          : {
              title: existing.title,
              baseMs: existing.durationMs,
              previousEndedAt: endedAtOf(existing),
            }),
      });
    },
    [noteId, handle, t, tDictation],
  );

  return { record, refusal, dismissRefusal: useCallback(() => setRefusal(null), []) };
}
