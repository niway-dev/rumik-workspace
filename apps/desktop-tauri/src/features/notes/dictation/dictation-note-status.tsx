import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { useDictation } from "./dictation-provider";

const styles = stylex.create({
  line: { color: v5.ink2, fontSize: typeScale.ui, margin: "8px 0" },
  paused: { color: v5.dink, fontSize: typeScale.ui, fontWeight: 600, margin: "8px 0" },
  error: { color: v5.danger, fontSize: typeScale.ui, margin: "8px 0" },
  warning: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: typeScale.ui,
    margin: "8px 0",
    padding: "8px 10px",
  },
  link: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    padding: 0,
    textDecoration: "underline",
  },
});

/**
 * What dictation says on the note it writes into: a status line, a start or device error, the
 * near-limit notice and, once the text rolled over, links to the neighboring parts. A note that is
 * not the dictation target shows only its part links.
 */
export function DictationNoteStatus({
  noteId,
  onOpenNote,
  cardShown = false,
}: {
  noteId: string;
  onOpenNote(noteId: string): void;
  /** The note shows the live recording card, which says itself that it listens. */
  cardShown?: boolean;
}) {
  const t = useTranslations("notes");
  const { snapshot } = useDictation();
  const meeting = snapshot.mode === "meeting";
  const target = snapshot.targetNoteId === noteId;
  const next = snapshot.links.find((link) => link.from === noteId)?.to ?? null;
  const previous = snapshot.links.find((link) => link.to === noteId)?.from ?? null;
  const status = cardShown
    ? null
    : snapshot.phase === "listening"
      ? meeting
        ? t("meetingListening")
        : t("dictationListening")
      : snapshot.phase === "paused"
        ? meeting
          ? t("recording.pausedMeeting")
          : t("recording.pausedVoice")
        : snapshot.phase === "starting"
          ? meeting
            ? t("meetingStarting")
            : t("dictationStarting")
          : snapshot.phase === "draining"
            ? t("dictationFinishing")
            : null;
  // The notice is about the note that filled up, not the continuation that took over from it.
  const nearLimit =
    previous === null && snapshot.notices.some((entry) => entry.kind === "nearLimit");

  return (
    <>
      {target && status !== null ? (
        <p
          role="status"
          {...stylex.props(snapshot.phase === "paused" ? styles.paused : styles.line)}
        >
          {status}
        </p>
      ) : null}
      {target && snapshot.error !== null ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {t("dictationFailed", { reason: snapshot.error })}
        </p>
      ) : null}
      {target && nearLimit ? (
        <p role="status" {...stylex.props(styles.warning)}>
          {t("dictationNearLimit")}
        </p>
      ) : null}
      {previous === null && next === null ? null : (
        <p {...stylex.props(styles.line)}>
          {previous === null ? null : (
            <button
              type="button"
              onClick={() => onOpenNote(previous)}
              {...stylex.props(styles.link)}
            >
              {t("openPreviousPart")}
            </button>
          )}
          {previous !== null && next !== null ? " · " : null}
          {next === null ? null : (
            <button type="button" onClick={() => onOpenNote(next)} {...stylex.props(styles.link)}>
              {t("openNextPart")}
            </button>
          )}
        </p>
      )}
    </>
  );
}
