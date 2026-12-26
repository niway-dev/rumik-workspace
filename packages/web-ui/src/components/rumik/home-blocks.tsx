import * as stylex from "@stylexjs/stylex";
import { FileText, StickyNote } from "lucide-react";
import type { ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Keys } from "./command-menu";
import { IssueRow } from "./issue-row";
import type { InboxKind, InboxViewItem } from "./inbox-view";
import type { Priority } from "./priority-icon";
import { StatusGlyph, type StatusCategory } from "./status-glyph";

/**
 * What Home draws, as plain data. The shapes match `HomeIssue`, `HomeDoc` and the other types the
 * replica hook in `@rumik/sync-react` returns, so an app passes them straight through; this package
 * does not depend on the hook, only on the fields it reads.
 */
export type HomeViewIssue = {
  id: string;
  /** `RMK-12`; `null` for a create the server has not numbered (the row shows the draft word). */
  key: string | null;
  unsynced: boolean;
  title: string;
  priority: number;
  statusName: string;
  statusCategory: StatusCategory;
  labels: { name: string; color: string }[];
  assigneeName: string | null;
  updatedAt: number;
  lease: { agentName: string; expiresAt: number; runUrl?: string } | null;
};

export type HomeViewGroup<I extends HomeViewIssue = HomeViewIssue> = {
  id: string;
  name: string;
  category: StatusCategory;
  items: I[];
};

export type HomeViewDoc = {
  id: string;
  key: string;
  title: string;
  teamKey: string | null;
  origin: "team" | "workspace" | "draft";
};

/** A private note, as the private block lists it. */
export type HomeViewNote = { id: string; title: string; updatedAt: number };

/** An Inbox notification as the Home blocks list it. */
export type HomeViewNotification = InboxViewItem;

/** A team's running sprint with its progress. */
export type HomeViewSprint = {
  id: string;
  teamKey: string;
  teamName: string;
  label: string;
  startsOn: string;
  endsOn: string;
  daysLeft: number;
  total: number;
  done: number;
};

/** The words the blocks and rows draw. Each app passes its own translation of every one. */
export type HomeBlockCopy = {
  /** The key of an issue or doc that has no number yet. */
  draftKey: string;
  untitledDoc: string;
  untitledNote: string;
  /** Where a doc lives, besides its team key. */
  docOrigin: { workspace: string; draft: string };
  /** "3 of 8 done". */
  sprintProgress: (done: number, total: number) => string;
  /** "12 days left" / "Last day". */
  sprintDaysLeft: (days: number) => string;
  /** The title of a block while it loads. */
  loading: (title: string) => string;
  /** Inbox notification wording on Home's Waiting on you and Subscribed blocks. */
  notificationKinds: Record<InboxKind, string>;
  unknownActor: string;
};

/** "6m" / "3h" / "Dec 4": the age of a row. Passed in so the app owns how time reads. */
export type FormatAgo = (updatedAt: number, nowMs: number) => string;

