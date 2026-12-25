import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Archive, Circle, CircleCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { isShortcutSuppressed } from "../../lib/shortcuts/guard";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { PageHeader } from "./page-header";

export type InboxFilter = "all" | "unread" | "waiting" | "subscribed";

export type InboxKind = "assigned" | "mentioned" | "commented" | "status_changed" | "agent_lease";

export type InboxViewItem = {
  id: string;
  actorName: string | null;
  actorAgentName?: string | null;
  kind: InboxKind;
  bucket: "waiting" | "subscribed";
  issueId: string;
  /** Present on items from `useInbox`; the callers that open an issue read it. */
  teamId?: string;
  teamKey?: string | null;
  issueKey: string | null;
  issueTitle: string;
  preview: string | null;
  readAt: number | null;
  createdAt: number;
};

/** Every word the Inbox draws; each app can override any of them. */
export type InboxCopy = {
  title: string;
  loading: string;
  markAllRead: string;
  filters: Record<InboxFilter, string>;
  empty: Record<InboxFilter, string>;
  markRead: string;
  markUnread: string;
  archive: string;
  unread: string;
  unknownActor: string;
  /** The accessible name of a row's open action. */
  open: (title: string) => string;
  kinds: Record<InboxKind, string>;
};

export const DEFAULT_INBOX_COPY: InboxCopy = {
  title: "Inbox",
  loading: "Loading Inbox",
  markAllRead: "Mark all read",
  filters: {
    all: "All",
    unread: "Unread",
    waiting: "Waiting on you",
    subscribed: "Subscribed",
  },
  empty: {
    all: "You're all caught up. Notifications appear here when someone assigns, mentions or changes an issue you follow.",
    unread: "No unread notifications. Everything here has been read.",
    waiting: "Nothing is waiting on you. Assignments, mentions and agent leases land here.",
    subscribed:
      "You're not subscribed to any updates yet. Comment on or create an issue to follow it.",
  },
  markRead: "Mark read",
  markUnread: "Mark unread",
  archive: "Archive",
  unread: "Unread",
  unknownActor: "Someone",
  open: (title) => `Open ${title}`,
  kinds: {
    assigned: "assigned you",
    mentioned: "mentioned you",
    commented: "commented",
    status_changed: "changed the status",
    agent_lease: "updated an agent lease",
  },
};

const styles = stylex.create({
  page: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    marginInline: "auto",
    maxWidth: "960px",
    paddingBlock: "20px 40px",
    paddingInline: "24px",
    width: "100%",
  },
  tabsRow: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "space-between",
  },
  tabs: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    gap: "2px",
    padding: "2px",
  },
  tab: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    borderRadius: radii.chip,
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    fontWeight: 500,
    gap: "6px",
    minHeight: "26px",
    paddingBlock: 0,
    paddingInline: "10px",
  },
  tabSelected: { backgroundColor: v5.hov, color: v5.ink },
  tabCount: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  list: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.menu,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    listStyle: "none",
    margin: 0,
    overflow: "hidden",
    padding: 0,
  },
  row: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    alignItems: "stretch",
  },
  rowFirst: { borderTopWidth: 0 },
  rowSelected: { backgroundColor: v5.hov },
  open: {
    alignItems: "flex-start",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flex: "1 1 auto",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "10px",
    minWidth: 0,
    paddingBlock: "10px",
    paddingInline: "12px",
    textAlign: "left",
  },
  dot: {
    backgroundColor: v5Accent.acc,
    borderRadius: radii.pill,
    flexShrink: 0,
    height: "7px",
    marginBlockStart: "5px",
    width: "7px",
  },
  dotSpacer: { flexShrink: 0, width: "7px" },
  content: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  meta: { alignItems: "baseline", display: "flex", flexWrap: "wrap", gap: "6px" },
  actor: { color: v5.ink, fontSize: typeScale.label, fontWeight: 600 },
  kind: { color: v5.ink2, fontSize: typeScale.label },
  issueKey: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  ago: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    marginInlineStart: "auto",
  },
  title: {
    color: v5.ink,
    fontSize: typeScale.ui,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleRead: { color: v5.ink2 },
  preview: {
    color: v5.ink2,
    fontSize: typeScale.small,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  actions: {
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    gap: "2px",
    paddingInline: "8px",
  },
  action: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    height: "28px",
    justifyContent: "center",
    padding: 0,
    width: "28px",
  },
  empty: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    flexDirection: "column",
    fontSize: typeScale.ui,
    gap: "6px",
    paddingBlock: "34px",
    paddingInline: "20px",
    textAlign: "center",
  },
  skeletonRow: {
    alignItems: "center",
    display: "flex",
    gap: "10px",
    minHeight: "52px",
    paddingInline: "12px",
  },
  skeletonLine: { height: "14px", width: "55%" },
});

