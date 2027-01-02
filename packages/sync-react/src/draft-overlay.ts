/**
 * The private-draft overlay both apps share: a member's open changeset ops laid over the live
 * issue rows, as the board and list show them. Pure functions over plain rows; nothing here reads
 * a store or the network.
 */

import { projectAppearance, type ProjectAppearance } from "@rumik/domain/constants";
import type { LocalRow } from "@rumik/domain/repositories";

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
  /** A replica row with no `number`: it shows "Not synced yet" and opens by its id. */
  unsynced?: boolean;
  teamId: string;
  title: string;
  statusId: string;
  priority: number;
  labelIds: string[];
  assigneeMemberId?: string;
  projectId?: string;
  /** The sprint the issue is in (`sprints` logical id), if any. */
  sprintId?: string;
  /** The doc that specifies the issue (`docs` row id), if any. */
  specDocId?: string;
  /** Other documents linked to the issue (`docs` row ids), in the order added. */
  docIds?: string[];
  /** The issue this one is a sub-issue of (`issues` logical id), if any. */
  parentIssueId?: string;
  estimate?: number;
  startDate?: string;
  dueDate?: string;
  createdAt?: number;
  updatedAt?: number;
  rev: number;
  sortKey: string;
};

export type LabelRow = { id: string; name: string; color: string };
export type MemberRow = {
  memberId: string;
  displayName: string;
  username?: string | null;
  status: string;
};

export function toMemberRow(row: LocalRow): MemberRow {
  const { displayName, username, status } = row.data;
  return {
    memberId: row.id,
    displayName: typeof displayName === "string" ? displayName : "",
    ...(typeof username === "string" ? { username } : {}),
    status: typeof status === "string" ? status : "",
  };
}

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

/** The slice of a `projects` row the screens read. Without an icon or a color it has the default. */
export type ProjectRow = { id: string; name: string; icon?: string; color?: string };

export function toProjectRow(row: LocalRow): ProjectRow {
  const { name, icon, color } = row.data;
  return {
    id: row.id,
    name: typeof name === "string" ? name : row.id,
    ...(typeof icon === "string" ? { icon } : {}),
    ...(typeof color === "string" ? { color } : {}),
  };
}

export type BoardInput = {
  teamId: string;
  /** `listTeams().defaultStatusId`: where a draft with no (or an unknown) status lands. */
  defaultStatusId: string | null;
  statuses: StatusRow[];
  /**
   * The live issues on the board. A parent name and a sub-issue count are read from these rows
   * too: a parent that is not among them is unreadable, so its name is omitted.
   */
  issues: IssueLike[];
  labels: LabelRow[];
  members: MemberRow[];
  projects: ProjectRow[];
  ops: DraftOp[];
  /** The assignee name of a member who is gone, in the screen's language. Default English. */
  formerMember?: string;
};

export type Priority = 0 | 1 | 2 | 3 | 4;

