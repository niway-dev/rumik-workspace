import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { isLive, lastSortKey, toIssueLike, toMemberRow, toStatusRow } from "./replica-issues";

const row = (table: string, id: string, data: Record<string, unknown>, rev = 1): LocalRow => ({
  table,
  id,
  scopeKey: "team:t",
  rev,
  data,
});
const workspace = row("workspaces", "w", { issuePrefix: "NIW" });

describe("replica row mappers", () => {
  it("keys a numbered issue and marks a numberless one unsynced", () => {
    const keyed = toIssueLike(row("issues", "i1", { number: 7, title: "T" }), workspace);
    expect(keyed).toMatchObject({ id: "i1", key: "NIW-7", unsynced: false, title: "T", rev: 1 });
    const draft = toIssueLike(row("issues", "i2", { number: null, title: "D" }, 0), workspace);
    expect(draft).toMatchObject({ key: null, unsynced: true, rev: 0 });
  });

  it("has no key, and is not 'unsynced', while the workspace row is missing", () => {
    const issue = toIssueLike(row("issues", "i1", { number: 7 }), undefined);
    expect(issue.key).toBeNull();
    expect(issue.unsynced).toBe(false);
  });

  it("keeps optional fields only when they have the right type", () => {
    const issue = toIssueLike(
      row("issues", "i1", {
        number: 1,
        assigneeMemberId: "m1",
        estimate: "3",
        dueDate: "2026-12-31",
      }),
      workspace,
    );
    expect(issue).toMatchObject({ assigneeMemberId: "m1", dueDate: "2026-12-31" });
    expect(issue).not.toHaveProperty("estimate");
  });

  it("carries createdAt and updatedAt only when the row has them as numbers", () => {
    const stamped = toIssueLike(
      row("issues", "i1", { number: 1, createdAt: 10, updatedAt: "late" }),
      workspace,
    );
    expect(stamped).toMatchObject({ createdAt: 10 });
    expect(stamped).not.toHaveProperty("updatedAt");
  });

  it("falls back to backlog for an unknown status category and maps members without an email", () => {
    expect(
      toStatusRow(row("statuses", "s", { name: "X", category: "weird", position: 2 })),
    ).toEqual({
      id: "s",
      name: "X",
      category: "backlog",
      position: 2,
    });
    expect(toMemberRow(row("members", "m", { displayName: "Ana", status: "active" }))).toEqual({
      memberId: "m",
      displayName: "Ana",
      status: "active",
    });
  });

  it("treats an archived row as gone", () => {
    expect(isLive(row("issues", "i", {}))).toBe(true);
    expect(isLive(row("issues", "i", { archivedAt: 5 }))).toBe(false);
  });

  it("finds the greatest sort key, or null for none", () => {
    expect(lastSortKey([])).toBeNull();
    expect(
      lastSortKey([row("issues", "a", { sortKey: "a1" }), row("issues", "b", { sortKey: "a3" })]),
    ).toBe("a3");
  });
});
