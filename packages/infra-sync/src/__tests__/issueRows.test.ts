import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { buildCreateIssueRow, buildUpdateIssueRow, lastSortKey } from "../issue-rows";

const categories: Record<string, string> = {
  done: "completed",
  nope: "canceled",
  todo: "unstarted",
};
const ctx = {
  now: 1_000,
  memberId: "member-1",
  lastSortKey: null as string | null,
  defaultStatusId: "todo" as string | null,
  categoryOf: (statusId: string) => categories[statusId],
};

describe("buildCreateIssueRow", () => {
  it("builds the optimistic row the web shows before the server answers", () => {
    const row = buildCreateIssueRow({ issueId: "i1", teamId: "t1", title: "  Fix it  " }, ctx);
    expect(row).toMatchObject({ table: "issues", id: "i1", scopeKey: "team:t1", rev: 0 });
    // The logical row the server logs carries `rev` too: the screens read either.
    expect(row.data).toMatchObject({ rev: 0, scopeKey: "team:t1" });
    expect(row.data).toMatchObject({
      id: "i1",
      number: null,
      teamId: "t1",
      title: "Fix it",
      statusId: "todo",
      priority: 0,
      labelIds: [],
      createdBy: { kind: "member", id: "member-1" },
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    expect(typeof row.data.sortKey).toBe("string");
  });

  it("keeps the given optional fields and omits the rest", () => {
    const row = buildCreateIssueRow(
      {
        issueId: "i1",
        teamId: "t1",
        title: "A",
        statusId: "nope",
        priority: 3,
        labelIds: ["l1"],
        assigneeMemberId: "m2",
        estimate: 5,
      },
      ctx,
    );
    expect(row.data).toMatchObject({
      statusId: "nope",
      priority: 3,
      labelIds: ["l1"],
      assigneeMemberId: "m2",
      estimate: 5,
      canceledAt: 1_000,
    });
    expect(Object.keys(row.data)).not.toContain("projectId");
    expect(Object.keys(row.data)).not.toContain("sprintId");
    expect(Object.keys(row.data)).not.toContain("completedAt");
  });

  it("puts the new issue in the given sprint", () => {
    const row = buildCreateIssueRow(
      { issueId: "i1", teamId: "t1", title: "A", sprintId: "s1" },
      ctx,
    );
    expect(row.data).toMatchObject({ sprintId: "s1" });
  });

  it("puts a new issue after the last sort key of the team", () => {
    const first = buildCreateIssueRow({ issueId: "i1", teamId: "t1", title: "A" }, ctx);
    const second = buildCreateIssueRow(
      { issueId: "i2", teamId: "t1", title: "B" },
      { ...ctx, lastSortKey: first.data.sortKey as string },
    );
    expect((second.data.sortKey as string) > (first.data.sortKey as string)).toBe(true);
  });

  it("carries docIds when present and omits an empty list", () => {
    const row = buildCreateIssueRow(
      { issueId: "i1", teamId: "t1", title: "A", docIds: ["d1", "d2"] },
      ctx,
    );
    expect(row.data.docIds).toEqual(["d1", "d2"]);
    const empty = buildCreateIssueRow({ issueId: "i2", teamId: "t1", title: "B", docIds: [] }, ctx);
    expect(Object.keys(empty.data)).not.toContain("docIds");
  });

  it("sets completedAt for a completed status", () => {
    const row = buildCreateIssueRow(
      { issueId: "i1", teamId: "t1", title: "A", statusId: "done" },
      ctx,
    );
    expect(row.data.completedAt).toBe(1_000);
    expect(Object.keys(row.data)).not.toContain("canceledAt");
  });
});

const existing: LocalRow = {
  table: "issues",
  id: "i1",
  scopeKey: "team:t1",
  rev: 4,
  data: {
    id: "i1",
    number: 7,
    title: "Old",
    statusId: "todo",
    assigneeMemberId: "m2",
    createdAt: 1,
    updatedAt: 1,
  },
};

describe("buildUpdateIssueRow", () => {
  it("merges the patch, bumps updatedAt and keeps rev", () => {
    const row = buildUpdateIssueRow(existing, { title: "New" }, 2_000);
    expect(row.rev).toBe(4);
    expect(row.data).toMatchObject({ title: "New", number: 7, updatedAt: 2_000, createdAt: 1 });
  });

  it("stamps the member as the last actor and drops takenAt on an assignee change", () => {
    const taken = { ...existing, data: { ...existing.data, takenAt: 1_000 } };
    const renamed = buildUpdateIssueRow(taken, { title: "New" }, 2_000, undefined, "m1");
    expect(renamed.data).toMatchObject({ updatedBy: { kind: "member", id: "m1" }, takenAt: 1_000 });
    const released = buildUpdateIssueRow(taken, { assigneeMemberId: null }, 2_000, undefined, "m1");
    expect(Object.keys(released.data)).not.toContain("takenAt");
  });

  it("deletes the key of a null value and leaves the input untouched", () => {
    const row = buildUpdateIssueRow(existing, { assigneeMemberId: null }, 2_000);
    expect(Object.keys(row.data)).not.toContain("assigneeMemberId");
    expect(existing.data.assigneeMemberId).toBe("m2");
  });

  it("clears docIds with a null patch, like specDocId", () => {
    const withDocs: LocalRow = { ...existing, data: { ...existing.data, docIds: ["d1", "d2"] } };
    const replaced = buildUpdateIssueRow(withDocs, { docIds: ["d2", "d1"] }, 2_000);
    expect(replaced.data.docIds).toEqual(["d2", "d1"]);
    const cleared = buildUpdateIssueRow(withDocs, { docIds: null }, 2_000);
    expect(Object.keys(cleared.data)).not.toContain("docIds");
  });

  it("sets and clears the completion stamps from the new status category", () => {
    const done = buildUpdateIssueRow(existing, { statusId: "done" }, 2_000, ctx.categoryOf);
    expect(done.data.completedAt).toBe(2_000);
    const canceled = buildUpdateIssueRow(done, { statusId: "nope" }, 3_000, ctx.categoryOf);
    expect(canceled.data.canceledAt).toBe(3_000);
    expect(Object.keys(canceled.data)).not.toContain("completedAt");
    const reopened = buildUpdateIssueRow(canceled, { statusId: "todo" }, 4_000, ctx.categoryOf);
    expect(Object.keys(reopened.data)).not.toContain("canceledAt");
    expect(Object.keys(reopened.data)).not.toContain("completedAt");
  });

  it("keeps the first completion time when the status stays completed", () => {
    const done = buildUpdateIssueRow(existing, { statusId: "done" }, 2_000, ctx.categoryOf);
    const again = buildUpdateIssueRow(done, { statusId: "done" }, 3_000, ctx.categoryOf);
    expect(again.data.completedAt).toBe(2_000);
  });

  it("keeps the completion stamps for a status it does not know", () => {
    const done = buildUpdateIssueRow(existing, { statusId: "done" }, 2_000, ctx.categoryOf);
    const unknown = buildUpdateIssueRow(done, { statusId: "ghost" }, 3_000, ctx.categoryOf);
    expect(unknown.data.completedAt).toBe(2_000);
    expect(unknown.data.statusId).toBe("ghost");
  });

  it("ignores an undefined value and trims a title like the server does", () => {
    const row = buildUpdateIssueRow(existing, { title: "  Spaced  ", priority: undefined }, 2_000);
    expect(row.data.title).toBe("Spaced");
    expect(row.data.priority).toBe(existing.data.priority);
    expect(buildUpdateIssueRow(existing, { title: undefined }, 2_000).data.title).toBe(
      existing.data.title,
    );
  });

  it("marks an archive with archivedAt", () => {
    expect(buildUpdateIssueRow(existing, { archivedAt: 2_000 }, 2_000).data.archivedAt).toBe(2_000);
  });
});

describe("lastSortKey", () => {
  const row = (sortKey: string): LocalRow => ({
    table: "issues",
    id: sortKey,
    scopeKey: "team:t",
    rev: 1,
    data: { sortKey },
  });

  it("is null for no rows and the greatest key otherwise", () => {
    expect(lastSortKey([])).toBeNull();
    expect(lastSortKey([row("a1"), row("a3"), row("a2")])).toBe("a3");
  });
});
