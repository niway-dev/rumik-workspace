import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { buildGuardedCtx } from "../convex/lib/guard";
import { BOOTSTRAP_TABLES, ROOT_KINDS } from "../convex/lib/rootKinds";
import { loadIssue } from "../convex/model/issues";
import { claimLease, releaseAgentLease } from "../convex/model/leases";
import {
  archiveNotification,
  markAllRead,
  markRead,
  markUnread,
} from "../convex/model/notifications";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { code, feedSetup } from "./feed";

async function setup() {
  const x = await feedSetup();
  const { t, s, w, as, olivia } = x;
  const alice = as(s.alice);
  const bob = as(s.bob);
  const carol = as(s.carol);
  const statuses = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
  const todo = statuses[0]!;
  const doing = statuses.find((status) => status.category === "started") ?? statuses[1]!;

  const create = (who: typeof alice, extra: Record<string, unknown> = {}) => {
    const issueId = newLogicalId();
    return who
      .mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId,
        teamId: s.teamA,
        title: "An issue",
        ...extra,
      })
      .then((result) => ({ ...result, issueId }));
  };
  const update = (who: typeof alice, issueId: string, patch: Record<string, unknown>) =>
    who.mutation(api.issues.updateIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      patch,
    });
  const comment = (who: typeof alice, issueId: string, body: string) =>
    who.mutation(api.comments.addComment, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      body,
    });
  const notifications = () => t.run((ctx) => ctx.db.query("notifications").collect());
  const notificationsFor = async (memberId: string) =>
    (await notifications()).filter((row) => row.recipientMemberId === memberId);
  const operationsFor = async (scopeKey: string) =>
    (await x.operations()).filter((op) => op.scopeKey === scopeKey);
  const mark = (
    who: typeof alice,
    fn: "markRead" | "markUnread" | "archiveNotification",
    notificationId: string,
    operationId = newLogicalId(),
  ) => who.mutation(api.notifications[fn], { ...w, operationId, notificationId });
  return {
    ...x,
    alice,
    bob,
    carol,
    todo,
    doing,
    create,
    update,
    comment,
    notifications,
    notificationsFor,
    operationsFor,
    mark,
  };
}

describe("notifications: registries", () => {
  it("registers notification as a user-scope root and bootstraps it only in the user scope", () => {
    expect(ROOT_KINDS.notification.table).toBe("notifications");
    expect(BOOTSTRAP_TABLES.user).toContain("notifications");
    expect(BOOTSTRAP_TABLES.ws).not.toContain("notifications");
    expect(BOOTSTRAP_TABLES.team).not.toContain("notifications");
  });
});

