import * as stylex from "@stylexjs/stylex";
import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { layers } from "@rumik/tokens/layers.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Chip } from "../chip";
import { IssueListRows, useKeptRows } from "../issue-list-rows";
import { PriorityIcon, type Priority } from "../priority-icon";
import { StatusGlyph } from "../status-glyph";
import { HomeLink } from "./home-link";
import type { HomeFit } from "./fit-home";
import type { HomeScreenCopy } from "./home-screen-copy";
import type {
  HomeScreenIssue,
  HomeScreenIssueSection,
  HomeScreenLinks,
  HomeScreenSprint,
  HomeScreenStartItem,
  HomeScreenTab,
} from "./home-screen-types";

const styles = stylex.create({
  column: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    position: "relative",
  },
  underlay: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
  focusRing: {
    outlineColor: { ":focus-visible": v5Accent.acc },
    outlineOffset: "0.0625rem",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "0.125rem",
  },
  tabBar: {
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    gap: "0.25rem",
    paddingInlineStart: "0.5rem",
  },
  tab: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    fontWeight: 500,
    gap: "0.375rem",
    height: "100%",
    paddingInline: "0.5rem",
    position: "relative",
    whiteSpace: "nowrap",
  },
  tabOn: {
    color: v5.ink,
    "::after": {
      backgroundColor: v5Accent.acc,
      bottom: 0,
      content: "''",
      height: "0.125rem",
      left: "0.5rem",
      position: "absolute",
      right: "0.5rem",
    },
  },
  tabCount: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "0.6875rem",
    fontWeight: 400,
  },
  listBlock: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
    flexShrink: 0,
    paddingBlock: "0.25rem",
  },
  row: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexShrink: 0,
    gap: "0.625rem",
    paddingInlineEnd: "0.75rem",
    paddingInlineStart: "1rem",
    width: "100%",
  },
  rowFresh: { backgroundColor: v5Accent.accSoft },
  key: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "0.6875rem",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    width: "3.5rem",
  },
  titleButton: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    flex: 1,
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    fontWeight: 500,
    minWidth: 0,
    overflow: "hidden",
    padding: 0,
    textAlign: "left",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  due: {
    flexShrink: 0,
    fontSize: "0.75rem",
    minWidth: "3.25rem",
    textAlign: "right",
  },
  dueToday: { color: v5.dink },
  dueOther: { color: v5.ink2 },
  avatar: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderColor: v5.line,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "0.0625rem",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "0.5625rem",
    height: "1.375rem",
    justifyContent: "center",
    width: "1.375rem",
  },
  ago: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "0.6875rem",
    textAlign: "right",
    width: "1.875rem",
  },
  take: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: { default: v5.line2, ":hover": v5.ink3 },
    borderRadius: "0.375rem",
    borderStyle: "solid",
    borderWidth: "0.0625rem",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "0.75rem",
    fontWeight: 500,
    height: "1.5rem",
    paddingInline: "0.5625rem",
    whiteSpace: "nowrap",
  },
  takeDisabled: {
    backgroundColor: "transparent",
    borderColor: v5.line2,
    color: v5.ink3,
    cursor: "default",
  },
  lost: { color: v5.ink3, flexShrink: 0, fontSize: "0.75rem", whiteSpace: "nowrap" },
  srOnly: {
    borderWidth: 0,
    clip: "rect(0 0 0 0)",
    height: "0.0625rem",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    width: "0.0625rem",
  },
  empty: {
    alignItems: "center",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "flex",
    fontSize: "0.8125rem",
    paddingInline: "1rem",
  },
  moreButton: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    paddingInlineEnd: "0.75rem",
    paddingInlineStart: "1rem",
    textAlign: "left",
    width: "100%",
  },
  sectionHeader: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "0.5rem",
    paddingInlineEnd: "0.5rem",
    paddingInlineStart: "1rem",
  },
  sectionTitle: {
    color: v5.ink,
    fontSize: "0.8125rem",
    fontWeight: 600,
    margin: 0,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  sectionCount: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "0.6875rem" },
  spacer: { flex: "1 1 0" },
  updatedSection: { marginTop: "0.25rem" },
  sprintStrip: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "0.75rem",
    paddingInlineEnd: "0.5rem",
    paddingInlineStart: "1rem",
  },
  sprintLabel: { color: v5.ink, flexShrink: 0, fontSize: "0.8125rem", fontWeight: 600 },
  bar: { display: "flex", flex: 1, gap: "0.125rem", height: "0.375rem", minWidth: "2.5rem" },
  barSegment: { borderRadius: "0.0625rem", flex: 1 },
  barDone: { backgroundColor: v5.ink2 },
  barProgress: { backgroundColor: v5.started },
  barRest: { backgroundColor: v5.line2 },
  sprintMeta: { color: v5.ink2, flexShrink: 0, fontSize: "0.75rem", whiteSpace: "nowrap" },
  otherSprints: { color: v5.ink2, flexShrink: 0, fontSize: "0.75rem", whiteSpace: "nowrap" },
  noSprint: {
    color: v5.ink2,
    flex: 1,
    fontSize: "0.8125rem",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  startHeader: { alignItems: "center", display: "flex", flexShrink: 0, paddingInline: "1rem" },
  startTitle: { color: v5.ink, fontSize: "0.8125rem", fontWeight: 600, margin: 0 },
  startRow: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "0.0625rem",
    borderLeftStyle: "none",
    borderRightStyle: "none",
    borderTopStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontFamily: "inherit",
    gap: "0.875rem",
    paddingInline: "1rem",
    textAlign: "left",
    width: "100%",
  },
  startIcon: { color: v5.ink2, display: "inline-flex", flexShrink: 0 },
  startText: { display: "flex", flex: 1, flexDirection: "column", gap: "0.0625rem", minWidth: 0 },
  startName: {
    fontSize: "0.8125rem",
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  startDescription: {
    color: v5.ink2,
    fontSize: "0.7812rem",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  keyCap: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "0.25rem",
    borderStyle: "solid",
    borderWidth: "0.0625rem",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "0.6875rem",
    height: "1.25rem",
    paddingInline: "0.375rem",
  },
  expandedPanel: {
    backgroundColor: v5.bg,
    display: "flex",
    flexDirection: "column",
    inset: 0,
    outlineStyle: "none",
    position: "absolute",
    zIndex: layers.raised,
  },
  expandedHeader: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "0.0625rem",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "0.25rem",
    paddingInlineEnd: "0.5rem",
    paddingInlineStart: "1rem",
  },
  expandedTitle: {
    color: v5.ink,
    fontSize: "0.8125rem",
    fontWeight: 600,
    margin: 0,
    whiteSpace: "nowrap",
  },
  showLess: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: "0.375rem",
    color: { default: v5.ink, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "0.75rem",
    height: "1.75rem",
    paddingInline: "0.5rem",
    whiteSpace: "nowrap",
  },
  expandedScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBottom: "0.25rem",
    paddingTop: "0.25rem",
  },
});

