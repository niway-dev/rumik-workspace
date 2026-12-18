// Turns the v5 sample rows into board items with the same builder both apps use (`buildBoard` in
// @rumik/sync-react), so the project chip, the `› Parent` line and the sub-issue count come from the
// shared joins rather than from hand-written fields.
import { buildBoard, type BoardInput, type DraftOp, type IssueLike } from "@rumik/sync-react";
import type { BoardCardItem, BoardColumnData, StatusCategory } from "@rumik/web-ui";
import { HUES, ISSUES, PEOPLE, PROJECTS, STATUS_CATEGORY, type SampleIssue } from "./fixtures";

const TEAM_ID = "dev";
const LEASE_EXPIRES = Date.now() + 14 * 60_000;

/** Column order and the glyph category of each status, as in the v5 board. */
export const STATUSES: { id: string; name: string; category: StatusCategory }[] = [
  { id: "backlog", name: "Backlog", category: STATUS_CATEGORY.Backlog },
  { id: "todo", name: "Todo", category: STATUS_CATEGORY.Todo },
  { id: "spec-review", name: "Spec Review", category: STATUS_CATEGORY["Spec Review"] },
  { id: "in-progress", name: "In Progress", category: STATUS_CATEGORY["In Progress"] },
  { id: "in-review", name: "In Review", category: STATUS_CATEGORY["In Review"] },
  { id: "done", name: "Done", category: STATUS_CATEGORY.Done },
];

const statusIdOf = (name: SampleIssue["col"]) => STATUSES.find((s) => s.name === name)!.id;
const pad = (index: number) => `a${index.toString().padStart(3, "0")}`;

// Parents that are not on the board (the v5 mock shows only their names) and the sub-issues that
// give the cards their `done/total` count. The builder reads both from the issue list; the board
// then drops them, so only the sample cards show.
const hiddenIssues: IssueLike[] = [];
const issues: IssueLike[] = [];
const parentIds = new Map<string, string>();

const parentIdOf = (title: string): string => {
  const known = parentIds.get(title);
  if (known !== undefined) return known;
  const id = `epic:${title}`;
  parentIds.set(title, id);
  hiddenIssues.push({
    id,
    key: null,
    teamId: TEAM_ID,
    title,
    statusId: "in-progress",
    priority: 0,
    labelIds: [],
    rev: 1,
    sortKey: "z",
  });
  return id;
};

ISSUES.filter((issue) => issue.id !== "DRAFT").forEach((issue, index) => {
  const id = issue.id;
  issues.push({
    id,
    key: id,
    teamId: TEAM_ID,
    title: issue.title,
    statusId: statusIdOf(issue.col),
    priority: issue.prio,
    labelIds: issue.tag ? [issue.tag] : [],
    ...(issue.who === null ? {} : { assigneeMemberId: issue.who }),
    projectId: issue.project,
    ...(issue.parent === undefined ? {} : { parentIssueId: parentIdOf(issue.parent) }),
    rev: 1,
    sortKey: pad(index),
  });
  if (issue.sub !== undefined) {
    const [done, total] = issue.sub;
    for (let n = 0; n < total; n += 1) {
      hiddenIssues.push({
        id: `${id}#${n + 1}`,
        key: null,
        teamId: TEAM_ID,
        title: `Sub-issue ${n + 1}`,
        statusId: n < done ? "done" : "todo",
        priority: 3,
        labelIds: [],
        parentIssueId: id,
        rev: 1,
        sortKey: "z",
      });
    }
  }
});

// The mock's draft: one create (the new card, `DRAFT`) and one edit of RMK-19, as the apps overlay them.
const ops: DraftOp[] = [
  {
    seq: 1,
    opType: "create",
    targetKind: "issue",
    targetId: "draft-rotate-device-keys",
    targetScopeKey: `team:${TEAM_ID}`,
    patch: {
      title: "Rotate device keys on workspace rejoin",
      statusId: "backlog",
      priority: 1,
      labelIds: ["auth"],
      assigneeMemberId: "CS",
    },
  },
  {
    seq: 2,
    opType: "update",
    targetKind: "issue",
    targetId: "RMK-19",
    targetScopeKey: `team:${TEAM_ID}`,
    patch: { title: "Unsubscribe grace window: 30 s" },
  },
];

const input: BoardInput = {
  teamId: TEAM_ID,
  defaultStatusId: "backlog",
  statuses: STATUSES.map((status, position) => ({ ...status, position })),
  issues: [...issues, ...hiddenIssues],
  labels: Object.keys(HUES).map((name) => ({ id: name, name, color: HUES[name]! })),
  members: Object.entries(PEOPLE).map(([memberId, displayName]) => ({
    memberId,
    displayName,
    status: "active",
  })),
  projects: Object.keys(PROJECTS).map((name) => ({ id: name, name })),
  ops,
};

const hidden = new Set(hiddenIssues.map((issue) => issue.id));
const LEASED = new Set(ISSUES.filter((issue) => issue.lease).map((issue) => issue.id));

/** The board columns as the apps hand them to `IssueBoard`: hidden rows dropped, leases attached. */
export const BOARD_COLUMNS: BoardColumnData[] = buildBoard(input).map(({ status, items }) => ({
  status: { id: status.id, name: status.name, category: status.category },
  items: items
    .filter((item) => !hidden.has(item.id))
    .map<BoardCardItem>((item) => ({
      ...item,
      lease: LEASED.has(item.id)
        ? { agentName: "Claude", expiresAt: LEASE_EXPIRES, runUrlMode: "text" }
        : null,
      queued: false,
    })),
}));

/** Every visible card, for the list screen. */
export const BOARD_ITEMS: BoardCardItem[] = BOARD_COLUMNS.flatMap((column) => column.items);
