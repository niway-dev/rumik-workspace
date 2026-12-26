import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Mic, Plus, Users } from "lucide-react";
import { Button } from "../../ui/button";

export type EmptyNoteStartLabels = {
  voiceTitle: string;
  voiceBody: string;
  meetingTitle: string;
  meetingBody: string;
  write: string;
  writeHint: string;
};

export const DEFAULT_EMPTY_NOTE_LABELS: EmptyNoteStartLabels = {
  voiceTitle: "Record my voice",
  voiceBody: "Talk an idea through. It is transcribed on this computer.",
  meetingTitle: "Record a meeting",
  meetingBody: "Your mic and the call audio, split into Me and Them.",
  write: "Start writing",
  writeHint: "Or just start writing. Press / for blocks.",
};

export type EmptyNoteStartProps = {
  /** Left out where the device cannot record: only the writing row stays. */
  capture?: { onVoice(): void; onMeeting(): void } | undefined;
  onWrite(): void;
  labels?: Partial<EmptyNoteStartLabels>;
};

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", fontFamily: v5.fontUi, gap: "12px" },
  cards: {
    display: "grid",
    gap: "10px",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
  },
  card: {
    alignItems: "flex-start",
    backgroundColor: { default: v5.surf, ":hover": v5.hov },
    borderColor: { default: v5.line, ":hover": v5.line2 },
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    fontFamily: "inherit",
    gap: "6px",
    padding: "14px",
    textAlign: "left",
  },
  icon: { color: v5Accent.acc, display: "inline-flex" },
  title: { fontSize: typeScale.ui, fontWeight: 600 },
  body: { color: v5.ink3, fontSize: typeScale.small, lineHeight: 1.5 },
  write: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontSize: typeScale.ui,
    gap: "8px",
  },
});

/** What an empty note offers: record, or write. */
export function EmptyNoteStart({ capture, onWrite, labels: overrides }: EmptyNoteStartProps) {
  const labels = { ...DEFAULT_EMPTY_NOTE_LABELS, ...overrides };
  const cards =
    capture === undefined
      ? []
      : [
          { icon: Mic, title: labels.voiceTitle, body: labels.voiceBody, onClick: capture.onVoice },
          {
            icon: Users,
            title: labels.meetingTitle,
            body: labels.meetingBody,
            onClick: capture.onMeeting,
          },
        ];
  return (
    <div {...stylex.props(styles.root)}>
      {cards.length === 0 ? null : (
        <div {...stylex.props(styles.cards)}>
          {cards.map(({ icon: Icon, title, body, onClick }) => (
            <button key={title} type="button" onClick={onClick} {...stylex.props(styles.card)}>
              <span aria-hidden="true" {...stylex.props(styles.icon)}>
                <Icon size={16} />
              </span>
              <span {...stylex.props(styles.title)}>{title}</span>
              <span {...stylex.props(styles.body)}>{body}</span>
            </button>
          ))}
        </div>
      )}
      <div {...stylex.props(styles.write)}>
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          aria-label={labels.write}
          onClick={onWrite}
        >
          <Plus size={13} />
        </Button>
        <span>{labels.writeHint}</span>
      </div>
    </div>
  );
}
