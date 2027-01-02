import { Presence } from "@convex-dev/presence";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recipientKey } from "../convex/lib/rateLimits";
import { api, components, internal } from "../convex/_generated/api";
import crons from "../convex/crons";
import { componentDocId, presenceRoomId } from "../convex/lib/docOt";
import {
  authRows,
  buildPersonWorld,
  EMAIL,
  everyStoredString,
  holding,
  listMemberNames,
  NAME,
  OTHER_EMAIL,
  personIdentity,
  SITE,
  signUp,
  userIdOf,
} from "./accountWorld";
import { markDeleting } from "./deletionHelpers";
import { allRows, drain } from "./deletionWorld";
import { identityFor, type TestConvex } from "./helpers";
import { browser } from "./twoStepHelpers";

vi.setConfig({ testTimeout: 120_000 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type World = Awaited<ReturnType<typeof buildPersonWorld>>;

const request = (t: TestConvex, confirmEmail?: string) =>
  t.action(internal.accountDeletion.deleteAccount, {
    email: EMAIL,
    operatorEmail: "operator@rumik.example",
    ...(confirmEmail === undefined ? {} : { confirmEmail }),
  });

async function deleteAndWait(t: TestConvex) {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const result = await request(t, EMAIL);
  await drain(t);
  return result;
}

const seedDeletion = (t: TestConvex, userId: string) =>
  t.run((ctx) =>
    ctx.db.insert("accountDeletions", {
      userId,
      requestedAt: Date.now(),
      sessionTokens: [],
      workspaces: [],
    }),
  );

const agentCall = (world: World) =>
  world.t.fetch("/agent/v1/agent.whoami", {
    method: "POST",
    headers: {
      authorization: `Bearer ${world.acme.agentToken}`,
      "content-type": "application/json",
    },
    body: "{}",
  });

const addAuthRow = (t: TestConvex, model: "session" | "verification", data: object) =>
  t.run((ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model,
        data: {
          expiresAt: Date.now() + 6e7,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          ...data,
        },
      },
    } as never),
  );

const needlesFor = (world: World) => ["marisol", "quintero", `${SITE}|${world.userId}`];

const chains = (t: TestConvex) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => /(erase|revoke)Batch/.test(job.name) && job.state.kind === "pending",
    ),
  );

describe("asking for an account deletion", () => {
  it("only counts until the email is typed again, and changes nothing", async () => {
    const world = await buildPersonWorld();
    const before = await allRows(world.t);
    const authBefore = await authRows(world.t);

    const result = await request(world.t);

    expect(result.dryRun).toBe(true);
    expect(result.userId).toBe(world.userId);
    for (const table of [
      "members",
      "docs",
      "notes",
      "noteBodies",
      "notifications",
      "operations",
      "invitations",
      "signupAllowlist",
      "attachments",
      "betterAuth.session",
      "betterAuth.verification",
    ]) {
      expect(result.rows[table], table).toBeGreaterThan(0);
    }
    expect(await allRows(world.t)).toEqual(before);
    expect(await authRows(world.t)).toEqual(authBefore);
  });

  it("refuses an email typed differently", async () => {
    const world = await buildPersonWorld();
    await expect(request(world.t, OTHER_EMAIL)).rejects.toThrow(/confirmEmail/);
    expect((await authRows(world.t))["user"]).toHaveLength(2);
  });

  it("refuses the owner of a workspace and names each one", async () => {
    const world = await buildPersonWorld();
    await world.t.run(async (ctx) => {
      for (const { member } of [world.acme, world.globex]) {
        const row = await ctx.db
          .query("members")
          .withIndex("by_logical_id", (q) => q.eq("id", member))
          .first();
        await ctx.db.patch(row!._id, { role: "owner" });
      }
    });
    const before = await allRows(world.t);

    await expect(request(world.t, EMAIL)).rejects.toThrow(/acme.*globex/s);
    await expect(request(world.t)).rejects.toThrow(/acme.*globex/s);

    expect(await allRows(world.t)).toEqual(before);
    expect((await authRows(world.t))["session"]!.length).toBeGreaterThan(0);
  });
});