function matchesFilter(item: InboxViewItem, filter: InboxFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "unread":
      return item.readAt === null;
    case "waiting":
      return item.bucket === "waiting";
    case "subscribed":
      return item.bucket === "subscribed";
  }
}

export type InboxViewProps = {
  loading: boolean;
  items: readonly InboxViewItem[];
  unreadCount: number;
  nowMs: number;
  formatAgo: (updatedAt: number, nowMs: number) => string;
  copy?: Partial<InboxCopy>;
  onOpenIssue: (item: InboxViewItem) => void;
  onMarkRead: (item: InboxViewItem) => void;
  onMarkUnread: (item: InboxViewItem) => void;
  onMarkAllRead: () => void;
  onArchive: (item: InboxViewItem) => void;
};

/**
 * The Inbox screen shared by the web and desktop apps: filter tabs, Mark all read, the rows with
 * their unread dot, actor, kind, issue key, title, preview and time ago, row actions, J/K/E/U
 * keyboard navigation, and an empty state per filter.
 */
export function InboxView(props: InboxViewProps) {
  const { loading, items, unreadCount, nowMs, formatAgo, onOpenIssue } = props;
  const copy: InboxCopy = {
    ...DEFAULT_INBOX_COPY,
    ...props.copy,
    filters: { ...DEFAULT_INBOX_COPY.filters, ...props.copy?.filters },
    empty: { ...DEFAULT_INBOX_COPY.empty, ...props.copy?.empty },
    kinds: { ...DEFAULT_INBOX_COPY.kinds, ...props.copy?.kinds },
  };
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const filtered = useMemo(
    () => items.filter((item) => matchesFilter(item, filter)),
    [items, filter],
  );
  const counts: Record<InboxFilter, number> = {
    all: items.length,
    unread: items.filter((item) => item.readAt === null).length,
    waiting: items.filter((item) => item.bucket === "waiting").length,
    subscribed: items.filter((item) => item.bucket === "subscribed").length,
  };
  const selected = filtered.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    if (selectedId !== null && !filtered.some((item) => item.id === selectedId)) {
      setSelectedId(null);
    }
  }, [filtered, selectedId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isShortcutSuppressed(event, document, true)) return;
      const key = event.key.toLowerCase();
      if (key !== "j" && key !== "k" && key !== "e" && key !== "u") return;
      const index = filtered.findIndex((item) => item.id === selectedId);
      let nextIndex: number | null = null;
      if (key === "j") nextIndex = index < 0 ? 0 : Math.min(filtered.length - 1, index + 1);
      if (key === "k") nextIndex = index < 0 ? 0 : Math.max(0, index - 1);
      if (key === "j" || key === "k") {
        if (filtered.length === 0 || nextIndex === null) return;
        event.preventDefault();
        const next = filtered[nextIndex];
        if (next !== undefined) setSelectedId(next.id);
        return;
      }
      if (selected === null) return;
      event.preventDefault();
      if (key === "e") props.onArchive(selected);
      if (key === "u") {
        if (selected.readAt === null) props.onMarkRead(selected);
        else props.onMarkUnread(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, selected, selectedId, props]);

  return (
    <>
      <PageHeader
        title={copy.title}
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={loading || unreadCount === 0}
            onClick={props.onMarkAllRead}
          >
            {copy.markAllRead}
          </Button>
        }
      />
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.tabsRow)}>
          <div role="tablist" aria-label={copy.title} {...stylex.props(styles.tabs)}>
            {(["all", "unread", "waiting", "subscribed"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filter === id}
                aria-label={copy.filters[id]}
                onClick={() => setFilter(id)}
                {...stylex.props(styles.tab, filter === id && styles.tabSelected)}
              >
                {copy.filters[id]}
                <span aria-hidden {...stylex.props(styles.tabCount)}>
                  {counts[id]}
                </span>
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <section aria-label={copy.loading} aria-busy {...stylex.props(styles.list)}>
            {[0, 1, 2, 3].map((index) => (
              <div
                key={index}
                {...stylex.props(styles.skeletonRow, index === 0 && styles.rowFirst)}
              >
                <Skeleton style={styles.skeletonLine} />
              </div>
            ))}
          </section>
        ) : filtered.length === 0 ? (
          <section aria-label={copy.filters[filter]} {...stylex.props(styles.list)}>
            <div {...stylex.props(styles.empty)}>
              <span role="img" aria-hidden>
                ✳
              </span>
              <span>{copy.empty[filter]}</span>
            </div>
          </section>
        ) : (
          <ul aria-label={copy.title} {...stylex.props(styles.list)}>
            {filtered.map((item, index) => {
              const unread = item.readAt === null;
              const isSelected = selected?.id === item.id;
              return (
                <li
                  key={item.id}
                  data-selected={isSelected ? "true" : undefined}
                  onMouseEnter={() => setSelectedId(item.id)}
                  {...stylex.props(
                    styles.row,
                    index === 0 && styles.rowFirst,
                    isSelected && styles.rowSelected,
                  )}
                >
                  <button
                    type="button"
                    aria-label={copy.open(item.issueTitle)}
                    onClick={() => onOpenIssue(item)}
                    {...stylex.props(styles.open)}
                  >
                    {unread ? (
                      <span
                        aria-label={copy.unread}
                        data-testid="inbox-unread-dot"
                        role="img"
                        {...stylex.props(styles.dot)}
                      />
                    ) : (
                      <span aria-hidden {...stylex.props(styles.dotSpacer)} />
                    )}
                    <span {...stylex.props(styles.content)}>
                      <span {...stylex.props(styles.meta)}>
                        <span {...stylex.props(styles.actor)}>
                          {item.actorName ?? copy.unknownActor}
                        </span>
                        <span {...stylex.props(styles.kind)}>{copy.kinds[item.kind]}</span>
                        {item.issueKey === null ? null : (
                          <span {...stylex.props(styles.issueKey)}>{item.issueKey}</span>
                        )}
                        <span {...stylex.props(styles.ago)}>
                          {formatAgo(item.createdAt, nowMs)}
                        </span>
                      </span>
                      <span {...stylex.props(styles.title, !unread && styles.titleRead)}>
                        {item.issueTitle}
                      </span>
                      {item.preview === null ? null : (
                        <span {...stylex.props(styles.preview)}>{item.preview}</span>
                      )}
                    </span>
                  </button>
                  <div {...stylex.props(styles.actions)}>
                    <button
                      type="button"
                      aria-label={unread ? copy.markRead : copy.markUnread}
                      title={unread ? copy.markRead : copy.markUnread}
                      onClick={() => (unread ? props.onMarkRead(item) : props.onMarkUnread(item))}
                      {...stylex.props(styles.action)}
                    >
                      {unread ? <CircleCheck size={14} /> : <Circle size={14} />}
                    </button>
                    <button
                      type="button"
                      aria-label={copy.archive}
                      title={copy.archive}
                      onClick={() => props.onArchive(item)}
                      {...stylex.props(styles.action)}
                    >
                      <Archive size={14} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