describe("notifications: emission", () => {
  it("notifies a newly assigned member once and never the actor assigning themselves", async () => {
    const { s, alice, bob, notificationsFor, operationsFor, create } = await setup();
    const assigned = await create(alice, { assigneeMemberId: s.bob.memberId });
    const rows = await notificationsFor(s.bob.memberId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scopeKey: `user:${s.bob.memberId}`,
      recipientMemberId: s.bob.memberId,
      actorMemberId: s.alice.memberId,
      kind: "assigned",
      bucket: "waiting",
      issueId: assigned.issueId,
      teamId: s.teamA,
      issueKey: assigned.key,
      issueTitle: "An issue",
      rev: 1,
    });
    expect(rows[0]).not.toHaveProperty("readAt");
    const ops = await operationsFor(`user:${s.bob.memberId}`);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      kind: "create",
      rootKind: "notification",
      rootId: rows[0]!.id,
      rootRev: 1,
      actor: { kind: "member", id: s.alice.memberId },
    });
    // Assigning themselves or each other again: only the other member gets a notification.
    await create(bob, { assigneeMemberId: s.alice.memberId });
    await create(bob, { assigneeMemberId: s.bob.memberId });
    expect(await notificationsFor(s.bob.memberId)).toHaveLength(1);
    const aliceRows = await notificationsFor(s.alice.memberId);
    expect(aliceRows).toHaveLength(1);
    expect(aliceRows[0]).toMatchObject({
      kind: "assigned",
      actorMemberId: s.bob.memberId,
    });
  });

  it("notifies a changed assignee and notifies the assignee and creator on a status change", async () => {
    const { s, alice, bob, notificationsFor, create, update, doing, todo } = await setup();
    const made = await create(alice, { assigneeMemberId: s.bob.memberId });
    expect(await notificationsFor(s.bob.memberId)).toHaveLength(1);

    // Re-assigning from Bob to Carol tells Carol, not Bob.
    await update(alice, made.issueId, { assigneeMemberId: s.carol.memberId });
    expect((await notificationsFor(s.bob.memberId)).length).toBe(1);
    expect((await notificationsFor(s.carol.memberId)).map((row) => row.kind)).toEqual(["assigned"]);

    // Status change: Alice (creator and actor) is suppressed; Carol (assignee) is subscribed.
    await update(alice, made.issueId, { statusId: doing.id });
    const carolRows = await notificationsFor(s.carol.memberId);
    expect(carolRows.map((row) => [row.kind, row.bucket])).toEqual([
      ["assigned", "waiting"],
      ["status_changed", "subscribed"],
    ]);
    expect(carolRows[1]).toMatchObject({
      issueId: made.issueId,
      issueKey: made.key,
      issueTitle: "An issue",
      actorMemberId: s.alice.memberId,
    });
    expect(await notificationsFor(s.alice.memberId)).toEqual([]);

    // Bob updates the status: the creator Alice is notified (subscribed), Bob (actor) is not.
    await update(bob, made.issueId, { statusId: todo.id });
    expect((await notificationsFor(s.alice.memberId)).map((row) => row.kind)).toEqual([
      "status_changed",
    ]);
    expect((await notificationsFor(s.alice.memberId))[0]!.bucket).toBe("subscribed");
    expect((await notificationsFor(s.bob.memberId)).length).toBe(1);
  });

  it("does not notify for an issue with no other stakeholder", async () => {
    const { s, alice, notificationsFor, create, update, doing } = await setup();
    const made = await create(alice);
    await update(alice, made.issueId, { statusId: doing.id });
    expect(await notificationsFor(s.alice.memberId)).toEqual([]);
    expect(await notificationsFor(s.bob.memberId)).toEqual([]);
  });

  it("notifies issue assignee and creator on a comment, with mentions going to Waiting on you", async () => {
    const { s, alice, bob, comment, notificationsFor, create } = await setup();
    const made = await create(alice, { assigneeMemberId: s.bob.memberId });
    // Bob is the assignee and the actor; Alice created it, so she hears.
    await comment(bob, made.issueId, "Looks good to me");
    const aliceRows = await notificationsFor(s.alice.memberId);
    expect(aliceRows).toHaveLength(1);
    expect(aliceRows[0]).toMatchObject({
      kind: "commented",
      bucket: "subscribed",
      preview: "Looks good to me",
      issueId: made.issueId,
    });
    // Carol is not on the issue: no notification.
    expect(await notificationsFor(s.carol.memberId)).toEqual([]);

    // Alice mentions Bob by display name: Bob gets a waiting mention instead of a subscribed one.
    await comment(alice, made.issueId, "Please check @Bob this one");
    const bobRows = await notificationsFor(s.bob.memberId);
    expect(bobRows.at(-1)).toMatchObject({
      kind: "mentioned",
      bucket: "waiting",
      preview: "Please check @Bob this one",
    });
    // A mention of someone not on the issue is not notified.
    await comment(alice, made.issueId, "cc @Carol");
    expect(await notificationsFor(s.carol.memberId)).toEqual([]);
    // A substring that only starts like the name is not a mention.
    await comment(alice, made.issueId, "Thanks @Bobby");
    expect((await notificationsFor(s.bob.memberId)).at(-1)).toMatchObject({
      kind: "commented",
      bucket: "subscribed",
    });
  });

  it("does not notify on a doc comment", async () => {
    const { s, alice, notificationsFor } = await setup();
    const docId = newLogicalId();
    await alice.mutation(api.docs.createDoc, {
      workspaceId: s.workspaceId,
      operationId: newLogicalId(),
      docId,
      scopeKey: `team:${s.teamA}`,
      title: "A doc",
    });
    await alice.mutation(api.comments.addComment, {
      workspaceId: s.workspaceId,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      body: "hi",
    });
    expect(await notificationsFor(s.alice.memberId)).toEqual([]);
    expect(await notificationsFor(s.bob.memberId)).toEqual([]);
  });

  it("notifies the assignee when an agent claims and releases a lease, never the delegating member", async () => {
    const { t, s, alice, notificationsFor, create } = await setup();
    const made = await create(alice, { assigneeMemberId: s.bob.memberId });
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      name: "Builder",
    });
    const claimed = await runAsAgent(t, agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, made.issueId),
        operationId: newLogicalId(),
        tokenHash: "hash-a",
      }),
    );
    expect(claimed.replayed).toBe(false);
    const bobRows = await notificationsFor(s.bob.memberId);
    expect(bobRows.at(-1)).toMatchObject({
      kind: "agent_lease",
      bucket: "waiting",
      actorMemberId: s.alice.memberId,
      actorAgentName: "Builder",
      issueId: made.issueId,
      preview: "Claimed the lease",
    });
    // Alice delegated the agent: she is not notified about her own agent's action.
    expect(await notificationsFor(s.alice.memberId)).toEqual([]);

    await runAsAgent(t, agent.keyHash, async (ctx) =>
      releaseAgentLease(ctx, ctx.access, {
        issueId: made.issueId,
        operationId: newLogicalId(),
        tokenHash: "hash-a",
      }),
    );
    const bobRowsAfter = await notificationsFor(s.bob.memberId);
    expect(bobRowsAfter.map((row) => row.kind)).toEqual(["assigned", "agent_lease", "agent_lease"]);
    expect(bobRowsAfter.at(-1)).toMatchObject({
      actorAgentName: "Builder",
      preview: "Released the lease",
    });
  });

  it("attributes a member force release to the member and says the lease was stopped", async () => {
    const { t, s, w, alice, olivia, notificationsFor, create } = await setup();
    const made = await create(alice, { assigneeMemberId: s.bob.memberId });
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      name: "Builder",
    });
    await runAsAgent(t, agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, made.issueId),
        operationId: newLogicalId(),
        tokenHash: "hash-a",
      }),
    );
    await olivia.mutation(api.issues.releaseLease, {
      ...w,
      operationId: newLogicalId(),
      issueId: made.issueId,
    });
    const last = (await notificationsFor(s.bob.memberId)).at(-1)!;
    expect(last).toMatchObject({
      kind: "agent_lease",
      actorMemberId: s.olivia.memberId,
      preview: "Stopped Builder's lease",
    });
    expect(last).not.toHaveProperty("actorAgentName");
  });

  it("stops notifying a recipient who lost access to the issue's team", async () => {
    const {
      t,
      s,
      w,
      alice,
      bob,
      olivia,
      notificationsFor,
      create,
      comment,
      update,
      doing,
      bootstrapAll,
      mark,
    } = await setup();
    const made = await create(alice, { assigneeMemberId: s.bob.memberId });
    expect(await notificationsFor(s.bob.memberId)).toHaveLength(1);
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.bob.memberId,
    });
    // Comment, status change and agent lease all try to notify Bob, who can no longer read team A.
    await comment(alice, made.issueId, "New secret title details");
    await update(alice, made.issueId, { statusId: doing.id });
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      name: "Builder",
    });
    await runAsAgent(t, agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, made.issueId),
        operationId: newLogicalId(),
        tokenHash: "hash-a",
      }),
    );
    expect(await notificationsFor(s.bob.memberId)).toHaveLength(1);
    // The old row stays in the database but is hidden from Bob's guarded reads and bootstrap.
    const bobIdentity = {
      tokenIdentifier: s.bob.identity.tokenIdentifier,
      email: s.bob.identity.email,
      name: null,
    };
    await t.run(async (ctx) => {
      const guarded = await buildGuardedCtx(ctx, bobIdentity, s.workspaceId);
      expect(await guarded.db.query("notifications").collect()).toEqual([]);
    });
    const boot = await bootstrapAll(bob, `user:${s.bob.memberId}`);
    expect(boot.rows.filter((row) => row.table === "notifications")).toEqual([]);
    const oldNotification = (await notificationsFor(s.bob.memberId))[0]!;
    await expect(mark(bob, "markRead", oldNotification.id)).rejects.toMatchObject(
      code("NOT_FOUND"),
    );
  });

  it("does not notify leases on an unassigned issue", async () => {
    const { t, s, alice, notificationsFor, create } = await setup();
    const made = await create(alice);
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      name: "Builder",
    });
    await runAsAgent(t, agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, made.issueId),
        operationId: newLogicalId(),
        tokenHash: "hash-a",
      }),
    );
    expect(await notificationsFor(s.alice.memberId)).toEqual([]);
    expect(await notificationsFor(s.bob.memberId)).toEqual([]);
  });
});

