import type { LocalRow } from "@rumik/domain/repositories";
import { issueKeyOf, type IssueLeaseView } from "@rumik/sync-react";
import type { LeaseChipProps } from "@rumik/web-ui";

import type { IssueLike, LabelRow, MemberRow, StatusRow } from "@/lib/issue-board";

const CATEGORIES: StatusRow["category"][] = [
  "backlog",
  "unstarted",
  "started",
  "review",
  "completed",
  "canceled",
];

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" ? value : fallback;

export function toStatusRow(row: LocalRow): StatusRow {
  const category = CATEGORIES.find((value) => value === row.data.category) ?? "backlog";
  return { id: row.id, name: str(row.data.name), category, position: num(row.data.position) };
}

export function toLabelRow(row: LocalRow): LabelRow {
  return { id: row.id, name: str(row.data.name), color: str(row.data.color) };
}

/** A `members` replica row has no `email` or `userId` (the feed strips them). */
export function toMemberRow(row: LocalRow): MemberRow {
  return { memberId: row.id, displayName: str(row.data.displayName), status: str(row.data.status) };
}

export function toProjectRow(row: LocalRow): { id: string; name: string } {
  return { id: row.id, name: str(row.data.name) };
}

/** An archived row is gone from every screen. */
export const isLive = (row: LocalRow): boolean => row.data.archivedAt === undefined;

/**
 * The slice of an issue row the screens read. `key` is `null` while the workspace row is missing
 * (the card shows `DRAFT` only when `unsynced`, so a missing prefix shows a key skeleton instead).
 */
export function toIssueLike(row: LocalRow, workspace: LocalRow | null | undefined): IssueLike {
  const { data } = row;
  const optional = <K extends string>(key: K, value: unknown, kind: "string" | "number") =>
    typeof value === kind ? { [key]: value } : {};
  return {
    id: row.id,
    key: issueKeyOf(row, workspace),
    unsynced: typeof data.number !== "number",
    teamId: str(data.teamId),
    title: str(data.title),
    statusId: str(data.statusId),
    priority: num(data.priority),
    labelIds: Array.isArray(data.labelIds) ? (data.labelIds as string[]) : [],
    ...optional("assigneeMemberId", data.assigneeMemberId, "string"),
    ...optional("projectId", data.projectId, "string"),
    ...optional("sprintId", data.sprintId, "string"),
    ...optional("specDocId", data.specDocId, "string"),
    ...optional("parentIssueId", data.parentIssueId, "string"),
    ...optional("estimate", data.estimate, "number"),
    ...optional("startDate", data.startDate, "string"),
    ...optional("dueDate", data.dueDate, "string"),
    ...optional("createdAt", data.createdAt, "number"),
    ...optional("updatedAt", data.updatedAt, "number"),
    rev: row.rev,
    sortKey: str(data.sortKey),
  } as IssueLike;
}

export { lastSortKey } from "@rumik/infra-sync";

/** The chip of a live lease. The web turns a re-validated run URL into a link (`runUrlMode`). */
export function leaseChipOf(lease: IssueLeaseView | undefined): LeaseChipProps | null {
  if (lease === undefined) return null;
  return {
    agentName: lease.agentName,
    expiresAt: lease.expiresAt,
    ...(lease.runUrl === undefined ? {} : { runUrl: lease.runUrl }),
    runUrlMode: "link",
  };
}
