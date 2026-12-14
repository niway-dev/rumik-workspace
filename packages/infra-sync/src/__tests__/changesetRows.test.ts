import { describe, expect, it } from "vitest";
import { buildChangesetOpRow, buildChangesetRow, nextOpSeq } from "../changeset-rows";

describe("buildChangesetRow", () => {
  it("is an open, empty changeset in the member's scope, waiting on its create operation", () => {
    const row = buildChangesetRow({
      changesetId: "c1",
      operationId: "op-create",
      name: "Draft 2026-12-11",
      ownerMemberId: "m1",
      now: 50,
    });
    expect(row).toMatchObject({
      table: "changesets",
      id: "c1",
      scopeKey: "user:m1",
      rev: 0,
      data: {
        id: "c1",
        status: "open",
        name: "Draft 2026-12-11",
        ownerMemberId: "m1",
        opCount: 0,
        updatedAt: 50,
        pendingOperationId: "op-create",
      },
    });
  });
});

describe("a file-sourced draft with a doc op (the desktop mirror)", () => {
  it("marks the changeset `file` and carries a doc op as the server takes it", () => {
    const row = buildChangesetRow({
      changesetId: "c2",
      operationId: "op-create",
      name: "File edits",
      ownerMemberId: "m1",
      now: 1,
      source: "file",
    });
    expect(row.data.source).toBe("file");
    const op = buildChangesetOpRow({
      operationId: "op-2",
      changesetId: "c2",
      scopeKey: "user:m1",
      seq: 1,
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: "team:t1",
        baseRev: 4,
        patch: { contentJson: "{}" },
      },
      now: 2,
    });
    expect(op.data).toMatchObject({ targetKind: "doc", baseRev: 4, patch: { contentJson: "{}" } });
  });

  it("carries `unknownBase` on an op whose base revision is gone", () => {
    const op = buildChangesetOpRow({
      operationId: "op-3",
      changesetId: "c2",
      scopeKey: "user:m1",
      seq: 1,
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: "team:t1",
        unknownBase: true,
        patch: { contentJson: "{}" },
      },
      now: 2,
    });
    expect(op.data).toMatchObject({ unknownBase: true });
    expect(op.data).not.toHaveProperty("baseRev");
  });
});

describe("buildChangesetOpRow and nextOpSeq", () => {
  const op = {
    opType: "update" as const,
    targetKind: "issue" as const,
    targetId: "i1",
    targetScopeKey: "team:t1",
    baseRev: 3,
    patch: { priority: 2 },
  };

  it("names the row after its operation, as the server does", () => {
    const row = buildChangesetOpRow({
      operationId: "op-1",
      changesetId: "c1",
      scopeKey: "user:m1",
      seq: 2,
      op,
      now: 60,
    });
    expect(row).toMatchObject({
      table: "changesetOps",
      id: "op-1",
      scopeKey: "user:m1",
      rev: 0,
      data: {
        id: "op-1",
        changesetId: "c1",
        seq: 2,
        opType: "update",
        targetId: "i1",
        targetScopeKey: "team:t1",
        baseRev: 3,
        patch: { priority: 2 },
        pendingOperationId: "op-1",
      },
    });
  });

  it("numbers the next op one past the greatest seq of that changeset", () => {
    const rows = [
      buildChangesetOpRow({
        operationId: "a",
        changesetId: "c1",
        scopeKey: "u",
        seq: 1,
        op,
        now: 1,
      }),
      buildChangesetOpRow({
        operationId: "b",
        changesetId: "c1",
        scopeKey: "u",
        seq: 4,
        op,
        now: 1,
      }),
      buildChangesetOpRow({
        operationId: "c",
        changesetId: "c2",
        scopeKey: "u",
        seq: 9,
        op,
        now: 1,
      }),
    ];
    expect(nextOpSeq(rows, "c1")).toBe(5);
    expect(nextOpSeq(rows, "c3")).toBe(1);
    expect(nextOpSeq([], "c1")).toBe(1);
  });
});
