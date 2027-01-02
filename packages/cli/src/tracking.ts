import type {
  CommentView,
  IssueActivityEntry,
  IssueDetail,
  IssueView,
  LinkedDoc,
  RumikClient,
} from "@rumik/agent-sdk";
import { diffLines, type Hunk } from "./diff";
import { stableStringify } from "./json";
import { priorityName } from "./format";
import type { NameBook } from "./names";
import {
  commentStamp,
  trackedFields,
  type Baseline,
  type CommentStamp,
  type Fields,
  type Snapshot,
  type TrackedField,
} from "./session";

/** `issues.get` plus the description as Markdown, the shape every issue read in the CLI uses. */
export type IssueRead = IssueDetail & { descriptionMarkdown: string | null };

export function baselineOf(read: IssueRead, comments: CommentView[], now: number): Baseline {
  return {
    rev: read.issue.rev,
    bodyRev: read.description?.bodyRev ?? 0,
    fields: trackedFields(read.issue),
    descriptionMd: read.descriptionMarkdown,
    comments: comments.map(commentStamp),
    at: now,
  };
}

export type SnapshotInput = {
  read: IssueRead;
  comments: CommentView[];
  workspaceId: string;
  url: string;
  agentId: string | null;
  now: number;
  branchName: string | null;
  leaseToken?: string | undefined;
  lease?: { expiresAt: number; runUrl?: string | undefined } | undefined;
};

/** A fresh snapshot: the start members and the baseline begin equal. */
export function newSnapshot(input: SnapshotInput): Snapshot {
  const baseline = baselineOf(input.read, input.comments, input.now);
  const lease =
    input.lease === undefined
      ? undefined
      : {
          expiresAt: input.lease.expiresAt,
          ...(input.lease.runUrl === undefined ? {} : { runUrl: input.lease.runUrl }),
        };
  return {
    version: 1,
    key: input.read.issue.key,
    workspaceId: input.workspaceId,
    url: input.url,
    issueId: input.read.issue.id,
    agentId: input.agentId,
    startedAt: input.now,
    startRev: baseline.rev,
    startBodyRev: baseline.bodyRev,
    startFields: baseline.fields,
    startDescriptionMd: baseline.descriptionMd,
    lastCommentId: baseline.comments[baseline.comments.length - 1]?.id ?? null,
    branchName: input.branchName,
    ...(input.leaseToken === undefined ? {} : { leaseToken: input.leaseToken }),
    ...(lease === undefined ? {} : { lease }),
    synced: baseline,
  };
}

export type FieldChange = {
  field: TrackedField;
  before: unknown;
  after: unknown;
  /** Who made the latest change to this field, when the activity says. */
  by?: { kind: string; name: string };
  at?: number;
  rev?: number;
};

export type CommentChange = {
  id: string;
  author: { kind: string; id: string };
  /** Written by the agent holding this session. */
  own: boolean;
  createdAt: number;
  editedAt?: number;
  body: string;
};

export type IssueDiff = {
  key: string;
  changed: boolean;
  rev: { from: number; to: number };
  bodyRev: { from: number; to: number };
  fields: FieldChange[];
  description: { changed: boolean; hunks: Hunk[] };
  comments: { added: CommentChange[]; edited: CommentChange[]; deleted: string[] };
  activity: { entries: IssueActivityEntry[]; truncated: boolean };
  lease: { expiresAt: number; expired: boolean } | null;
};

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

export type CurrentIssue = {
  read: IssueRead;
  comments: CommentView[];
  activity: { activity: IssueActivityEntry[]; truncated: boolean };
};

/** Reads the three things a diff needs. The activity is asked for after the snapshot's baseline revision. */
export async function fetchCurrent(
  client: RumikClient,
  snapshot: Snapshot,
  options: { activityLimit?: number } = {},
): Promise<CurrentIssue> {
  const read = await client.issues.get(snapshot.key);
  const [{ comments }, activity] = await Promise.all([
    client.comments.list(snapshot.key),
    client.issues.activity(snapshot.key, {
      sinceRev: snapshot.synced.activityFrom ?? snapshot.synced.rev,
      limit: options.activityLimit ?? 200,
    }),
  ]);
  return { read, comments, activity };
}

