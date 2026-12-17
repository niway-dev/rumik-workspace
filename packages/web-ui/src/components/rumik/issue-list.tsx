import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { StatusGlyph, type StatusCategory } from "./status-glyph";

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
    display: "flex",
    gap: "8px",
    height: "36px",
    paddingLeft: "12px",
    paddingRight: "4px",
  },
  toggle: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flex: "1 1 auto",
    fontFamily: "inherit",
    fontSize: "13px",
    gap: "8px",
    height: "100%",
    minWidth: 0,
    paddingLeft: 0,
    textAlign: "left",
  },
  chevron: { color: v5.ink3, flexShrink: 0, marginLeft: "auto" },
  name: { fontWeight: 600 },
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
    flexShrink: 0,
    height: "28px",
    justifyContent: "center",
    width: "28px",
  },
  // One row of a group: a 38px band with a top rule (design List.dc.html `.lrow`); the row fills it.
  item: { display: "grid", minHeight: "38px" },
  empty: { color: v5.ink2, fontSize: "13px", margin: 0, padding: "24px 4px" },
});

/** What a list row needs from its item: an id, and whether it is a private draft (counted in the header). */
export type IssueListItem = { id: string; draft?: boolean };

/** One section of the list: a status, or any other group a view makes. */
export type IssueListGroup<T extends IssueListItem> = {
  key: string;
  label: string;
  category?: StatusCategory;
  /** The status this group is. Only a status group gets a `+`, which adds an issue to it. */
  statusId?: string;
  items: T[];
};

type SectionProps = {
  label: string;
  category?: StatusCategory;
  count: number;
  drafts: number;
  collapsed: boolean;
  onToggle(): void;
  /** Shown as the section's `+`; omitted, the header has none. */
  onAdd?(): void;
  children: ReactNode;
};

/** One collapsible section: a glyph, the name and the count in its header, then its rows. */
function IssueListSection({
  label,
  category,
  count,
  drafts,
  collapsed,
  onToggle,
  onAdd,
  children,
}: SectionProps) {
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <section aria-label={label} {...stylex.props(styles.group)}>
      <div {...stylex.props(styles.header)}>
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          {...stylex.props(styles.toggle)}
        >
          {category === undefined ? null : (
            <StatusGlyph category={category} label={label} specReview={label === "Spec Review"} />
          )}
          <span {...stylex.props(styles.name)}>{label}</span>
          <span {...stylex.props(styles.count)}>{count}</span>
          {drafts > 0 ? <span {...stylex.props(styles.draftCount)}>+{drafts} draft</span> : null}
          <Chevron size={12} aria-hidden {...stylex.props(styles.chevron)} />
        </button>
        {onAdd === undefined ? null : (
          <button
            type="button"
            aria-label={`Add issue to ${label}`}
            onClick={onAdd}
            {...stylex.props(styles.add)}
          >
            <Plus size={13} aria-hidden />
          </button>
        )}
      </div>
      {collapsed ? null : children}
    </section>
  );
}

type Props<T extends IssueListItem> = {
  /** Groups with no items are not drawn. */
  groups: readonly IssueListGroup<T>[];
  /** Draws one row, normally an `IssueRow`. */
  renderRow(item: T): ReactNode;
  /** Opens the new-issue dialog with this status; omitted, no section has a `+`. */
  onAdd?(statusId: string): void;
  /** Shown instead of the sections when no group has an item. */
  emptyText?: string | undefined;
};

/**
 * The shared list view: one rounded, bordered section per group, collapsible from its header. A
 * section starts expanded; the collapsed sections are remembered for as long as the list is mounted.
 */
function IssueListRoot<T extends IssueListItem>({ groups, renderRow, onAdd, emptyText }: Props<T>) {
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
      {shown.map((group) => {
        const drafts = group.items.filter((item) => item.draft === true).length;
        const statusId = group.statusId;
        return (
          <IssueListSection
            key={group.key}
            label={group.label}
            category={group.category}
            count={group.items.length - drafts}
            drafts={drafts}
            collapsed={collapsed.has(group.key)}
            onToggle={() => toggle(group.key)}
            onAdd={
              onAdd === undefined || statusId === undefined ? undefined : () => onAdd(statusId)
            }
          >
            {group.items.map((item) => (
              <div key={item.id} {...stylex.props(styles.item)}>
                {renderRow(item)}
              </div>
            ))}
          </IssueListSection>
        );
      })}
    </div>
  );
}

export const IssueList = Object.assign(IssueListRoot, { Section: IssueListSection });
