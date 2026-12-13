import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { IssueItemProps } from "./issue-card";
import { IssueRow } from "./issue-row";

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: "16px", padding: "12px 0" },
  heading: {
    color: v5.ink2,
    fontSize: "12px",
    fontWeight: 500,
    margin: 0,
    paddingBlock: "4px",
    paddingInline: "12px",
  },
  count: { color: v5.ink3, marginInlineStart: "6px" },
  message: { color: v5.ink2, fontSize: "13px", margin: 0, paddingInline: "16px" },
  notice: { color: v5.ink2, fontSize: "12px", paddingInline: "16px" },
});

/** A row of the day view; `lease` (from `IssueItemProps`) draws the lease chip. */
export type DayViewItem = IssueItemProps & { id: string };

export type DayViewGroup = { id: string; heading: string; items: DayViewItem[] };

export type DayViewProps = {
  groups: DayViewGroup[];
  /** The `ws` and `user:` scopes are not ready: show the notice, never an empty list. */
  syncing?: boolean;
  emptyMessage: string;
  /** Above the groups, such as the zone fallback notice. */
  notice?: ReactNode;
};

/** The body of Today and This week: issues under day headings, empty groups left out. */
export function DayView({ groups, syncing = false, emptyMessage, notice }: DayViewProps) {
  if (syncing) {
    return (
      <div {...stylex.props(styles.body)}>
        <p role="status" {...stylex.props(styles.message)}>
          Syncing your workspace
        </p>
      </div>
    );
  }
  const shown = groups.filter((group) => group.items.length > 0);
  return (
    <div {...stylex.props(styles.body)}>
      {notice ? <div {...stylex.props(styles.notice)}>{notice}</div> : null}
      {shown.length === 0 ? <p {...stylex.props(styles.message)}>{emptyMessage}</p> : null}
      {shown.map((group) => (
        <section key={group.id} aria-label={group.heading}>
          <h2 {...stylex.props(styles.heading)}>
            {group.heading}
            <span {...stylex.props(styles.count)}>{group.items.length}</span>
          </h2>
          {group.items.map(({ id, ...row }) => (
            <IssueRow key={id} {...row} />
          ))}
        </section>
      ))}
    </div>
  );
}