describe("notifications: member-only isolation and agent refusal", () => {
  it("an agent can neither read nor write notifications, personalScope or not", async () => {
    const { t, s, alice, create } = await setup();
    await create(alice, { assigneeMemberId: s.bob.memberId });
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      personalScope: true,
    });
    await runAsAgent(t, agent.keyHash, async (ctx) => {
      expect(await ctx.db.query("notifications").collect()).toEqual([]);
      const notification = (await ctx.rawDb.query("notifications").first())!;
      await expect(
        markRead(ctx, ctx.access, { operationId: newLogicalId(), notificationId: notification.id }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
      await expect(
        markUnread(ctx, ctx.access, {
          operationId: newLogicalId(),
          notificationId: notification.id,
        }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
      await expect(
        markAllRead(ctx, ctx.access, { operationId: newLogicalId() }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
      await expect(
        archiveNotification(ctx, ctx.access, {
          operationId: newLogicalId(),
          notificationId: notification.id,
        }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
      await expect(
        ctx.db.insert("notifications", {
          id: newLogicalId(),
          workspaceId: s.workspaceId,
          scopeKey: `user:${s.bob.memberId}`,
          rev: 1,
          createdAt: 1,
          updatedAt: 1,
          createdBy: { kind: "agent", id: agent.agentId },
          recipientMemberId: s.bob.memberId,
          kind: "assigned",
          bucket: "waiting",
          issueId: newLogicalId(),
          teamId: s.teamA,
          issueTitle: "x",
        }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
    });
  });

  it("the policy db hides another member's notification and refuses their scope", async () => {
    const { t, s, alice, create } = await setup();
    await create(alice, { assigneeMemberId: s.bob.memberId });
    const bobIdentity = {
      tokenIdentifier: s.bob.identity.tokenIdentifier,
      email: s.bob.identity.email,
      name: null,
    };
    const aliceIdentity = {
      tokenIdentifier: s.alice.identity.tokenIdentifier,
      email: s.alice.identity.email,
      name: null,
    };
    const adminIdentity = {
      tokenIdentifier: s.carol.identity.tokenIdentifier,
      email: s.carol.identity.email,
      name: null,
    };
    await t.run(async (ctx) => {
      const asBob = await buildGuardedCtx(ctx, bobIdentity, s.workspaceId);
      expect(await asBob.db.query("notifications").collect()).toHaveLength(1);
      const asAlice = await buildGuardedCtx(ctx, aliceIdentity, s.workspaceId);
      expect(await asAlice.db.query("notifications").collect()).toEqual([]);
      await expect(
        asAlice.db.insert("notifications", {
          id: newLogicalId(),
          workspaceId: s.workspaceId,
          scopeKey: `user:${s.bob.memberId}`,
          rev: 1,
          createdAt: 1,
          updatedAt: 1,
          createdBy: { kind: "member", id: s.alice.memberId },
          recipientMemberId: s.bob.memberId,
          actorMemberId: s.alice.memberId,
          kind: "assigned",
          bucket: "waiting",
          issueId: newLogicalId(),
          teamId: s.teamA,
          issueTitle: "x",
        }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
      // Even a workspace admin does not read another member's Inbox.
      const asAdmin = await buildGuardedCtx(ctx, adminIdentity, s.workspaceId);
      expect(await asAdmin.db.query("notifications").collect()).toEqual([]);
    });
  });

  it("another member cannot mark or archive someone else's notification", async () => {
    const { t, s, alice, bob, carol, create, mark } = await setup();
    await create(alice, { assigneeMemberId: s.bob.memberId });
    const notification = (await t.run((ctx) => ctx.db.query("notifications").first()))!;
    for (const who of [alice, carol]) {
      await expect(mark(who, "markRead", notification.id)).rejects.toMatchObject(code("NOT_FOUND"));
      await expect(mark(who, "archiveNotification", notification.id)).rejects.toMatchObject(
        code("NOT_FOUND"),
      );
    }
    // Bob, the recipient, can.
    await mark(bob, "markRead", notification.id);
  });
});

describe("notifications: read/archive transitions", () => {
  async function seeded() {
    const x = await setup();
    const made = await x.create(x.alice, { assigneeMemberId: x.s.bob.memberId });
    const notification = (await x.notificationsFor(x.s.bob.memberId))[0]!;
    return { ...x, made, notification };
  }

  it("markRead sets readAt, bumps rev and operation; replays and no-ops do not write again", async () => {
    const { s, bob, notification, mark, notificationsFor, operationsFor } = await seeded();
    const operationId = newLogicalId();
    expect(await mark(bob, "markRead", notification.id, operationId)).toEqual({ rev: 2 });
    const [read] = await notificationsFor(s.bob.memberId);
    expect(read).toMatchObject({ id: notification.id, rev: 2, readAt: expect.any(Number) });
    const ops = await operationsFor(`user:${s.bob.memberId}`);
    expect(ops.map((op) => op.kind)).toEqual(["create", "update"]);
    expect(ops[1]).toMatchObject({
      operationId,
      rootKind: "notification",
      rootId: notification.id,
      rootRev: 2,
      patch: { readAt: expect.any(Number), updatedAt: expect.any(Number) },
    });
    // Same operationId: replay without new writes.
    expect(await mark(bob, "markRead", notification.id, operationId)).toEqual({ rev: 2 });
    // New operationId on an already-read row: no state change, one no-op operation records the id.
    expect(await mark(bob, "markRead", notification.id)).toEqual({ rev: 2 });
    expect(await operationsFor(`user:${s.bob.memberId}`)).toHaveLength(3);
    // A no-op retry after another device changed the row replays instead of applying again.
    const noopId = newLogicalId();
    expect(await mark(bob, "markRead", notification.id, noopId)).toEqual({ rev: 2 });
    await mark(bob, "markUnread", notification.id);
    expect((await notificationsFor(s.bob.memberId))[0]!.readAt).toBeUndefined();
    await mark(bob, "markRead", notification.id, noopId);
    expect((await notificationsFor(s.bob.memberId))[0]!.readAt).toBeUndefined();
  });

  it("markUnread clears readAt with a null patch and is idempotent", async () => {
    const { s, bob, notification, mark, notificationsFor, operationsFor } = await seeded();
    await mark(bob, "markRead", notification.id);
    expect(await mark(bob, "markUnread", notification.id)).toEqual({ rev: 3 });
    const [unread] = await notificationsFor(s.bob.memberId);
    expect(unread!.readAt).toBeUndefined();
    expect(unread!.rev).toBe(3);
    const ops = await operationsFor(`user:${s.bob.memberId}`);
    expect(ops.at(-1)).toMatchObject({
      kind: "update",
      rootKind: "notification",
      rootRev: 3,
      patch: { readAt: null, updatedAt: expect.any(Number) },
    });
    expect(await mark(bob, "markUnread", notification.id)).toEqual({ rev: 3 });
    // The no-op records its operation id; a fresh id after a state change is still a no-op.
    expect(await operationsFor(`user:${s.bob.memberId}`)).toHaveLength(4);
  });

  it("archiveNotification archives with an archive operation and blocks later read changes", async () => {
    const { w, s, bob, notification, mark, notificationsFor, operationsFor } = await seeded();
    const operationId = newLogicalId();
    expect(await mark(bob, "archiveNotification", notification.id, operationId)).toBeNull();
    expect(await mark(bob, "archiveNotification", notification.id, operationId)).toBeNull();
    const [archived] = await notificationsFor(s.bob.memberId);
    expect(archived!.archivedAt).toBeTypeOf("number");
    expect(archived!.rev).toBe(2);
    const ops = await operationsFor(`user:${s.bob.memberId}`);
    expect(ops.map((op) => op.kind)).toEqual(["create", "archive"]);
    expect(ops[1]).toMatchObject({ operationId, rootKind: "notification", rootRev: 2 });
    await expect(
      bob.mutation(api.notifications.markRead, {
        ...w,
        operationId: newLogicalId(),
        notificationId: notification.id,
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
  });

  it("markAllRead marks only the caller's live unread rows, once, with derived operation ids", async () => {
    const { s, alice, bob, notificationsFor, operationsFor, create, mark } = await seeded();
    // Two more notifications for Bob: one read, one archived, plus Alice's own from a new issue.
    const second = await create(alice, { assigneeMemberId: s.bob.memberId });
    const third = await create(alice, { assigneeMemberId: s.bob.memberId });
    const bobRows = await notificationsFor(s.bob.memberId);
    expect(bobRows).toHaveLength(3);
    const readRow = bobRows.find((row) => row.issueId === second.issueId)!;
    await mark(bob, "markRead", readRow.id);
    const archivedRow = bobRows.find((row) => row.issueId === third.issueId)!;
    await mark(bob, "archiveNotification", archivedRow.id);
    const aliceBefore = (await notificationsFor(s.alice.memberId)).length;

    const operationId = newLogicalId();
    const beforeOps = await operationsFor(`user:${s.bob.memberId}`);
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId,
      }),
    ).toEqual({ updated: 1, hasMore: false });
    const after = await notificationsFor(s.bob.memberId);
    expect(after.filter((row) => row.archivedAt === undefined && row.readAt === undefined)).toEqual(
      [],
    );
    const newOps = (await operationsFor(`user:${s.bob.memberId}`)).slice(beforeOps.length);
    expect(newOps).toHaveLength(1);
    expect(newOps[0]).toMatchObject({ operationId, rootKind: "notification", kind: "update" });

    // Replay: no further writes and `updated: 0`.
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId,
      }),
    ).toEqual({ updated: 0, hasMore: false });
    expect((await operationsFor(`user:${s.bob.memberId}`)).length).toBe(beforeOps.length + 1);
    // Alice's notifications are untouched.
    expect((await notificationsFor(s.alice.memberId)).length).toBe(aliceBefore);
  });

  it("markAllRead writes one operation per changed row with derived ids", async () => {
    const { s, alice, bob, create, operationsFor, notificationsFor } = await setup();
    const a = await create(alice, { assigneeMemberId: s.bob.memberId });
    const b = await create(alice, { assigneeMemberId: s.bob.memberId });
    const ids = (await notificationsFor(s.bob.memberId)).map((row) => row.id);
    const operationId = newLogicalId();
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId,
      }),
    ).toEqual({ updated: 2, hasMore: false });
    const rows = (await operationsFor(`user:${s.bob.memberId}`)).filter(
      (op) => op.kind === "update",
    );
    expect(rows).toHaveLength(2);
    const operationIds = rows.map((op) => op.operationId);
    expect(operationIds).toContain(operationId);
    expect(rows.map((op) => op.rootId).sort()).toEqual([...ids].sort());
    for (const op of rows) {
      expect(op.operationId === operationId || op.operationId.startsWith(`${operationId}:`)).toBe(
        true,
      );
    }
    void a;
    void b;
  });

  it("markAllRead on an empty unread set consumes its operationId so a retry does not mark later rows", async () => {
    const { s, alice, bob, create, mark, notificationsFor, operationsFor } = await seeded();
    await mark(bob, "markRead", (await notificationsFor(s.bob.memberId))[0]!.id);
    const operationId = newLogicalId();
    const beforeOps = await operationsFor(`user:${s.bob.memberId}`);
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId,
      }),
    ).toEqual({ updated: 0, hasMore: false });
    const markerOps = await operationsFor(`user:${s.bob.memberId}`);
    expect(markerOps.length).toBe(beforeOps.length + 1);
    const marker = markerOps.at(-1)!;
    const existingRow = (await notificationsFor(s.bob.memberId))[0]!;
    expect(marker).toMatchObject({
      operationId,
      kind: "update",
      rootKind: "notification",
      rootId: existingRow.id,
      rootRev: existingRow.rev,
    });
    // A new notification arrives, then the same call is retried: it must not mark it read.
    const fresh = await create(alice, { assigneeMemberId: s.bob.memberId });
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId,
      }),
    ).toEqual({ updated: 0, hasMore: false });
    const row = (await notificationsFor(s.bob.memberId)).find(
      (entry) => entry.issueId === fresh.issueId,
    )!;
    expect(row.readAt).toBeUndefined();
  });

  it("markAllRead accepts bounded notificationIds chunks and caps the unbounded scan", async () => {
    const { t, s, alice, bob, carol, create, notificationsFor } = await setup();
    await create(alice, { assigneeMemberId: s.bob.memberId });
    await create(alice, { assigneeMemberId: s.bob.memberId });
    const bobRows = await notificationsFor(s.bob.memberId);
    // A chunk marks only the ids it names.
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId: newLogicalId(),
        notificationIds: [bobRows[0]!.id],
      }),
    ).toEqual({ updated: 1, hasMore: false });
    const afterChunk = await notificationsFor(s.bob.memberId);
    expect(afterChunk.filter((row) => row.readAt === undefined)).toHaveLength(1);
    // Another member's id is ignored, and more than the cap is refused.
    const carolIssue = await create(alice, { assigneeMemberId: s.carol.memberId });
    const carolRow = (await notificationsFor(s.carol.memberId)).find(
      (row) => row.issueId === carolIssue.issueId,
    )!;
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId: newLogicalId(),
        notificationIds: [carolRow.id],
      }),
    ).toEqual({ updated: 0, hasMore: false });
    await expect(
      bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId: newLogicalId(),
        notificationIds: Array.from({ length: 101 }, () => newLogicalId()),
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    // The default scan is bounded at 100 and tells the caller there is more.
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let index = 0; index < 101; index += 1) {
        await ctx.db.insert("notifications", {
          id: newLogicalId(),
          workspaceId: s.workspaceId,
          scopeKey: `user:${s.bob.memberId}`,
          rev: 1,
          createdAt: now + index,
          updatedAt: now + index,
          createdBy: { kind: "member", id: s.alice.memberId },
          recipientMemberId: s.bob.memberId,
          actorMemberId: s.alice.memberId,
          kind: "assigned",
          bucket: "waiting",
          issueId: newLogicalId(),
          teamId: s.teamA,
          issueTitle: `Backlog ${index}`,
        });
      }
    });
    const first = await bob.mutation(api.notifications.markAllRead, {
      workspaceId: s.workspaceId,
      operationId: newLogicalId(),
    });
    expect(first.updated).toBeGreaterThanOrEqual(100);
    expect(first.hasMore).toBe(true);
    let remaining = 0;
    while (remaining === 0) {
      const next = await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId: newLogicalId(),
      });
      remaining = next.updated;
      if (!next.hasMore) break;
    }
    expect(remaining).toBeLessThanOrEqual(100);
    void carol;
  });

  it("markAllRead on a scope with no notifications records a marker the workspace root can skip", async () => {
    const { s, bob, create, operationsFor } = await setup();
    void create;
    const operationId = newLogicalId();
    expect(
      await bob.mutation(api.notifications.markAllRead, {
        workspaceId: s.workspaceId,
        operationId,
      }),
    ).toEqual({ updated: 0, hasMore: false });
    const ops = await operationsFor(`user:${s.bob.memberId}`);
    const marker = ops.find((op) => op.operationId === operationId)!;
    expect(marker).toMatchObject({
      kind: "update",
      rootKind: "workspace",
      rootId: s.workspaceId,
      rootRev: 0,
      entityKind: "workspace",
      patch: {},
    });
  });

  it("refuses a reused operationId for another notification or kind", async () => {
    const { s, alice, bob, create, mark, notificationsFor } = await setup();
    await create(alice, { assigneeMemberId: s.bob.memberId });
    await create(alice, { assigneeMemberId: s.bob.memberId });
    const [first, second] = await notificationsFor(s.bob.memberId);
    const operationId = newLogicalId();
    await mark(bob, "markRead", first!.id, operationId);
    await expect(mark(bob, "markRead", second!.id, operationId)).rejects.toMatchObject(
      code("CONFLICT"),
    );
    await expect(mark(bob, "archiveNotification", first!.id, operationId)).rejects.toMatchObject(
      code("CONFLICT"),
    );
  });
});

