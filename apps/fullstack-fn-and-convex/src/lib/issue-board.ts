import { errorData, errorMessage } from "@/lib/convex-errors";

/** The slice of a `listStatuses` row the board reads. */
export type StatusRow = {
  id: string;
  name: string;
  category: "backlog" | "unstarted" | "started" | "review" | "completed" | "canceled";
  position: number;
};

/** The slice of an `IssueView` (from `listTeamIssues` and `getIssueByKey`) the board reads. */
export type IssueLike = {
  id: string;
  /** `null` for a create the server has not numbered yet (replica rows only). */
  key: string | null;
  /** A replica row with no `number`: it shows `DRAFT` and opens by its id. */
  unsynced?: boolean;
  teamId: string;
  title: string;
  statusId: string;
  priority: number;
  labelIds: string[];
  assigneeMemberId?: string;
  projectId?: string;
  estimate?: number;
  startDate?: string;
  dueDate?: string;
  rev: number;
  sortKey: string;
};

export type LabelRow = { id: string; name: string; color: string };
export type MemberRow = { memberId: string; displayName: string; status: string };

/** One op of an open changeset (`getChangeset().ops`). */
export type DraftOp = {
  seq: number;
  opType: string;
  targetKind: string;
  targetId: string;
  targetScopeKey: string;
  baseRev?: number;
  patch: unknown;
};

export type BoardInput = {
  teamId: string;
  /** `listTeams().defaultStatusId`: where a draft with no (or an unknown) status lands. */
  defaultStatusId: string | null;
  statuses: StatusRow[];
  issues: IssueLike[];
  labels: LabelRow[];
  members: MemberRow[];
  ops: DraftOp[];
};

export type Priority = 0 | 1 | 2 | 3 | 4;

/** What an `IssueCard` or `IssueRow` shows, joined on the client. */
export type BoardItem = {
  id: string;
  /** `null` for a draft create and for an unsynced create: neither has a number yet. */
  issueKey: string | null;
  /** A create the server has not accepted: `DRAFT` key, but the item opens by its id. */
  unsynced: boolean;
  title: string;
  statusId: string;
  statusName: string;
  statusCategory: StatusRow["category"];
  specReview: boolean;
  priority: Priority;
  labels: { name: string; color: string }[];
  assigneeName: string | null;
  draft: boolean;
  edited: boolean;
  /** A draft create has no peek until it is published. */
  clickable: boolean;
  sortKey: string;
};

export type BoardColumn = { status: StatusRow; items: BoardItem[] };

const SPEC_REVIEW = "Spec Review";

/** What `?peek=` carries for an item: its key, or its id while it has no number; `null` when it cannot open. */
export function openTokenOf(item: Pick<BoardItem, "id" | "issueKey" | "unsynced">): string | null {
  return item.issueKey ?? (item.unsynced ? item.id : null);
}

/** True when `selected` (the `peek` search value) names the item by key or, unsynced, by id. */
export function isSelected(
  item: Pick<BoardItem, "id" | "issueKey" | "unsynced">,
  selected: string | undefined,
): boolean {
  const token = openTokenOf(item);
  return token !== null && token === selected;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The patch of every op on `targetId`, merged in `seq` order: a later op's keys win. */
export function mergeOps(ops: DraftOp[], targetId: string): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const own = ops.filter((op) => op.targetId === targetId).sort((a, b) => a.seq - b.seq);
  for (const op of own) if (isRecord(op.patch)) Object.assign(merged, op.patch);
  return merged;
}

function asPriority(value: unknown): Priority {
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : 0;
}

export function memberName(
  members: MemberRow[],
  memberId: string | null | undefined,
): string | null {
  if (memberId === undefined || memberId === null) return null;
  const found = members.find((member) => member.memberId === memberId);
  return found === undefined ? "Former member" : found.displayName;
}

type Fields = {
  title: string;
  statusId: string;
  priority: unknown;
  labelIds: string[];
  assigneeMemberId: string | null;
};

function toItem(
  input: BoardInput,
  statusById: Map<string, StatusRow>,
  fallbackStatus: StatusRow,
  base: { id: string; issueKey: string | null; sortKey: string; unsynced: boolean },
  fields: Fields,
  flags: { draft: boolean; edited: boolean },
): BoardItem {
  const status = statusById.get(fields.statusId) ?? fallbackStatus;
  return {
    ...base,
    title: fields.title,
    statusId: status.id,
    statusName: status.name,
    statusCategory: status.category,
    specReview: status.name === SPEC_REVIEW,
    priority: asPriority(fields.priority),
    labels: fields.labelIds.flatMap((labelId) => {
      const label = input.labels.find((row) => row.id === labelId);
      return label === undefined ? [] : [{ name: label.name, color: label.color }];
    }),
    assigneeName: memberName(input.members, fields.assigneeMemberId),
    draft: flags.draft,
    edited: flags.edited,
    clickable: !flags.draft,
  };
}

