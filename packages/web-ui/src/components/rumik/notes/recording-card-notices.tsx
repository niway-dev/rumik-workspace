// The rows of the recording card that report on the recording itself: the silence warning above the
// transcript, the closing line of a paused card and the footer of a saved one.
import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";
import type { RecordingBlockLabels } from "./recording-block-context";
import { RecordingButton } from "./recording-controls";
import { RecordingIcon } from "./recording-glyphs";
import { countdown, spanText } from "./recording-card-model";

const styles = stylex.create({
  warning: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderTopColor: v5.dline,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink,
    display: "flex",
    fontSize: "12.5px",
    gap: "10px",
    paddingBlock: "8px",
    paddingInline: "14px 10px",
  },
  warnIcon: { color: v5.dink, display: "inline-flex", flex: "none" },
  warnText: { flex: "1 1 0", minWidth: 0 },
  warnLead: { color: v5.dink, fontWeight: 600 },
  closing: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink,
    display: "flex",
    flexWrap: "wrap",
    fontSize: "12.5px",
    gap: "2px 10px",
    paddingBlock: "9px",
    paddingInline: "14px",
  },
  closingIcon: { color: v5.dink, display: "inline-flex" },
  closingRight: { color: v5.ink2, fontSize: "12px", marginInlineStart: "auto" },
  footer: { color: v5.ink2 },
  footerText: { fontSize: "12px" },
  action: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: "6px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12.5px",
    height: "16.8px",
    lineHeight: "inherit",
    marginInlineStart: "auto",
    paddingBlock: 0,
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
});

/** Prolonged silence: what it means and, while the automatic stop is on, when it fires. */
export function SilenceWarning({
  silence,
  now,
  labels,
  onKeep,
}: {
  silence: { since: number; stopAt: number | null };
  now: number;
  labels: RecordingBlockLabels;
  onKeep?: (() => void) | undefined;
}) {
  const auto = silence.stopAt !== null;
  return (
    <div role="status" data-recording-silence="" {...stylex.props(styles.warning)}>
      <span aria-hidden="true" {...stylex.props(styles.warnIcon)}>
        <RecordingIcon name="warn" size={14} />
      </span>
      <span {...stylex.props(styles.warnText)}>
        <b {...stylex.props(styles.warnLead)}>
          {labels.noSpeechFor(spanText(Math.max(0, now - silence.since), labels, "floor"))}
        </b>{" "}
        {silence.stopAt === null ? labels.autoStopOff : labels.stopsIn(countdown(silence.stopAt, now))}
      </span>
      {auto && onKeep !== undefined ? (
        <RecordingButton
          name={labels.keepRecording}
          variant="keep"
          onClick={onKeep}
          data-recording-control="keep"
        >
          {labels.keepRecording}
        </RecordingButton>
      ) : null}
    </div>
  );
}

/** The closing line of a paused card, with the time left before it stops by itself. */
export function PausedClosing({
  clock,
  stopAt,
  now,
  labels,
}: {
  clock: string;
  stopAt: number | null | undefined;
  now: number;
  labels: RecordingBlockLabels;
}) {
  return (
    <div role="status" data-recording-paused="" {...stylex.props(styles.closing)}>
      <span aria-hidden="true" {...stylex.props(styles.closingIcon)}>
        <RecordingIcon name="pause" size={11} />
      </span>
      <span>{labels.pausedAt(clock)}</span>
      {stopAt == null ? null : (
        <span {...stylex.props(styles.closingRight)}>
          {labels.pauseStopsIn(spanText(Math.max(0, stopAt - now), labels, "ceil"))}
        </span>
      )}
    </div>
  );
}

/** The footer of a saved card: how long its audio stays, and the actions that read the text. */
export function SavedFooter({
  note,
  children,
}: {
  /** What is said about the audio; empty without audio. */
  note: string;
  children?: ReactNode;
}) {
  return (
    <div data-recording-footer="" {...stylex.props(styles.closing, styles.footer)}>
      {note === "" ? null : <span {...stylex.props(styles.footerText)}>{note}</span>}
      {children}
    </div>
  );
}

export function FooterAction({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <button type="button" onClick={onClick} {...stylex.props(styles.action)}>
      {label}
    </button>
  );
}