/** What an `IssueCard` or `IssueRow` shows, joined on the client. */
export type BoardItem = {
  id: string;
  /** `null` for a draft create and for an unsynced create: neither has a number yet. */
  issueKey: string | null;
  /** A create the server has not accepted: "Not synced yet" for a key, but the item opens by its id. */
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
  /** What a view groups, orders and filters by; a draft create carries only what its op names. */
  labelIds: string[];
  assigneeMemberId: string | null;
  projectId: string | null;
  /** The project chip: its name, icon and color. `null` without a project, or one not readable here. */
  project: ({ name: string } & ProjectAppearance) | null;
  /** The parent issue's title, shown as `› Parent`. `null` without a parent, or one not readable here. */
  parentName: string | null;
  /** Done and total sub-issues (a sub-issue is done when its status is in the completed category). */
  subIssues: { done: number; total: number } | null;
  dueDate: string | null;
  /** What the calendar reads to keep a moved due date after the start date. */
  startDate: string | null;
  createdAt?: number;
  updatedAt?: number;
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

type OverlayLookups = {
  labelsById: ReadonlyMap<string, LabelRow>;
  membersById: ReadonlyMap<string, MemberRow>;
  formerMember: string;
};

function memberNameOf(
  { membersById, formerMember }: OverlayLookups,
  memberId: string | null | undefined,
): string | null {
  if (memberId === undefined || memberId === null) return null;
  const found = membersById.get(memberId);
  return found === undefined ? formerMember : found.displayName;
}

type Fields = {
  title: string;
  statusId: string;
  priority: unknown;
  labelIds: string[];
  assigneeMemberId: string | null;
  projectId?: string | null;
  dueDate?: string | null;
  startDate?: string | null;
  createdAt?: number;
  updatedAt?: number;
};

function toItem(
  lookups: OverlayLookups,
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
      const label = lookups.labelsById.get(labelId);
      return label === undefined ? [] : [{ name: label.name, color: label.color }];
    }),
    assigneeName: memberNameOf(lookups, fields.assigneeMemberId),
    labelIds: fields.labelIds,
    assigneeMemberId: fields.assigneeMemberId,
    projectId: fields.projectId ?? null,
    dueDate: fields.dueDate ?? null,
    startDate: fields.startDate ?? null,
    ...(fields.createdAt === undefined ? {} : { createdAt: fields.createdAt }),
    ...(fields.updatedAt === undefined ? {} : { updatedAt: fields.updatedAt }),
    project: null,
    parentName: null,
    subIssues: null,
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

  // One Map per joined table: first row wins, as `Array.prototype.find` did.
  const labelsById = new Map<string, LabelRow>();
  for (const label of input.labels) if (!labelsById.has(label.id)) labelsById.set(label.id, label);
  const membersById = new Map<string, MemberRow>();
  for (const member of input.members) {
    if (!membersById.has(member.memberId)) membersById.set(member.memberId, member);
  }
  const lookups: OverlayLookups = {
    labelsById,
    membersById,
    formerMember: input.formerMember ?? "Former member",
  };

  // Filter once, sort once: creates keep seq order, and each updated issue gets one merged patch.
  const relevant = input.ops.filter(
    (op) => op.targetKind === "issue" && op.targetScopeKey === scope,
  );
  relevant.sort((a, b) => a.seq - b.seq);
  const drafts: BoardItem[] = [];
  const draftParentIds = new Map<string, string>();
  const createdIds = new Set<string>();
  const touchedIds = new Set<string>();
  const updatePatches = new Map<string, Record<string, unknown>>();
  for (const op of relevant) {
    if (op.opType === "create") {
      if (createdIds.has(op.targetId) || !isRecord(op.patch)) continue;
      createdIds.add(op.targetId);
      const patch = op.patch;
      const statusId = typeof patch.statusId === "string" ? patch.statusId : fallback.id;
      const parentIssueId = typeof patch.parentIssueId === "string" ? patch.parentIssueId : null;
      if (parentIssueId !== null && parentIssueId !== op.targetId) {
        draftParentIds.set(op.targetId, parentIssueId);
      }
      drafts.push(
        toItem(
          lookups,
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
    } else if (op.opType === "update") {
      touchedIds.add(op.targetId);
      if (!isRecord(op.patch)) continue;
      const existing = updatePatches.get(op.targetId);
      if (existing === undefined) updatePatches.set(op.targetId, Object.assign({}, op.patch));
      else Object.assign(existing, op.patch);
    }
  }

  const overlay = input.issues.map((issue) => {
    const touched = touchedIds.has(issue.id);
    const patch = updatePatches.get(issue.id) ?? {};
    const has = (key: string) => Object.prototype.hasOwnProperty.call(patch, key);
    const item = toItem(
      lookups,
      statusById,
      fallback,
      {
        id: issue.id,
        issueKey: issue.key,
        // A drafted reorder carries a `sortKey`; without this the card would change column but keep its old slot.
        sortKey:
          has("sortKey") && typeof patch.sortKey === "string" ? patch.sortKey : issue.sortKey,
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
        projectId: has("projectId")
          ? (patch.projectId as string | null)
          : (issue.projectId ?? null),
        dueDate: has("dueDate") ? (patch.dueDate as string | null) : (issue.dueDate ?? null),
        startDate: has("startDate")
          ? (patch.startDate as string | null)
          : (issue.startDate ?? null),
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
      },
      { draft: false, edited: touched },
    );
    const parentIssueId = has("parentIssueId")
      ? (patch.parentIssueId as string | undefined)
      : issue.parentIssueId;
    return { item, parentIssueId: parentIssueId ?? null };
  });
  // The relations are read from the overlaid rows, so a drafted status or parent shows at once.
  const byId = new Map(overlay.map((entry) => [entry.item.id, entry.item]));
  const draftItems = drafts.map((item) => {
    const parentId = draftParentIds.get(item.id);
    const parent = parentId === undefined || parentId === item.id ? undefined : byId.get(parentId);
    return parent === undefined ? item : { ...item, parentName: parent.title };
  });
  const projectsById = new Map((input.projects ?? []).map((row) => [row.id, row]));
  const progress = new Map<string, { done: number; total: number }>();
  for (const { item, parentIssueId } of overlay) {
    if (parentIssueId === null || parentIssueId === item.id) continue;
    const count = progress.get(parentIssueId) ?? { done: 0, total: 0 };
    count.total += 1;
    if (item.statusCategory === "completed") count.done += 1;
    progress.set(parentIssueId, count);
  }
  const live = overlay.map(({ item, parentIssueId }) => {
    const project = item.projectId === null ? undefined : projectsById.get(item.projectId);
    const parent =
      parentIssueId === null || parentIssueId === item.id ? undefined : byId.get(parentIssueId);
    const subIssues = progress.get(item.id);
    return {
      ...item,
      project: project === undefined ? null : { name: project.name, ...projectAppearance(project) },
      parentName: parent === undefined ? null : parent.title,
      subIssues: subIssues ?? null,
    };
  });
  live.sort(bySortKey);

  return statuses.map((status) => ({
    status,
    items: [
      ...draftItems.filter((item) => item.statusId === status.id),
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

/** The parsed data of a failed publish (`errorData` of the caller's Convex error); `null` for any other error. */
export type PublishFailure = { code: string; reason?: string; opSeq?: number } | null;

/**
 * Text for a failed publish: a `CONFLICT` whose `reason` is listed uses its own copy (the generic
 * `CONFLICT` copy is about names), then `Change <opSeq>` when the error names one. `generic` is the
 * caller's copy for the error (`errorMessage`), kept out of this package so it does not depend on
 * Convex.
 */
export function publishFailureCopy(
  failure: PublishFailure,
  generic: string,
  words: { reasons: Record<string, string>; change(seq: number): string } = {
    reasons: PUBLISH_COPY,
    change: (seq) => `Change ${seq}`,
  },
): string {
  const copy =
    failure?.code === "CONFLICT" &&
    failure.reason !== undefined &&
    Object.keys(words.reasons).includes(failure.reason)
      ? words.reasons[failure.reason]!
      : generic;
  return failure?.opSeq === undefined ? copy : `${copy} ${words.change(failure.opSeq)}`;
}

/** A member's open changeset as the replica holds it. */
export type OpenChangeset = {
  changesetId: string;
  name: string;
  ops: DraftOp[];
};

/** The operation id a row of the replica still waits on: an optimistic row carries it. */
const pendingOperationOf = (row: LocalRow): string | null =>
  typeof row.data.pendingOperationId === "string" ? row.data.pendingOperationId : null;

/**
 * Which open changesets a reader considers. `app` is the issue draft: a changeset whose source is
 * not `file` and that holds no live doc op (`publishChangeset` refuses a doc op, so a draft that
 * holds one could never be published). `file` is the desktop mirror's per-document changeset: when
 * `docId` is given, only an open `file` changeset whose live ops all target that doc matches (an
 * old mixed changeset is never reused). Left out, every open changeset counts.
 */
export type OpenChangesetKind = "app" | "file";

/**
 * The member's open changeset with the greatest `updatedAt`, and its ops in `seq` order, from the
 * replica's `changesets` and `changesetOps` rows (the member's `user:` scope). A row whose queued
 * write was rejected (`rejected` holds the operation ids of the rejected list) is not part of the
 * draft: a draft whose `createChangeset` was rejected is gone, and a rejected op never shows as an
 * edit. `kind` keeps the issue draft and the mirror's per-doc file edits apart (`OpenChangesetKind`),
 * and `docId` scopes `file` lookup to changesets whose live ops all target that one document.
 * `null` when the member has no matching open changeset.
 */
export function openChangesetOf(
  changesets: readonly LocalRow[],
  ops: readonly LocalRow[],
  rejected: ReadonlySet<string> = new Set(),
  kind?: OpenChangesetKind,
  docId?: string,
): OpenChangeset | null {
  const alive = (row: LocalRow) => {
    const waiting = pendingOperationOf(row);
    return waiting === null || !rejected.has(waiting);
  };
  const updatedAt = (row: LocalRow) =>
    typeof row.data.updatedAt === "number" ? row.data.updatedAt : 0;
  const matches = (row: LocalRow): boolean => {
    if (kind === undefined) return true;
    const isFile = row.data.source === "file";
    if (kind === "file") {
      if (!isFile) return false;
      if (docId === undefined) return true;
      const rowOps = ops.filter((op) => op.data.changesetId === row.id && alive(op));
      return (
        rowOps.length > 0 &&
        rowOps.every((op) => op.data.targetKind === "doc" && op.data.targetId === docId)
      );
    }
    return (
      !isFile &&
      !ops.some((op) => op.data.changesetId === row.id && alive(op) && op.data.targetKind === "doc")
    );
  };
  let newest: LocalRow | null = null;
  for (const row of changesets) {
    if (row.data.status !== "open" || row.data.archivedAt !== undefined || !alive(row)) continue;
    if (!matches(row)) continue;
    if (newest === null || updatedAt(row) > updatedAt(newest)) newest = row;
  }
  if (newest === null) return null;
  const own = ops
    .filter((op) => op.data.changesetId === newest.id && alive(op))
    .sort((a, b) => Number(a.data.seq ?? 0) - Number(b.data.seq ?? 0));
  return {
    changesetId: newest.id,
    name: typeof newest.data.name === "string" ? newest.data.name : "",
    ops: own.map((op) => ({
      seq: Number(op.data.seq ?? 0),
      opType: String(op.data.opType ?? ""),
      targetKind: String(op.data.targetKind ?? ""),
      targetId: String(op.data.targetId ?? ""),
      targetScopeKey: String(op.data.targetScopeKey ?? ""),
      ...(typeof op.data.baseRev === "number" ? { baseRev: op.data.baseRev } : {}),
      patch: op.data.patch,
    })),
  };
}
