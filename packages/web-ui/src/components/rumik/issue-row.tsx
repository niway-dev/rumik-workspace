import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { itemEnterStyle, useEnterOnMount } from "../ui/motion";
import { Avatar } from "./avatar";
import { Chip } from "./chip";
import { useUiCopy } from "../../lib/copy/context";
import { DraftBadge } from "./draft-badge";
import { LeaseChip } from "./lease-chip";
import { type IssueItemProps } from "./issue-card";
import { ProjectChip, SubIssuesChip } from "./issue-meta-chips";
import { PriorityIcon } from "./priority-icon";
import { StatusGlyph } from "./status-glyph";

const styles = stylex.create({
  row: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    boxSizing: "border-box",
    cursor: "pointer",
    display: "flex",
    gap: "10px",
    minHeight: "34px",
    paddingBlock: 0,
    paddingInline: "12px 10px",
  },
  selected: { backgroundColor: v5Accent.accSoft },
  key: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    flexShrink: 0,
    width: "50px",
  },
  // A sentence, not a key: it takes the width it needs instead of the key column.
  keyUnsynced: { fontFamily: "inherit", whiteSpace: "nowrap", width: "auto" },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    flex: "1 1 auto",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 500,
    minWidth: 0,
    overflow: "hidden",
    padding: 0,
    textAlign: "left",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** The v5 list row: priority, key, status glyph, title, badge, labels and avatar. */
export const IssueRow = memo(function IssueRow({
  issueKey,
  title,
  statusCategory,
  statusName,
  priority,
  labels,
  assigneeName,
  project,
  subIssues,
  specReview,
  draft = false,
  edited = false,
  unsynced = false,
  selected = false,
  createdAt,
  lease,
  onOpen,
  onAuxClick,
}: IssueItemProps) {
  const entering = useEnterOnMount(createdAt);
  const copy = useUiCopy().issues.card;
  return (
    // The title button is the control; a click anywhere else on the row is a larger mouse target.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      onClick={onOpen}
      onAuxClick={onAuxClick}
      {...stylex.props(styles.row, selected && styles.selected, entering && itemEnterStyle)}
    >
      <Chip tight>
        <PriorityIcon priority={priority} />
      </Chip>
      <span
        title={unsynced ? copy.unsyncedTitle : undefined}
        {...stylex.props(styles.key, unsynced && styles.keyUnsynced)}
      >
        {issueKey ?? (unsynced ? copy.unsynced : "DRAFT")}
      </span>
      <StatusGlyph category={statusCategory} label={statusName} specReview={specReview} />
      <button
        type="button"
        data-issue-title
        aria-current={selected ? "true" : undefined}
        disabled={issueKey === null && !unsynced}
        onClick={(event) => {
          event.stopPropagation();
          onOpen(event);
        }}
        {...stylex.props(styles.title)}
      >
        {title}
      </button>
      {draft || edited ? <DraftBadge kind={draft ? "draft" : "edited"} /> : null}
      {subIssues ? <SubIssuesChip done={subIssues.done} total={subIssues.total} /> : null}
      {labels.map((label, index) => (
        <Chip key={`${label.name}-${index}`} dotColor={label.color}>
          {label.name}
        </Chip>
      ))}
      {project ? <ProjectChip name={project.name} color={project.color} /> : null}
      {lease == null ? null : <LeaseChip {...lease} />}
      <Avatar name={assigneeName} />
    </div>
  );
});
