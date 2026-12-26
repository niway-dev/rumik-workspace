import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const carol = t.withIdentity(s.carol.identity);
  type Who = typeof alice;
  const statuses = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
  const todo = statuses[0]!;
  const done = statuses.find((status) => status.category === "completed")!;

  const createIssue = async (extra: Record<string, unknown> = {}) => {
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId: s.teamA,
      title: "Work",
      ...extra,
    });
    return issueId;
  };
  const createLabel = async (name: string) =>
    (
      await olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: "ws",
        name,
        color: "#aabbcc",
      })
    ).labelId;
  const update = (
    who: Who,
    issueIds: string[],
    patch: Record<string, unknown>,
    operationId = newLogicalId(),
  ) => who.mutation(api.issues.updateIssues, { ...w, operationId, issueIds, patch });
  const archive = (who: Who, issueIds: string[], operationId = newLogicalId()) =>
    who.mutation(api.issues.archiveIssues, { ...w, operationId, issueIds });
  const trash = (issueIds: string[]) =>
    olivia.mutation(api.issues.deleteIssues, { ...w, operationId: newLogicalId(), issueIds });
  const restore = (issueIds: string[]) =>
    olivia.mutation(api.issues.restoreIssues, { ...w, operationId: newLogicalId(), issueIds });
  const row = (id: string) =>
    t.run(
      async (ctx) =>
        (await ctx.db
          .query("issues")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first())!,
    );
  const opsOf = (rootId: string) =>
    t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter((op) => op.rootId === rootId),
    );
  const notificationsOf = (memberId: string) =>
    t.run(async (ctx) =>
      (await ctx.db.query("notifications").collect()).filter(
        (note) => note.recipientMemberId === memberId,
      ),
    );

  return {
    t,
    s,
    w,
    olivia,
    alice,
    carol,
    todo,
    done,
    createIssue,
    createLabel,
    update,
    archive,
    trash,
    restore,
    row,
    opsOf,
    notificationsOf,
  };
}

const code = (c: string) => ({ data: { code: c } });