const styles = stylex.create({
  block: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  blockHead: { alignItems: "center", display: "flex", gap: "8px", minHeight: "28px" },
  blockTitle: {
    color: v5.ink,
    fontSize: typeScale.h3,
    fontWeight: 600,
    letterSpacing: "-0.01em",
    margin: 0,
  },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  aside: { marginInlineStart: "auto", fontSize: typeScale.small },
  panel: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    overflow: "hidden",
  },
  panelAmber: {
    borderColor: v5.dline,
    borderStyle: "dashed",
  },
  groupHead: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.small,
    fontWeight: 500,
    gap: "8px",
    minHeight: "30px",
    paddingInline: "12px",
  },
  groupCount: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  row: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: "transparent",
    borderStyle: "none",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "10px",
    minHeight: "38px",
    paddingBlock: 0,
    paddingInline: "12px",
    textAlign: "left",
    width: "100%",
  },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption, flexShrink: 0 },
  keyWide: { width: "50px" },
  title: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ago: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption, flexShrink: 0 },
  empty: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingBlock: "22px",
    paddingInline: "16px",
    textAlign: "center",
  },
  emptyIcon: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink3,
    display: "inline-flex",
    height: "32px",
    justifyContent: "center",
    width: "32px",
  },
  emptyText: { color: v5.ink2, fontSize: typeScale.ui, margin: 0 },
  teamKey: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  notificationDot: {
    backgroundColor: v5Accent.acc,
    borderRadius: radii.pill,
    flexShrink: 0,
    height: "6px",
    width: "6px",
  },
  notificationBody: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 },
  notificationMeta: { alignItems: "baseline", display: "flex", gap: "5px", minWidth: 0 },
  notificationActor: { color: v5.ink, flexShrink: 0, fontWeight: 600 },
  notificationKind: { color: v5.ink2, flexShrink: 0 },
  notificationPreview: {
    color: v5.ink3,
    fontSize: typeScale.small,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Private things (drafts, notes) read amber, as the private draft badge does.
  privateIcon: { color: v5.dink, flexShrink: 0 },
  sprintCard: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "12px",
  },
  sprintHead: { alignItems: "baseline", display: "flex", gap: "8px" },
  sprintLabel: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 600 },
  sprintMeta: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    flexShrink: 0,
  },
  sprintTeam: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  track: {
    backgroundColor: v5.line,
    borderRadius: radii.pill,
    height: "6px",
    overflow: "hidden",
    width: "100%",
  },
  fill: { backgroundColor: v5.ink2, borderRadius: radii.pill, height: "100%" },
  sprintFoot: {
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.small,
    justifyContent: "space-between",
  },
  quickNote: {
    alignItems: "flex-start",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "12px",
  },
  quickNoteTitle: { color: v5.dink, fontSize: typeScale.ui, fontWeight: 600, margin: 0 },
  quickNoteBody: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  skeletonRow: { height: "38px", marginBlock: "0" },
  skeletonLine: { height: "14px", width: "60%" },
  actionKey: { marginInlineStart: "2px" },
  // Resets what a `<button>` adds, so a label reads as text.
  reset: {
    backgroundColor: "transparent",
    borderStyle: "none",
    cursor: "pointer",
    fontFamily: "inherit",
    padding: 0,
    textAlign: "left",
  },
});

const PRIORITIES = [0, 1, 2, 3, 4];
const asPriority = (value: number): Priority =>
  (PRIORITIES.includes(value) ? value : 0) as Priority;

/** One block of Home: a title with its count, an optional link on the right, then the content. */
export function HomeBlock({
  title,
  count,
  aside,
  children,
}: {
  title: string;
  count?: number;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} {...stylex.props(styles.block)}>
      <div {...stylex.props(styles.blockHead)}>
        <h2 {...stylex.props(styles.blockTitle)}>{title}</h2>
        {count === undefined ? null : <span {...stylex.props(styles.count)}>{count}</span>}
        {aside === undefined ? null : <span {...stylex.props(styles.aside)}>{aside}</span>}
      </div>
      {children}
    </section>
  );
}

export function Panel({ amber = false, children }: { amber?: boolean; children: ReactNode }) {
  return <div {...stylex.props(styles.panel, amber && styles.panelAmber)}>{children}</div>;
}

/** The empty state of a block: it says what is missing and what to do next. */
export function EmptyBlock({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <Panel>
      <div {...stylex.props(styles.empty)}>
        <span aria-hidden {...stylex.props(styles.emptyIcon)}>
          {icon}
        </span>
        <p {...stylex.props(styles.emptyText)}>{children}</p>
      </div>
    </Panel>
  );
}

/** The loading state of a block: rows the height of real ones, so nothing jumps when data lands. */
export function SkeletonBlock({
  title,
  rows,
  label,
}: {
  title: string;
  rows: number;
  /** The accessible name of the loading block. */
  label: string;
}) {
  return (
    <section aria-label={label} aria-busy {...stylex.props(styles.block)}>
      <div {...stylex.props(styles.blockHead)}>
        <h2 {...stylex.props(styles.blockTitle)}>{title}</h2>
      </div>
      <Panel>
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} {...stylex.props(styles.row)}>
            <Skeleton style={styles.skeletonLine} />
          </div>
        ))}
      </Panel>
    </section>
  );
}