const TABS: HomeScreenTab[] = ["today", "assigned", "created"];

function initials(name: string | null | undefined): string {
  if (name == null) return "";
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}

function TakeControl({
  issue,
  copy,
  onTake,
}: {
  issue: HomeScreenIssue;
  copy: HomeScreenCopy;
  onTake?: (issue: HomeScreenIssue) => void;
}) {
  const take = issue.take ?? { state: "ready" as const };
  if (take.state === "lost") {
    return <span {...stylex.props(styles.lost)}>{copy.hasIt(take.holderName)}</span>;
  }
  if (take.state === "pending") {
    return (
      <button
        type="button"
        disabled
        aria-busy="true"
        aria-label={copy.takeIssue(issue.key ?? issue.title)}
        {...stylex.props(styles.take, styles.takeDisabled)}
      >
        {copy.taking}
      </button>
    );
  }
  if (take.state === "offline") {
    const reasonId = `home-take-reason-${issue.id}`;
    return (
      <>
        <button
          type="button"
          disabled
          title={take.reason}
          aria-describedby={reasonId}
          aria-label={copy.takeIssue(issue.key ?? issue.title)}
          {...stylex.props(styles.take, styles.takeDisabled)}
        >
          {copy.take}
        </button>
        <span id={reasonId} {...stylex.props(styles.srOnly)}>
          {take.reason}
        </span>
      </>
    );
  }
  return (
    <button
      type="button"
      aria-label={copy.takeIssue(issue.key ?? issue.title)}
      onClick={() => onTake?.(issue)}
      {...stylex.props(styles.take, styles.focusRing)}
    >
      {copy.take}
    </button>
  );
}

