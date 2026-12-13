import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { IssueLeaseView } from "@rumik/sync-react";
import { IssueCard, StatusGlyph } from "@rumik/web-ui";

import { isSelected, openTokenOf, type BoardColumn } from "@/lib/issue-board";
import { leaseChipOf } from "@/lib/replica-issues";

const styles = stylex.create({
  board: {
    alignItems: "flex-start",
    boxSizing: "border-box",
    display: "flex",
    gap: "12px",
    minHeight: "100%",
    overflowX: "auto",
    padding: "14px 16px 92px",
  },
  column: {
    backgroundColor: v5.col,
    borderRadius: "10px",
    boxSizing: "border-box",
    display: "flex",
    flex: "1 1 244px",
    flexDirection: "column",
    gap: "8px",
    maxWidth: "320px",
    minWidth: "244px",
    padding: "6px",
  },
  header: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: "13px",
    fontWeight: 500,
    gap: "8px",
    minHeight: "30px",
    paddingInline: "4px",
  },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  draftCount: { color: v5.dink, fontFamily: v5.fontMono, fontSize: "11px" },
  add: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    height: "24px",
    justifyContent: "center",
    marginLeft: "auto",
    width: "24px",
  },
  cards: { display: "flex", flexDirection: "column", gap: "8px" },
});

type Props = {
  columns: BoardColumn[];
  /** Live leases by issue id: a card shows the agent that holds its issue. */
  leases: Map<string, IssueLeaseView>;
  selectedKey: string | undefined;
  onOpen(key: string): void;
  /** Omitted when the member cannot create issues in this team: the `+` buttons are not shown. */
  onAdd?: (statusId: string) => void;
};

/** One column per status; empty columns stay; draft cards sit above the live ones. */
export function Board({ columns, leases, selectedKey, onOpen, onAdd }: Props) {
  return (
    <div {...stylex.props(styles.board)}>
      {columns.map(({ status, items }) => {
        const drafts = items.filter((item) => item.draft).length;
        return (
          <section key={status.id} aria-label={status.name} {...stylex.props(styles.column)}>
            <div {...stylex.props(styles.header)}>
              <StatusGlyph
                category={status.category}
                label={status.name}
                specReview={status.name === "Spec Review"}
              />
              <span>{status.name}</span>
              <span {...stylex.props(styles.count)}>{items.length}</span>
              {drafts > 0 ? (
                <span {...stylex.props(styles.draftCount)}>+{drafts} draft</span>
              ) : null}
              {onAdd === undefined ? null : (
                <button
                  type="button"
                  aria-label={`Add issue to ${status.name}`}
                  onClick={() => onAdd(status.id)}
                  {...stylex.props(styles.add)}
                >
                  <Plus size={14} aria-hidden />
                </button>
              )}
            </div>
            <div {...stylex.props(styles.cards)}>
              {items.map((item) => (
                <IssueCard
                  key={item.id}
                  issueKey={item.issueKey}
                  title={item.title}
                  statusCategory={item.statusCategory}
                  statusName={item.statusName}
                  priority={item.priority}
                  labels={item.labels}
                  assigneeName={item.assigneeName}
                  specReview={item.specReview}
                  draft={item.draft}
                  edited={item.edited}
                  unsynced={item.unsynced}
                  selected={isSelected(item, selectedKey)}
                  lease={leaseChipOf(leases.get(item.id))}
                  onOpen={() => {
                    const token = openTokenOf(item);
                    if (token !== null) onOpen(token);
                  }}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