/** The key caps of a shortcut inside a quick action button. */
export function ActionKeys({ keys }: { keys: string[] }) {
  return (
    <span {...stylex.props(styles.actionKey)}>
      <Keys keys={keys} />
    </span>
  );
}

/** An assigned issue: the shared `IssueRow`, so Home reads like the issue list. */
export function AssignedRow({
  issue,
  runUrlMode,
  onOpen,
}: {
  issue: HomeViewIssue;
  /** How an agent run's URL shows in the lease chip: a link on the web, text on the desktop. */
  runUrlMode: "link" | "text";
  onOpen: () => void;
}) {
  return (
    <IssueRow
      issueKey={issue.key}
      title={issue.title}
      statusCategory={issue.statusCategory as StatusCategory}
      statusName={issue.statusName}
      priority={asPriority(issue.priority)}
      labels={issue.labels}
      assigneeName={issue.assigneeName}
      unsynced={issue.unsynced}
      lease={issue.lease === null ? null : { ...issue.lease, runUrlMode }}
      onOpen={onOpen}
    />
  );
}

export function AssignedGroupHead({
  name,
  category,
  count,
}: {
  name: string;
  category: StatusCategory;
  count: number;
}) {
  return (
    <div {...stylex.props(styles.groupHead)}>
      <StatusGlyph category={category} label={name} specReview={name === "Spec Review"} />
      {name}
      <span {...stylex.props(styles.groupCount)}>{count}</span>
    </div>
  );
}

/** A private draft: an amber file icon, its key, title and where it lives. */
export function DocRow({
  doc,
  copy,
  onOpen,
}: {
  doc: HomeViewDoc;
  copy: Pick<HomeBlockCopy, "untitledDoc" | "docOrigin">;
  onOpen: () => void;
}) {
  const origin = doc.origin === "team" ? (doc.teamKey ?? "team") : copy.docOrigin[doc.origin];
  return (
    <button type="button" onClick={onOpen} {...stylex.props(styles.row)}>
      <FileText
        size={14}
        aria-hidden
        color="currentColor"
        {...(doc.origin === "draft" ? stylex.props(styles.privateIcon) : {})}
      />
      <span {...stylex.props(styles.key)}>{doc.key}</span>
      <span {...stylex.props(styles.title)}>{doc.title === "" ? copy.untitledDoc : doc.title}</span>
      <span {...stylex.props(styles.teamKey)}>{origin}</span>
    </button>
  );
}

/** A private note, amber like a private draft. */
export function NoteRow({
  note,
  nowMs,
  formatAgo,
  untitled,
  onOpen,
}: {
  note: HomeViewNote;
  nowMs: number;
  formatAgo: FormatAgo;
  untitled: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} {...stylex.props(styles.row)}>
      <StickyNote
        size={14}
        aria-hidden
        color="currentColor"
        {...stylex.props(styles.privateIcon)}
      />
      <span {...stylex.props(styles.title)}>{note.title === "" ? untitled : note.title}</span>
      <span {...stylex.props(styles.ago)}>{formatAgo(note.updatedAt, nowMs)}</span>
    </button>
  );
}

const ISO_CIVIL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SPRINT_MONTH_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const SPRINT_MONTH_DAY_YEAR = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function utcCivilDate(value: string): { date: Date; year: number } | null {
  const match = ISO_CIVIL_DATE.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { date, year };
}

/**
 * A sprint's inclusive civil dates as a readable range: `Dec 14 – Dec 27` in one year, and
 * `Dec 28, 2026 – Jan 10, 2027` across years. Both dates are parsed as UTC civil dates so the
 * local time zone can never shift the day; malformed input falls back to the stored strings.
 */
