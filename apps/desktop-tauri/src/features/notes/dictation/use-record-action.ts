import { useCallback, useRef } from "react";
import { useTranslations } from "@rumik/i18n";
import type { DictationSnapshot } from "./dictation-controller";
import { useDictationActions } from "./dictation-provider";

/** A session that is opening or finishing is not interrupted by a second press. */
const inTransit = (phase: DictationSnapshot["phase"]) =>
  phase === "starting" || phase === "draining";

/** The `rumik://notes/record` toggle: what the shell does when it is pressed. */
export function useRecordAction({
  openNewNote,
  recordNewNote,
}: {
  /** Opens a new note without dictating (what the shortcut did before dictation existed). */
  openNewNote(): void;
  /** Asks the Notes screen to create a note and start dictating into it. */
  recordNewNote(): void;
}): () => void {
  const t = useTranslations("dictation");
  const dictation = useDictationActions();
  const latest = useRef({ dictation, openNewNote, recordNewNote, off: t("offNotice") });
  latest.current = { dictation, openNewNote, recordNewNote, off: t("offNotice") };

  return useCallback(() => {
    void (async () => {
      const { dictation: current } = latest.current;
      const { phase } = current.getSnapshot();
      // Listening: the press ends it. Paused: it resumes the same session, never a new note.
      // Nothing else is read or started.
      if (phase === "listening") {
        await current.stop();
        return;
      }
      if (phase === "paused") {
        await current.resume();
        return;
      }
      if (inTransit(phase)) return;
      // Only the member's own setting starts anything; a setting that cannot be read means off.
      const enabled = await current.isEnabled();
      const { dictation: fresh, openNewNote: open, recordNewNote: record, off } = latest.current;
      // A session may have opened while the setting was read: this press must not start another.
      const after = fresh.getSnapshot().phase;
      if (after === "listening" || after === "paused" || inTransit(after)) return;
      if (!enabled) {
        open();
        fresh.notify("off", off);
        return;
      }
      record();
    })();
  }, []);
}
