import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

async function setup() {
  const x = await feedSetup();
  const { s, w, as, t } = x;
  const bob = as(s.bob);
  const alice = as(s.alice);
  const carol = as(s.carol);
  const issueId = await x.issue(bob, s.teamA);
  const add = (who: typeof bob, body: string, extra: Record<string, unknown> = {}) =>
    who.mutation(api.comments.addComment, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      body,
      ...extra,
    });
  const edit = (who: typeof bob, commentId: string, body: string, operationId = newLogicalId()) =>
    who.mutation(api.comments.editComment, { ...w, operationId, commentId, body });
  const remove = (who: typeof bob, commentId: string, operationId = newLogicalId()) =>
    who.mutation(api.comments.deleteComment, { ...w, operationId, commentId });
  const list = (who: typeof bob, rootId = issueId) =>
    who.query(api.comments.listComments, { ...w, rootKind: "issue", rootId });
  const ops = () => t.run((ctx) => ctx.db.query("operations").collect());
  const row = (id: string) =>
    t.run((ctx) =>
      ctx.db
        .query("comments")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first(),
    );
  return { ...x, bob, alice, carol, issueId, add, edit, remove, list, ops, row };
}

describe("comments", () => {
  it("addComment trims, lists oldest first and validates the body", async () => {
    const { s, bob, alice, add, list, issueId, ops } = await setup();
    const first = await add(bob, "  hello  ");
    const second = await add(alice, "second");
    const listed = await list(bob);
    expect(listed.map((c) => [c.id, c.body])).toEqual([
      [first.commentId, "hello"],
      [second.commentId, "second"],
    ]);
    expect(listed[0]).toMatchObject({
      rootId: issueId,
      author: { kind: "member", id: s.bob.memberId },
    });
    expect(listed[0]).not.toHaveProperty("_id");
    expect(listed[0]).not.toHaveProperty("workspaceId");
    expect(listed[0]!.createdAt).toBeLessThanOrEqual(listed[1]!.createdAt);

    const before = (await ops()).length;
    // Empty after trimming, and one over the limit; 20 000 characters passes.
    await expect(add(bob, "   \n ")).rejects.toMatchObject(code("VALIDATION"));
    await expect(add(bob, "")).rejects.toMatchObject(code("VALIDATION"));
    await expect(add(bob, "x".repeat(20_001))).rejects.toMatchObject(code("VALIDATION"));
    // The length is counted after trimming: padding does not push a body over the limit.
    await add(bob, ` ${"x".repeat(20_000)} `);
    expect((await ops()).length).toBe(before + 1);
    expect((await list(bob)).at(-1)!.body).toHaveLength(20_000);
  });

  it("addComment checks the reply parent", async () => {
    const { s, w, bob, add, list } = await setup();
    const parent = await add(bob, "parent");
    const reply = await add(bob, "reply", { parentCommentId: parent.commentId });
    expect((await list(bob)).find((c) => c.id === reply.commentId)?.parentCommentId).toBe(
      parent.commentId,
    );
    await expect(add(bob, "x", { parentCommentId: newLogicalId() })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    // A parent of another issue is refused, too.
    const other = await (async () => {
      const id = newLogicalId();
      await bob.mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: id,
        teamId: s.teamA,
        title: "other",
      });
      return id;
    })();
    const foreign = await bob.mutation(api.comments.addComment, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: other,
      body: "on other",
    });
    await expect(add(bob, "x", { parentCommentId: foreign.commentId })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("addComment checks root access before the body", async () => {
    const { s, w, as, add, carol, alice } = await setup();
    const bobB = as(s.bob);
    const issueB = newLogicalId();
    await bobB.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: issueB,
      teamId: s.teamB,
      title: "B",
    });
    const onB = (who: typeof alice, body: string) =>
      who.mutation(api.comments.addComment, {
        ...w,
        operationId: newLogicalId(),
        rootKind: "issue",
        rootId: issueB,
        body,
      });
    // Alice is not in B: the issue does not exist for her, whatever the body.
    await expect(onB(alice, "")).rejects.toMatchObject(code("NOT_FOUND"));
    // Carol (admin) reads B but is not a member: FORBIDDEN, also before VALIDATION.
    await expect(onB(carol, "ok")).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(onB(carol, "")).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(add(alice, "")).rejects.toMatchObject(code("VALIDATION"));
    // The list of an unreadable root is empty, of a missing one too.
    const listArgs = { ...w, rootKind: "issue" as const };
    expect(await alice.query(api.comments.listComments, { ...listArgs, rootId: issueB })).toEqual(
      [],
    );
    expect(
      await alice.query(api.comments.listComments, { ...listArgs, rootId: newLogicalId() }),
    ).toEqual([]);
  });

  it("addComment replays by operationId", async () => {
    const { w, bob, issueId, list, ops } = await setup();
    const args = {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue" as const,
      rootId: issueId,
      body: "once",
    };
    const first = await bob.mutation(api.comments.addComment, args);
    const before = (await ops()).length;
    expect(await bob.mutation(api.comments.addComment, args)).toEqual(first);
    expect(await list(bob)).toHaveLength(1);
    expect((await ops()).length).toBe(before);
    // The same operation id for another issue is not a replay.
    await expect(
      bob.mutation(api.comments.addComment, { ...args, rootId: newLogicalId() }),
    ).rejects.toMatchObject(code("CONFLICT"));
  });

  it("editComment is the author's, replaces the body and sets editedAt", async () => {
    const { alice, bob, carol, add, edit, list, row, ops } = await setup();
    const { commentId } = await add(bob, "before");

    await expect(edit(alice, commentId, "hijack")).rejects.toMatchObject(code("FORBIDDEN"));
    // Carol cannot even write the team, so the root check says FORBIDDEN as well.
    await expect(edit(carol, commentId, "hijack")).rejects.toMatchObject(code("FORBIDDEN"));
    expect((await list(bob))[0]!.body).toBe("before");

    const opsBefore = (await ops()).length;
    expect(await edit(bob, commentId, "  after  ")).toBeNull();
    const [view] = await list(bob);
    expect(view).toMatchObject({ id: commentId, body: "after" });
    expect(view!.editedAt).toBeGreaterThanOrEqual(view!.createdAt);
    expect(typeof (await row(commentId))!.editedAt).toBe("number");
    expect((await ops()).length).toBe(opsBefore + 1);

    // Validation: the body rule of addComment.
    await expect(edit(bob, commentId, "  ")).rejects.toMatchObject(code("VALIDATION"));
    await expect(edit(bob, commentId, "x".repeat(20_001))).rejects.toMatchObject(
      code("VALIDATION"),
    );
    // Order: NOT_FOUND before FORBIDDEN, FORBIDDEN before VALIDATION.
    await expect(edit(bob, newLogicalId(), "x")).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(edit(alice, commentId, "")).rejects.toMatchObject(code("FORBIDDEN"));

    // A replay returns null and writes nothing.
    const operationId = newLogicalId();
    await edit(bob, commentId, "third", operationId);
    const count = (await ops()).length;
    expect(await edit(bob, commentId, "fourth", operationId)).toBeNull();
    expect((await ops()).length).toBe(count);
    expect((await list(bob))[0]!.body).toBe("third");
  });

  it("deleteComment is a soft delete that only the author may do", async () => {
    const { s, w, olivia, alice, bob, carol, add, edit, remove, list, row, ops } = await setup();
    const parent = await add(bob, "to delete");
    const reply = await add(alice, "reply", { parentCommentId: parent.commentId });

    // Alice is in A but not the author; Carol is an admin outside the team; Olivia leads A but is
    // not the author either.
    await expect(remove(alice, parent.commentId)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(remove(carol, parent.commentId)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(remove(olivia, parent.commentId)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(remove(bob, newLogicalId())).rejects.toMatchObject(code("NOT_FOUND"));
    expect((await list(bob)).map((c) => c.body)).toEqual(["to delete", "reply"]);

    const opsBefore = (await ops()).length;
    expect(await remove(bob, parent.commentId)).toBeNull();
    const after = await list(bob);
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({ id: parent.commentId, body: "" });
    expect(typeof after[0]!.deletedAt).toBe("number");
    expect((await row(parent.commentId))!.body).toBe("");
    expect(after[1]).toMatchObject({ id: reply.commentId, body: "reply" });
    expect((await ops()).length).toBe(opsBefore + 1);

    // A second delete with a new operation id: null, and no new operation row.
    const count = (await ops()).length;
    expect(await remove(bob, parent.commentId)).toBeNull();
    expect((await ops()).length).toBe(count);
    // The no-op comes after the read check and before the author check.
    expect(await remove(alice, parent.commentId)).toBeNull();
    // Editing a deleted comment is NOT_FOUND; a new reply to a deleted parent is allowed.
    await expect(edit(bob, parent.commentId, "back")).rejects.toMatchObject(code("NOT_FOUND"));
    const late = await add(alice, "late reply", { parentCommentId: parent.commentId });
    expect((await list(bob)).at(-1)!.id).toBe(late.commentId);

    // A comment on a team B issue by Bob (a B member): Alice, added to B, is not the author;
    // Carol reads B but cannot write it.
    const issueB = newLogicalId();
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.alice.memberId,
    });
    await bob.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: issueB,
      teamId: s.teamB,
      title: "B",
    });
    const onB = await bob.mutation(api.comments.addComment, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueB,
      body: "on B",
    });
    await expect(remove(alice, onB.commentId)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(remove(carol, onB.commentId)).rejects.toMatchObject(code("FORBIDDEN"));
    expect(await remove(bob, onB.commentId)).toBeNull();
  });

  it("deleteComment gives NOT_FOUND for a comment in an unreadable scope and refuses a lost write", async () => {
    const { s, w, olivia, bob, add, remove, edit } = await setup();
    const { commentId } = await add(bob, "mine");
    // Bob leaves team A: he can no longer read or write it.
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.bob.memberId,
    });
    await expect(remove(bob, commentId)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(edit(bob, commentId, "x")).rejects.toMatchObject(code("NOT_FOUND"));
    // A comment of an unreadable root is NOT_FOUND, never a silent null.
    await expect(remove(bob, commentId)).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("deleteComment on an already deleted comment of an unreadable root is NOT_FOUND, not null", async () => {
    const { s, w, olivia, bob, add, remove } = await setup();
    const { commentId } = await add(bob, "mine");
    expect(await remove(bob, commentId)).toBeNull();
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.bob.memberId,
    });
    await expect(remove(bob, commentId)).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("deleteComment is FORBIDDEN for an admin author who left the team: readable, no longer writable", async () => {
    const { s, w, olivia, carol, add, remove } = await setup();
    // Carol is an admin outside team A: she joins it first (overview decision 08), comments, leaves.
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.carol.memberId,
    });
    const { commentId } = await add(carol, "from an admin");
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.carol.memberId,
    });
    await expect(remove(carol, commentId)).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("deleteComment replays by operationId", async () => {
    const { bob, add, remove, edit, ops, list } = await setup();
    const { commentId } = await add(bob, "x");
    const operationId = newLogicalId();
    expect(await remove(bob, commentId, operationId)).toBeNull();
    const count = (await ops()).length;
    // The replay after the delete is not a NOT_FOUND (nor is it a second delete).
    expect(await remove(bob, commentId, operationId)).toBeNull();
    expect((await ops()).length).toBe(count);
    // An edit's replay after a later delete is not NOT_FOUND either.
    const second = await add(bob, "y");
    const editId = newLogicalId();
    await edit(bob, second.commentId, "z", editId);
    await remove(bob, second.commentId);
    expect(await edit(bob, second.commentId, "z", editId)).toBeNull();
    expect((await list(bob)).map((c) => c.body)).toEqual(["", ""]);
  });
});
