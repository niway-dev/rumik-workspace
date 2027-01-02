import type { LocalRow } from "@rumik/domain/repositories";
import {
  isLive,
  issueKeyOf,
  toMemberRow,
  type IssueLeaseView,
  type IssueLike,
  type LabelRow,
  type MemberRow,
} from "@rumik/sync-react";
import type { LeaseChipProps, Priority, StatusCategory } from "@rumik/web-ui";

/** Pure joins from replica rows to what the issue screens draw. Nothing here reads a store. */

export type StatusView = { id: string; name: string; category: StatusCategory; position: number };

export type ItemView = {
  id: string;
  /** `null` while the workspace row is missing, and for a create the server has not numbered. */
  issueKey: string | null;
  /** A create the server has not accepted: no `number`, "Not synced yet" for a key, still openable by its id. */
  unsynced: boolean;
  teamId: string;
  title: string;
  statusId: string;
  statusName: string;
  statusCategory: StatusCategory;
  specReview: boolean;
  priority: Priority;
  labelIds: string[];
  labels: { name: string; color: string }[];
  assigneeMemberId: string | null;
  assigneeName: string | null;
  projectId: string | null;
  /** `null` without a project, and for one that is archived or not on this device. */
  projectName: string | null;
  /** When the row was created and last changed (ms); a row without them has neither. */
  createdAt?: number;
  updatedAt?: number;
  /** Civil dates `YYYY-MM-DD`, or `null` when unset. */
  startDate: string | null;
  dueDate: string | null;
  /** The doc that specifies this issue, or `null`. */
  specDocId: string | null;
  /** The other documents linked to the issue, in the order they were added. */
  docIds: string[];
  /** The sprint the issue is in, or `null` (backlog). */
  sprintId: string | null;
  /** The issue this one is a sub-issue of, or `null`. */
  parentIssueId: string | null;
  /** The issue's point estimate, or `null` when unset. */
  estimate: number | null;
  sortKey: string;
};

export type Lookups = {
  statusesById: Map<string, StatusView>;
  labelsById: Map<string, { name: string; color: string }>;
  membersById: Map<string, string>;
  projectsById: Map<string, string>;
  words?: ReplicaWords;
};

/** The words shown for a row the replica cannot join. */
export type ReplicaWords = { unknownStatus: string; formerMember: string };

const ENGLISH_WORDS: ReplicaWords = { unknownStatus: "Unknown", formerMember: "Former member" };

/** Started first: the work in flight is what the list is opened for. */
const CATEGORY_ORDER: StatusCategory[] = [
  "started",
  "review",
  "unstarted",
  "backlog",
  "completed",
  "canceled",
];

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" ? value : fallback;

/**
 * The teams the member can read now: those whose scope is warm, ordered by key. The sidebar lists
 * them and the tabs seed their first tab from the first, so both read this one answer.
 */
export function warmTeamsOf(
  teams: readonly LocalRow[] | undefined,
  warmScopes: readonly string[] | undefined,
): LocalRow[] {
  const warm = new Set(warmScopes ?? []);
  return (teams ?? [])
    .filter((team) => warm.has(`team:${team.id}`))
    .sort((a, b) => String(a.data.key ?? "").localeCompare(String(b.data.key ?? "")));
}

export { isLive };

export function toStatusView(row: LocalRow): StatusView {
  const category = CATEGORY_ORDER.find((value) => value === row.data.category) ?? "backlog";
  return { id: row.id, name: str(row.data.name), category, position: num(row.data.position) };
}

const UNKNOWN_STATUS: Omit<StatusView, "id" | "name"> = {
  category: "backlog",
  position: Number.MAX_SAFE_INTEGER,
};

const asPriority = (value: unknown): Priority =>
  value === 1 || value === 2 || value === 3 || value === 4 ? value : 0;

/** The maps `toItemView` joins on; build them once per render, not once per issue. */
export function lookups(rows: {
  statuses: LocalRow[];
  labels: LocalRow[];
  members: LocalRow[];
  projects?: LocalRow[];
  words?: ReplicaWords;
}): Lookups {
  return {
    words: rows.words ?? ENGLISH_WORDS,
    statusesById: new Map(rows.statuses.filter(isLive).map((row) => [row.id, toStatusView(row)])),
    labelsById: new Map(
      rows.labels
        .filter(isLive)
        .map((row) => [row.id, { name: str(row.data.name), color: str(row.data.color) }]),
    ),
    membersById: new Map(rows.members.map((row) => [row.id, str(row.data.displayName)])),
    projectsById: new Map(
      (rows.projects ?? []).filter(isLive).map((row) => [row.id, str(row.data.name)]),
    ),
  };
}

