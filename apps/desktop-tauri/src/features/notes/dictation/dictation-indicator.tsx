import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { useNotes } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { formatNoteDate } from "../note-format";
import { noticeText } from "./dictation-notice-text";
import { useDictation } from "./dictation-provider";

const styles = stylex.create({
  bar: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "0 0 auto",
    flexWrap: "wrap",
    fontSize: "13px",
    gap: "10px",
    padding: "6px 12px",
  },
  dot: {
    backgroundColor: v5.danger,
    borderRadius: "999px",
    flex: "0 0 auto",
    height: "9px",
    width: "9px",
  },
  dotIdle: { backgroundColor: v5.ink3 },
  dotPaused: { backgroundColor: v5.dink },
  strong: { fontWeight: 600 },
  link: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "inherit",
    maxWidth: "280px",
    overflow: "hidden",
    padding: 0,
    textDecoration: "underline",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  badge: {
    backgroundColor: v5.chip,
    borderRadius: "999px",
    color: v5.ink2,
    fontSize: "11.5px",
    padding: "1px 8px",
  },
  error: { color: v5.danger },
  button: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    padding: "2px 10px",
  },
  notices: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    listStyle: "none",
    margin: 0,
    padding: 0,
    width: "100%",
  },
  notice: { alignItems: "center", display: "flex", gap: "8px" },
});

/**
 * The shell-level dictation status: visible for as long as a session runs (or failed), so the
 * member can always see that the microphone is in use and stop it. Every state has words, never
 * only a color: a red dot sits beside the text "Dictating". The "Saving audio" badge appears only
 * while a recorder is really running (`savingAudio`). A status that does not run is not shown.
 *
 * With `pillShown`, the title bar already carries the running session (the recording pill), so a
 * healthy session shows no bar here; an error or a notice always does.
 */
export function DictationIndicator({
  onOpenNote,
  pillShown = false,
}: {
  onOpenNote(noteId: string): void;
  /** The shell shows the running session elsewhere; only errors and notices belong here. */
  pillShown?: boolean;
}) {
  const t = useTranslations("dictation");
  const tNotes = useTranslations("notes");
  const dictation = useDictation();
  const notes = useNotes();
  const { phase, mode, noteId, targetNoteId, savingAudio, error, notices } = dictation.snapshot;
  const meeting = mode === "meeting";
  const shownId = targetNoteId ?? noteId;
  const note = notes?.find((entry) => entry.id === shownId);
  // A note without a title still has a name: the date it was made, as the note list shows it.
  const title =
    note === undefined
      ? t("untitled")
      : note.title.trim() === ""
        ? tNotes("titlePlaceholder", { date: formatNoteDate(note.createdAt) })
        : note.title;
  const running =
    phase === "starting" || phase === "listening" || phase === "paused" || phase === "draining";
  // Nothing to say (idle, or an error the member dismissed): no empty bar.
  if (!running && error === null && notices.length === 0) return null;
  // The pill already says a session runs and stops it: this bar would only repeat it.
  if (pillShown && error === null && notices.length === 0) return null;
  const label =
    phase === "listening"
      ? meeting
        ? t("meetingCapturing")
        : t("dictating")
      : phase === "paused"
        ? meeting
          ? t("pausedMeeting")
          : t("pausedVoice")
        : phase === "starting"
          ? t("starting")
          : phase === "draining"
            ? t("finishing")
            : null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      aria-label={meeting ? t("meetingRegionLabel") : t("regionLabel")}
      {...stylex.props(styles.bar)}
    >
      {running ? (
        <>
          <span
            aria-hidden="true"
            {...stylex.props(
              styles.dot,
              phase === "paused" ? styles.dotPaused : phase !== "listening" && styles.dotIdle,
            )}
          />
          <span {...stylex.props(styles.strong)}>{label}</span>
          {shownId === null ? null : (
            <button
              type="button"
              aria-label={t("openNote", { title })}
              onClick={() => onOpenNote(shownId)}
              {...stylex.props(styles.link)}
            >
              {title}
            </button>
          )}
          {savingAudio ? <span {...stylex.props(styles.badge)}>{t("savingAudio")}</span> : null}
          <button
            type="button"
            aria-label={meeting ? t("meetingStopLabel") : t("stopLabel")}
            onClick={() => void dictation.stop()}
            {...stylex.props(styles.button)}
          >
            {t("stop")}
          </button>
        </>
      ) : null}
      {error === null ? null : (
        <span {...stylex.props(styles.notice, styles.error)}>
          <span>{t("failed", { reason: error })}</span>
          {phase === "error" || phase === "idle" ? (
            <button
              type="button"
              aria-label={t("dismissLabel", { message: error })}
              onClick={dictation.dismissError}
              {...stylex.props(styles.button)}
            >
              {t("dismiss")}
            </button>
          ) : null}
        </span>
      )}
      {notices.length === 0 ? null : (
        <ul aria-label={t("regionLabel")} {...stylex.props(styles.notices)}>
          {notices.map((entry) => {
            const text = noticeText(entry, t);
            return (
              <li key={entry.id} {...stylex.props(styles.notice)}>
                <span>{text}</span>
                <button
                  type="button"
                  aria-label={t("dismissLabel", { message: text })}
                  onClick={() => dictation.dismissNotice(entry.id)}
                  {...stylex.props(styles.button)}
                >
                  {t("dismiss")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