describe("deleting an account", () => {
  it("leaves no store holding the email, the name or the token identifier", async () => {
    const world = await buildPersonWorld();
    const mention = newLogicalId();
    await world.t.run(async (ctx) => {
      await ctx.db.insert("comments", {
        id: mention,
        workspaceId: world.acme.workspaceId,
        rootKind: "issue",
        rootId: world.acme.issue,
        body: `@${NAME} please check`,
        author: { kind: "member", id: world.acme.member2 },
        createdAt: Date.now(),
      });
    });
    await world.t.action(internal.workspaceExport.exportWorkspace, {
      slug: "acme",
      confirmSlug: "acme",
    });
    expect(holding(await everyStoredString(world.t), needlesFor(world)).length).toBeGreaterThan(20);
    const before = await allRows(world.t);

    await deleteAndWait(world.t);

    expect(holding(await everyStoredString(world.t, [mention]), needlesFor(world))).toEqual([]);
    const after = await allRows(world.t);
    expect(after.comments.find((c) => c["id"] === mention)?.["body"]).toBe(`@${NAME} please check`);
    expect((await authRows(world.t))["user"]!.map((u) => u["email"])).toEqual([OTHER_EMAIL]);
    const mailBuckets = async (email: string) => {
      const recipient = await recipientKey(email);
      return after.rateLimits.filter((r) => String(r["key"]).startsWith(recipient));
    };
    expect(await mailBuckets(EMAIL)).toEqual([]);
    expect((await mailBuckets(OTHER_EMAIL)).length).toBeGreaterThanOrEqual(4);

    for (const own of [world.acme, world.globex]) {
      const mine = `user:${own.member}`;
      for (const table of [
        "docs",
        "docFolders",
        "labels",
        "projects",
        "views",
        "notes",
        "noteBodies",
        "memberPrefs",
        "notifications",
        "changesets",
        "changesetOps",
        "docPublishUndos",
        "docDraftVersions",
        "docDraftVersionBodies",
        "operations",
        "scopeSequences",
      ] as const) {
        const left = after[table].filter(
          (row) => row["workspaceId"] === own.workspaceId && row["scopeKey"] === mine,
        );
        expect(left, `${own.slug}.${table}`).toEqual([]);
      }
      expect(after.comments.some((c) => c["body"] === `parked-note-${own.slug}`)).toBe(false);
      expect(after.issues.some((i) => i["id"] === own.ownRows["privateIssue"])).toBe(false);
      expect(after.comments.some((c) => c["rootId"] === own.ownRows["privateIssue"])).toBe(false);
      expect(after.teamJoinRequests.filter((r) => r["memberId"] === own.member)).toEqual([]);
      for (const table of [
        "teamMembers",
        "externalIdentities",
        "githubOAuthStates",
        "workspaceExportFiles",
      ] as const) {
        expect(
          after[table].filter((row) => row["workspaceId"] === own.workspaceId),
          `${own.slug}.${table}`,
        ).toEqual([]);
      }
      expect(after.attachments.map((a) => a["id"])).not.toEqual(
        expect.arrayContaining([own.ownRows["privateFile"]]),
      );
      for (const file of ["privateFile", "pendingFile", "remoteFile"]) {
        expect(after.attachments.some((a) => a["id"] === own.ownRows[file])).toBe(false);
      }
      expect(after.attachments.some((a) => a["id"] === own.attachment)).toBe(true);
      expect(
        await world.t.run((ctx) =>
          ctx.runQuery(components.prosemirrorSync.lib.latestVersion, {
            id: componentDocId(own.privateDoc, 0),
          }),
        ),
      ).toBeNull();
      expect(after.bodies.some((b) => b["rootId"] === own.privateDoc)).toBe(false);
      expect(after.comments.some((c) => c["rootId"] === own.privateDoc)).toBe(false);
      expect(after.rateLimits.map((r) => r["key"])).not.toEqual(
        expect.arrayContaining([own.agentKey]),
      );
      expect(after.rateLimits.filter((r) => String(r["key"]).includes(own.member))).toEqual([]);
      expect(after.rateLimits.filter((r) => String(r["key"]).includes(own.agent))).toEqual([]);
      expect(after.rateLimits.filter((r) => r["key"] === world.userId)).toEqual([]);
      expect(after.rateLimits.filter((r) => r["name"] === "invitationCreatesByUser")).toEqual([]);
      expect(after.rateLimits.filter((r) => r["name"] === "invitationMailsByRecipient")).toEqual(
        [],
      );

      expect(after.members.find((m) => m["id"] === own.member)).toMatchObject({
        status: "removed",
        displayName: "Deleted user",
        email: "",
        userId: `deleted:${own.member}`,
      });
      expect(after.agents.find((a) => a["id"] === own.agent)).toMatchObject({
        status: "archived",
        name: "Deleted agent",
      });
      expect(after.agentKeys.find((k) => k["id"] === own.agentKey)?.["revokedAt"]).toBeDefined();
      expect(after.issueLeases.find((l) => l["issueId"] === own.issue)?.["holder"]).toBeUndefined();

      expect(after.issues.find((i) => i["id"] === own.ownRows["sharedIssue"])).toEqual(
        before.issues.find((i) => i["id"] === own.ownRows["sharedIssue"]),
      );
      expect(after.comments.find((c) => c["id"] === own.ownRows["sharedComment"])).toBeDefined();
      expect((await listMemberNames(world.t, own)).get(own.member)).toBe("Deleted user");
    }

    for (const own of [world.acme, world.globex, world.initech]) {
      expect(after.members.find((m) => m["id"] === own.member2)).toEqual(
        before.members.find((m) => m["id"] === own.member2),
      );
    }
    expect(after.docs.filter((d) => d["workspaceId"] === world.initech.workspaceId)).toEqual(
      before.docs.filter((d) => d["workspaceId"] === world.initech.workspaceId),
    );
    const remote = await world.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((job) => job.name.includes("deleteR2Objects"))
        .flatMap((job) => (job.args[0] as { keys: string[] }).keys),
    );
    expect(remote).toEqual(
      expect.arrayContaining([
        `files/${world.acme.ownRows["remoteFile"]}`,
        `files/${world.globex.ownRows["remoteFile"]}`,
      ]),
    );
  });

  it("leaves a workspace under purge to that purge and appends nothing to it", async () => {
    const world = await buildPersonWorld();
    const { workspaceId, privateDoc, member } = world.acme;
    await markDeleting(world.t, workspaceId);
    await world.t.run(async (ctx) => {
      const row = await ctx.db
        .query("workspaces")
        .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
        .first();
      await ctx.db.patch(row!._id, { deletion: { ...row!.deletion!, purgingAt: Date.now() } });
    });
    const operationsOf = async () =>
      (await allRows(world.t)).operations
        .filter((op) => op["workspaceId"] === workspaceId)
        .map((op) => op["_id"]);
    const before = await operationsOf();

    await deleteAndWait(world.t);

    const after = await allRows(world.t);
    expect(after.docs.some((doc) => doc["id"] === privateDoc)).toBe(true);
    expect((await operationsOf()).filter((id) => !before.includes(id))).toEqual([]);
    expect(after.members.find((m) => m["id"] === member)?.["email"]).toBe("");
    expect(after.accountDeletions.find((d) => d["userId"] === world.userId)).toMatchObject({
      completedAt: expect.any(Number),
    });
  });

  it("sends the other members' replicas the anonymised member", async () => {
    const world = await buildPersonWorld();
    const host = world.t.withIdentity(identityFor("second@acme.example"));
    const workspaceId = world.acme.workspaceId;
    const heads = await host.query(api.sync.syncHeads, { workspaceId });

    await deleteAndWait(world.t);

    const pulled = await host.query(api.sync.syncPull, {
      workspaceId,
      clientAccessVersion: heads.accessVersion,
      cursors: heads.heads,
    });
    if (pulled.kind !== "ok") throw new Error(pulled.kind);
    const ops = pulled.scopes.flatMap((scope) => scope.ops);
    expect(ops).toContainEqual(
      expect.objectContaining({
        rootKind: "member",
        rootId: world.acme.member,
        kind: "update",
        patch: expect.objectContaining({ displayName: "Deleted user", status: "removed" }),
      }),
    );
    expect(JSON.stringify(ops).toLowerCase()).not.toContain("marisol");
    expect(ops.map((op) => `${op.rootKind}:${op.kind}`)).toEqual(
      expect.arrayContaining(["teamMember:exit", "externalIdentity:exit", "notification:update"]),
    );
  });

  it("refuses the old session, the old token and the old agent keys", async () => {
    const world = await buildPersonWorld();
    expect((await agentCall(world)).status).toBe(200);
    expect(await world.first.session()).not.toBeNull();

    await deleteAndWait(world.t);

    expect((await agentCall(world)).status).toBe(401);
    expect(await world.first.session()).toBeNull();
    expect(await world.other.session()).not.toBeNull();
    const stale = world.t.withIdentity(personIdentity(world.userId));
    await expect(
      stale.mutation(api.workspaces.createWorkspace, {
        name: "Invented",
        slug: "invented-after",
        displayName: NAME,
        timezone: "UTC",
        issuePrefix: "INV",
        firstTeam: { name: "Invented", key: "INV" },
      }),
    ).rejects.toThrow(/UNAUTHENTICATED/);
    await expect(stale.query(api.workspaces.listMyWorkspaces, {})).rejects.toThrow(
      /UNAUTHENTICATED/,
    );
    await expect(
      stale.query(api.members.listMembers, { workspaceId: world.acme.workspaceId }),
    ).rejects.toThrow(/UNAUTHENTICATED/);
  });

  it("lets the same email sign up again as somebody with no access to anything old", async () => {
    const world = await buildPersonWorld();
    await deleteAndWait(world.t);
    vi.useRealTimers();

    const next = await signUp(world.t, world.log, EMAIL, "New Person");

    expect(next).not.toBe(world.userId);
    const fresh = browser(world.t, "198.51.100.150");
    expect((await fresh.signIn(EMAIL)).status).toBe(200);
    expect(await fresh.session()).not.toBeNull();
    const identity = world.t.withIdentity(personIdentity(next, EMAIL, "New Person"));
    expect(await identity.query(api.workspaces.listMyWorkspaces, {})).toEqual([]);
    await expect(
      identity.query(api.members.listMembers, { workspaceId: world.acme.workspaceId }),
    ).rejects.toThrow(/FORBIDDEN/);
  });

  it("opens no session for an account that has a deletion record", async () => {
    const world = await buildPersonWorld();
    const otherId = await userIdOf(world.t, OTHER_EMAIL);
    await seedDeletion(world.t, otherId);
    const sessionsOf = async () =>
      (await authRows(world.t))["session"]!.filter((row) => row["userId"] === otherId).length;
    const before = await sessionsOf();

    await browser(world.t, "198.51.100.160").signIn(OTHER_EMAIL);

    expect(await sessionsOf()).toBe(before);
  });
});

