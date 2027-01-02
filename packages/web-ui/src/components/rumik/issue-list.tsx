import * as stylex from "@stylexjs/stylex";
import { ChevronRight, Plus } from "lucide-react";
import { useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { type UiCopy, useUiCopy } from "../../lib/copy/context";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { IssueListRows } from "./issue-list-rows";
import { StatusGlyph, type StatusCategory } from "./status-glyph";
import { useVisibleIds } from "../../lib/selection/use-visible-ids";

const styles = stylex.create({
  list: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    minWidth: 0,
    padding: "14px 16px 92px",
  },
  group: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    minWidth: 0,
    overflow: "hidden",
  },
  header: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    height: "36px",
  },
  // The toggle is the whole header but the `+`: a collapsed section's header is one button.
  toggle: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flex: "1 1 auto",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "8px",
    height: "100%",
    minWidth: 0,
    paddingLeft: "12px",
    paddingRight: "4px",
    textAlign: "left",
  },
  emptyHeader: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    flex: "1 1 auto",
    fontSize: typeScale.ui,
    gap: "8px",
    minWidth: 0,
    paddingLeft: "12px",
    paddingRight: "4px",
  },
  chevron: { color: v5.ink3, flexShrink: 0, marginLeft: "auto" },
  name: { fontWeight: 600 },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  draftCount: { color: v5.dink, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  add: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    height: "28px",
    justifyContent: "center",
    marginRight: "4px",
    width: "28px",
  },
  empty: { color: v5.ink2, fontSize: typeScale.ui, margin: 0, padding: "24px 4px" },
  // Keep as CSS var to avoid breaking IssueRow memoization: docs/features/issues.md
  selecting: { "--rumik-selecting": "1" },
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
  /** The group's row is gone, so `label` is a word of the app and not a name a person gave. */
  missing?: boolean;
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

/**
 * The header of a group the app words itself, in the UI language. A status, member or project name
 * is data and stays as it is, whatever it says.
 */
function groupLabel(
  { key, label, missing }: { key: string; label: string; missing?: boolean },
  copy: UiCopy["issues"],
): string {
  if (key === "all") return copy.groups.allIssues;
  if (key === "assignee:none") return copy.groups.unassigned;
  if (key === "project:none") return copy.groups.noProject;
  if (key.startsWith("priority:")) {
    return copy.priorities[key.slice("priority:".length) as keyof typeof copy.priorities] ?? label;
  }
  if (!missing) return label;
  if (key.startsWith("assignee:")) return copy.groups.formerMember;
  if (key.startsWith("project:")) return copy.groups.unknownProject;
  if (key.startsWith("status:")) return copy.groups.unknown;
  return label;
}

