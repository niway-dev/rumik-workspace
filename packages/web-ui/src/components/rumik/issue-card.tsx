import type { ProjectAppearance } from "@rumik/domain/constants";
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { MouseEvent } from "react";
import { itemEnterStyle, useEnterOnMount } from "../ui/motion";
import { Avatar } from "./avatar";
import { Chip } from "./chip";
import { useUiCopy } from "../../lib/copy/context";
import { ISSUES_COPY } from "../../lib/copy/issues";
import { DraftBadge } from "./draft-badge";
import { LeaseChip, type LeaseChipProps } from "./lease-chip";
import { ProjectChip, SubIssuesChip } from "./issue-meta-chips";
import { PriorityIcon, type Priority } from "./priority-icon";
import { StatusGlyph, type StatusCategory } from "./status-glyph";

export type IssueItemProps = {
  /** `null` has no number yet: `DRAFT` for a private draft, `UNSYNCED_LABEL` for an unsynced create. */
  issueKey: string | null;
  title: string;
  statusCategory: StatusCategory;
  statusName: string;
  priority: Priority;
  labels: { name: string; color: string }[];
  assigneeName: string | null;
  /** The parent issue's title, shown after the key as `› Parent`; absent when there is none. */
  parentName?: string | null;
  /** The project chip: its name, icon and color. Absent when the issue has no project. */
  project?: ({ name: string } & ProjectAppearance) | null;
  /** The sub-issue progress chip (`◔ done/total`); absent when the issue has no sub-issues. */
  subIssues?: { done: number; total: number } | null;
  specReview?: boolean;
  draft?: boolean;
  edited?: boolean;
  /**
   * A create the server has not accepted yet (no number). It shows `UNSYNCED_LABEL` for a key,
   * with an explanation, and the item stays openable (a private draft create is not).
   */
  unsynced?: boolean;
  selected?: boolean;
  checked?: boolean;
  onCheck?(range: boolean): void;
  checkDisabledReason?: string | undefined;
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

/**
 * What an unsynced create shows where its key will be. It is not `DRAFT`: a draft is private until
 * its owner publishes it, while this one is on its way to the team. In English; a screen that
 * follows the app's language reads `useUiCopy().issues.card.unsynced`.
 */
export const UNSYNCED_LABEL: string = ISSUES_COPY.card.unsynced;
/** The tooltip of `UNSYNCED_LABEL`. */
export const UNSYNCED_TITLE: string = ISSUES_COPY.card.unsyncedTitle;

const styles = stylex.create({
  card: {
    backgroundColor: { ":hover": v5.hov, default: v5.surf },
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
  // A draft and an edit are both private: a dashed amber line, with the corner badge.
  draft: { borderColor: v5.dline, borderStyle: "dashed", marginTop: "6px" },
  edited: { borderColor: v5.dline, borderStyle: "dashed", marginTop: "6px" },
  queued: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontSize: typeScale.caption,
    fontWeight: 500,
    paddingBlock: "1px",
    paddingInline: "6px",
  },
  meta: {
    alignItems: "center",
    display: "flex",
    flex: "1 1 auto",
    gap: "6px",
    minWidth: 0,
  },
  head: {
    alignItems: "center",
    display: "flex",
    gap: "6px",
    justifyContent: "space-between",
    minHeight: "24px",
  },
  key: { color: v5.ink3, flexShrink: 0, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  keyUnsynced: { fontFamily: "inherit" },
  parent: {
    color: v5.ink3,
    fontSize: typeScale.small,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  title: {
    alignItems: "flex-start",
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 500,
    gap: "8px",
    lineHeight: 1.35,
    padding: 0,
    textAlign: "left",
    width: "100%",
  },
  // The title is clamped to two lines.
  titleText: {
    display: "-webkit-box",
    minWidth: 0,
    overflow: "hidden",
    overflowWrap: "anywhere",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
  },
  glyph: { flexShrink: 0, paddingTop: "2px" },
  foot: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px" },
  badge: { left: "10px", position: "absolute", top: "-10px" },
});

/** The v5 board card: key and assignee on top, glyph and title as one button, chips below. */
export function IssueCard({
  issueKey,
  title,
  statusCategory,
  statusName,
  priority,
  labels,
  assigneeName,
  parentName,
  project,
  subIssues,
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
  const copy = useUiCopy().issues.card;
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
          <span
            title={unsynced ? copy.unsyncedTitle : undefined}
            {...stylex.props(styles.key, unsynced && styles.keyUnsynced)}
          >
            {issueKey ?? (unsynced ? copy.unsynced : "DRAFT")}
          </span>
          {parentName ? <span {...stylex.props(styles.parent)}>› {parentName}</span> : null}
          {queued ? (
            <span title={copy.queuedTitle} {...stylex.props(styles.queued)}>
              {copy.queued}
            </span>
          ) : null}
        </span>
        {lease == null ? <Avatar name={assigneeName} /> : null}
      </div>
      <button
        type="button"
        data-issue-title
        aria-current={selected ? "true" : undefined}
        disabled={issueKey === null && !unsynced}
        tabIndex={focusable ? undefined : -1}
        onClick={onOpen}
        {...stylex.props(styles.title)}
      >
        <span {...stylex.props(styles.glyph)}>
          <StatusGlyph category={statusCategory} label={statusName} specReview={specReview} />
        </span>
        <span {...stylex.props(styles.titleText)}>{title}</span>
      </button>
      <div {...stylex.props(styles.foot)}>
        <Chip tight>
          <PriorityIcon priority={priority} />
        </Chip>
        {project ? <ProjectChip {...project} /> : null}
        {labels.map((label, index) => (
          <Chip key={`${label.name}-${index}`} dotColor={label.color}>
            {label.name}
          </Chip>
        ))}
        {subIssues ? <SubIssuesChip done={subIssues.done} total={subIssues.total} /> : null}
        {lease == null ? null : <LeaseChip {...lease} />}
      </div>
    </div>
  );
}