export function toItemView(
  row: LocalRow,
  workspace: LocalRow | null | undefined,
  ctx: Lookups,
): ItemView {
  const { data } = row;
  const statusId = str(data.statusId);
  const words = ctx.words ?? ENGLISH_WORDS;
  const status = ctx.statusesById.get(statusId) ?? {
    id: statusId,
    name: words.unknownStatus,
    ...UNKNOWN_STATUS,
  };
  const labelIds = Array.isArray(data.labelIds)
    ? data.labelIds.filter((id): id is string => typeof id === "string")
    : [];
  const assigneeMemberId = typeof data.assigneeMemberId === "string" ? data.assigneeMemberId : null;
  const projectId = typeof data.projectId === "string" ? data.projectId : null;
  const issueKey = issueKeyOf(row, workspace);
  return {
    id: row.id,
    issueKey,
    unsynced: typeof data.number !== "number" && issueKey === null,
    teamId: str(data.teamId),
    title: str(data.title),
    statusId,
    statusName: status.name,
    statusCategory: status.category,
    specReview: status.name === "Spec Review",
    priority: asPriority(data.priority),
    labelIds,
    labels: labelIds.flatMap((id) => {
      const label = ctx.labelsById.get(id);
      return label === undefined ? [] : [label];
    }),
    assigneeMemberId,
    assigneeName:
      assigneeMemberId === null
        ? null
        : (ctx.membersById.get(assigneeMemberId) ?? words.formerMember),
    projectId,
    projectName: projectId === null ? null : (ctx.projectsById.get(projectId) ?? null),
    ...(typeof data.createdAt === "number" ? { createdAt: data.createdAt } : {}),
    ...(typeof data.updatedAt === "number" ? { updatedAt: data.updatedAt } : {}),
    startDate: typeof data.startDate === "string" ? data.startDate : null,
    dueDate: typeof data.dueDate === "string" ? data.dueDate : null,
    specDocId: typeof data.specDocId === "string" ? data.specDocId : null,
    docIds: Array.isArray(data.docIds)
      ? data.docIds.filter((id): id is string => typeof id === "string")
      : [],
    sprintId: typeof data.sprintId === "string" ? data.sprintId : null,
    parentIssueId: typeof data.parentIssueId === "string" ? data.parentIssueId : null,
    estimate: typeof data.estimate === "number" ? data.estimate : null,
    sortKey: str(data.sortKey),
  };
}

// Draft creates carry no sort key: they tie on "" and keep the order the overlay gave them (the
// op `seq`), so two of them are not reordered by their random ids.
const bySortKey = (a: { sortKey: string; id: string }, b: { sortKey: string; id: string }) =>
  a.sortKey < b.sortKey
    ? -1
    : a.sortKey > b.sortKey
      ? 1
      : a.sortKey === ""
        ? 0
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0;

type Keyed = { id: string; statusId: string; sortKey: string };
export type Group<T> = { status: StatusView; items: T[] };

/** Statuses by category order, then position: the order the list and the status menu use. */
export function orderStatuses(statuses: StatusView[]): StatusView[] {
  return [...statuses].sort(
    (a, b) =>
      CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
      a.position - b.position,
  );
}

/** One group per status that has issues: by category order, then status position. */
export function groupForList<T extends Keyed>(items: T[], statuses: StatusView[]): Group<T>[] {
  return orderStatuses(statuses)
    .map((status) => ({
      status,
      items: items.filter((item) => item.statusId === status.id).sort(bySortKey),
    }))
    .filter((group) => group.items.length > 0);
}

/** One column per status by position, empty ones included. */
export function boardColumns<T extends Keyed>(items: T[], statuses: StatusView[]): Group<T>[] {
  return [...statuses]
    .sort((a, b) => a.position - b.position)
    .map((status) => ({
      status,
      items: items.filter((item) => item.statusId === status.id).sort(bySortKey),
    }));
}

/** Live issues whose status category is neither `completed` nor `canceled`. */
export function countOpen(issues: LocalRow[], statusesById: Map<string, StatusView>): number {
  return issues.filter((row) => {
    if (!isLive(row)) return false;
    const category = statusesById.get(str(row.data.statusId))?.category ?? "backlog";
    return category !== "completed" && category !== "canceled";
  }).length;
}

