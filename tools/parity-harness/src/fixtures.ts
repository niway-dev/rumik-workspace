// Sample data copied from the v5 mock (docs/design/v5/canvas/project/Main.dc.html, renderVals()).
// Keep the values in step with that file; the harness is a visual check, not a product fixture.
import type { Priority } from "@rumik/web-ui";
import type { StatusCategory } from "@rumik/web-ui";

export type Column = "Backlog" | "Todo" | "Spec Review" | "In Progress" | "In Review" | "Done";

export type SampleIssue = {
  id: string;
  col: Column;
  title: string;
  prio: Priority;
  project: "Core Sync" | "Kaipu" | "Desktop Shell";
  tag: "sync" | "auth" | "ux" | "video" | "editor" | "spec";
  who: "CS" | "MK" | "AL" | null;
  parent?: string;
  lease?: boolean;
  sub?: [number, number];
  draft?: "new" | "edit";
  est: string;
  desc: string;
};

export const PEOPLE: Record<string, string> = { CS: "Cris S.", MK: "Mika K.", AL: "Ana L." };
export const PROJECTS: Record<string, string> = {
  "Core Sync": "#6E93C4",
  Kaipu: "#C9A45C",
  "Desktop Shell": "#6FA888",
};
export const HUES: Record<string, string> = {
  sync: "#9A8BC4",
  auth: "#C98268",
  ux: "#6FA888",
  video: "#C9A45C",
  editor: "#6E93C4",
  spec: "#5EA8B0",
};

/** The v5 status names mapped to the shared StatusCategory glyph. */
export const STATUS_CATEGORY: Record<Column | "Todo" | "Done", StatusCategory> = {
  Backlog: "backlog",
  Todo: "unstarted",
  "Spec Review": "unstarted",
  "In Progress": "started",
  "In Review": "review",
  Done: "completed",
};

const SAMPLE_ISSUES: SampleIssue[] = [
  {
    col: "Backlog",
    id: "RMK-21",
    title: "Version-hinted wait when localRev < headRev",
    prio: 2,
    project: "Core Sync",
    tag: "sync",
    who: "CS",
    est: "2 pt",
    desc: "When the local revision is behind the head, hold the first paint for up to 150 ms so the editor opens on current content instead of flashing stale text.",
  },
  {
    col: "Backlog",
    id: "DRAFT",
    title: "Rotate device keys on workspace rejoin",
    prio: 1,
    project: "Core Sync",
    tag: "auth",
    who: "CS",
    draft: "new",
    est: "Not estimated",
    desc: "Device keys should rotate when a member rejoins a workspace, so a removed device cannot decrypt new revisions. This issue gets its RMK number when you publish.",
  },
  {
    col: "Backlog",
    id: "RMK-23",
    title: "Keyboard map for board navigation",
    prio: 3,
    project: "Desktop Shell",
    tag: "ux",
    who: "AL",
    est: "2 pt",
    desc: "One keyboard map for moving between columns and cards, opening the peek drawer and changing priority without the mouse.",
  },
  {
    col: "Backlog",
    id: "RMK-19",
    title: "Unsubscribe grace window: 30 s",
    prio: 3,
    project: "Core Sync",
    tag: "sync",
    who: "MK",
    draft: "edit",
    est: "1 pt",
    desc: "Keep a closed doc subscribed for a short grace window so switching back is instant. Your draft raises it from 15 s to 30 s.",
  },
  {
    col: "Backlog",
    id: "RMK-27",
    title: "Auto-zoom: lower the default sensitivity",
    prio: 4,
    project: "Kaipu",
    tag: "video",
    who: "MK",
    est: "1 pt",
    desc: "The default auto-zoom follows the cursor too eagerly. Lower the sensitivity and add a dead zone.",
  },
  {
    col: "Backlog",
    id: "RMK-25",
    title: "Frontmatter schema for spec properties",
    prio: 0,
    project: "Core Sync",
    tag: "editor",
    who: "CS",
    est: "3 pt",
    desc: "Define which frontmatter keys a spec may carry and how they map to issue properties.",
  },
  {
    col: "Spec Review",
    id: "RMK-30",
    parent: "Sync v2",
    title: "Conflict policy when baseRev < headRev",
    prio: 2,
    project: "Core Sync",
    tag: "spec",
    who: "CS",
    sub: [1, 3],
    est: "3 pt",
    desc: "Decide what happens when a draft was started on an older revision than the live head: keep mine, take live, or merge field by field.",
  },
  {
    col: "Spec Review",
    id: "RMK-31",
    title: "Export presets for vertical video",
    prio: 3,
    project: "Kaipu",
    tag: "spec",
    who: "MK",
    est: "2 pt",
    desc: "Presets for 9:16 exports: safe areas, caption position and bitrate.",
  },
  {
    col: "Spec Review",
    id: "RMK-28",
    title: "SQLite snapshot format for cold start",
    prio: 2,
    project: "Desktop Shell",
    tag: "spec",
    who: "AL",
    est: "5 pt",
    desc: "A snapshot format that lets the desktop app start cold without replaying the whole log.",
  },
  {
    col: "In Progress",
    id: "RMK-11",
    title: "Tiered sync: HOT, WARM and COLD subscriptions",
    prio: 1,
    project: "Core Sync",
    tag: "sync",
    who: null,
    lease: true,
    sub: [2, 4],
    est: "5 pt",
    desc: "Split workspace data into HOT, WARM and COLD tiers so a client stays usable offline without subscribing to everything. Only the open view is reactive; the rest is a compact index pulled by cursor.",
  },
  {
    col: "In Progress",
    id: "RMK-14",
    parent: "Editor",
    title: "Yjs provider scoped to open docs",
    prio: 2,
    project: "Core Sync",
    tag: "editor",
    who: "CS",
    sub: [1, 2],
    est: "3 pt",
    desc: "Attach the Yjs provider only while a doc is open and release it after the grace window.",
  },
  {
    col: "In Progress",
    id: "RMK-33",
    title: "Trim silence before export",
    prio: 3,
    project: "Kaipu",
    tag: "video",
    who: "MK",
    est: "2 pt",
    desc: "Detect leading and trailing silence and trim it before the export starts.",
  },
  {
    col: "In Progress",
    id: "RMK-35",
    title: "Delta pull cursor survives an app restart",
    prio: 2,
    project: "Core Sync",
    tag: "sync",
    who: "CS",
    est: "2 pt",
    desc: "Persist the last workspaceSeq cursor so a restarted client pulls only what changed while it was closed.",
  },
  {
    col: "In Review",
    id: "RMK-9",
    title: "Head revision pointer per document",
    prio: 2,
    project: "Core Sync",
    tag: "sync",
    who: "CS",
    est: "3 pt",
    desc: "Each document row carries a headRev pointer, so a client can tell whether its local copy is current without loading the body.",
  },
  {
    col: "In Review",
    id: "RMK-12",
    title: "Presence cursors in the spec editor",
    prio: 3,
    project: "Desktop Shell",
    tag: "editor",
    who: "AL",
    est: "3 pt",
    desc: "Show who else is in a spec and where, for people and for agents holding a lease.",
  },
  {
    col: "In Review",
    id: "RMK-16",
    title: "Changeset diff for issue fields",
    prio: 3,
    project: "Core Sync",
    tag: "spec",
    who: "CS",
    est: "2 pt",
    desc: "Field-level before and after for issue properties in the changeset drawer.",
  },
];