describe("issues:updateIssues", () => {
  it("changes every issue, stamps completion and notifies once per issue, replays included", async () => {
    const x = await setup();
    const ids = [await x.createIssue(), await x.createIssue()];
    const operationId = newLogicalId();
    const patch = { statusId: x.done.id, priority: 2, assigneeMemberId: x.s.bob.memberId };

    const first = await x.update(x.alice, ids, patch, operationId);
    expect(first).toEqual({ changed: ids, skipped: [] });
    for (const id of ids) {
      expect(await x.row(id)).toMatchObject({
        statusId: x.done.id,
        priority: 2,
        assigneeMemberId: x.s.bob.memberId,
        completedAt: expect.any(Number),
        rev: 2,
      });
    }
    expect((await x.opsOf(ids[0]!)).map((op) => op.operationId)).toContain(
      `${operationId}:${ids[0]}`,
    );

    expect(await x.update(x.alice, ids, patch, operationId)).toEqual(first);
    expect((await x.row(ids[0]!)).rev).toBe(2);
    const kinds = (await x.notificationsOf(x.s.bob.memberId)).map((note) => note.kind).sort();
    expect(kinds).toEqual(["assigned", "assigned", "status_changed", "status_changed"]);
  });

  it("adds and removes labels and keeps each issue's others", async () => {
    const x = await setup();
    const [bug, ui, api_] = [
      await x.createLabel("bug"),
      await x.createLabel("ui"),
      await x.createLabel("api"),
    ];
    const first = await x.createIssue({ labelIds: [ui] });
    const second = await x.createIssue({ labelIds: [api_, bug] });

    await x.update(x.alice, [first, second], { addLabelIds: [bug] });
    expect((await x.row(first)).labelIds).toEqual([ui, bug]);
    expect((await x.row(second)).labelIds).toEqual([api_, bug]);
    expect((await x.row(second)).rev).toBe(1);

    await x.update(x.alice, [first, second], { removeLabelIds: [bug] });
    expect((await x.row(first)).labelIds).toEqual([ui]);
    expect((await x.row(second)).labelIds).toEqual([api_]);
  });

  it("skips missing, trashed and archived ids, and one forbidden id refuses the call", async () => {
    const x = await setup();
    const live = await x.createIssue();
    const trashed = await x.createIssue();
    const archived = await x.createIssue();
    const inB = await x.createIssue({ teamId: x.s.teamB });
    const missing = newLogicalId();
    await x.trash([trashed]);
    await x.archive(x.alice, [archived]);

    for (const [who, ids] of [
      [x.alice, [live, inB]],
      [x.carol, [missing, live]],
    ] as const) {
      await expect(x.update(who, [...ids], { priority: 1 })).rejects.toMatchObject(
        code("FORBIDDEN"),
      );
      await expect(x.archive(who, [...ids])).rejects.toMatchObject(code("FORBIDDEN"));
    }
    expect((await x.row(live)).rev).toBe(1);

    expect(await x.update(x.alice, [missing, trashed, archived, live], { priority: 1 })).toEqual({
      changed: [live],
      skipped: [missing, trashed, archived],
    });
    expect((await x.row(trashed)).priority).toBe(0);
    expect((await x.row(archived)).priority).toBe(0);
  });

  it("answers a replay with what the first call changed, not with what is open now", async () => {
    const x = await setup();
    const live = await x.createIssue();
    const archived = await x.createIssue();
    await x.archive(x.alice, [archived]);
    const operationId = newLogicalId();
    const first = await x.update(x.alice, [live, archived], { priority: 1 }, operationId);
    expect(first).toEqual({ changed: [live], skipped: [archived] });

    await x.restore([archived]);

    expect(await x.update(x.alice, [live, archived], { priority: 1 }, operationId)).toEqual(first);
    expect((await x.row(archived)).priority).toBe(0);
  });

  it("takes 1 to 50 distinct ids and a patch that changes something", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const many = Array.from({ length: 51 }, () => newLogicalId());
    for (const ids of [[], many, [id, id]]) {
      await expect(x.update(x.alice, ids, { priority: 1 })).rejects.toMatchObject(
        code("VALIDATION"),
      );
      await expect(x.archive(x.alice, ids)).rejects.toMatchObject(code("VALIDATION"));
    }
    for (const patch of [{}, { addLabelIds: [] }, { addLabelIds: ["a"], removeLabelIds: ["a"] }]) {
      await expect(x.update(x.alice, [id], patch)).rejects.toMatchObject(code("VALIDATION"));
    }
    await expect(x.update(x.alice, [id], { title: "x" })).rejects.toThrow();
  });
});

describe("issues:archiveIssues", () => {
  it("archives each issue once, whatever the replays", async () => {
    const x = await setup();
    const ids = [await x.createIssue(), await x.createIssue()];
    const trashed = await x.createIssue();
    await x.trash([trashed]);
    const operationId = newLogicalId();

    const first = await x.archive(x.alice, [...ids, trashed], operationId);
    expect(first).toEqual({ changed: ids, skipped: [trashed] });
    const archivedAt = (await x.row(ids[0]!)).archivedAt;
    expect(archivedAt).toEqual(expect.any(Number));

    expect(await x.archive(x.alice, [...ids, trashed], operationId)).toEqual(first);
    expect(await x.row(ids[0]!)).toMatchObject({ archivedAt, rev: 2 });
    expect((await x.opsOf(ids[0]!)).filter((op) => op.kind === "archive")).toHaveLength(1);
  });

  it("skips an archived issue, and a replay does not count it after a restore", async () => {
    const x = await setup();
    const live = await x.createIssue();
    const archived = await x.createIssue();
    await x.archive(x.alice, [archived]);
    const operationId = newLogicalId();
    const first = await x.archive(x.alice, [live, archived], operationId);
    expect(first).toEqual({ changed: [live], skipped: [archived] });

    await x.restore([archived]);

    expect(await x.archive(x.alice, [live, archived], operationId)).toEqual(first);
    expect((await x.row(archived)).archivedAt).toBeUndefined();
  });
});