describe("running it again", () => {
  it("keeps one chain alive and finishes one that stopped", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await request(world.t, EMAIL);
    await request(world.t, EMAIL);
    const running = await chains(world.t);
    expect(running).toHaveLength(1);

    await world.t.run((ctx) => ctx.scheduler.cancel(running[0]!._id));
    await request(world.t, EMAIL);
    await drain(world.t);

    expect(holding(await everyStoredString(world.t), needlesFor(world))).toEqual([]);
  });

  it("finishes when the rows take many batches, a private doc included", async () => {
    const world = await buildPersonWorld();
    const { workspaceId, privateDoc, member, member2 } = world.acme;
    await world.t.run(async (ctx) => {
      const now = Date.now();
      for (let n = 0; n < 450; n++) {
        await ctx.db.insert("comments", {
          id: newLogicalId(),
          workspaceId,
          rootKind: "doc",
          rootId: privateDoc,
          body: `${NAME} private remark`,
          author: { kind: "member", id: member },
          createdAt: now,
        });
        await ctx.db.insert("operations", {
          workspaceId,
          operationId: newLogicalId(),
          scopeKey: "ws",
          seq: 1000 + n,
          kind: "update",
          rootKind: "member",
          rootId: member,
          rootRev: 1,
          entityKind: "member",
          entityId: member,
          patch: { displayName: NAME, email: EMAIL },
          actor: { kind: "member", id: member },
          source: "web",
          createdAt: now,
        });
      }
      for (let n = 0; n < 120; n++) {
        await ctx.db.insert("invitations", {
          id: newLogicalId(),
          workspaceId,
          email: n % 2 === 0 ? EMAIL : `guest${n}@invited.example`,
          role: "member",
          teamIds: [],
          tokenHash: newLogicalId(),
          invitedBy: n % 2 === 0 ? member2 : member,
          expiresAt: now + 60_000,
          createdAt: now,
        });
      }
    });

    await deleteAndWait(world.t);

    expect(holding(await everyStoredString(world.t), needlesFor(world))).toEqual([]);
    const after = await allRows(world.t);
    expect(after.comments.filter((c) => c["rootId"] === privateDoc)).toEqual([]);
    expect(
      after.invitations.filter((i) => i["invitedBy"] === member && i["revokedAt"] === undefined),
    ).toEqual([]);
  });

  it("survives a batch run twice", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await request(world.t, EMAIL);
    let position: unknown;
    for (let step = 0; step < 40; step++) {
      const args = { userId: world.userId, ...(position === undefined ? {} : { position }) };
      await world.t.mutation(internal.accountDeletion.eraseBatch, args as never);
      const result = await world.t.mutation(internal.accountDeletion.eraseBatch, args as never);
      position = result.next;
      if (result.status !== "more") break;
    }
    await drain(world.t);

    expect(holding(await everyStoredString(world.t), needlesFor(world))).toEqual([]);
    const members = (await allRows(world.t)).members;
    expect(members.find((m) => m["id"] === world.acme.member)?.["rev"]).toBe(2);
  });

  it("reports what is left with the same rules, and nothing once it is done", async () => {
    const world = await buildPersonWorld();
    const planned = await request(world.t);
    expect(
      await world.t.action(internal.accountDeletion.accountDeletionReport, {
        userId: world.userId,
        email: EMAIL,
      }),
    ).toMatchObject({ status: "none", rows: planned.rows, total: planned.total });

    await deleteAndWait(world.t);

    const report = await world.t.action(internal.accountDeletion.accountDeletionReport, {
      userId: world.userId,
      email: EMAIL,
    });
    expect(report).toMatchObject({ status: "completed", total: 0 });
    await expect(request(world.t, EMAIL)).rejects.toThrow(/NOT_FOUND/);
  });

  it("records the request and the completion by the user id only", async () => {
    const world = await buildPersonWorld();
    await deleteAndWait(world.t);

    const events = (await allRows(world.t)).auditEvents.filter((event) =>
      String(event["action"]).startsWith("account.delet"),
    );
    expect(events.map((event) => event["action"])).toEqual([
      "account.deletion_requested",
      "account.deleted",
    ]);
    for (const event of events) {
      expect(event["target"]).toEqual({ kind: "account", id: world.userId });
      expect(JSON.stringify(event)).not.toContain("@");
    }
    await expect(userIdOf(world.t, EMAIL)).rejects.toThrow();
  });
});