/** The peeked issue and its sub-issues (v5 mock: RMK-11, 2 of 4 done). Sub-issue keys are invented: the mock shows none. */
// The mock draws Todo (7) and Done (24) as counts only. These rows give the harness those counts, so the
// board and the list show the same number of cards as the design. Their titles are placeholders.
const TODO_ROWS: SampleIssue[] = Array.from({ length: 7 }, (_, n) => ({
  col: "Todo",
  id: `RMK-${60 + n}`,
  title: `Todo placeholder ${n + 1}`,
  prio: 3,
  project: "Core Sync",
  tag: "sync",
  who: null,
  est: "1 pt",
  desc: "Placeholder row for the parity harness.",
}));
const DONE_ROWS: SampleIssue[] = Array.from({ length: 24 }, (_, n) => ({
  col: "Done",
  id: `RMK-${80 + n}`,
  title: `Done placeholder ${n + 1}`,
  prio: 4,
  project: "Desktop Shell",
  tag: "ux",
  who: "CS",
  est: "1 pt",
  desc: "Placeholder row for the parity harness.",
}));

export const ISSUES: SampleIssue[] = [...SAMPLE_ISSUES, ...TODO_ROWS, ...DONE_ROWS];

export const PEEK_ID = "RMK-11";
export const PEEK_SUBS = [
  { id: "s1", key: "RMK-40", title: "HOT: reactive subscription per open view", done: true },
  { id: "s2", key: "RMK-41", title: "WARM: compact index, 80-150 B per item", done: true },
  { id: "s3", key: "RMK-42", title: "COLD: fetch on demand, 15 s grace", done: false },
  { id: "s4", key: "RMK-43", title: "Delta pull where workspaceSeq > lastSeq", done: false },
];
export const PEEK_ACTIVITY = [
  { id: "a1", actor: "Claude", text: "took the lease", time: "14m" },
  { id: "a2", actor: "Claude", text: "checked off 2 sub-issues", time: "9m" },
  { id: "a3", actor: "Cris S.", text: "linked the spec", time: "2h" },
];

export const TEAM = { id: "dev", key: "DV", name: "Dev" };
export const SAMPLE_PRIORITY_NAMES = ["No priority", "Urgent", "High", "Medium", "Low"] as const;
