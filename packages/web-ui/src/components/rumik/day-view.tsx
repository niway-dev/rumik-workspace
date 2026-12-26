import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { IssueItemProps } from "./issue-card";
import { IssueRow } from "./issue-row";
import type { LeaseChipProps } from "./lease-chip";
import type { Priority } from "./priority-icon";
import type { StatusCategory } from "./status-glyph";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0, padding: "12px 0" },
  section: { minWidth: 0 },
  heading: {
    color: v5.ink2,
    fontSize: typeScale.small,
    fontWeight: 500,
    margin: 0,
    paddingBlock: "4px",
    paddingInline: "12px",
  },
  count: { color: v5.ink3, marginInlineStart: "6px" },
  message: { color: v5.ink2, fontSize: typeScale.ui, margin: 0, paddingInline: "16px" },
  notice: { color: v5.ink2, fontSize: typeScale.small, paddingInline: "16px" },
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
  const words = useUiCopy().home.dayView;
  if (syncing) {
    return (
      <div {...stylex.props(styles.body)}>
        <p role="status" {...stylex.props(styles.message)}>
          {words.syncing}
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
        <section key={group.id} aria-label={group.heading} {...stylex.props(styles.section)}>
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

/** What a day view needs of an issue; `MyDayItem` of `@rumik/sync-react` fits it. */
export type DayViewSource = {
  id: string;
  key: string | null;
  title: string;
  unsynced: boolean;
  statusName: string;
  statusCategory: StatusCategory | null;
  priority: number;
  lease: Omit<LeaseChipProps, "runUrlMode"> | null;
};

const isPriority = (value: number): value is Priority =>
  Number.isInteger(value) && value >= 0 && value <= 4;

/** Turns day groups of the sync layer into the rows `DayView` draws. */
export function toDayViewGroups<G extends { id: string; items: DayViewSource[] }>(
  groups: readonly G[],
  headingOf: (group: G) => string,
  onOpen: (item: G["items"][number]) => void,
  /** `link` on the web; `text` where the app cannot open a browser (the desktop). */
  runUrlMode: LeaseChipProps["runUrlMode"],
): DayViewGroup[] {
  return groups.map((group) => ({
    id: group.id,
    heading: headingOf(group),
    items: group.items.map((item) => ({
      id: item.id,
      issueKey: item.key,
      title: item.title,
      statusCategory: item.statusCategory ?? "unstarted",
      statusName: item.statusName,
      priority: isPriority(item.priority) ? item.priority : 0,
      labels: [],
      // Every row is the viewer's own, so the avatar would repeat on each line.
      assigneeName: null,
      unsynced: item.unsynced,
      lease: item.lease === null ? null : { ...item.lease, runUrlMode },
      onOpen: () => onOpen(item),
    })),
  }));
}
