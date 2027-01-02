import { memberName } from "@rumik/sync-react";
import { priorityName, type Priority } from "@rumik/web-ui";
import { describeMove } from "./issue-move-activity";

export type DocRemoval = {
  title: string;
  reason: "unshared" | "archived" | "deleted" | "moved";
  teamName?: string;
};

type ActivityEntry = { kind: string; patch: unknown; docRemoval?: DocRemoval };

type ActivityLookup = {
  statuses: { id: string; name: string }[];
  members: { memberId: string; displayName: string; status: string }[];
  sprints: { id: string; label: string }[];
  issueTeamName?: string;
};

const VERB: Record<Exclude<DocRemoval["reason"], "unshared">, string> = {
  archived: "archived",
  deleted: "deleted",
  moved: "moved",
};

export function describeDocRemoval(removal: DocRemoval, issueTeamName?: string): string {
  const title = removal.title === "" ? null : `"${removal.title}"`;
  if (removal.reason === "unshared") {
    const source =
      removal.teamName !== undefined && removal.teamName !== "" ? removal.teamName : "A team";
    const target =
      issueTeamName !== undefined && issueTeamName !== "" ? issueTeamName : "the issue's team";
    return title === null
      ? `${source} stopped sharing a document with ${target}, so it was removed from this issue.`
      : `${source} stopped sharing ${title} with ${target}, so it was removed from this issue.`;
  }
  const verb = VERB[removal.reason];
  return title === null
    ? `A document was ${verb}, so it was removed from this issue.`
    : `${title} was ${verb}, so it was removed from this issue.`;
}

export function describeChange(entry: ActivityEntry, lookup: ActivityLookup): string {
  if (entry.docRemoval !== undefined) {
    return describeDocRemoval(entry.docRemoval, lookup.issueTeamName);
  }
  const { kind, patch } = entry;
  if (kind === "create") return "created the issue";
  if (kind === "archive") return "archived the issue";
  if (kind === "move") return describeMove(patch);
  if (typeof patch !== "object" || patch === null) return "changed the issue";
  const parts = Object.entries(patch as Record<string, unknown>).map(([field, value]) => {
    if (field === "statusId") {
      return `status to ${lookup.statuses.find((row) => row.id === value)?.name ?? "another status"}`;
    }
    if (field === "assigneeMemberId") {
      return value === null || value === undefined
        ? "assignee to none"
        : `assignee to ${memberName(lookup.members, String(value))}`;
    }
    if (field === "priority") return `priority to ${priorityName(Number(value) as Priority)}`;
    if (field === "projectId") return value === null ? "project to none" : "project";
    if (field === "sprintId") {
      return value === null || value === undefined
        ? "sprint to none"
        : `sprint to ${lookup.sprints.find((row) => row.id === value)?.label ?? "another sprint"}`;
    }
    if (field === "labelIds") return "labels";
    if (field === "docIds") return "documents";
    if (field === "specDocId") return "spec";
    return field;
  });
  return parts.length === 0 ? "changed the issue" : `changed ${parts.join(", ")}`;
}