function IssueRow({
  issue,
  mode,
  fit,
  copy,
  nowMs,
  formatAgo,
  onOpen,
  onTake,
}: {
  issue: HomeScreenIssue;
  mode: "own" | "unassigned" | "updated";
  fit: HomeFit;
  copy: HomeScreenCopy;
  nowMs: number;
  formatAgo: (updatedAt: number, nowMs: number) => string;
  onOpen: (issue: HomeScreenIssue) => void;
  onTake?: (issue: HomeScreenIssue) => void;
}) {
  return (
    <div
      {...stylex.props(styles.row, issue.fresh === true && styles.rowFresh)}
      style={{ height: `${fit.rowHeight}px` }}
    >
      <PriorityIcon priority={issue.priority as Priority} />
      <span {...stylex.props(styles.key)}>{issue.key ?? copy.draftKey}</span>
      <StatusGlyph category={issue.statusCategory} label={issue.statusName} />
      <button
        type="button"
        onClick={() => onOpen(issue)}
        {...stylex.props(styles.titleButton, styles.focusRing)}
      >
        {issue.title}
      </button>
      {mode === "own" ? (
        <>
          {fit.wideRow && issue.projectName != null && issue.projectName !== "" ? (
            <Chip tight>{issue.projectName}</Chip>
          ) : null}
          <span
            {...stylex.props(
              styles.due,
              issue.dueToday === true ? styles.dueToday : styles.dueOther,
            )}
          >
            {issue.dueLabel ?? ""}
          </span>
        </>
      ) : null}
      {mode === "updated" ? (
        <>
          <span aria-hidden {...stylex.props(styles.avatar)}>
            {initials(issue.updatedByName)}
          </span>
          <span {...stylex.props(styles.ago)}>{formatAgo(issue.updatedAt ?? 0, nowMs)}</span>
        </>
      ) : null}
      {mode === "unassigned" ? <TakeControl issue={issue} copy={copy} onTake={onTake} /> : null}
    </div>
  );
}

function SprintStrip({
  sprint,
  copy,
  links,
  height,
}: {
  sprint: HomeScreenSprint | null;
  copy: HomeScreenCopy;
  links: HomeScreenLinks | undefined;
  height: number;
}) {
  if (sprint === null) {
    return (
      <div {...stylex.props(styles.sprintStrip)} style={{ height: `${height}px` }}>
        <span {...stylex.props(styles.noSprint)}>{copy.noSprint}</span>
        <HomeLink slot={links?.planSprint} label={copy.planSprint} />
      </div>
    );
  }
  const rest = Math.max(0, sprint.total - sprint.done - sprint.inProgress);
  const segments = Math.min(sprint.total, 100);
  return (
    <div {...stylex.props(styles.sprintStrip)} style={{ height: `${height}px` }}>
      <span {...stylex.props(styles.sprintLabel)}>{sprint.label}</span>
      <div
        role="img"
        aria-label={copy.sprintBar(sprint.done, sprint.inProgress, rest)}
        {...stylex.props(styles.bar)}
      >
        {Array.from({ length: segments }, (_, index) => {
          const doneEnd = (sprint.done / Math.max(1, sprint.total)) * segments;
          const progressEnd =
            ((sprint.done + sprint.inProgress) / Math.max(1, sprint.total)) * segments;
          const kind = index < doneEnd ? "done" : index < progressEnd ? "progress" : "rest";
          return (
            <span
              key={index}
              {...stylex.props(
                styles.barSegment,
                kind === "done"
                  ? styles.barDone
                  : kind === "progress"
                    ? styles.barProgress
                    : styles.barRest,
              )}
            />
          );
        })}
      </div>
      <span {...stylex.props(styles.sprintMeta)}>
        {copy.sprintProgress(sprint.done, sprint.total)}, {copy.sprintEnds(sprint.endsLabel)}
      </span>
      {sprint.otherRunning > 0 ? (
        <span
          title={copy.otherSprintsTitle(sprint.otherRunning)}
          {...stylex.props(styles.otherSprints)}
        >
          {copy.otherSprints(sprint.otherRunning)}
        </span>
      ) : null}
      <HomeLink slot={links?.calendar} label={copy.calendar} />
    </div>
  );
}

