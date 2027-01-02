import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import {
  boardColumns,
  countOpen,
  groupForList,
  lookups,
  toIssueLike,
  toItemView,
  toStatusView,
  withDraftedPatch,
  type StatusView,
} from "../replica-view";

const row = (table: string, id: string, scopeKey: string, data: Record<string, unknown>) =>
  ({ table, id, scopeKey, rev: 1, data: { id, ...data } }) satisfies LocalRow;

const status = (id: string, category: string, position: number, name = id) =>
  toStatusView(row("statuses", id, "team:t1", { name, category, position }));

const STATUSES: StatusView[] = [
  status("done", "completed", 4, "Done"),
  status("todo", "unstarted", 2, "Todo"),
  status("backlog", "backlog", 1, "Backlog"),
  status("doing", "started", 3, "In Progress"),
  status("review", "review", 5, "In Review"),
  status("nope", "canceled", 6, "Canceled"),
];

describe("toStatusView", () => {
  it("reads name, category and position, and falls back to backlog for an unknown category", () => {
    expect(status("a", "started", 3, "Doing")).toEqual({
      id: "a",
      name: "Doing",
      category: "started",
      position: 3,
    });
    expect(status("b", "weird", 1).category).toBe("backlog");
  });
});

describe("toItemView", () => {
  const workspace = row("workspaces", "w", "ws", { issuePrefix: "RUM" });
  const ctx = lookups({
    statuses: [
      row("statuses", "s1", "team:t1", { name: "Spec Review", category: "unstarted", position: 1 }),
    ],
    labels: [row("labels", "l1", "ws", { name: "Bug", color: "#f00" })],
    members: [row("members", "m1", "ws", { displayName: "Ada Lovelace" })],
    projects: [row("projects", "p1", "ws", { name: "Launch" })],
  });
  const issue = (data: Record<string, unknown>) =>
    row("issues", "i1", "team:t1", {
      teamId: "t1",
      title: "Fix login",
      statusId: "s1",
      priority: 2,
      labelIds: ["l1", "gone"],
      assigneeMemberId: "m1",
      sortKey: "a0",
      number: 7,
      ...data,
    });

  it("joins the status, labels, assignee and key from the replica rows", () => {
    expect(toItemView(issue({}), workspace, ctx)).toMatchObject({
      id: "i1",
      issueKey: "RUM-7",
      unsynced: false,
      title: "Fix login",
      statusName: "Spec Review",
      statusCategory: "unstarted",
      specReview: true,
      priority: 2,
      labels: [{ name: "Bug", color: "#f00" }],
      assigneeName: "Ada Lovelace",
      teamId: "t1",
    });
  });

  it("joins the project, and shows none for an issue without one or with an unknown one", () => {
    expect(toItemView(issue({ projectId: "p1" }), workspace, ctx)).toMatchObject({
      projectId: "p1",
      projectName: "Launch",
    });
    expect(toItemView(issue({}), workspace, ctx)).toMatchObject({
      projectId: null,
      projectName: null,
    });
    expect(toItemView(issue({ projectId: "gone" }), workspace, ctx)).toMatchObject({
      projectId: "gone",
      projectName: null,
    });
  });

  it("marks a row without a number as unsynced with no key", () => {
    expect(toItemView(issue({ number: undefined }), workspace, ctx)).toMatchObject({
      issueKey: null,
      unsynced: true,
    });
  });

  it("has no key but is not unsynced while the workspace row has not arrived", () => {
    expect(toItemView(issue({}), undefined, ctx)).toMatchObject({
      issueKey: null,
      unsynced: false,
    });
  });

  it("shows no assignee for an unassigned issue and 'Former member' for an unknown one", () => {
    expect(
      toItemView(issue({ assigneeMemberId: undefined }), workspace, ctx).assigneeName,
    ).toBeNull();
    expect(toItemView(issue({ assigneeMemberId: "zz" }), workspace, ctx).assigneeName).toBe(
      "Former member",
    );
  });

  it("falls back to no priority for a value outside 0 to 4 and to an unknown backlog status", () => {
    const view = toItemView(issue({ priority: 9, statusId: "zz" }), workspace, ctx);
    expect(view.priority).toBe(0);
    expect(view).toMatchObject({ statusName: "Unknown", statusCategory: "backlog" });
  });

  it("carries parentIssueId and estimate, null when the row does not set them", () => {
    expect(toItemView(issue({ parentIssueId: "i0", estimate: 5 }), workspace, ctx)).toMatchObject({
      parentIssueId: "i0",
      estimate: 5,
    });
    expect(toItemView(issue({}), workspace, ctx)).toMatchObject({
      parentIssueId: null,
      estimate: null,
    });
  });
});

