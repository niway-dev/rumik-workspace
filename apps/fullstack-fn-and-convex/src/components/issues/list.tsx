import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { IssueLeaseView } from "@rumik/sync-react";
import { IssueRow, StatusGlyph } from "@rumik/web-ui";

import type { ViewGroup } from "@rumik/domain/views";

import { isSelected, openTokenOf, type BoardItem } from "@/lib/issue-board";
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
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "13px",
    gap: "8px",
    height: "36px",
    paddingInline: "10px 12px",
    textAlign: "left",
    width: "100%",
  },
  chevron: { color: v5.ink3, flexShrink: 0 },
  name: { fontWeight: 600 },
  empty: { color: v5.ink2, fontSize: "13px", margin: 0, padding: "24px 4px" },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  draftCount: { color: v5.dink, fontFamily: v5.fontMono, fontSize: "11px" },
});

type Props = {
  groups: ViewGroup<BoardItem>[];
  /** Live leases by issue id: a row shows the agent that holds its issue. */
  leases: Map<string, IssueLeaseView>;
  selectedKey: string | undefined;
  onOpen(key: string): void;
  /** Shown instead of the groups when no group has a row. */
  emptyText?: string | undefined;
};

/**
 * The rows of a view in its groups (a status group draws its glyph); a group with no rows is hidden.
 * A group header toggles its rows; groups start expanded.
 */
export function IssueList({ groups, leases, selectedKey, onOpen, emptyText }: Props) {
  const shown = groups.filter((group) => group.items.length > 0);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <div {...stylex.props(styles.list)}>
      {shown.length === 0 && emptyText !== undefined ? (
        <p role="status" {...stylex.props(styles.empty)}>
          {emptyText}
        </p>
      ) : null}
      {shown.map(({ key, label, category, items }) => {
        const drafts = items.filter((item) => item.draft).length;
        const isCollapsed = collapsed.has(key);
        return (
          <section key={key} aria-label={label} {...stylex.props(styles.group)}>
            <button
              type="button"
              aria-expanded={!isCollapsed}
              onClick={() => toggle(key)}
              {...stylex.props(styles.header)}
            >
              {isCollapsed ? (
                <ChevronRight size={12} aria-hidden {...stylex.props(styles.chevron)} />
              ) : (
                <ChevronDown size={12} aria-hidden {...stylex.props(styles.chevron)} />
              )}
              {category === undefined ? null : (
                <StatusGlyph
                  category={category}
                  label={label}
                  specReview={label === "Spec Review"}
                />
              )}
              <span {...stylex.props(styles.name)}>{label}</span>
              <span {...stylex.props(styles.count)}>{items.length}</span>
              {drafts > 0 ? (
                <span {...stylex.props(styles.draftCount)}>+{drafts} draft</span>
              ) : null}
            </button>
            {isCollapsed
              ? null
              : items.map((item) => (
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
                    createdAt={item.createdAt}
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