export function formatSprintDates(startsOn: string, endsOn: string): string {
  const start = utcCivilDate(startsOn);
  const end = utcCivilDate(endsOn);
  if (start === null || end === null) return `${startsOn} – ${endsOn}`;
  if (start.year === end.year) {
    return `${SPRINT_MONTH_DAY.format(start.date)} – ${SPRINT_MONTH_DAY.format(end.date)}`;
  }
  return `${SPRINT_MONTH_DAY_YEAR.format(start.date)} – ${SPRINT_MONTH_DAY_YEAR.format(end.date)}`;
}

/** One Inbox notification on Home: unread mark, actor, kind, issue key, title, preview and time. */
export function NotificationRow({
  item,
  nowMs,
  formatAgo,
  copy,
  onOpen,
}: {
  item: HomeViewNotification;
  nowMs: number;
  formatAgo: FormatAgo;
  copy: Pick<HomeBlockCopy, "notificationKinds" | "unknownActor">;
  onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} {...stylex.props(styles.row)}>
      {item.readAt === null ? <span aria-hidden {...stylex.props(styles.notificationDot)} /> : null}
      <span {...stylex.props(styles.notificationBody)}>
        <span {...stylex.props(styles.notificationMeta)}>
          <span {...stylex.props(styles.notificationActor)}>
            {item.actorName ?? copy.unknownActor}
          </span>
          <span {...stylex.props(styles.notificationKind)}>
            {copy.notificationKinds[item.kind]}
          </span>
          {item.issueKey === null ? null : (
            <span {...stylex.props(styles.key)}>{item.issueKey}</span>
          )}
        </span>
        <span {...stylex.props(styles.title)}>{item.issueTitle}</span>
        {item.preview === null ? null : (
          <span {...stylex.props(styles.notificationPreview)}>{item.preview}</span>
        )}
      </span>
      <span {...stylex.props(styles.ago)}>{formatAgo(item.createdAt, nowMs)}</span>
    </button>
  );
}

/** A team's running sprint: its name, the dates, a progress bar and the days left. */
export function SprintCard({
  sprint,
  copy,
  onOpen,
}: {
  sprint: HomeViewSprint;
  copy: Pick<HomeBlockCopy, "sprintProgress" | "sprintDaysLeft">;
  onOpen: () => void;
}) {
  const ratio = sprint.total === 0 ? 0 : Math.min(1, sprint.done / sprint.total);
  return (
    <div {...stylex.props(styles.sprintCard)}>
      <div {...stylex.props(styles.sprintHead)}>
        <button type="button" onClick={onOpen} {...stylex.props(styles.reset, styles.sprintLabel)}>
          {sprint.label}
        </button>
        <span {...stylex.props(styles.sprintTeam)}>{sprint.teamKey}</span>
        <span {...stylex.props(styles.sprintMeta)}>
          {formatSprintDates(sprint.startsOn, sprint.endsOn)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={sprint.label}
        aria-valuemin={0}
        aria-valuemax={sprint.total}
        aria-valuenow={sprint.done}
        {...stylex.props(styles.track)}
      >
        <div {...stylex.props(styles.fill)} style={{ width: `${Math.round(ratio * 100)}%` }} />
      </div>
      <div {...stylex.props(styles.sprintFoot)}>
        <span>{copy.sprintProgress(sprint.done, sprint.total)}</span>
        <span>{copy.sprintDaysLeft(sprint.daysLeft)}</span>
      </div>
    </div>
  );
}

/** The quick-note card: a way to jot something down without leaving Home. */
export function QuickNoteCard({
  title,
  body,
  action,
  onCreate,
}: {
  title: string;
  body: string;
  action: string;
  onCreate: () => void;
}) {
  return (
    <section aria-label={title} {...stylex.props(styles.quickNote)}>
      <h2 {...stylex.props(styles.quickNoteTitle)}>{title}</h2>
      <p {...stylex.props(styles.quickNoteBody)}>{body}</p>
      <Button variant="outline" size="sm" onClick={onCreate}>
        {action}
      </Button>
    </section>
  );
}