describe("as soon as the deletion record exists", () => {
  it("refuses a member call with the old token", async () => {
    const world = await buildPersonWorld();
    await seedDeletion(world.t, world.userId);

    await expect(
      world.t
        .withIdentity(personIdentity(world.userId))
        .query(api.members.listMembers, { workspaceId: world.acme.workspaceId }),
    ).rejects.toThrow(/UNAUTHENTICATED/);
  });

  it("refuses the person's agent keys", async () => {
    const world = await buildPersonWorld();
    await seedDeletion(world.t, world.userId);

    expect((await agentCall(world)).status).toBe(401);
  });

  it("answers no current user", async () => {
    const world = await buildPersonWorld();
    const session = (await authRows(world.t))["session"]!.find(
      (row) => row["userId"] === world.userId,
    )!;
    const identity = world.t.withIdentity({
      ...personIdentity(world.userId),
      sessionId: String(session["_id"]),
    });
    expect(await identity.query(api.auth.getCurrentUser, {})).toMatchObject({ email: EMAIL });

    await seedDeletion(world.t, world.userId);

    expect(await identity.query(api.auth.getCurrentUser, {})).toBeNull();
  });

  it("refuses to make the person an owner", async () => {
    const world = await buildPersonWorld();
    await seedDeletion(world.t, world.userId);

    await expect(
      world.t
        .withIdentity(identityFor("second@acme.example"))
        .mutation(api.members.updateMemberRole, {
          workspaceId: world.acme.workspaceId,
          memberId: world.acme.member,
          role: "owner",
        }),
    ).rejects.toThrow(/CONFLICT/);
  });
});