/** A live issue as the draft overlay reads it; `rev` is the row's, the `baseRev` of a drafted edit. */
export function toIssueLike(item: ItemView, rev: number): IssueLike {
  return {
    id: item.id,
    key: item.issueKey,
    unsynced: item.unsynced,
    teamId: item.teamId,
    title: item.title,
    statusId: item.statusId,
    priority: item.priority,
    labelIds: item.labelIds,
    ...(item.assigneeMemberId === null ? {} : { assigneeMemberId: item.assigneeMemberId }),
    ...(item.projectId === null ? {} : { projectId: item.projectId }),
    ...(item.startDate === null ? {} : { startDate: item.startDate }),
    ...(item.dueDate === null ? {} : { dueDate: item.dueDate }),
    ...(item.specDocId === null ? {} : { specDocId: item.specDocId }),
    ...(item.docIds.length === 0 ? {} : { docIds: item.docIds }),
    ...(item.sprintId === null ? {} : { sprintId: item.sprintId }),
    ...(item.parentIssueId === null ? {} : { parentIssueId: item.parentIssueId }),
    ...(item.estimate === null ? {} : { estimate: item.estimate }),
    ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }),
    ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
    rev,
    sortKey: item.sortKey,
  };
}

export function toLabelRows(rows: LocalRow[]): LabelRow[] {
  return rows
    .filter(isLive)
    .map((row) => ({ id: row.id, name: str(row.data.name), color: str(row.data.color) }));
}

export function toMemberRows(rows: LocalRow[]): MemberRow[] {
  return rows.map(toMemberRow);
}

/**
 * `item` with the member's drafted `update` ops laid over it (`patch` is their merge), so the peek
 * shows what the board shows. Only the fields a draft op can carry are read.
 */
export function withDraftedPatch(
  item: ItemView,
  patch: Record<string, unknown>,
  ctx: Lookups,
): ItemView {
  if (Object.keys(patch).length === 0) return item;
  const statusId = typeof patch.statusId === "string" ? patch.statusId : item.statusId;
  const status = ctx.statusesById.get(statusId);
  const labelIds = Array.isArray(patch.labelIds)
    ? patch.labelIds.filter((id): id is string => typeof id === "string")
    : item.labelIds;
  const assigneeMemberId =
    "assigneeMemberId" in patch
      ? typeof patch.assigneeMemberId === "string"
        ? patch.assigneeMemberId
        : null
      : item.assigneeMemberId;
  const projectId =
    "projectId" in patch
      ? typeof patch.projectId === "string"
        ? patch.projectId
        : null
      : item.projectId;
  const parentIssueId =
    "parentIssueId" in patch
      ? typeof patch.parentIssueId === "string"
        ? patch.parentIssueId
        : null
      : item.parentIssueId;
  const estimate =
    "estimate" in patch
      ? typeof patch.estimate === "number"
        ? patch.estimate
        : null
      : item.estimate;
  return {
    ...item,
    title: typeof patch.title === "string" ? patch.title : item.title,
    statusId,
    statusName: status?.name ?? item.statusName,
    statusCategory: status?.category ?? item.statusCategory,
    specReview: (status?.name ?? item.statusName) === "Spec Review",
    priority: "priority" in patch ? asPriority(patch.priority) : item.priority,
    labelIds,
    labels: labelIds.flatMap((id) => {
      const label = ctx.labelsById.get(id);
      return label === undefined ? [] : [label];
    }),
    assigneeMemberId,
    assigneeName:
      assigneeMemberId === null
        ? null
        : (ctx.membersById.get(assigneeMemberId) ?? (ctx.words ?? ENGLISH_WORDS).formerMember),
    projectId,
    projectName: projectId === null ? null : (ctx.projectsById.get(projectId) ?? null),
    startDate: "startDate" in patch ? dateOf(patch.startDate) : item.startDate,
    dueDate: "dueDate" in patch ? dateOf(patch.dueDate) : item.dueDate,
    specDocId:
      "specDocId" in patch
        ? typeof patch.specDocId === "string"
          ? patch.specDocId
          : null
        : item.specDocId,
    docIds:
      "docIds" in patch
        ? Array.isArray(patch.docIds)
          ? patch.docIds.filter((id): id is string => typeof id === "string")
          : []
        : item.docIds,
    sprintId:
      "sprintId" in patch
        ? typeof patch.sprintId === "string"
          ? patch.sprintId
          : null
        : item.sprintId,
    parentIssueId,
    estimate,
  };
}

/**
 * The lease chip's props for an issue held by an agent. The desktop never opens the run URL (the app
 * has no opener) and has no Release action: the URL is copyable text, and a release is a web action.
 */
export function leaseChipOf(lease: IssueLeaseView | undefined): LeaseChipProps | null {
  if (lease === undefined) return null;
  return {
    agentName: lease.agentName,
    expiresAt: lease.expiresAt,
    runUrl: lease.runUrl,
    runUrlMode: "text",
  };
}

/** A drafted date: the civil date, or `null` for a cleared one. */
const dateOf = (value: unknown): string | null => (typeof value === "string" ? value : null);
