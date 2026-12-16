import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { MouseEvent } from "react";
import { itemEnterStyle, useEnterOnMount } from "../ui/motion";
import { Avatar } from "./avatar";
import { Chip } from "./chip";
import { DraftBadge } from "./draft-badge";
import { LeaseChip, type LeaseChipProps } from "./lease-chip";
import { PriorityIcon, type Priority } from "./priority-icon";
import { StatusGlyph, type StatusCategory } from "./status-glyph";

export type IssueItemProps = {
  /** `null` is a draft create that has no number yet: it renders `DRAFT`. */
  issueKey: string | null;
  title: string;
  statusCategory: StatusCategory;
  statusName: string;
  priority: Priority;
  labels: { name: string; color: string }[];
  assigneeName: string | null;
  specReview?: boolean;
  draft?: boolean;
  edited?: boolean;
  /**
   * A create the server has not accepted yet (no number). The key shows `DRAFT` with an
   * explanation, and the item stays openable (a private draft create is not).
   */
  unsynced?: boolean;
  selected?: boolean;
  /** A change to this issue waits in the outbox (offline): the card says so until it is sent. */
  queued?: boolean;
  /**
   * `false` takes the title button out of the tab order. The board makes the whole card the one
   * roving tab stop and opens it with Enter, so the inner button must not be a second one.
   */
  focusable?: boolean;
  /**
   * When the issue was created, in epoch milliseconds. A card that mounts within three seconds of
   * it fades in once; one that mounts later (a list that first renders old issues) never animates.
   */
  createdAt?: number | null;
  /** The agent that holds this issue's lease, from the replica's `issueLease` row; absent when none. */
  lease?: LeaseChipProps | null;
  /** Gets the click, so a caller can tell a plain open from a mod-click. Zero-argument callers keep working. */
  onOpen(event?: MouseEvent<HTMLElement>): void;
  /** Middle-click (`event.button === 1`) and other non-primary buttons; absent on the web. */
  onAuxClick?(event: MouseEvent<HTMLElement>): void;
};

/** The tooltip of the `DRAFT` key of an unsynced create. */
export const UNSYNCED_TITLE = "Waiting to sync. It gets its number when the server accepts it.";

const styles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "10px 12px",
    position: "relative",
  },
  selected: { borderColor: v5Accent.acc, boxShadow: `0 0 0 1px ${v5Accent.acc}` },
  draft: { borderColor: v5.dline, borderStyle: "dashed", marginTop: "6px" },
  // Tracing paper: a live card with a private edit on it, drawn like a draft.
  edited: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderStyle: "dashed",
    marginTop: "6px",
  },
  queued: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontSize: "10.5px",
    fontWeight: 500,
    paddingBlock: "1px",
    paddingInline: "6px",
  },
  meta: { alignItems: "center", display: "inline-flex", gap: "8px" },
  head: {
    alignItems: "center",
    display: "flex",
    justifyContent: "space-between",
    minHeight: "24px",
  },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  title: {
    alignItems: "flex-start",
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "13.5px",
    fontWeight: 500,
    gap: "8px",
    padding: 0,
    textAlign: "left",
    width: "100%",
  },
  glyph: { flexShrink: 0, paddingTop: "2px" },
  foot: { display: "flex", flexWrap: "wrap", gap: "6px" },
  badge: { left: "10px", position: "absolute", top: "-10px" },
});

/** The v5 board card: key and avatar on top, glyph and title as one button, chips below. */
export function IssueCard({
  issueKey,
  title,
  statusCategory,
  statusName,
  priority,
  labels,
  assigneeName,
  specReview,
  draft = false,
  edited = false,
  unsynced = false,
  selected = false,
  queued = false,
  focusable = true,
  createdAt,
  lease,
  onOpen,
  onAuxClick,
}: IssueItemProps) {
  const entering = useEnterOnMount(createdAt);
  return (
    <div
      onAuxClick={onAuxClick}
      {...stylex.props(
        styles.card,
        selected && styles.selected,
        draft && styles.draft,
        edited && !draft && styles.edited,
        entering && itemEnterStyle,
      )}
    >
      {draft || edited ? (
        <span {...stylex.props(styles.badge)}>
          <DraftBadge kind={draft ? "draft" : "edited"} />
        </span>
      ) : null}
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.meta)}>
          <span title={unsynced ? UNSYNCED_TITLE : undefined} {...stylex.props(styles.key)}>
            {issueKey ?? "DRAFT"}
          </span>
          {queued ? (
            <span
              title="Waiting to be sent. It goes out when you are back online."
              {...stylex.props(styles.queued)}
            >
              queued
            </span>
          ) : null}
        </span>
        <Avatar name={assigneeName} />
      </div>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        disabled={issueKey === null && !unsynced}
        tabIndex={focusable ? undefined : -1}
        onClick={onOpen}
        {...stylex.props(styles.title)}
      >
        <span {...stylex.props(styles.glyph)}>
          <StatusGlyph category={statusCategory} label={statusName} specReview={specReview} />
        </span>
        <span>{title}</span>
      </button>
      <div {...stylex.props(styles.foot)}>
        <PriorityIcon priority={priority} />
        {lease == null ? null : <LeaseChip {...lease} />}
        {labels.map((label, index) => (
          <Chip key={`${label.name}-${index}`} dotColor={label.color}>
            {label.name}
          </Chip>
        ))}
      </div>
    </div>
  );
}