describe("what counts as the person's", () => {
  it("matches a sign-in record by the exact email, never by a part of it", async () => {
    const world = await buildPersonWorld();
    const rows = [
      { identifier: "invented-longer-value", value: `not-${EMAIL}` },
      { identifier: `prefix-${EMAIL}-suffix`, value: "1" },
      { identifier: EMAIL, value: "2" },
      { identifier: "invented-state", value: JSON.stringify({ link: { email: EMAIL } }) },
      { identifier: "trust-device-invented", value: world.userId },
    ];
    for (const row of rows) await addAuthRow(world.t, "verification", row);

    await deleteAndWait(world.t);

    const left = (await authRows(world.t))["verification"]!.map((row) => row["identifier"]);
    expect(rows.map((row) => row.identifier).filter((id) => left.includes(id))).toEqual([
      "invented-longer-value",
      `prefix-${EMAIL}-suffix`,
    ]);
  });

  it("leaves another account's member row that carries the same email", async () => {
    const world = await buildPersonWorld();
    const otherId = await userIdOf(world.t, OTHER_EMAIL);
    const { workspaceId, member, member2 } = world.initech;
    await world.t.run(async (ctx) => {
      const rows = await ctx.db
        .query("members")
        .withIndex("by_ws_user", (q) => q.eq("workspaceId", workspaceId))
        .collect();
      const theirs = rows.find((row) => row.id === member2)!;
      const stale = rows.find((row) => row.id === member)!;
      await ctx.db.patch(theirs._id, { userId: `${SITE}|${otherId}`, email: EMAIL });
      await ctx.db.patch(stale._id, {
        userId: `${SITE}|invented-gone-user`,
        email: EMAIL,
        role: "member",
      });
    });
    const memberRow = async (id: string) =>
      (await allRows(world.t)).members.find((row) => row["id"] === id);
    const before = await memberRow(member2);

    await world.t.action(internal.accountExport.exportAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    const exported = (await allRows(world.t)).accountExportFiles.filter(
      (file) => file["userId"] === world.userId && file["table"] === "members",
    );
    expect(exported).toHaveLength(3);
    await deleteAndWait(world.t);

    expect(await memberRow(member2)).toEqual(before);
    expect(await memberRow(member)).toMatchObject({ email: "", status: "removed" });
  });

  it("refuses an empty email", async () => {
    const world = await buildPersonWorld();
    await expect(
      world.t.action(internal.accountDeletion.deleteAccount, { email: "  " }),
    ).rejects.toThrow(/VALIDATION/);
    await expect(
      world.t.action(internal.accountExport.exportAccount, { email: "" }),
    ).rejects.toThrow(/VALIDATION/);
    await expect(
      world.t.action(internal.accountDeletion.accountDeletionReport, {
        userId: world.userId,
        email: " ",
      }),
    ).rejects.toThrow(/VALIDATION/);
  });

  it("stops when the deployment's site URL is not set", async () => {
    const world = await buildPersonWorld();
    vi.stubEnv("CONVEX_SITE_URL", "");

    await expect(request(world.t)).rejects.toThrow(/CONVEX_SITE_URL/);
  });
});

describe("work larger than one transaction", () => {
  it("revokes sign-in first and pages through the rest", async () => {
    const world = await buildPersonWorld();
    for (let n = 0; n < 450; n++) {
      await addAuthRow(world.t, "session", {
        token: `invented-token-${n}`,
        userId: world.userId,
      });
    }
    await addAuthRow(world.t, "verification", {
      identifier: "invented-one-time",
      value: "invented-token-400",
    });
    const sessionsOf = async () =>
      (await authRows(world.t))["session"]!.filter((row) => row["userId"] === world.userId);
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });

    await request(world.t, EMAIL);

    expect((await sessionsOf()).length).toBeLessThan(450);
    const member = (await allRows(world.t)).members.find((m) => m["id"] === world.acme.member);
    expect(member?.["email"]).toBe(EMAIL);

    await drain(world.t);

    expect(await sessionsOf()).toEqual([]);
    expect(
      (await authRows(world.t))["verification"]!.map((row) => row["identifier"]),
    ).not.toContain("invented-one-time");
  });

  it("archives and renames every one of the member's agents", async () => {
    const world = await buildPersonWorld();
    const { member, agent } = world.acme;
    await world.t.run(async (ctx) => {
      const row = await ctx.db
        .query("agents")
        .withIndex("by_logical_id", (q) => q.eq("id", agent))
        .first();
      const { _id, _creationTime, ...fields } = row!;
      for (let n = 0; n < 205; n++) {
        await ctx.db.insert("agents", { ...fields, id: newLogicalId(), name: `${NAME} ${n}` });
      }
    });

    await deleteAndWait(world.t);

    const mine = (await allRows(world.t)).agents.filter(
      (row) => row["delegatingMemberId"] === member,
    );
    expect(mine).toHaveLength(206);
    expect(
      mine.filter((row) => row["status"] !== "archived" || row["name"] !== "Deleted agent"),
    ).toEqual([]);
  });

  it("reaches another member's export file behind one of the person's own", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await seedDeletion(world.t, world.userId);
    const theirs = await world.t.run(async (ctx) => {
      const deletion = (await ctx.db.query("accountDeletions").collect()).find(
        (row) => row.userId === world.userId,
      )!;
      await ctx.db.patch(deletion._id, {
        workspaces: [{ workspaceId: world.acme.workspaceId, memberId: world.acme.member }],
      });
      const ids = [];
      for (const userId of [world.userId, "invented-other-person"]) {
        const storageId = await ctx.storage.store(new Blob(["page\n"]));
        await ctx.db.insert("accountExportFiles", {
          userId,
          workspaceId: world.acme.workspaceId,
          exportId: `export-of-${userId}`,
          storageId,
          table: "members",
          page: 0,
          rows: 1,
          createdAt: Date.now(),
        });
        ids.push(storageId);
      }
      return ids[1]!;
    });

    await world.t.mutation(internal.accountDeletion.eraseBatch, {
      userId: world.userId,
      position: { target: 1, source: "accountExportFiles#1", cursor: null, found: 0 },
    });

    expect(await world.t.run((ctx) => ctx.db.system.get(theirs))).toBeNull();
  });

  it("removes the person's presence from a crowded room", async () => {
    const world = await buildPersonWorld();
    const { workspaceId, doc, member } = world.acme;
    const room = presenceRoomId(workspaceId, doc);
    const presence = new Presence(components.presence);
    await world.t.run(async (ctx) => {
      await presence.removeRoomUser(ctx, room, `${member}:tab`);
      for (let n = 0; n < 120; n++) {
        await presence.heartbeat(ctx, room, `invented-${n}:tab`, `session-${n}`, 10_000);
      }
      await presence.heartbeat(ctx, room, `${member}:late`, "session-late", 10_000);
    });
    const mine = async () =>
      (await world.t.run((ctx) => presence.listRoom(ctx, room, false, 1000))).filter((user) =>
        user.userId.startsWith(`${member}:`),
      );
    expect(await mine()).toHaveLength(1);

    await deleteAndWait(world.t);

    expect(await mine()).toEqual([]);
  });
});

describe("a deletion that stopped", () => {
  it("is started again by the daily job, and only once", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await request(world.t, EMAIL);
    const [running] = await chains(world.t);
    await world.t.run((ctx) => ctx.scheduler.cancel(running!._id));
    expect(await chains(world.t)).toHaveLength(0);

    await world.t.mutation(internal.accountDeletion.resumeStopped, {});
    await world.t.mutation(internal.accountDeletion.resumeStopped, {});

    expect(await chains(world.t)).toHaveLength(1);
    await drain(world.t);
    expect(holding(await everyStoredString(world.t), needlesFor(world))).toEqual([]);
    expect(Object.keys(crons.crons)).toContain("accounts: resume deletions that stopped");
  });
});
