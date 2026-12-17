import * as stylex from "@stylexjs/stylex";
import { Bot, FileText } from "lucide-react";
import type { ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Skeleton } from "../ui/skeleton";
import { Avatar } from "./avatar";
import { Keys } from "./command-menu";
import { IssueRow } from "./issue-row";
import type { Priority } from "./priority-icon";
import { StatusGlyph, type StatusCategory } from "./status-glyph";
import { TeamMark } from "./team-mark";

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

export type HomeViewTeam = { id: string; key: string; name: string; open: number };

/** The words the blocks and rows draw. Each app passes its own translation of every one. */
export type HomeBlockCopy = {
  /** The key of an issue or doc that has no number yet. */
  draftKey: string;
  untitledDoc: string;
  /** Where a doc lives, besides its team key. */
  docOrigin: { workspace: string; draft: string };
  openCount: (count: number) => string;
  leasedBy: (agentName: string) => string;
  /** "14m left" / "2h left". */
  leaseLeft: (minutes: number) => string;
  /** The title of a block while it loads. */
  loading: (title: string) => string;
};

/** "6m" / "3h" / "Dec 4": the age of a row. Passed in so the app owns how time reads. */
export type FormatAgo = (updatedAt: number, nowMs: number) => string;

const styles = stylex.create({
  block: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  blockHead: { alignItems: "center", display: "flex", gap: "8px", minHeight: "28px" },
  blockTitle: {
    color: v5.ink,
    fontSize: "15px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
    margin: 0,
  },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  aside: { marginInlineStart: "auto", fontSize: "12px" },
  panel: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    overflow: "hidden",
  },
  groupHead: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12px",
    fontWeight: 500,
    gap: "8px",
    minHeight: "30px",
    paddingInline: "12px",
  },
  groupCount: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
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
    fontSize: "13px",
    gap: "10px",
    minHeight: "38px",
    paddingBlock: 0,
    paddingInline: "12px",
    textAlign: "left",
    width: "100%",
  },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px", flexShrink: 0 },
  keyWide: { width: "50px" },
  title: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ago: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px", flexShrink: 0 },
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
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink3,
    display: "inline-flex",
    height: "32px",
    justifyContent: "center",
    width: "32px",
  },
  emptyText: { color: v5.ink2, fontSize: "13px", margin: 0 },
  agentChip: {
    alignItems: "center",
    backgroundColor: v5.agentBg,
    borderColor: v5.agent,
    borderRadius: "5px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.agent,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "11.5px",
    gap: "5px",
    height: "22px",
    maxWidth: "180px",
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  agentName: { overflow: "hidden", textOverflow: "ellipsis" },
  teamKey: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  open: { color: v5.ink3, fontSize: "12px", marginInlineStart: "auto" },
  skeletonRow: { height: "38px", marginBlock: "0" },
  skeletonLine: { height: "14px", width: "60%" },
  actionKey: { marginInlineStart: "2px" },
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

export function Panel({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.panel)}>{children}</div>;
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

/** A compact row: glyph, key, title, assignee initials and the age of the last change. */
export function RecentRow({
  issue,
  nowMs,
  formatAgo,
  draftKey,
  onOpen,
}: {
  issue: HomeViewIssue;
  nowMs: number;
  formatAgo: FormatAgo;
  draftKey: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} {...stylex.props(styles.row)}>
      <StatusGlyph
        category={issue.statusCategory}
        label={issue.statusName}
        specReview={issue.statusName === "Spec Review"}
      />
      <span {...stylex.props(styles.key)}>{issue.key ?? draftKey}</span>
      <span {...stylex.props(styles.title)}>{issue.title}</span>
      <Avatar name={issue.assigneeName} />
      <span {...stylex.props(styles.ago)}>{formatAgo(issue.updatedAt, nowMs)}</span>
    </button>
  );
}

/** A leased issue with the agent holding it, in the agent (cyan) colour. */
export function LeaseRow({
  issue,
  nowMs,
  copy,
  onOpen,
}: {
  issue: HomeViewIssue;
  nowMs: number;
  copy: Pick<HomeBlockCopy, "draftKey" | "leasedBy" | "leaseLeft">;
  onOpen: () => void;
}) {
  const lease = issue.lease;
  if (lease === null) return null;
  const minutes = Math.max(1, Math.ceil((lease.expiresAt - nowMs) / 60_000));
  return (
    <button type="button" onClick={onOpen} {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.key)}>{issue.key ?? copy.draftKey}</span>
      <span {...stylex.props(styles.title)}>{issue.title}</span>
      <span {...stylex.props(styles.agentChip)} title={copy.leasedBy(lease.agentName)}>
        <Bot size={12} aria-hidden />
        <span {...stylex.props(styles.agentName)}>{lease.agentName}</span>
        <span>{copy.leaseLeft(minutes)}</span>
      </span>
    </button>
  );
}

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
      <FileText size={14} aria-hidden color="currentColor" />
      <span {...stylex.props(styles.key)}>{doc.key}</span>
      <span {...stylex.props(styles.title)}>{doc.title === "" ? copy.untitledDoc : doc.title}</span>
      <span {...stylex.props(styles.teamKey)}>{origin}</span>
    </button>
  );
}

export function TeamRow({
  teamKey,
  name,
  openLabel,
  onOpen,
}: {
  teamKey: string;
  name: string;
  /** "3 open", already worded by the app. */
  openLabel: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} {...stylex.props(styles.row)}>
      <TeamMark teamKey={teamKey} open />
      <span {...stylex.props(styles.title)}>{name}</span>
      <span {...stylex.props(styles.open)}>{openLabel}</span>
    </button>
  );
}
