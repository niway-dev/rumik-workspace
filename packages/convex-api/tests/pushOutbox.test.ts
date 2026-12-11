import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

describe("pushOutbox", () => {
  it("pushOutbox stale writes to a lost scope are rejected", async () => {
    const { t, s, w, as, olivia, issue, operations } = await feedSetup();
    const alice = as(s.alice);
    const issueId = await issue(alice, s.teamA, { title: "mine" });

    // Alice queued an edit offline, then Olivia removed her from team A.
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
    });
    const opsBefore = (await operations()).length;
    const rowBefore = await t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );

    // The client's push step calls the mutation directly; the lost scope answers NOT_FOUND.
    await expect(
      alice.mutation(api.issues.updateIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId,
        patch: { title: "queued edit" },
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(
      alice.mutation(api.issues.archiveIssue, { ...w, operationId: newLogicalId(), issueId }),
    ).rejects.toMatchObject(code("NOT_FOUND"));

    expect((await operations()).length).toBe(opsBefore);
    const rowAfter = await t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
    expect(rowAfter).toEqual(rowBefore);

    // A readable but unwritable row is FORBIDDEN: Carol (admin, in no team) reads A and writes nothing.
    await expect(
      as(s.carol).mutation(api.issues.updateIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId,
        patch: { title: "carol" },
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("pushOutbox replays are idempotent", async () => {
    const { t, s, w, as, issue, operations } = await feedSetup();
    const alice = as(s.alice);
    const issueId = await issue(alice, s.teamA, { title: "first" });
    const operationId = newLogicalId();
    const call = () =>
      alice.mutation(api.issues.updateIssue, {
        ...w,
        operationId,
        issueId,
        patch: { title: "second" },
      });

    const opsBefore = (await operations()).length;
    const first = await call();
    const second = await call();
    expect(second).toEqual(first);
    expect(first).toEqual({ rev: 2 });
    const ops = await operations();
    expect(ops.length).toBe(opsBefore + 1);
    expect(ops.filter((op) => op.operationId === operationId)).toHaveLength(1);
    const row = await t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
    expect(row).toMatchObject({ title: "second", rev: 2 });
  });
});