function SectionHeader({
  title,
  count,
  height,
  link,
}: {
  title: string;
  count: number;
  height: number;
  link?: ReactNode;
}) {
  return (
    <div {...stylex.props(styles.sectionHeader)} style={{ height: `${height}px` }}>
      <h2 {...stylex.props(styles.sectionTitle)}>{title}</h2>
      <span {...stylex.props(styles.sectionCount)}>{count}</span>
      <span {...stylex.props(styles.spacer)} />
      {link}
    </div>
  );
}

function Section({
  title,
  count,
  shown,
  items,
  mode,
  fit,
  copy,
  nowMs,
  formatAgo,
  onOpen,
  onTake,
  link,
  indented = false,
}: {
  title: string;
  count: number;
  shown: number;
  items: HomeScreenIssue[];
  mode: "unassigned" | "updated";
  fit: HomeFit;
  copy: HomeScreenCopy;
  nowMs: number;
  formatAgo: (updatedAt: number, nowMs: number) => string;
  onOpen: (issue: HomeScreenIssue) => void;
  onTake?: (issue: HomeScreenIssue) => void;
  link?: ReactNode;
  indented?: boolean;
}) {
  if (shown === 0) return null;
  return (
    <section aria-label={title} {...stylex.props(indented && styles.updatedSection)}>
      <SectionHeader title={title} count={count} height={fit.sizes.sectionHeader} link={link} />
      {items.slice(0, shown).map((issue) => (
        <IssueRow
          key={issue.id}
          issue={issue}
          mode={mode}
          fit={fit}
          copy={copy}
          nowMs={nowMs}
          formatAgo={formatAgo}
          onOpen={onOpen}
          onTake={onTake}
        />
      ))}
    </section>
  );
}

export type HomeLeftProps = {
  fit: HomeFit;
  copy: HomeScreenCopy;
  keys: { createIssue: string[] };
  links?: HomeScreenLinks;
  tab: HomeScreenTab;
  onTabChange(tab: HomeScreenTab): void;
  lists: Record<HomeScreenTab, HomeScreenIssue[]>;
  startHere?: HomeScreenStartItem[];
  onStartHere?(item: HomeScreenStartItem): void;
  unassigned: HomeScreenIssueSection;
  updated: HomeScreenIssueSection;
  sprint: HomeScreenSprint | null;
  nowMs: number;
  formatAgo: (updatedAt: number, nowMs: number) => string;
  onOpenIssue(issue: HomeScreenIssue): void;
  onTakeIssue?(issue: HomeScreenIssue): void;
  expanded: boolean;
  onExpand(): void;
  onCollapse(): void;
  stacked?: boolean;
};