describe("withDraftedPatch", () => {
  const ctx = lookups({
    statuses: [
      row("statuses", "s1", "team:t1", { name: "Todo", category: "unstarted", position: 1 }),
    ],
    labels: [
      row("labels", "l1", "ws", { name: "Bug", color: "#f00" }),
      row("labels", "l2", "ws", { name: "Docs", color: "#00f" }),
    ],
    members: [
      row("members", "m1", "ws", { displayName: "Ada Lovelace" }),
      row("members", "m2", "ws", { displayName: "Grace Hopper" }),
    ],
    projects: [row("projects", "p1", "ws", { name: "Launch" })],
  });
  const base = toItemView(
    row("issues", "i1", "team:t1", {
      teamId: "t1",
      title: "Fix login",
      statusId: "s1",
      labelIds: ["l1"],
      assigneeMemberId: "m1",
      number: 1,
    }),
    undefined,
    ctx,
  );

  it("lays the drafted title, assignee, labels and project over the live item", () => {
    const view = withDraftedPatch(
      base,
      { title: "Fix the login", assigneeMemberId: "m2", labelIds: ["l1", "l2"], projectId: "p1" },
      ctx,
    );
    expect(view).toMatchObject({
      title: "Fix the login",
      assigneeMemberId: "m2",
      assigneeName: "Grace Hopper",
      labelIds: ["l1", "l2"],
      projectId: "p1",
      projectName: "Launch",
    });
    expect(view.labels.map((label) => label.name)).toEqual(["Bug", "Docs"]);
  });

  it("clears the assignee and the project when the patch sets them to null", () => {
    const withProject = { ...base, projectId: "p1", projectName: "Launch" };
    expect(
      withDraftedPatch(withProject, { assigneeMemberId: null, projectId: null }, ctx),
    ).toMatchObject({
      assigneeMemberId: null,
      assigneeName: null,
      projectId: null,
      projectName: null,
    });
  });

  it("keeps the live values for a field the patch does not carry", () => {
    expect(withDraftedPatch(base, { priority: 3 }, ctx)).toMatchObject({
      title: "Fix login",
      assigneeMemberId: "m1",
      projectId: null,
    });
  });

  it("overlays parentIssueId and estimate when drafted, and keeps them otherwise", () => {
    const withFields = { ...base, parentIssueId: "i0", estimate: 5 };
    expect(withDraftedPatch(withFields, { parentIssueId: "i2" }, ctx)).toMatchObject({
      parentIssueId: "i2",
      estimate: 5,
    });
    expect(withDraftedPatch(withFields, { estimate: null }, ctx)).toMatchObject({
      parentIssueId: "i0",
      estimate: null,
    });
  });

  it("overlays the drafted spec and documents, and keeps them otherwise", () => {
    const withDocs = { ...base, specDocId: "s", docIds: ["d1"] };
    expect(withDraftedPatch(withDocs, { specDocId: "d1", docIds: ["s", "d2"] }, ctx)).toMatchObject(
      { specDocId: "d1", docIds: ["s", "d2"] },
    );
    expect(withDraftedPatch(withDocs, { docIds: [] }, ctx)).toMatchObject({
      specDocId: "s",
      docIds: [],
    });
    expect(withDraftedPatch(withDocs, { priority: 3 }, ctx)).toMatchObject({
      specDocId: "s",
      docIds: ["d1"],
    });
  });
});

