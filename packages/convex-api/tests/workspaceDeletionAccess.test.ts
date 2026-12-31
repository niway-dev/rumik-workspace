import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { outcomeOf } from "./crossTeamWorld";
import { markDeleting } from "./deletionHelpers";
import { identityFor, newTest, seedWorkspace } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

const INVITEE = "ana@example.com";

async function setup() {
  const t = newTest();
  presenceTest.register(t);
  prosemirrorSyncTest.register(t);
  const s = await seedWorkspace(t);
  const olivia = t.withIdentity(s.olivia.identity);
  const w = { workspaceId: s.workspaceId };

  const wesIdentity = identityFor("wes@example.com");
  const wes = t.withIdentity(wesIdentity);
  const other = await wes.mutation(api.workspaces.createWorkspace, {
    name: "Elsewhere",
    slug: "elsewhere",
    issuePrefix: "ELS",
    timezone: "UTC",
    displayName: "Wes",
    firstTeam: { name: "Their team", key: "THR" },
  });
  return { t, s, w, olivia, wes, otherId: other.workspaceId };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const codeOf = async (run: () => Promise<unknown>) => {
  const outcome = await outcomeOf(run);
  return outcome.ok ? "ok" : outcome.code;
};

describe("a workspace waiting for deletion, for its members", () => {
  it("refuses a member query and leaves the other workspace alone", async () => {
    const { t, s, w, olivia, wes, otherId } = await setup();
    const read = () => olivia.query(api.workspaces.getWorkspace, w);
    expect(await codeOf(read)).toBe("ok");

    await markDeleting(t, s.workspaceId);

    expect(await codeOf(read)).toBe("NOT_FOUND");
    expect(
      await codeOf(() => wes.query(api.workspaces.getWorkspace, { workspaceId: otherId })),
    ).toBe("ok");
  });

  it("refuses a member mutation", async () => {
    const { t, s, w, olivia } = await setup();
    await markDeleting(t, s.workspaceId);
    expect(
      await codeOf(() =>
        olivia.mutation(api.teams.createTeam, { ...w, name: "Team C", key: "TMC" }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("is not listed among the member's workspaces", async () => {
    const { t, s, olivia } = await setup();
    expect(await olivia.query(api.workspaces.listMyWorkspaces, {})).toHaveLength(1);
    await markDeleting(t, s.workspaceId);
    expect(await olivia.query(api.workspaces.listMyWorkspaces, {})).toEqual([]);
  });

  it("does not serve its files", async () => {
    const { t, s } = await setup();
    const attachmentId = newLogicalId();
    await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["invented"]));
      await ctx.db.insert("attachments", {
        id: attachmentId,
        workspaceId: s.workspaceId,
        rootKind: "issue",
        rootId: newLogicalId(),
        store: "convex",
        storageId,
        contentType: "image/png",
        size: 8,
        sha256: "x",
        uploadedBy: { kind: "member", id: s.olivia.memberId },
        state: "attached",
        createdAt: 0,
      });
    });
    const serve = () => t.query(internal.attachments.fileForServing, { attachmentId });
    expect(await serve()).not.toBeNull();
    await markDeleting(t, s.workspaceId);
    expect(await serve()).toBeNull();
  });
});

describe("a workspace waiting for deletion, for an agent key", () => {
  async function withKey() {
    const world = await setup();
    const agent = await seedAgent(world.t, {
      workspaceId: world.s.workspaceId,
      memberId: world.s.olivia.memberId,
    });
    return { ...world, agent };
  }

  it("refuses the call", async () => {
    const { t, s, agent } = await withKey();
    const call = () => runAsAgent(t, agent.keyHash, async () => null);
    expect(await codeOf(call)).toBe("ok");
    await markDeleting(t, s.workspaceId);
    expect(await codeOf(call)).toBe("NOT_FOUND");
  });

  it("refuses the write debit", async () => {
    const { t, s, agent } = await withKey();
    await markDeleting(t, s.workspaceId);
    expect(
      await codeOf(() => t.mutation(internal.agentAuth.debitWrite, { keyHash: agent.keyHash })),
    ).toBe("NOT_FOUND");
  });
});

describe("a workspace waiting for deletion, for an invited person", () => {
  async function invited() {
    const world = await setup();
    const invitation = await world.olivia.mutation(api.invitations.createInvitation, {
      ...world.w,
      email: INVITEE,
      role: "member",
      teamIds: [],
    });
    return { ...world, invitation, ana: world.t.withIdentity(identityFor(INVITEE)) };
  }

  it("shows no preview", async () => {
    const { t, s, invitation } = await invited();
    const preview = () => t.query(api.invitations.previewInvitation, { token: invitation.token });
    expect(await preview()).not.toBeNull();
    await markDeleting(t, s.workspaceId);
    expect(await preview()).toBeNull();
  });

  it("cannot be accepted", async () => {
    const { t, s, ana, invitation } = await invited();
    await markDeleting(t, s.workspaceId);
    expect(
      await codeOf(() =>
        ana.mutation(api.invitations.acceptInvitation, { token: invitation.token }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("is not mailed", async () => {
    const { t, s, invitation } = await invited();
    const deliverable = () =>
      t.query(internal.invitations.isInvitationDeliverable, {
        invitationId: invitation.invitationId,
      });
    expect(await deliverable()).toBe(true);
    await markDeleting(t, s.workspaceId);
    expect(await deliverable()).toBe(false);
  });

  it("does not admit a sign-up", async () => {
    const { t, s } = await invited();
    const check = () =>
      t.mutation(internal.signupAllowlist.checkAndConsumeForSignup, { email: INVITEE });
    expect(await check()).toEqual({ allowed: true, reason: "invitation" });
    await markDeleting(t, s.workspaceId);
    expect(await check()).toEqual({ allowed: false });
  });
});

describe("a workspace waiting for deletion, for the operator", () => {
  it("leaves it out of the allowlist activation report", async () => {
    const { t, s } = await setup();
    const email = s.olivia.identity.email;
    await t.mutation(internal.signupAllowlist.approveEmails, { emails: [email] });
    await t.mutation(internal.signupAllowlist.checkAndConsumeForSignup, { email });
    const slugs = async () =>
      (
        await t.query(internal.signupAllowlist.getAllowlistStatus, { emails: [email] })
      ).entries[0]!.workspaces.map((workspace) => workspace.slug);
    expect(await slugs()).toEqual(["rumik"]);
    await markDeleting(t, s.workspaceId);
    expect(await slugs()).toEqual([]);
  });

  const writes: [string, (world: Setup) => Promise<unknown>][] = [
    [
      "the ops quota override",
      ({ t }) => t.mutation(internal.opsApi.overrideQuota, { workspaceSlug: "rumik", maxDocs: 5 }),
    ],
    [
      "a cap override",
      ({ t, s }) =>
        t.mutation(internal.workspaces.setWorkspaceQuota, {
          workspaceId: s.workspaceId,
          maxDocs: 5,
        }),
    ],
    [
      "clearing a cap override",
      ({ t, s }) =>
        t.mutation(internal.workspaces.clearWorkspaceQuota, { workspaceId: s.workspaceId }),
    ],
    [
      "the usage tier",
      ({ t, s }) =>
        t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
          workspaceId: s.workspaceId,
          tier: "normal",
        }),
    ],
    [
      "the storage plan",
      ({ t, s }) =>
        t.mutation(internal.workspaceQuotas.setWorkspacePlan, {
          workspaceId: s.workspaceId,
          plan: "pro",
        }),
    ],
    [
      "the storage recount",
      ({ t, s }) => t.mutation(internal.workspaceStorage.recount, { workspaceId: s.workspaceId }),
    ],
    [
      "the import target",
      ({ t }) => t.query(internal.linearImport.describeTarget, { workspaceSlug: "rumik" }),
    ],
    [
      "the import map",
      ({ t, s }) =>
        t.query(internal.linearImport.mappedIds, {
          workspaceId: s.workspaceId,
          kind: "label",
          linearIds: ["L1"],
        }),
    ],
    [
      "one imported item",
      ({ t, s }) =>
        t.mutation(internal.linearImport.importOne, {
          workspaceId: s.workspaceId,
          actingMemberId: s.olivia.memberId,
          item: { kind: "label", linearId: "L1", scopeKey: "ws", name: "Bug", color: "#ff0000" },
        }),
    ],
    [
      "an import batch",
      ({ t, s }) =>
        t.mutation(internal.linearImport.importBatch, {
          workspaceId: s.workspaceId,
          actingMemberId: s.olivia.memberId,
          items: [],
        }),
    ],
  ];

  it.each(writes)("refuses %s", async (_name, run) => {
    const world = await setup();
    await markDeleting(world.t, world.s.workspaceId);
    expect(await codeOf(() => run(world))).toBe("NOT_FOUND");
  });

  it("does not move a roster row", async () => {
    const { t, s } = await setup();
    const rowId = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("memberId", s.alice.memberId),
        )
        .first();
      await ctx.db.patch(row!._id, { scopeKey: `team:${s.teamA}` });
      return row!.id;
    });
    await markDeleting(t, s.workspaceId);
    expect(await t.mutation(internal.teamRosterMigration.moveTeamMemberToWs, { rowId })).toBe(
      "skipped",
    );
  });
});

describe("a workspace waiting for deletion, for GitHub", () => {
  async function connected() {
    const world = await setup();
    const { t, s } = world;
    const installationLogicalId = newLogicalId();
    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert("githubInstallations", {
        id: installationLogicalId,
        workspaceId: s.workspaceId,
        provider: "github",
        installationId: "7001",
        accountLogin: "acme",
        accountType: "Organization",
        status: "active",
        installedByMemberId: s.olivia.memberId,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("githubOAuthStates", {
        stateHash: "state-hash",
        kind: "install",
        workspaceId: s.workspaceId,
        memberId: s.olivia.memberId,
        userId: s.olivia.identity.tokenIdentifier,
        returnPath: "/settings",
        expiresAt: now + 60_000,
      });
    });
    const installation = () =>
      t.run(async (ctx) => (await ctx.db.query("githubInstallations").first())!);
    return { ...world, installationLogicalId, installation };
  }

  it("resolves no installation for an event or a sync", async () => {
    const { t, s, installationLogicalId } = await connected();
    const event = () =>
      t.query(internal.githubInternal.getEventInstallation, { installationId: "7001" });
    const sync = () =>
      t.query(internal.githubInternal.getInstallationForSync, { installationLogicalId });
    expect(await event()).not.toBeNull();
    expect(await sync()).not.toBeNull();

    await markDeleting(t, s.workspaceId);

    expect(await event()).toBeNull();
    expect(await sync()).toBeNull();
  });

  it("changes nothing on the installation", async () => {
    const { t, s, installationLogicalId, installation } = await connected();
    await markDeleting(t, s.workspaceId);
    const before = await installation();

    await t.mutation(internal.githubInternal.applyInstallationState, {
      installationId: "7001",
      state: "suspended",
    });
    await t.mutation(internal.githubInternal.markInstallationDegraded, {
      installationLogicalId,
      message: "refused",
    });
    await t.mutation(internal.githubInternal.replaceInstallationRepos, {
      installationLogicalId,
      repos: [
        { repoExternalId: "1", repoFullName: "acme/app", defaultBranch: "main", isPrivate: true },
      ],
    });

    expect(await installation()).toEqual(before);
    expect(await t.run((ctx) => ctx.db.query("installationRepos").collect())).toEqual([]);
  });

  it("stores no pull request snapshot", async () => {
    const { t, s, installationLogicalId } = await connected();
    await markDeleting(t, s.workspaceId);
    await t.mutation(internal.githubInternal.applyPullRequestSnapshot, {
      workspaceId: s.workspaceId,
      installationLogicalId,
      repoExternalId: "1",
      repoFullName: "acme/app",
      pr: {
        externalId: "900",
        number: 1,
        url: "https://github.com/acme/app/pull/1",
        title: "RMK-1",
        body: "",
        headRef: "feat/rmk-1",
        baseRef: "main",
        state: "open",
        headRepoId: "1",
        baseRepoId: "1",
        authorExternalId: "5",
        authorLogin: "octo",
        externalUpdatedAt: Date.now(),
      },
      reviewState: "none",
      fetchStartedAt: Date.now(),
    });
    expect(await t.run((ctx) => ctx.db.query("pullRequestSyncCursors").collect())).toEqual([]);
  });

  it("lists no pull request to re-read", async () => {
    const { t, s, installationLogicalId } = await connected();
    await t.run(async (ctx) => {
      await ctx.db.insert("pullRequestLinks", {
        id: newLogicalId(),
        workspaceId: s.workspaceId,
        rootKind: "issue",
        rootId: newLogicalId(),
        provider: "github",
        externalId: "900",
        repoExternalId: "1",
        repoFullName: "acme/app",
        number: 1,
        url: "https://github.com/acme/app/pull/1",
        title: "t",
        state: "open",
        reviewState: "none",
        targetBranch: "main",
        isClosing: false,
        isFork: false,
        authorExternalId: "5",
        authorLogin: "octo",
        trusted: true,
        externalUpdatedAt: 0,
        createdAt: 0,
        updatedAt: 0,
      });
    });
    const targets = async () =>
      (
        await t.query(internal.githubInternal.listOpenPullRequestTargets, {
          workspaceId: s.workspaceId,
          installationLogicalId,
          state: "open",
          cursor: null,
          limit: 10,
        })
      ).targets;
    expect(await targets()).toHaveLength(1);
    await markDeleting(t, s.workspaceId);
    expect(await targets()).toEqual([]);
  });

  it("completes no setup callback", async () => {
    const { t, s } = await connected();
    await markDeleting(t, s.workspaceId);
    expect(
      await t.query(internal.githubInternal.getOAuthStateForCallback, {
        stateHash: "state-hash",
        kinds: ["install"],
      }),
    ).toBeNull();
    expect(
      await t.mutation(internal.githubInternal.completeOAuthCallback, {
        stateHash: "state-hash",
        confirmHash: "confirm-hash",
        kinds: ["install"],
        pendingResult: {},
      }),
    ).toBe(false);
  });
});

describe("a workspace waiting for deletion, for the sprint jobs", () => {
  async function dueSprint() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 10, 12, 0));
    const world = await setup();
    const { sprintId } = await world.olivia.mutation(api.sprints.createSprint, {
      ...world.w,
      operationId: newLogicalId(),
      teamId: world.s.teamA,
      startsOn: "2026-01-05",
      endsOn: "2026-01-18",
    });
    vi.setSystemTime(Date.UTC(2026, 0, 25, 12, 0));
    const sprint = () => world.t.run(async (ctx) => (await ctx.db.query("sprints").first())!);
    return { ...world, sprintId, sprint };
  }

  it("starts no rollover", async () => {
    const { t, s } = await dueSprint();
    await markDeleting(t, s.workspaceId);
    expect(await t.mutation(internal.sprints.closeDueSprints, {})).toEqual({ started: 0 });
  });

  it("does not run a scheduled rollover batch", async () => {
    const { t, s, sprintId, sprint } = await dueSprint();
    await markDeleting(t, s.workspaceId);
    await t.mutation(internal.sprints.rolloverBatch, { sprintId });
    expect((await sprint()).closedAt).toBeUndefined();
  });

  it("does not resume a stalled rollover", async () => {
    const { t, s, sprintId, sprint } = await dueSprint();
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("sprints").first())!;
      await ctx.db.patch(row._id, { closingAt: Date.UTC(2026, 0, 20) });
    });
    await markDeleting(t, s.workspaceId);
    await t.mutation(internal.sprints.resumeStalledRollover, { sprintId, attempt: 1 });
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.filter((job) => job.name.startsWith("sprints:"))).toEqual([]);
    expect((await sprint()).closedAt).toBeUndefined();
  });
});