export function HomeLeft({
  fit,
  copy,
  keys,
  links,
  tab,
  onTabChange,
  lists,
  startHere,
  onStartHere,
  unassigned,
  updated,
  sprint,
  nowMs,
  formatAgo,
  onOpenIssue,
  onTakeIssue,
  expanded,
  onExpand,
  onCollapse,
  stacked = false,
}: HomeLeftProps) {
  const tabRefs = useRef<Record<HomeScreenTab, HTMLButtonElement | null>>({
    today: null,
    assigned: null,
    created: null,
  });
  const columnRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const wasExpanded = useRef(false);
  // Keep the first and last row drawn: docs/features/home.md
  const { kept, touch } = useKeptRows([lists[tab][0]?.id, lists[tab].at(-1)?.id]);

  useLayoutEffect(() => {
    if (expanded) {
      panelRef.current?.focus();
    } else if (wasExpanded.current) {
      const trigger = triggerRef.current;
      if (trigger !== null) {
        trigger.focus();
      } else {
        const activeTab = tabRefs.current[tab];
        if (activeTab !== null) {
          activeTab.focus();
        } else {
          const firstStart = columnRef.current?.querySelector<HTMLElement>("button");
          if (firstStart !== null && firstStart !== undefined) firstStart.focus();
          else columnRef.current?.focus();
        }
      }
    }
    wasExpanded.current = expanded;
  }, [expanded, tab]);

  const selectTab = (next: HomeScreenTab, focus = false) => {
    onTabChange(next);
    if (focus) tabRefs.current[next]?.focus();
  };

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.indexOf(tab);
    let next: HomeScreenTab | null = null;
    if (event.key === "ArrowRight") next = TABS[(index + 1) % TABS.length]!;
    else if (event.key === "ArrowLeft") next = TABS[(index - 1 + TABS.length) % TABS.length]!;
    else if (event.key === "Home") next = TABS[0]!;
    else if (event.key === "End") next = TABS[TABS.length - 1]!;
    if (next === null) return;
    event.preventDefault();
    selectTab(next, true);
  };

  const list = lists[tab];
  const keyLabel = keys.createIssue.join("");
  const emptyText =
    tab === "today"
      ? copy.emptyToday(keyLabel)
      : tab === "assigned"
        ? copy.emptyAssigned(keyLabel)
        : copy.emptyCreated;

  const startHereBlock = startHere !== undefined;
  const headerHeight = fit.sizes.tabsBar;

  return (
    <div
      ref={columnRef}
      tabIndex={-1}
      {...stylex.props(styles.column)}
      style={{ height: stacked ? "auto" : "100%" }}
    >
      <div
        {...stylex.props(styles.underlay)}
        style={{ height: stacked ? "auto" : "100%" }}
        inert={expanded}
      >
        {startHereBlock ? (
          <section aria-label={copy.startHere}>
            <div {...stylex.props(styles.startHeader)} style={{ height: `${headerHeight}px` }}>
              <h2 {...stylex.props(styles.startTitle)}>{copy.startHere}</h2>
            </div>
            {startHere.length === 0 ? (
              <div
                {...stylex.props(styles.empty)}
                style={{
                  height: `${fit.sizes.emptyLine}px`,
                  borderTopColor: v5.line,
                  borderTopStyle: "solid",
                  borderTopWidth: "0.0625rem",
                }}
              >
                {copy.startHereEmpty}
              </div>
            ) : (
              startHere.slice(0, fit.startHere.shown).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onStartHere?.(item)}
                  {...stylex.props(styles.startRow, styles.focusRing)}
                  style={{ height: `${fit.sizes.startRow}px` }}
                >
                  <span {...stylex.props(styles.startIcon)}>
                    {item.icon ?? <PriorityIcon priority={3} />}
                  </span>
                  <span {...stylex.props(styles.startText)}>
                    <span {...stylex.props(styles.startName)}>{item.title}</span>
                    <span {...stylex.props(styles.startDescription)}>{item.description}</span>
                  </span>
                  {item.keyHint === undefined ? null : (
                    <span {...stylex.props(styles.keyCap)}>{item.keyHint}</span>
                  )}
                </button>
              ))
            )}
          </section>
        ) : (
          <>
            <div
              role="tablist"
              aria-label={copy.myIssues}
              {...stylex.props(styles.tabBar)}
              style={{ height: `${fit.sizes.tabsBar}px` }}
            >
              {TABS.map((item) => {
                const selected = item === tab;
                return (
                  <button
                    key={item}
                    ref={(node) => {
                      tabRefs.current[item] = node;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls="home-issue-panel"
                    id={`home-tab-${item}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectTab(item)}
                    onKeyDown={onTabKeyDown}
                    {...stylex.props(styles.tab, selected && styles.tabOn, styles.focusRing)}
                  >
                    {copy.tabs[item]}
                    <span {...stylex.props(styles.tabCount)}>{lists[item].length}</span>
                  </button>
                );
              })}
            </div>
            <div
              {...stylex.props(styles.listBlock)}
              id="home-issue-panel"
              role="tabpanel"
              aria-labelledby={`home-tab-${tab}`}
            >
              {list.length === 0 ? (
                <div {...stylex.props(styles.empty)} style={{ height: `${fit.sizes.emptyLine}px` }}>
                  {emptyText}
                </div>
              ) : (
                <>
                  {list.slice(0, fit.list.shown).map((issue) => (
                    <IssueRow
                      key={issue.id}
                      issue={issue}
                      mode="own"
                      fit={fit}
                      copy={copy}
                      nowMs={nowMs}
                      formatAgo={formatAgo}
                      onOpen={onOpenIssue}
                    />
                  ))}
                  {fit.list.more > 0 ? (
                    <button
                      ref={triggerRef}
                      type="button"
                      onClick={onExpand}
                      {...stylex.props(styles.moreButton, styles.focusRing)}
                      style={{ height: `${fit.rowHeight}px` }}
                    >
                      {copy.more(fit.list.more)}
                    </button>
                  ) : null}
                </>
              )}
            </div>
            <Section
              title={copy.unassignedTitle}
              count={unassigned.total}
              shown={fit.unassigned.shown}
              items={unassigned.items}
              mode="unassigned"
              fit={fit}
              copy={copy}
              nowMs={nowMs}
              formatAgo={formatAgo}
              onOpen={onOpenIssue}
              onTake={onTakeIssue}
              link={<HomeLink slot={links?.issues} label={copy.devIssues} />}
            />
            <Section
              title={copy.updatedTitle}
              count={updated.total}
              shown={fit.updated.shown}
              items={updated.items}
              mode="updated"
              fit={fit}
              copy={copy}
              nowMs={nowMs}
              formatAgo={formatAgo}
              onOpen={onOpenIssue}
              link={<HomeLink slot={links?.issues} label={copy.allIssues} />}
              indented
            />
            <span {...stylex.props(styles.spacer)} />
            <SprintStrip sprint={sprint} copy={copy} links={links} height={fit.sizes.sprintStrip} />
          </>
        )}
      </div>
      {expanded ? (
        <section
          ref={panelRef}
          tabIndex={-1}
          aria-label={copy.tabs[tab]}
          {...stylex.props(styles.expandedPanel)}
        >
          <div
            {...stylex.props(styles.expandedHeader)}
            style={{ height: `${fit.sizes.tabsBar}px` }}
          >
            <h2 {...stylex.props(styles.expandedTitle)}>
              {copy.tabs[tab]} <span {...stylex.props(styles.sectionCount)}>{list.length}</span>
            </h2>
            <span {...stylex.props(styles.spacer)} />
            {tab === "today" ? <HomeLink slot={links?.thisWeek} label={copy.thisWeek} /> : null}
            <button
              type="button"
              onClick={onCollapse}
              {...stylex.props(styles.showLess, styles.focusRing)}
            >
              {copy.showLess}
            </button>
          </div>
          <div
            data-home-list-scroll
            onFocusCapture={touch}
            onPointerDownCapture={touch}
            {...stylex.props(styles.expandedScroll)}
          >
            {list.length === 0 ? (
              <div {...stylex.props(styles.empty)} style={{ height: `${fit.sizes.emptyLine}px` }}>
                {emptyText}
              </div>
            ) : (
              <IssueListRows
                items={list}
                kept={kept}
                rowHeight={fit.rowHeight}
                renderRow={(issue) => (
                  <IssueRow
                    issue={issue}
                    mode="own"
                    fit={fit}
                    copy={copy}
                    nowMs={nowMs}
                    formatAgo={formatAgo}
                    onOpen={onOpenIssue}
                  />
                )}
              />
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