export function diffAgainstBaseline(
  snapshot: Snapshot,
  current: CurrentIssue,
  now: number,
): IssueDiff {
  const base = snapshot.synced;
  const issue: IssueView = current.read.issue;
  const nowFields = trackedFields(issue);
  // The CLI's own writes are in the activity too (the cursor stays behind them); they are not news.
  const entries = current.activity.activity.filter(
    (entry) =>
      !(
        snapshot.agentId !== null &&
        entry.actor.kind === "agent" &&
        entry.actor.id === snapshot.agentId
      ),
  );

  const fields: FieldChange[] = [];
  for (const name of Object.keys(nowFields) as TrackedField[]) {
    // A snapshot written before `docIds` was tracked has no entry: it had no linked documents.
    const before = name === "docIds" ? (base.fields.docIds ?? []) : base.fields[name];
    if (same(before, nowFields[name])) continue;
    const change: FieldChange = { field: name, before, after: nowFields[name] };
    const entry = entries.find((candidate) => name in candidate.patch);
    if (entry !== undefined) {
      change.by = { kind: entry.actor.kind, name: entry.actor.name };
      change.at = entry.createdAt;
      change.rev = entry.rev;
    }
    fields.push(change);
  }

  const before = base.descriptionMd ?? "";
  const after = current.read.descriptionMarkdown ?? "";
  const hunks = before === after ? [] : diffLines(before, after);

  const known = new Map<string, CommentStamp>(base.comments.map((stamp) => [stamp.id, stamp]));
  const present = new Set(current.comments.map((comment) => comment.id));
  const added: CommentChange[] = [];
  const edited: CommentChange[] = [];
  for (const comment of current.comments) {
    if (comment.deletedAt !== undefined) continue;
    const stamp = known.get(comment.id);
    const row: CommentChange = {
      id: comment.id,
      author: { kind: comment.author.kind, id: comment.author.id },
      own:
        snapshot.agentId !== null &&
        comment.author.kind === "agent" &&
        comment.author.id === snapshot.agentId,
      createdAt: comment.createdAt,
      ...(comment.editedAt === undefined ? {} : { editedAt: comment.editedAt }),
      body: comment.body,
    };
    if (stamp === undefined) added.push(row);
    else if ((comment.editedAt ?? null) !== stamp.editedAt) edited.push(row);
  }
  const deleted = base.comments
    .filter((stamp) => stamp.deletedAt === null && !present.has(stamp.id))
    .map((stamp) => stamp.id);
  for (const comment of current.comments) {
    const stamp = known.get(comment.id);
    if (comment.deletedAt !== undefined && stamp !== undefined && stamp.deletedAt === null) {
      deleted.push(comment.id);
    }
  }

  const lease =
    snapshot.lease === undefined
      ? null
      : { expiresAt: snapshot.lease.expiresAt, expired: snapshot.lease.expiresAt <= now };

  const visibleComments = [...added, ...edited].filter((row) => !row.own);
  const changed =
    fields.length > 0 ||
    hunks.length > 0 ||
    visibleComments.length > 0 ||
    deleted.length > 0 ||
    entries.length > 0;

  return {
    key: snapshot.key,
    changed,
    rev: { from: base.rev, to: issue.rev },
    bodyRev: { from: base.bodyRev, to: current.read.description?.bodyRev ?? 0 },
    fields,
    description: { changed: hunks.length > 0, hunks },
    comments: { added, edited, deleted },
    activity: { entries, truncated: current.activity.truncated },
    lease,
  };
}

/** Document id to `DOC-n`, from what `issues.get` returned; an id it does not name stays an id. */
export function docKeysOf(docs: readonly LinkedDoc[] | undefined): Map<string, string> {
  return new Map((docs ?? []).map((doc) => [doc.id, doc.key]));
}

/** The value of a field the way a person reads it: names and keys instead of ids. */
export function describeValue(
  field: TrackedField,
  value: unknown,
  names: NameBook,
  docKeys: ReadonlyMap<string, string> = new Map(),
): string {
  if (value === null || value === undefined) return "none";
  switch (field) {
    case "statusId":
      return names.status(String(value));
    case "projectId":
      return names.project(String(value));
    case "labelIds":
      return (value as string[]).length === 0
        ? "none"
        : (value as string[]).map((id) => names.label(id)).join(", ");
    case "specDocId":
      return docKeys.get(String(value)) ?? String(value);
    case "docIds":
      return (value as string[]).length === 0
        ? "none"
        : (value as string[]).map((id) => docKeys.get(id) ?? id).join(", ");
    case "archivedAt":
      return "archived";
    case "priority":
      return priorityName(Number(value));
    default:
      return String(value);
  }
}

export const FIELD_TITLES: Record<TrackedField, string> = {
  title: "title",
  statusId: "status",
  priority: "priority",
  labelIds: "labels",
  assigneeMemberId: "assignee",
  projectId: "project",
  parentIssueId: "parent",
  specDocId: "spec doc",
  docIds: "linked docs",
  estimate: "estimate",
  startDate: "start date",
  dueDate: "due date",
  archivedAt: "archived",
};

/** A change of this CLI's own write, folded into the baseline so the next diff does not show it. */
export function rebaseAfterWrite(
  snapshot: Snapshot,
  write: {
    rev: number;
    bodyRev?: number | undefined;
    descriptionMd?: string | undefined;
    patched: TrackedField[];
    issue: IssueView;
    now: number;
  },
): Snapshot {
  const synced: Baseline = {
    ...snapshot.synced,
    activityFrom: snapshot.synced.activityFrom ?? snapshot.synced.rev,
    rev: write.rev,
    at: write.now,
  };
  const fresh: Fields = trackedFields(write.issue);
  const fields = { ...synced.fields };
  for (const name of write.patched) fields[name] = fresh[name];
  // A spec leaves the linked list on the server; drop only that id, so others' changes still show.
  if (write.patched.includes("specDocId") && !write.patched.includes("docIds")) {
    const linked = (fields.docIds ?? []) as string[];
    fields.docIds = linked.filter((id) => id !== fresh.specDocId);
  }
  synced.fields = fields;
  if (write.descriptionMd !== undefined) {
    synced.descriptionMd = write.descriptionMd;
    if (write.bodyRev !== undefined) synced.bodyRev = write.bodyRev;
  }
  return { ...snapshot, synced };
}