/**
 * One collapsible section: a glyph, the name and the count in its header, then its rows. An expanded
 * header shows only the `+`; a collapsed one is a single button with a `›`, and a click on it expands.
 * A section with no row has nothing to open: its header is plain text beside the `+`.
 */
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
  const copy = useUiCopy().issues.list;
  const empty = count + drafts === 0;
  const heading = (
    <>
      {category === undefined ? null : (
        <StatusGlyph category={category} label={label} specReview={label === "Spec Review"} />
      )}
      <span {...stylex.props(styles.name)}>{label}</span>
      <span {...stylex.props(styles.count)}>{count}</span>
    </>
  );
  return (
    <section aria-label={label} {...stylex.props(styles.group)}>
      <div {...stylex.props(styles.header)}>
        {empty ? (
          <div {...stylex.props(styles.emptyHeader)}>{heading}</div>
        ) : (
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={onToggle}
            {...stylex.props(styles.toggle)}
          >
            {heading}
            {drafts > 0 ? (
              <span {...stylex.props(styles.draftCount)}>{copy.draftCount({ count: drafts })}</span>
            ) : null}
            {collapsed ? (
              <ChevronRight size={12} aria-hidden {...stylex.props(styles.chevron)} />
            ) : null}
          </button>
        )}
        {onAdd === undefined || (collapsed && !empty) ? null : (
          <button
            type="button"
            aria-label={copy.addTo({ name: label })}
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
  /** A status group with no items is drawn as a header; any other empty group is not drawn. */
  groups: readonly IssueListGroup<T>[];
  /** Draws one row, normally an `IssueRow`. */
  renderRow(item: T): ReactNode;
  /** Opens the new-issue dialog with this status; omitted, no section has a `+`. */
  onAdd?(statusId: string): void;
  /** Shown instead of the sections when no group has an item; omitted, empty statuses still show. */
  emptyText?: string | undefined;
  selecting?: boolean;
  /** Every id in an open group, in order, also the rows a long list has not drawn. */
  onVisibleChange?: ((ids: readonly string[]) => void) | undefined;
  /** The open issue: its row stays drawn, and keeps being drawn after it closes, to take focus. */
  openId?: string | null | undefined;
  /** An issue about to take focus, e.g. one just created: its row is drawn wherever it is. */
  focusId?: string | null | undefined;
};

function issueIdOf(target: EventTarget): string | null {
  const row = target instanceof Element ? target.closest("[data-issue-row]") : null;
  return row?.getAttribute("data-issue-row") ?? null;
}

/** A completed or canceled status starts collapsed, like the board's Done strip. */
function startsCollapsed<T extends IssueListItem>(group: IssueListGroup<T>): boolean {
  return group.category === "completed" || group.category === "canceled";
}

/**
 * The shared list view: one rounded, bordered section per group, collapsible from its header. A
 * completed or canceled group starts collapsed; the others start expanded. A member's toggle wins over
 * that default and is remembered for as long as the list is mounted. The toggles are keyed by group, so
 * a group that loads later still gets its default.
 */
function IssueListRoot<T extends IssueListItem>({
  groups,
  renderRow,
  onAdd,
  emptyText,
  selecting = false,
  onVisibleChange,
  openId = null,
  focusId = null,
}: Props<T>) {
  const copy = useUiCopy().issues;
  const lastTouched = useRef<string | null>(null);
  const lastOpen = useRef(openId);
  if (openId !== null) lastOpen.current = openId;
  const kept = useRef<ReadonlySet<string>>(new Set());
  const keep = () => {
    const ids = [lastTouched.current, lastOpen.current, focusId];
    kept.current = new Set(ids.filter((id) => id !== null));
  };
  keep();
  const touch = (event: SyntheticEvent) => {
    lastTouched.current = issueIdOf(event.target) ?? lastTouched.current;
    keep();
  };
  const isEmpty = groups.every((group) => group.items.length === 0);
  const shown =
    isEmpty && emptyText !== undefined
      ? []
      : groups.filter((group) => group.items.length > 0 || group.statusId !== undefined);
  // Groups whose state the member flipped from their default.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const isCollapsed = (group: IssueListGroup<T>) =>
    startsCollapsed(group) !== flipped.has(group.key);
  const toggle = (key: string) =>
    setFlipped((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  useVisibleIds(
    shown.flatMap((group) => (isCollapsed(group) ? [] : group.items.map((item) => item.id))),
    onVisibleChange,
  );
  return (
    <div
      onFocusCapture={touch}
      onPointerDownCapture={touch}
      {...stylex.props(styles.list, selecting && styles.selecting)}
    >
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
            label={groupLabel(group, copy)}
            category={group.category}
            count={group.items.length - drafts}
            drafts={drafts}
            collapsed={isCollapsed(group)}
            onToggle={() => toggle(group.key)}
            onAdd={
              onAdd === undefined || statusId === undefined ? undefined : () => onAdd(statusId)
            }
          >
            <IssueListRows items={group.items} renderRow={renderRow} kept={kept} />
          </IssueListSection>
        );
      })}
    </div>
  );
}

export const IssueList = Object.assign(IssueListRoot, { Section: IssueListSection });