describe("notifications: sync feed", () => {
  it("serves notification rows and operations only in the recipient's user scope", async () => {
    const { s, alice, bob, create, bootstrapAll, pull, heads } = await setup();
    const made = await create(alice, { assigneeMemberId: s.bob.memberId });
    const bobScope = `user:${s.bob.memberId}`;
    const boot = await bootstrapAll(bob, bobScope);
    const bobHeads = await heads(bob);
    const aliceHeads = await heads(alice);
    const notificationRows = boot.rows.filter((row) => row.table === "notifications");
    expect(notificationRows).toHaveLength(1);
    expect(notificationRows[0]!.row).toMatchObject({
      issueId: made.issueId,
      recipientMemberId: s.bob.memberId,
    });
    const pulled = await pull(bob, bobHeads.accessVersion, { [bobScope]: 0 });
    expect(pulled.kind).toBe("ok");
    if (pulled.kind === "ok") {
      const scope = pulled.scopes.find((entry) => entry.scopeKey === bobScope)!;
      const createOp = scope.ops.find(
        (op) => op.rootKind === "notification" && op.kind === "create",
      );
      expect(createOp).toBeDefined();
      expect((createOp!.patch as { issueId?: string }).issueId).toBe(made.issueId);
    }
    const alicePull = await pull(alice, aliceHeads.accessVersion, {
      [`user:${s.alice.memberId}`]: 0,
    });
    if (alicePull.kind === "ok") {
      const scope = alicePull.scopes.find((entry) => entry.scopeKey === `user:${s.alice.memberId}`);
      expect(scope?.ops.some((op) => op.rootKind === "notification")).toBe(false);
    }
  });
});