describe("toIssueLike", () => {
  const ctx = lookups({ statuses: [], labels: [], members: [] });
  const issue = (data: Record<string, unknown>) =>
    row("issues", "i1", "team:t1", { teamId: "t1", statusId: "s1", number: 1, ...data });

  it("carries what a view filters, groups and orders by, as the web's mapper does", () => {
    const like = toIssueLike(
      toItemView(
        issue({ projectId: "p1", dueDate: "2026-12-14", createdAt: 10, updatedAt: 20 }),
        undefined,
        ctx,
      ),
      3,
    );
    expect(like).toMatchObject({
      projectId: "p1",
      dueDate: "2026-12-14",
      createdAt: 10,
      updatedAt: 20,
      rev: 3,
    });
  });

  it("leaves a field out when the row has none, or it is not the right type", () => {
    const like = toIssueLike(
      toItemView(issue({ projectId: 4, createdAt: 10, updatedAt: "late" }), undefined, ctx),
      1,
    );
    expect(like).toMatchObject({ createdAt: 10 });
    for (const key of ["projectId", "dueDate", "updatedAt"]) expect(like).not.toHaveProperty(key);
  });

  it("carries parentIssueId and estimate when present and omits them when null", () => {
    const like = toIssueLike(
      toItemView(issue({ parentIssueId: "i0", estimate: 3 }), undefined, ctx),
      1,
    );
    expect(like).toMatchObject({ parentIssueId: "i0", estimate: 3 });
    const empty = toIssueLike(toItemView(issue({}), undefined, ctx), 1);
    expect(empty).not.toHaveProperty("parentIssueId");
    expect(empty).not.toHaveProperty("estimate");
  });

  it("carries docIds when present, dropping non-strings, and omits an empty list", () => {
    expect(
      toIssueLike(toItemView(issue({ docIds: ["d1", 4, "d2"] }), undefined, ctx), 1),
    ).toMatchObject({
      docIds: ["d1", "d2"],
    });
    expect(toIssueLike(toItemView(issue({ docIds: [] }), undefined, ctx), 1)).not.toHaveProperty(
      "docIds",
    );
  });
});

describe("groupForList", () => {
  const item = (id: string, statusId: string, sortKey: string) =>
    ({ id, statusId, sortKey }) as Parameters<typeof groupForList>[0][number];

  it("orders groups by category (started, review, unstarted, backlog, completed, canceled) then position", () => {
    const groups = groupForList(
      [
        item("1", "done", "a"),
        item("2", "todo", "a"),
        item("3", "backlog", "a"),
        item("4", "doing", "a"),
        item("5", "review", "a"),
        item("6", "nope", "a"),
      ],
      STATUSES,
    );
    expect(groups.map((group) => group.status.id)).toEqual([
      "doing",
      "review",
      "todo",
      "backlog",
      "done",
      "nope",
    ]);
  });

  it("breaks a category tie by status position, sorts items by sortKey and omits empty groups", () => {
    const two = [status("b", "started", 9), status("a", "started", 2), status("c", "backlog", 1)];
    const groups = groupForList(
      [item("x", "b", "a1"), item("y", "a", "a2"), item("z", "a", "a0")],
      two,
    );
    expect(groups.map((group) => group.status.id)).toEqual(["a", "b"]);
    expect(groups[0]!.items.map((entry) => entry.id)).toEqual(["z", "y"]);
  });
});

describe("boardColumns", () => {
  it("makes one column per status by position, empty ones included, items by sortKey", () => {
    const item = (id: string, statusId: string, sortKey: string) =>
      ({ id, statusId, sortKey }) as Parameters<typeof boardColumns>[0][number];
    const columns = boardColumns([item("1", "todo", "b"), item("2", "todo", "a")], STATUSES);
    expect(columns.map((column) => column.status.id)).toEqual([
      "backlog",
      "todo",
      "doing",
      "done",
      "review",
      "nope",
    ]);
    expect(columns[1]!.items.map((entry) => entry.id)).toEqual(["2", "1"]);
    expect(columns[0]!.items).toEqual([]);
  });
});

describe("countOpen", () => {
  it("counts live issues whose status is neither completed nor canceled", () => {
    const byId = new Map(STATUSES.map((entry) => [entry.id, entry]));
    const issue = (id: string, statusId: string, extra: Record<string, unknown> = {}) =>
      row("issues", id, "team:t1", { teamId: "t1", statusId, ...extra });
    expect(
      countOpen(
        [
          issue("1", "todo"),
          issue("2", "doing"),
          issue("3", "done"),
          issue("4", "nope"),
          issue("5", "todo", { archivedAt: 5 }),
          issue("6", "unknown-status"),
        ],
        byId,
      ),
    ).toBe(3);
  });
});
