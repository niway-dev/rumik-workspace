import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { IssueLeaseView } from "@rumik/sync-react";
import { IssueRow, StatusGlyph } from "@rumik/web-ui";

import { isSelected, openTokenOf, type BoardColumn } from "@/lib/issue-board";
import { leaseChipOf } from "@/lib/replica-issues";

const styles = stylex.create({
  list: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    padding: "14px 16px 92px",
  },
  group: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    overflow: "hidden",
  },
  header: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: "13px",
    fontWeight: 500,
    gap: "8px",
    height: "36px",
    paddingInline: "12px",
  },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  draftCount: { color: v5.dink, fontFamily: v5.fontMono, fontSize: "11px" },
});

type Props = {
  columns: BoardColumn[];
  /** Live leases by issue id: a row shows the agent that holds its issue. */
  leases: Map<string, IssueLeaseView>;
  selectedKey: string | undefined;
  onOpen(key: string): void;
};

/** The same columns as the board, grouped by status; a group with no rows is hidden. */
export function IssueList({ columns, leases, selectedKey, onOpen }: Props) {
  return (
    <div {...stylex.props(styles.list)}>
      {columns
        .filter((column) => column.items.length > 0)
        .map(({ status, items }) => {
          const drafts = items.filter((item) => item.draft).length;
          return (
            <section key={status.id} aria-label={status.name} {...stylex.props(styles.group)}>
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
              </div>
              {items.map((item) => (
                <IssueRow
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
            </section>
          );
        })}
    </div>
  );
}
