import { describe, expect, it } from "vitest";
import { ENTITY_TABLES } from "../entity-tables";
import { OUTBOX_FNS, deriveTargets, isOutboxFn, type OutboxFn } from "../outbox-targets";

const target = (fn: OutboxFn, args: Record<string, unknown>, scopeKey = "team:A") =>
  deriveTargets({ fn, args, scopeKey, operationId: "o1" });

describe("deriveTargets", () => {
  /** One valid call per queued mutation: the table tells the test when a new one is forgotten. */
  const cases: Record<OutboxFn, ReturnType<typeof target>> = {
    "issues:createIssue": [{ kind: "root", rootKind: "issue", table: "issues", id: "i1" }],
    "issues:updateIssue": [{ kind: "root", rootKind: "issue", table: "issues", id: "i1" }],
    "issues:archiveIssue": [{ kind: "root", rootKind: "issue", table: "issues", id: "i1" }],
    "issues:updateIssues": [
      { kind: "root", rootKind: "issue", table: "issues", id: "i1" },
      { kind: "root", rootKind: "issue", table: "issues", id: "i2" },
    ],
    "issues:archiveIssues": [
      { kind: "root", rootKind: "issue", table: "issues", id: "i1" },
      { kind: "root", rootKind: "issue", table: "issues", id: "i2" },
    ],
    "issues:deleteIssues": [
      { kind: "root", rootKind: "issue", table: "issues", id: "i1" },
      { kind: "root", rootKind: "issue", table: "issues", id: "i2" },
    ],
    "issues:restoreIssues": [
      { kind: "root", rootKind: "issue", table: "issues", id: "i1" },
      { kind: "root", rootKind: "issue", table: "issues", id: "i2" },
    ],
    "views:createView": [{ kind: "root", rootKind: "view", table: "views", id: "v1" }],
    "views:updateView": [{ kind: "root", rootKind: "view", table: "views", id: "v1" }],
    "views:moveView": [{ kind: "root", rootKind: "view", table: "views", id: "v1" }],
    "views:archiveView": [{ kind: "root", rootKind: "view", table: "views", id: "v1" }],
    "notes:createNote": [{ kind: "root", rootKind: "note", table: "notes", id: "n1" }],
    "notes:updateNote": [{ kind: "root", rootKind: "note", table: "notes", id: "n1" }],
    "notes:archiveNote": [{ kind: "root", rootKind: "note", table: "notes", id: "n1" }],
    "memberPrefs:updateMemberPrefs": [
      { kind: "root", rootKind: "memberPrefs", table: "memberPrefs", id: "m1" },
    ],
    "notifications:markRead": [
      { kind: "root", rootKind: "notification", table: "notifications", id: "x1" },
    ],
    "notifications:markUnread": [
      { kind: "root", rootKind: "notification", table: "notifications", id: "x1" },
    ],
    "notifications:archiveNotification": [
      { kind: "root", rootKind: "notification", table: "notifications", id: "x1" },
    ],
    "notifications:markAllRead": [
      { kind: "root", rootKind: "notification", table: "notifications", id: "x1" },
      { kind: "root", rootKind: "notification", table: "notifications", id: "x2" },
    ],
    "changesets:createChangeset": [
      { kind: "root", rootKind: "changeset", table: "changesets", id: "c1" },
    ],
    "changesets:appendChangesetOp": [{ kind: "deleteLocal", table: "changesetOps", id: "o1" }],
  };
  const argsOf: Record<OutboxFn, Record<string, unknown>> = {
    "issues:createIssue": { issueId: "i1" },
    "issues:updateIssue": { issueId: "i1" },
    "issues:archiveIssue": { issueId: "i1" },
    "issues:updateIssues": { issueIds: ["i1", "i2"] },
    "issues:archiveIssues": { issueIds: ["i1", "i2"] },
    "issues:deleteIssues": { issueIds: ["i1", "i2"] },
    "issues:restoreIssues": { issueIds: ["i1", "i2"] },
    "views:createView": { viewId: "v1" },
    "views:updateView": { viewId: "v1" },
    "views:moveView": { viewId: "v1" },
    "views:archiveView": { viewId: "v1" },
    "notes:createNote": { noteId: "n1" },
    "notes:updateNote": { noteId: "n1" },
    "notes:archiveNote": { noteId: "n1" },
    "memberPrefs:updateMemberPrefs": {},
    "notifications:markRead": { notificationId: "x1" },
    "notifications:markUnread": { notificationId: "x1" },
    "notifications:archiveNotification": { notificationId: "x1" },
    "notifications:markAllRead": { notificationIds: ["x1", "x2"] },
    "changesets:createChangeset": { changesetId: "c1" },
    "changesets:appendChangesetOp": { changesetId: "c1" },
  };

  it("lists the 21 queued mutations the callers enqueue today", () => {
    expect([...OUTBOX_FNS].sort()).toEqual(Object.keys(cases).sort());
    expect(OUTBOX_FNS).toHaveLength(21);
  });

  it.each(OUTBOX_FNS)("%s names what to repair", (fn) => {
    expect(
      target(fn, argsOf[fn], fn === "memberPrefs:updateMemberPrefs" ? "user:m1" : "team:A"),
    ).toEqual(cases[fn]);
  });

  it("every root target names a table that ENTITY_TABLES maps from its kind", () => {
    for (const fn of OUTBOX_FNS) {
      for (const found of target(fn, argsOf[fn], "user:m1")) {
        if (found.kind === "root") expect(ENTITY_TABLES[found.rootKind]).toBe(found.table);
      }
    }
  });

  it("an id that is missing or not a string yields no target, so the item is still rejected", () => {
    expect(target("issues:updateIssue", {})).toEqual([]);
    expect(target("issues:deleteIssues", { issueIds: "i1" })).toEqual([]);
    expect(target("issues:restoreIssues", { issueIds: ["i1", 4, ""] })).toEqual([
      { kind: "root", rootKind: "issue", table: "issues", id: "i1" },
    ]);
    expect(target("views:moveView", { viewId: 7 })).toEqual([]);
    expect(target("notes:updateNote", { noteId: "" })).toEqual([]);
    expect(target("notifications:markAllRead", { notificationIds: "x1" })).toEqual([]);
    expect(target("notifications:markAllRead", { notificationIds: ["x1", 4, ""] })).toEqual([
      { kind: "root", rootKind: "notification", table: "notifications", id: "x1" },
    ]);
    expect(target("memberPrefs:updateMemberPrefs", {}, "ws")).toEqual([]);
  });

  it("a function an older build queued has no targets and is not an OutboxFn", () => {
    expect(isOutboxFn("issues:update")).toBe(false);
    expect(isOutboxFn("issues:updateIssue")).toBe(true);
    expect(
      deriveTargets({
        fn: "issues:update",
        args: { issueId: "i1" },
        scopeKey: "ws",
        operationId: "o",
      }),
    ).toEqual([]);
  });
});