const bySortKey = (a: { sortKey: string; id: string }, b: { sortKey: string; id: string }) =>
  a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * The team board: one column per status by `position` (empty ones included), draft creates above
 * the live cards, and each live issue with its drafted update ops laid over the row. Ops of
 * another team and updates of an issue that is not on this board are ignored.
 */
export function buildBoard(input: BoardInput): BoardColumn[] {
  const statuses = [...input.statuses].sort((a, b) => a.position - b.position);
  if (statuses.length === 0) return [];
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const fallback = (input.defaultStatusId && statusById.get(input.defaultStatusId)) || statuses[0]!;
  const scope = `team:${input.teamId}`;
  const ops = input.ops.filter((op) => op.targetKind === "issue" && op.targetScopeKey === scope);

  const drafts: BoardItem[] = [];
  const createdIds = new Set<string>();
  for (const op of [...ops].sort((a, b) => a.seq - b.seq)) {
    if (op.opType !== "create" || createdIds.has(op.targetId) || !isRecord(op.patch)) continue;
    createdIds.add(op.targetId);
    const patch = op.patch;
    const statusId = typeof patch.statusId === "string" ? patch.statusId : fallback.id;
    drafts.push(
      toItem(
        input,
        statusById,
        fallback,
        { id: op.targetId, issueKey: null, sortKey: "", unsynced: false },
        {
          title: typeof patch.title === "string" ? patch.title : "",
          statusId,
          priority: patch.priority,
          labelIds: Array.isArray(patch.labelIds) ? (patch.labelIds as string[]) : [],
          assigneeMemberId:
            typeof patch.assigneeMemberId === "string" ? patch.assigneeMemberId : null,
        },
        { draft: true, edited: false },
      ),
    );
  }

  const live = input.issues.map((issue) => {
    const touched = ops.some((op) => op.opType === "update" && op.targetId === issue.id);
    const patch = touched
      ? mergeOps(
          ops.filter((op) => op.opType === "update"),
          issue.id,
        )
      : {};
    const has = (key: string) => Object.keys(patch).includes(key);
    return toItem(
      input,
      statusById,
      fallback,
      {
        id: issue.id,
        issueKey: issue.key,
        sortKey: issue.sortKey,
        unsynced: issue.unsynced === true && issue.key === null,
      },
      {
        title: has("title") ? String(patch.title) : issue.title,
        statusId: has("statusId") ? String(patch.statusId) : issue.statusId,
        priority: has("priority") ? patch.priority : issue.priority,
        labelIds: has("labelIds") ? (patch.labelIds as string[]) : issue.labelIds,
        assigneeMemberId: has("assigneeMemberId")
          ? (patch.assigneeMemberId as string | null)
          : (issue.assigneeMemberId ?? null),
      },
      { draft: false, edited: touched },
    );
  });
  live.sort(bySortKey);

  return statuses.map((status) => ({
    status,
    items: [
      ...drafts.filter((item) => item.statusId === status.id),
      ...live.filter((item) => item.statusId === status.id),
    ],
  }));
}

/** `N changes (C new, U edited)` for the draft bar; C and U count the `create` and `update` ops. */
export function draftSummary(ops: DraftOp[]): {
  total: number;
  created: number;
  edited: number;
  text: string;
} {
  const created = ops.filter((op) => op.opType === "create").length;
  const edited = ops.filter((op) => op.opType === "update").length;
  const total = ops.length;
  return {
    total,
    created,
    edited,
    text: `${total} ${total === 1 ? "change" : "changes"} (${created} new, ${edited} edited)`,
  };
}

const PUBLISH_COPY: Record<string, string> = {
  stale: "This issue changed after you drafted the change.",
  unknownBase: "This issue changed after you drafted the change.",
  exists: "This issue already exists.",
  empty: "This draft has no changes.",
  discarded: "This draft was discarded.",
  published: "This draft was already published.",
};

/**
 * Toast text for a failed publish: a `CONFLICT` whose `reason` is listed uses its own copy
 * (the generic `CONFLICT` copy is about names), then `Change <opSeq>` when the error names one.
 */
export function publishErrorMessage(error: unknown): string {
  const data = errorData(error);
  const copy =
    data?.code === "CONFLICT" &&
    data.reason !== undefined &&
    Object.keys(PUBLISH_COPY).includes(data.reason)
      ? PUBLISH_COPY[data.reason]!
      : errorMessage(error);
  return data?.opSeq === undefined ? copy : `${copy} Change ${data.opSeq}`;
}
